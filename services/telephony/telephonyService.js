import { getMasterModels, getTenantModels } from "../tenantManager.js";
import { isAddonActive } from "../addonEntitlementService.js";
import { recordCallEvent } from "../callEventService.js";
import { getTelephonyProvider } from "./telephonyManager.js";
import { resolveIvrRoute } from "./ivrRoutingService.js";
import { analyzeCallRecording } from "./callAiAnalysisService.js";
import { getGeminiApiKey } from "../../configs/gemini.js";
import { getISTDateString } from "../../ai/assistant/dateUtils.js";

function normalizeLast10(phone = "") {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

const recentClickToCallMap = new Map();

function verifyWebhookSecret({ config = null, payload = {}, query = {}, headers = {} }) {
  const expected = String(
    config?.webhookSecret || process.env.TELEPHONY_WEBHOOK_SECRET || ""
  ).trim();
  if (!expected) return true;
  const provided = String(
    headers["x-webhook-secret"] ||
      headers["x-telephony-secret"] ||
      query.token ||
      query.secret ||
      payload.webhookSecret ||
      ""
  ).trim();
  return Boolean(provided && provided === expected);
}

export async function findLeadByPhone(LeadModel, rawPhone) {
  if (!LeadModel || !rawPhone) return null;
  const last10 = normalizeLast10(rawPhone);
  if (!last10) return null;
  return await LeadModel.findOne({
    $or: [
      { phone: { $regex: `${last10}$` } },
      { phoneNormalized: { $regex: `${last10}$` } },
    ],
  }).lean();
}

export async function findOrCreateLeadByPhone(LeadModel, rawPhone, assignedExec = null) {
  const existing = await findLeadByPhone(LeadModel, rawPhone);
  if (existing) return existing;
  if (!LeadModel || !rawPhone) return null;
  const last10 = normalizeLast10(rawPhone);
  if (last10.length < 10) return null;

  try {
    const created = await LeadModel.create({
      name: `Caller ${last10}`,
      phone: String(rawPhone).trim(),
      source: "Call",
      status: "New",
      folder: "New Leads",
      assignedTo: assignedExec?._id || "Unassigned",
    });
    return created.toObject ? created.toObject() : created;
  } catch (err) {
    console.error("[findOrCreateLeadByPhone] Lead.create failed:", err?.message);
    return await findLeadByPhone(LeadModel, rawPhone);
  }
}

async function pickRoundRobinExecutives({ organizationId, User, Team, excludeLast10 = "" }) {
  const activeUsers = await User.find({ status: "active", phone: { $ne: "" } }).lean();
  const seen = new Set();
  let pool = [];

  // Prefer members of configured routing teams first, then any remaining active executives
  if (Team) {
    const teams = await Team.find({}).lean().catch(() => []);
    const teamMemberIds = new Set(
      teams.flatMap((t) => (Array.isArray(t.memberIds) ? t.memberIds.map((id) => String(id)) : []))
    );
    const teamExecs = activeUsers.filter((u) => teamMemberIds.has(String(u._id)));
    const nonTeamExecs = activeUsers.filter((u) => !teamMemberIds.has(String(u._id)));
    pool = [...teamExecs, ...nonTeamExecs];
  } else {
    pool = [...activeUsers];
  }

  const eligible = [];
  for (const u of pool) {
    if (String(u.callAvailability || "available") === "offline") continue;
    const p10 = normalizeLast10(u.phone);
    if (!p10 || p10 === excludeLast10 || seen.has(p10)) continue;
    seen.add(p10);
    eligible.push(u);
  }

  if (eligible.length <= 1) return eligible;

  // Prefer available executives over busy ones, rotating fairly via roundRobinCursor
  const availableOnly = eligible.filter((u) => (u.callAvailability || "available") === "available");
  const candidates = availableOnly.length > 0 ? availableOnly : eligible;

  const { TelephonyConfig } = getMasterModels();
  const updatedCfg = await TelephonyConfig.findOneAndUpdate(
    { organizationId },
    { $inc: { roundRobinCursor: 1 } },
    { returnDocument: "before" }
  )
    .lean()
    .catch(() => null);

  const cursor = Math.abs(Number(updatedCfg?.roundRobinCursor || 0)) % candidates.length;
  const rotated = [...candidates.slice(cursor), ...candidates.slice(0, cursor)];
  const rest = eligible.filter((u) => !rotated.some((r) => String(r._id) === String(u._id)));
  return [...rotated, ...rest];
}

export async function resolveOrgAndTenantByVirtualNumber(virtualNumber) {
  const last10 = normalizeLast10(virtualNumber);
  if (!last10) return null;

  const { TelephonyConfig, Organization } = getMasterModels();
  const config = await TelephonyConfig.findOne({
    enabled: { $ne: false },
    $or: [
      { virtualNumberNormalized: last10 },
      { virtualNumber: { $regex: `${last10}$` } },
    ],
  }).lean();

  if (!config) {
    console.warn(`[TelephonyLookup] No TelephonyConfig matched last10=${last10}`);
    return null;
  }

  const org = await Organization.findById(config.organizationId).lean();
  if (!org) {
    console.warn(`[TelephonyLookup] Organization ${config.organizationId} not found`);
    return null;
  }

  const tenantModels = getTenantModels(config.tenantDbName || org.tenantDbName);
  return { config, org, tenantModels };
}

export function resolveExecutivePhone({ execUser = null, user = null, config = null } = {}) {
  const candidates = [execUser?.phone, user?.phone];
  const members = Array.isArray(config?.members) ? config.members : [];
  const uid = String(execUser?._id || user?._id || user?.id || "").trim();
  const email = String(execUser?.email || user?.email || "").trim().toLowerCase();
  const name = String(execUser?.name || user?.name || "").trim().toLowerCase();

  const matchedMember = members.find(
    (m) =>
      m &&
      m.isActive !== false &&
      ((uid && String(m.userId || "") === uid) ||
        (email && String(m.email || "").trim().toLowerCase() === email) ||
        (name && String(m.name || "").trim().toLowerCase() === name))
  );
  if (matchedMember?.phone) candidates.push(matchedMember.phone);
  if (config?.defaultExecutivePhone) candidates.push(config.defaultExecutivePhone);
  const firstActiveMember = members.find((m) => m && m.isActive !== false && normalizeLast10(m.phone).length >= 10);
  if (firstActiveMember?.phone) candidates.push(firstActiveMember.phone);

  for (const c of candidates) {
    if (normalizeLast10(c).length >= 10) return String(c).trim();
  }
  return "";
}

/**
 * Click-to-Call from SalesBuster CRM with number masking
 */
export async function initiateClickToCall({
  organizationId,
  tenantModels,
  user,
  leadId = null,
  customerPhone,
  customerName = "",
  baseWebhookUrl = "",
}) {
  const { TelephonyConfig } = getMasterModels();
  const config = await TelephonyConfig.findOne({ organizationId, enabled: true }).lean();
  if (!config) {
    throw new Error("Cloud Telephony is not configured for this organization.");
  }
  if (!String(config.virtualNumber || "").trim()) {
    throw new Error("Virtual business number (deskphone) is not configured for this organization.");
  }

  const { User, Lead, CallRecord } = tenantModels;
  const execUser = await User.findById(user?._id || user?.id).lean();
  const execPhone = resolveExecutivePhone({ execUser, user, config });
  if (normalizeLast10(execPhone).length < 10) {
    throw new Error("No valid 10-digit executive phone found. Add your phone to your profile or set a Default Executive in Numbers & Teams.");
  }

  let lead = null;
  if (leadId) {
    lead = await Lead.findById(leadId).lean();
  } else if (customerPhone) {
    lead = await findLeadByPhone(Lead, customerPhone);
  }

  const targetCustomerPhone = customerPhone || lead?.phone || "";
  const customerLast10 = normalizeLast10(targetCustomerPhone);
  if (customerLast10.length < 10) {
    throw new Error("Please provide a valid 10-digit customer phone number.");
  }

  const dedupeKey = `${String(organizationId)}:${String(execUser?._id || user?.id || "")}:${customerLast10}`;
  const lastAttempt = recentClickToCallMap.get(dedupeKey) || 0;
  if (Date.now() - lastAttempt < 10000) {
    throw new Error("Call already initiated. Please wait a few seconds before retrying.");
  }
  recentClickToCallMap.set(dedupeKey, Date.now());

  const provider = getTelephonyProvider(config);
  const statusCallbackUrl = baseWebhookUrl
    ? `${baseWebhookUrl.replace(/\/$/, "")}/api/telephony/webhooks/${config.provider}/status`
    : "";

  const customField = JSON.stringify({
    orgId: String(organizationId),
    leadId: lead?._id ? String(lead._id) : "",
    execId: execUser?._id ? String(execUser._id) : "",
  });

  const callRes = await provider.initiateClickToCall({
    fromExecutivePhone: execPhone,
    toCustomerPhone: targetCustomerPhone,
    virtualNumber: config.virtualNumber,
    statusCallbackUrl,
    customField,
    record: config.recordingEnabled !== false,
  });

  // Create initial call record (StatusWebhook will update duration, status & recordingUrl)
  let initialRecord = null;
  if (CallRecord && callRes.providerCallId) {
    initialRecord = await CallRecord.findOneAndUpdate(
      { callEventId: callRes.providerCallId },
      {
        $setOnInsert: {
          callEventId: callRes.providerCallId,
          providerCallId: callRes.providerCallId,
          provider: config.provider,
          virtualNumber: config.virtualNumber,
          organizationId,
          leadId: lead?._id || null,
          salespersonId: execUser?._id || null,
          salespersonName: execUser?.name || user?.name || "Executive",
          customerName: customerName || lead?.name || "",
          customerPhone: targetCustomerPhone,
          callType: "outgoing",
          callStatus: "connected",
          calledAt: new Date(),
          source: "CloudTelephony",
        },
      },
      { upsert: true, returnDocument: "after" }
    );
  }

  return {
    provider: config.provider,
    providerCallId: callRes.providerCallId,
    status: callRes.status,
    virtualNumber: config.virtualNumber,
    leadId: lead?._id || null,
    callRecordId: initialRecord?._id || null,
  };
}

/**
 * Handles inbound call / IVR webhook from CallerDesk
 */
export async function handleInboundCallWebhook({
  providerName = "callerdesk",
  payload = {},
  query = {},
  headers = {},
}) {
  const provider = getTelephonyProvider({ provider: providerName });
  const parsed = provider.parseInboundWebhook(payload, query);

  const resolved = await resolveOrgAndTenantByVirtualNumber(parsed.virtualNumber);
  if (!resolved) {
    return provider.buildPassthruResponse({ action: "reject", meta: { reason: "unknown_virtual_number" } });
  }

  const { config, org, tenantModels } = resolved;
  if (!verifyWebhookSecret({ config, payload, query, headers })) {
    return { status: 401, action: "reject", reason: "invalid_webhook_secret" };
  }
  if (!isAddonActive(org, "cloudTelephony")) {
    return provider.buildPassthruResponse({ action: "reject", meta: { reason: "telephony_addon_inactive" } });
  }

  const { Lead, User, CallRecord } = tenantModels;
  let lead = await findLeadByPhone(Lead, parsed.fromNumber);
  const ivrActive = isAddonActive(org, "ivrSystem");

  // 1. Check IVR Add-On if enabled for this organization
  if (ivrActive) {
    const isBackupAttempt = String(query.backup || payload.backup || "") === "1";
    const ivrResult = await resolveIvrRoute({
      organizationId: org._id,
      tenantModels,
      lead,
      digits: parsed.digits,
      isBackupAttempt,
    });

    if (ivrResult.enabled) {
      if (ivrResult.action === "gather") {
        return provider.buildPassthruResponse({
          action: "gather",
          greetingText: ivrResult.greetingText,
          meta: { options: ivrResult.options, timeoutSeconds: ivrResult.timeoutSeconds },
        });
      }

      if (!lead && parsed.fromNumber) {
        lead = await findOrCreateLeadByPhone(Lead, parsed.fromNumber, ivrResult.executives?.[0] || null);
      }

      if (ivrResult.ivrSelection && parsed.providerCallId && CallRecord) {
        await CallRecord.findOneAndUpdate(
          { callEventId: parsed.providerCallId },
          {
            $set: {
              ivrSelection: ivrResult.ivrSelection,
              provider: config.provider,
              virtualNumber: config.virtualNumber,
              providerCallId: parsed.providerCallId,
            },
            $setOnInsert: {
              callEventId: parsed.providerCallId,
              organizationId: org._id,
              leadId: lead?._id || null,
              customerName: lead?.name || "",
              customerPhone: parsed.fromNumber,
              callType: "incoming",
              callStatus: "connected",
              calledAt: new Date(),
              source: "CloudTelephony",
            },
          },
          { upsert: true }
        ).catch(() => {});
      }

      return provider.buildPassthruResponse({
        action: ivrResult.action,
        targetPhones: ivrResult.targetPhones || [],
        digitsSelected: parsed.digits,
        routedToBackup: Boolean(ivrResult.routedToBackup),
        meta: {
          leadId: lead?._id ? String(lead._id) : null,
          leadName: lead?.name || null,
          ivrSelection: ivrResult.ivrSelection || null,
        },
      });
    }
  }

  // 2. Core Cloud Telephony Round-Robin Hunt: Lead Owner -> Fallback Executive -> Round-Robin Active Execs
  // Never route an inbound call back to the caller's own phone number
  const callerLast10 = normalizeLast10(parsed.fromNumber);
  const huntExecs = [];
  const seenPhones = new Set();

  const pushIfEligible = (u) => {
    if (!u?.phone) return;
    if (String(u.callAvailability || "available") === "offline") return;
    const p10 = normalizeLast10(u.phone);
    if (!p10 || p10 === callerLast10 || seenPhones.has(p10)) return;
    seenPhones.add(p10);
    huntExecs.push(u);
  };

  if (lead?.assignedTo && lead.assignedTo !== "Unassigned") {
    const owner = await User.findOne({ _id: lead.assignedTo, status: "active", phone: { $ne: "" } }).lean().catch(() => null);
    pushIfEligible(owner);
  }
  if (config.fallbackExecutiveId) {
    const fb = await User.findOne({ _id: config.fallbackExecutiveId, status: "active", phone: { $ne: "" } }).lean().catch(() => null);
    pushIfEligible(fb);
  }

  const rrExecs = await pickRoundRobinExecutives({
    organizationId: org._id,
    User,
    Team: tenantModels.Team,
    excludeLast10: callerLast10,
  });
  for (const u of rrExecs) {
    pushIfEligible(u);
  }

  const primaryExec = huntExecs[0] || null;
  if (!lead && parsed.fromNumber) {
    lead = await findOrCreateLeadByPhone(Lead, parsed.fromNumber, primaryExec);
  }

  return provider.buildPassthruResponse({
    action: huntExecs.length > 0 ? "connect" : "reject",
    targetPhones: huntExecs.map((u) => u.phone),
    meta: {
      leadId: lead?._id ? String(lead._id) : null,
      leadName: lead?.name || null,
      executiveId: primaryExec?._id ? String(primaryExec._id) : null,
    },
  });
}

/**
 * Handles post-call Status / Call Report / Recording webhook from CallerDesk
 */
export async function handleStatusCallWebhook({
  providerName = "callerdesk",
  payload = {},
  query = {},
  headers = {},
}) {
  const provider = getTelephonyProvider({ provider: providerName });
  const parsed = provider.parseStatusWebhook(payload, query);

  let customMeta = {};
  if (parsed.customField) {
    try {
      customMeta = JSON.parse(parsed.customField);
    } catch {}
  }

  let resolved = await resolveOrgAndTenantByVirtualNumber(parsed.virtualNumber);
  if (!resolved && customMeta.orgId) {
    const { TelephonyConfig, Organization } = getMasterModels();
    const org = await Organization.findById(customMeta.orgId).lean();
    const config = await TelephonyConfig.findOne({ organizationId: customMeta.orgId }).lean();
    if (org && config) {
      resolved = { config, org, tenantModels: getTenantModels(config.tenantDbName || org.tenantDbName) };
    }
  }

  if (!resolved) {
    return { processed: false, reason: "organization_not_found" };
  }

  const { config, org, tenantModels } = resolved;
  if (!verifyWebhookSecret({ config, payload, query, headers })) {
    return { processed: false, status: 401, reason: "invalid_webhook_secret" };
  }
  const { Lead, User, CallRecord, TelecallerAnalytics, Notification, Followup, IvrConfig } = tenantModels;

  const customerPhone =
    parsed.callType === "outgoing" ? parsed.toNumber : parsed.fromNumber;
  const execPhone =
    parsed.callType === "outgoing" ? parsed.fromNumber : parsed.dialWhomNumber;

  let lead = null;
  if (customMeta.leadId) {
    lead = await Lead.findById(customMeta.leadId).lean().catch(() => null);
  }
  if (!lead && customerPhone) {
    lead = await findLeadByPhone(Lead, customerPhone);
  }

  let execUser = null;
  if (customMeta.execId) {
    execUser = await User.findById(customMeta.execId).lean().catch(() => null);
  }
  if (!execUser && execPhone) {
    const execLast10 = normalizeLast10(execPhone);
    if (execLast10) {
      execUser = await User.findOne({ phone: { $regex: `${execLast10}$` } }).lean();
    }
  }
  if (!execUser && lead?.assignedTo && lead.assignedTo !== "Unassigned") {
    execUser = await User.findById(lead.assignedTo).lean().catch(() => null);
  }
  if (!execUser) {
    const rrList = await pickRoundRobinExecutives({
      organizationId: org._id,
      User,
      Team: tenantModels.Team,
      excludeLast10: normalizeLast10(customerPhone),
    });
    execUser = rrList[0] || (await User.findOne({ status: "active", phone: { $ne: "" } }).lean());
  }
  if (!lead && customerPhone && parsed.callType !== "outgoing") {
    lead = await findOrCreateLeadByPhone(Lead, customerPhone, execUser);
  }

  const effectiveRecordingUrl =
    config.recordingEnabled === false ? null : parsed.recordingUrl;

  const eventResult = await recordCallEvent({
    CallRecordModel: CallRecord,
    LeadModel: Lead,
    AnalyticsModel: TelecallerAnalytics,
    organizationId: org._id,
    callEventId: parsed.providerCallId || undefined,
    leadId: lead?._id || null,
    salespersonId: execUser?._id || null,
    salespersonName: execUser?.name || "Unassigned",
    customerName: lead?.name || "",
    customerPhone,
    callType: parsed.callType,
    callStatus: parsed.callStatus,
    duration: parsed.duration,
    calledAt: parsed.calledAt,
    source: "CloudTelephony",
    receivedSimNumber: config.virtualNumber,
    recordingObj: effectiveRecordingUrl
      ? { url: effectiveRecordingUrl, duration: parsed.duration, name: `${parsed.providerCallId || "call"}.mp3` }
      : null,
    metadata: {
      provider: config.provider,
      virtualNumber: config.virtualNumber,
      providerCallId: parsed.providerCallId,
      totalDuration: parsed.totalDuration ?? parsed.duration ?? 0,
      coinDeducted: parsed.coinDeducted ?? 0,
    },
  });

  if (CallRecord && (eventResult?.callRecord?._id || parsed.providerCallId)) {
    let ivrSelectionPatch = {};
    if (parsed.digits && IvrConfig) {
      const ivrCfg = await IvrConfig.findOne({ organizationId: org._id }).lean().catch(() => null);
      const matchedOpt = ivrCfg?.options?.find((o) => String(o.digit).trim() === String(parsed.digits).trim());
      ivrSelectionPatch = {
        ivrSelection: {
          digit: String(parsed.digits).trim(),
          label: matchedOpt?.label || `Key ${parsed.digits}`,
          department: matchedOpt?.department || "",
        },
      };
    }

    const filter = eventResult?.callRecord?._id
      ? { _id: eventResult.callRecord._id }
      : { $or: [{ callEventId: parsed.providerCallId }, { providerCallId: parsed.providerCallId }] };
    await CallRecord.updateOne(filter, {
      $set: {
        provider: config.provider,
        virtualNumber: config.virtualNumber,
        providerCallId: parsed.providerCallId,
        callStatus: parsed.callStatus,
        duration: parsed.duration,
        ...ivrSelectionPatch,
        ...(effectiveRecordingUrl ? { recordingUrl: effectiveRecordingUrl } : {}),
      },
    }).catch(() => {});
  }

  // Missed call automation: Notification + Auto Follow-up
  if (parsed.callStatus === "missed") {
    const targetUserIds = execUser?._id ? [execUser._id] : [];
    if (Notification) {
      await Notification.create({
        title: "Missed Business Call",
        message: `Missed call from ${lead?.name || customerPhone} on ${config.virtualNumber}`,
        type: "alert",
        targetRoles: targetUserIds.length ? [] : ["sales manager"],
        targetUsers: targetUserIds,
        metadata: {
          leadId: lead?._id || null,
          customerPhone,
          providerCallId: parsed.providerCallId,
        },
      }).catch(() => {});
    }

    if (config.missedCallAutoFollowup !== false && Followup && lead?._id) {
      const marker = parsed.providerCallId ? `[${parsed.providerCallId}]` : "";
      const existingFollowup = marker
        ? await Followup.findOne({ leadId: lead._id, notes: { $regex: parsed.providerCallId } }).lean().catch(() => null)
        : null;
      if (!existingFollowup) {
        await Followup.create({
          leadId: lead._id,
          leadName: lead.name || customerPhone,
          type: "Call",
          date: getISTDateString(),
          priority: "High",
          notes: `Auto-created from missed call (${customerPhone}) on ${config.virtualNumber} ${marker}`.trim(),
          author: execUser?.name || "Cloud Telephony",
        }).catch(() => {});
      }
    }
  }

  // Auto-trigger Phase 2 AI Call Analysis in background when a recording is available
  if (
    effectiveRecordingUrl &&
    parsed.duration >= 5 &&
    eventResult?.callRecord?._id &&
    !eventResult?.callRecord?.aiAnalysis?.analyzedAt &&
    getGeminiApiKey(org)
  ) {
    analyzeCallRecording({
      callRecord: { ...eventResult.callRecord.toObject?.() || eventResult.callRecord, recordingUrl: effectiveRecordingUrl },
      organization: org,
      telephonyConfig: config,
      CallRecordModel: CallRecord,
    }).catch((aiErr) => {
      console.warn("[TelephonyAI] Background call analysis skipped:", aiErr?.message);
    });
  }

  return {
    processed: true,
    callRecordId: eventResult?.callRecord?._id || null,
    callStatus: parsed.callStatus,
    leadId: lead?._id || null,
  };
}

/**
 * Syncs recent calls directly from CallerDesk API into CallRecord, Leads & Followups
 */
export async function syncTelephonyCalls({ organizationId, tenantModels }) {
  const { TelephonyConfig } = getMasterModels();
  const config = await TelephonyConfig.findOne({ organizationId, enabled: true }).lean();
  if (!config) return { synced: 0 };

  const provider = getTelephonyProvider(config);
  if (typeof provider.fetchRecentCalls !== "function" || !provider.isConfigured()) {
    return { synced: 0 };
  }

  const recentCalls = await provider.fetchRecentCalls({ pageSize: 25 }).catch(() => []);
  console.log(`[syncTelephonyCalls] org=${organizationId} fetched=${recentCalls.length}`);
  let synced = 0;

  const orgV10 = normalizeLast10(config.virtualNumber);
  for (const call of recentCalls) {
    if (!call.providerCallId) continue;
    const callV10 = normalizeLast10(call.virtualNumber || call.toNumber);
    if (orgV10 && callV10 && callV10 !== orgV10) continue;
    await handleStatusCallWebhook({
      providerName: config.provider,
      headers: config.webhookSecret ? { "x-webhook-secret": config.webhookSecret } : {},
      payload: {
        sid_id: call.providerCallId,
        deskphone: call.virtualNumber || config.virtualNumber,
        caller_num: call.callType === "outgoing" ? call.toNumber : call.fromNumber,
        member_num: call.callType === "outgoing" ? call.fromNumber : call.dialWhomNumber || "",
        Flow_type: call.callType === "outgoing" ? "WEBOBD" : "IVR",
        callstatus:
          call.callStatus === "connected"
            ? "ANSWER"
            : call.callStatus === "missed"
            ? "Not Connected"
            : "cancel-Agent",
        talk_duration: String(call.duration || 0),
        file: call.recordingUrl || "",
        startdatetime: call.calledAt,
        CustomField: JSON.stringify({ orgId: String(organizationId) }),
      },
    }).catch((err) => {
      console.error("[syncTelephonyCalls] handleStatusCallWebhook error:", err?.message);
      return null;
    });
    synced++;
  }

  return { synced };
}

export default {
  initiateClickToCall,
  handleInboundCallWebhook,
  handleStatusCallWebhook,
  syncTelephonyCalls,
};
