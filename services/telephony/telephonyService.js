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
      status: "new",
      assignedTo: assignedExec?._id || null,
    });
    return created.toObject ? created.toObject() : created;
  } catch {
    return await findLeadByPhone(LeadModel, rawPhone);
  }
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

  const { User, Lead, CallRecord } = tenantModels;
  const execUser = await User.findById(user?._id || user?.id).lean();
  const execPhone = execUser?.phone || user?.phone || "";
  if (!execPhone) {
    throw new Error("Your executive profile does not have a phone number configured.");
  }

  let lead = null;
  if (leadId) {
    lead = await Lead.findById(leadId).lean();
  } else if (customerPhone) {
    lead = await findLeadByPhone(Lead, customerPhone);
  }

  const targetCustomerPhone = customerPhone || lead?.phone || "";
  if (!targetCustomerPhone) {
    throw new Error("Customer phone number is required.");
  }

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
export async function handleInboundCallWebhook({ providerName = "callerdesk", payload = {}, query = {} }) {
  const provider = getTelephonyProvider({ provider: providerName });
  const parsed = provider.parseInboundWebhook(payload, query);

  const resolved = await resolveOrgAndTenantByVirtualNumber(parsed.virtualNumber);
  if (!resolved) {
    return provider.buildPassthruResponse({ action: "reject", meta: { reason: "unknown_virtual_number" } });
  }

  const { config, org, tenantModels } = resolved;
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

  // 2. Core Cloud Telephony Sequential Hunt: Lead Owner -> Fallback Executive -> Available Active Execs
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

  if (lead?.assignedTo) {
    const owner = await User.findOne({ _id: lead.assignedTo, status: "active", phone: { $ne: "" } }).lean();
    pushIfEligible(owner);
  }
  if (config.fallbackExecutiveId) {
    const fb = await User.findOne({ _id: config.fallbackExecutiveId, status: "active", phone: { $ne: "" } }).lean();
    pushIfEligible(fb);
  }

  const activeUsers = await User.find({ status: "active", phone: { $ne: "" } }).lean();
  const sortedActive = [...activeUsers].sort((a, b) => {
    const aAvail = (a.callAvailability || "available") === "available" ? 0 : 1;
    const bAvail = (b.callAvailability || "available") === "available" ? 0 : 1;
    return aAvail - bAvail;
  });
  for (const u of sortedActive) {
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
export async function handleStatusCallWebhook({ providerName = "callerdesk", payload = {}, query = {} }) {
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
  const { Lead, User, CallRecord, TelecallerAnalytics, Notification, Followup } = tenantModels;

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
  if (!execUser && lead?.assignedTo) {
    execUser = await User.findById(lead.assignedTo).lean().catch(() => null);
  }
  if (!execUser) {
    execUser = await User.findOne({ status: "active", phone: { $ne: "" } }).lean();
  }
  if (!lead && customerPhone && parsed.callType !== "outgoing") {
    lead = await findOrCreateLeadByPhone(Lead, customerPhone, execUser);
  }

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
    recordingObj: parsed.recordingUrl
      ? { url: parsed.recordingUrl, duration: parsed.duration, name: `${parsed.providerCallId || "call"}.mp3` }
      : null,
    metadata: {
      provider: config.provider,
      virtualNumber: config.virtualNumber,
      providerCallId: parsed.providerCallId,
    },
  });

  if (CallRecord && (eventResult?.callRecord?._id || parsed.providerCallId)) {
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
        ...(parsed.recordingUrl ? { recordingUrl: parsed.recordingUrl } : {}),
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
      await Followup.create({
        leadId: lead._id,
        leadName: lead.name || customerPhone,
        type: "Call",
        date: getISTDateString(),
        priority: "High",
        notes: `Auto-created from missed call (${customerPhone}) on ${config.virtualNumber}`,
        author: execUser?.name || "Cloud Telephony",
      }).catch(() => {});
    }
  }

  // Auto-trigger Phase 2 AI Call Analysis in background when a recording is available
  if (
    parsed.recordingUrl &&
    parsed.duration >= 5 &&
    eventResult?.callRecord?._id &&
    !eventResult?.callRecord?.aiAnalysis?.analyzedAt &&
    getGeminiApiKey(org)
  ) {
    analyzeCallRecording({
      callRecord: { ...eventResult.callRecord.toObject?.() || eventResult.callRecord, recordingUrl: parsed.recordingUrl },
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
