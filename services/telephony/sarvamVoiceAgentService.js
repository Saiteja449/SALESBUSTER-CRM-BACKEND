import { getMasterModels, getTenantModels } from "../tenantManager.js";
import { findLeadByPhone } from "./telephonyService.js";
import { toInternationalPhone, normalizePhoneDigits } from "../../utils/phoneUtils.js";
import { assertVoiceQuotaAvailable, recordVoiceUsage } from "./voiceAnalyticsService.js";

const SARVAM_APP_AUTHORING_BASE = "https://apps.sarvam.ai/api/app-authoring";
const SARVAM_OUTBOUNDS_BASE = "https://apps.sarvam.ai/api/outbounds";
const SARVAM_ANALYTICS_BASE = "https://apps.sarvam.ai/api/analytics";
const SARVAM_KB_BASE = "https://apps.sarvam.ai/api/sarvam-kb";

function normalizeSarvamPhone(phone = "") {
  const raw = String(phone || "").trim();
  if (!raw) return "";
  if (raw.startsWith("+")) return raw;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `+91${digits.slice(1)}`;
  if (digits.length >= 11) return `+${digits}`;
  return raw;
}

function mapSarvamOutcome(outcome = "") {
  const s = String(outcome || "").toLowerCase().trim();
  if (["connected", "completed", "answered", "success"].includes(s)) return "connected";
  if (["no_answer", "no-answer", "busy", "missed", "unanswered"].includes(s)) return "missed";
  if (["failed", "error", "cancelled", "rejected"].includes(s)) return "not-connected";
  return "missed";
}

function formatVariableValue(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  if (Array.isArray(val)) {
    return val.map(formatVariableValue).filter(Boolean).join(", ");
  }
  if (typeof val === "object") {
    return Object.entries(val)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `${k}: ${formatVariableValue(v)}`)
      .join(", ");
  }
  return String(val);
}

function formatVariablesSummary(rawVars) {
  if (!rawVars || typeof rawVars !== "object") return "";
  return Object.entries(rawVars)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k}: ${formatVariableValue(v)}`)
    .filter((s) => !s.endsWith(": "))
    .join(" | ");
}

function formatSarvamTranscript(transcript) {
  if (!transcript) return "";
  if (typeof transcript === "string") return transcript;
  if (Array.isArray(transcript)) {
    return transcript
      .map((t) => {
        const speaker = t.role || t.speaker || t.sender || "Turn";
        const text = t.text || t.content || t.message || "";
        return text ? `${speaker}: ${text}` : "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

export async function fetchSarvamDeployments({ apiKey, orgId, workspaceId }) {
  const key = String(apiKey || "").trim();
  const oid = String(orgId || "").trim();
  const wid = String(workspaceId || "").trim();
  if (!key || !oid || !wid) {
    throw new Error("Sarvam API Key, Org ID, and Workspace ID are required.");
  }

  const url = `${SARVAM_APP_AUTHORING_BASE}/v1/orgs/${encodeURIComponent(oid)}/workspaces/${encodeURIComponent(wid)}/deployments`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      "X-API-Key": key,
      Accept: "application/json",
    },
  });

  const rawText = await res.text().catch(() => "");
  let data = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { rawText };
  }

  if (!res.ok) {
    throw new Error(
      data?.message || data?.detail || data?.error || `Sarvam API error (${res.status})`
    );
  }

  const list = Array.isArray(data)
    ? data
    : Array.isArray(data?.deployments)
    ? data.deployments
    : Array.isArray(data?.items)
    ? data.items
    : Array.isArray(data?.data)
    ? data.data
    : [];

  return list;
}

export async function createSarvamDeployment({
  apiKey,
  orgId,
  workspaceId,
  name,
  appId,
  appVersion = 1,
  connectionId = "",
  agentPhoneNumber = "",
  webhookUrl = "",
} = {}) {
  const key = String(apiKey || "").trim();
  const oid = String(orgId || "").trim();
  const wid = String(workspaceId || "").trim();
  const depName = String(name || "").trim();
  const resolvedAppId = String(appId || "").trim();

  if (!key || !oid || !wid) {
    throw new Error("Sarvam API Key, Org ID, and Workspace ID are required.");
  }
  if (!depName || !resolvedAppId) {
    throw new Error("Deployment name and Sarvam App ID are required.");
  }

  const url = `${SARVAM_APP_AUTHORING_BASE}/v1/orgs/${encodeURIComponent(oid)}/workspaces/${encodeURIComponent(wid)}/deployments`;
  const body = {
    name: depName,
    app_id: resolvedAppId,
    app_version: Number(appVersion) || 1,
    ...(connectionId && agentPhoneNumber
      ? {
          connection_config: {
            connection_id: String(connectionId).trim(),
            agent_phone_number: normalizeSarvamPhone(agentPhoneNumber),
          },
        }
      : {}),
    ...(webhookUrl ? { webhook_config: { url: webhookUrl } } : {}),
  };

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "X-API-Key": key,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });

  const rawText = await res.text().catch(() => "");
  let data = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { rawText };
  }

  if (!res.ok) {
    throw new Error(
      data?.message || data?.detail || data?.error || `Sarvam deployment API error (${res.status})`
    );
  }

  return data;
}

export async function triggerSarvamOutboundCall({
  organizationId,
  tenantModels,
  user,
  leadId = null,
  customerPhone = "",
  customerName = "",
  webhookUrl = "",
  voiceAgent = null,
  voiceCampaignId = null,
  recipientId = null,
}) {
  const { TelephonyConfig } = getMasterModels();
  const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
  const sarvam = cfg?.sarvam || {};

  if (!sarvam.enabled) {
    throw new Error("Sarvam AI Voice Agent is not enabled for this organization.");
  }

  const resolvedAppId = String(voiceAgent?.sarvamAppId || sarvam.appId || "").trim();
  const resolvedAppVersion = Number(voiceAgent?.sarvamAppVersion || sarvam.appVersion) || 1;
  const resolvedConnectionId = String(voiceAgent?.connectionId || sarvam.connectionId || "").trim();
  const resolvedAgentPhone = String(voiceAgent?.agentPhoneNumber || sarvam.agentPhoneNumber || "").trim();

  if (!sarvam.apiKey || !sarvam.orgId || !sarvam.workspaceId || !resolvedAppId) {
    throw new Error("Sarvam API Key, Org ID, Workspace ID, and App ID are required.");
  }

  await assertVoiceQuotaAvailable({ organizationId });

  const { Lead, CallRecord, WhatsAppOptOut } = tenantModels;
  let lead = null;
  if (leadId) {
    lead = await Lead.findById(leadId).lean();
  } else if (customerPhone) {
    lead = await findLeadByPhone(Lead, customerPhone);
  }

  const targetPhone = normalizeSarvamPhone(customerPhone || lead?.phone || "");
  if (!targetPhone || targetPhone.replace(/\D/g, "").length < 10) {
    throw new Error("Please enter a valid customer phone number.");
  }

  // Enforce Do-Not-Call (DNC) opt-out before dialing
  if (lead?.doNotCall) {
    throw new Error("Customer has opted out of calls (Do Not Call).");
  }
  if (WhatsAppOptOut) {
    const intl = toInternationalPhone(targetPhone);
    const local = normalizePhoneDigits(targetPhone);
    const optedOut = await WhatsAppOptOut.findOne({
      phone: { $in: [targetPhone, intl, local, `+${intl}`].filter(Boolean) },
    }).lean();
    if (optedOut) {
      throw new Error("Customer has opted out of calls (Do Not Call).");
    }
  }

  const url = `${SARVAM_OUTBOUNDS_BASE}/v1/orgs/${encodeURIComponent(
    sarvam.orgId
  )}/workspaces/${encodeURIComponent(sarvam.workspaceId)}/outbounds`;

  const appConfig = {
    app_id: resolvedAppId,
    app_version: resolvedAppVersion,
  };
  if (resolvedConnectionId && resolvedAgentPhone) {
    const normalizedCaller = normalizeSarvamPhone(resolvedAgentPhone);
    appConfig.connection_config = {
      connection_id: resolvedConnectionId,
      agent_phone_number: normalizedCaller,
    };
  }

  const body = {
    app_config: appConfig,
    user_config: {
      user_phone_number: targetPhone,
    },
    webhook_config: webhookUrl
      ? {
          url: webhookUrl,
          metadata: {
            orgId: String(organizationId),
            leadId: lead?._id ? String(lead._id) : "",
            customerName: customerName || lead?.name || "",
            agentId: voiceAgent?._id ? String(voiceAgent._id) : "",
            agentName: voiceAgent?.name || "",
            campaignId: voiceCampaignId ? String(voiceCampaignId) : "",
            recipientId: recipientId ? String(recipientId) : "",
          },
        }
      : null,
  };

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "X-API-Key": String(sarvam.apiKey).trim(),
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });

  const rawText = await res.text().catch(() => "");
  let data = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { rawText };
  }

  if (!res.ok) {
    console.error("[SarvamOutbound] API error:", res.status, data);
    throw new Error(
      data?.message || data?.detail || data?.error || `Sarvam outbound API error (${res.status})`
    );
  }

  console.log("[SarvamOutbound] Queued:", {
    appId: resolvedAppId,
    appVersion: resolvedAppVersion,
    targetPhone,
    webhookUrl,
    response: data,
  });

  const attemptId = String(
    data?.attempt_id || data?.id || data?.call_id || `sarvam_${Date.now()}`
  ).trim();

  if (CallRecord) {
    await CallRecord.findOneAndUpdate(
      { callEventId: attemptId },
      {
        $setOnInsert: {
          callEventId: attemptId,
          providerCallId: attemptId,
          provider: "sarvam",
          virtualNumber: resolvedAgentPhone,
          organizationId,
          leadId: lead?._id || null,
          voiceAgentId: voiceAgent?._id || null,
          voiceAgentName: voiceAgent?.name || "Sarvam AI Agent",
          voiceCampaignId: voiceCampaignId || null,
          salespersonId: user?._id || user?.id || null,
          salespersonName: voiceAgent?.name || "Sarvam AI Agent",
          customerName: customerName || lead?.name || "",
          customerPhone: targetPhone,
          callType: "outgoing",
          callStatus: "not-connected",
          calledAt: new Date(),
          source: "SarvamVoiceAgent",
          metadata: {
            sarvamStatus: data?.status || "queued",
            sarvamOutboundResponse: data,
          },
        },
      },
      { upsert: true, returnDocument: "after" }
    );
  }

  await recordVoiceUsage({ organizationId, durationSeconds: 0, callsDelta: 1 }).catch(() => {});

  return {
    attemptId,
    raw: data,
  };
}

export async function handleSarvamWebhook(payload = {}) {
  const attemptId = String(
    payload?.attempt_id ||
      payload?.interaction_id ||
      payload?.call_id ||
      payload?.id ||
      ""
  ).trim();
  const meta = payload?.webhook_config?.metadata || payload?.metadata || {};
  let orgId = meta?.orgId || "";

  const { TelephonyConfig, Organization } = getMasterModels();
  let cfg = null;
  if (orgId) {
    cfg = await TelephonyConfig.findOne({ organizationId: orgId }).lean();
  } else if (payload?.app_id || payload?.app_config?.app_id) {
    const appId = String(payload?.app_id || payload?.app_config?.app_id).trim();
    cfg = await TelephonyConfig.findOne({ "sarvam.appId": appId }).lean();
    orgId = cfg?.organizationId ? String(cfg.organizationId) : "";
  }

  if (!orgId) {
    return { processed: false, reason: "Organization could not be resolved for Sarvam webhook." };
  }

  const org = await Organization.findById(orgId).lean();
  if (!org?.tenantDbName) {
    return { processed: false, reason: "Tenant database not found." };
  }

  const tenantModels = await getTenantModels(org.tenantDbName);
  const { CallRecord, Lead } = tenantModels;

  const callStatus = mapSarvamOutcome(payload?.outcome || payload?.status);
  const durationSeconds = Math.round(Number(payload?.duration_seconds || payload?.duration || 0) || 0);
  const transcriptText = formatSarvamTranscript(payload?.transcript);
  const variablesSummary = formatVariablesSummary(payload?.agent_variables || payload?.variables);

  const customerPhone =
    payload?.user_config?.user_phone_number ||
    payload?.user_phone_number ||
    payload?.customer_phone ||
    "";

  let lead = null;
  if (meta?.leadId) {
    lead = await Lead.findById(meta.leadId).lean().catch(() => null);
  } else if (customerPhone) {
    lead = await findLeadByPhone(Lead, customerPhone);
  }

  const updateSet = {
    provider: "sarvam",
    source: "SarvamVoiceAgent",
    callStatus,
    duration: durationSeconds,
    durationSeconds,
    talkDurationSeconds: durationSeconds,
    salespersonName: meta?.agentName || "Sarvam AI Agent",
  };
  if (meta?.agentId) updateSet.voiceAgentId = meta.agentId;
  if (meta?.agentName) updateSet.voiceAgentName = meta.agentName;
  if (meta?.campaignId) updateSet.voiceCampaignId = meta.campaignId;
  if (transcriptText) updateSet.notes = transcriptText;
  if (variablesSummary || transcriptText) {
    updateSet.aiSummary = variablesSummary || transcriptText.slice(0, 400);
    updateSet.aiAnalyzedAt = new Date();
  }
  if (payload?.recording_url) {
    updateSet.recordingUrl = String(payload.recording_url);
  } else if (payload?.interaction_id) {
    updateSet.recordingUrl = `sarvam://${String(payload.interaction_id).trim()}`;
  }
  if (lead?._id) updateSet.leadId = lead._id;
  if (meta?.customerName || lead?.name) updateSet.customerName = meta.customerName || lead.name;

  const postCall = payload?.post_call_analysis || payload?.analysis || null;
  if (postCall && typeof postCall === "object") {
    updateSet.aiAnalysis = {
      summary: postCall.call_summary || postCall.summary || variablesSummary || "",
      sentiment: postCall.sentiment || "",
      objections: Array.isArray(postCall.objections) ? postCall.objections : [],
      callIntent: postCall.call_intent || "",
      leadTemperature: postCall.lead_temperature || "",
      purchaseIntent: postCall.purchase_intent || "",
      demoRequested: Boolean(postCall.demo_requested),
      demoConfirmed: Boolean(postCall.demo_confirmed),
      demoDatetime: postCall.demo_datetime || "",
      callbackRequired: Boolean(postCall.callback_required),
      callbackDatetime: postCall.callback_datetime || "",
      whatsappConsent: postCall.whatsapp_consent ?? null,
      doNotCall: Boolean(postCall.do_not_call),
      humanAssistanceRequired: Boolean(postCall.human_assistance_required),
      callOutcome: postCall.call_outcome || "",
      nextAction: postCall.next_action || "",
      preferredLanguage: postCall.preferred_language || "en-IN",
      analyzedAt: new Date(),
    };
    if (updateSet.aiAnalysis.summary) {
      updateSet.aiSummary = updateSet.aiAnalysis.summary;
      updateSet.aiAnalyzedAt = new Date();
    }

    if (postCall.do_not_call && lead?._id) {
      await Lead.findByIdAndUpdate(lead._id, {
        $set: {
          doNotCall: true,
          doNotCallAt: new Date(),
          doNotCallReason: "Sarvam webhook post-call do_not_call=true",
          folder: "Not Interested",
        },
      });
    }
  }

  await recordVoiceUsage({ organizationId: orgId, durationSeconds, callsDelta: 0 }).catch(() => {});

  const { VoiceAgent, VoiceCampaign, VoiceCampaignRecipient } = tenantModels;
  if (meta?.agentId && VoiceAgent) {
    await VoiceAgent.findByIdAndUpdate(meta.agentId, {
      $inc: {
        "stats.totalCalls": 1,
        "stats.connectedCalls": callStatus === "connected" ? 1 : 0,
        "stats.totalDurationSeconds": durationSeconds,
        "stats.demosBooked": postCall?.demo_confirmed ? 1 : 0,
      },
    }).catch(() => {});
  }

  if (meta?.campaignId && VoiceCampaign && VoiceCampaignRecipient) {
    const recQuery = meta?.recipientId
      ? { _id: meta.recipientId }
      : attemptId
      ? { campaignId: meta.campaignId, callEventId: attemptId }
      : null;
    if (recQuery) {
      const rec = await VoiceCampaignRecipient.findOne(recQuery).lean();
      if (rec) {
        const campaign = await VoiceCampaign.findById(meta.campaignId).lean();
        const maxRetries = Number(campaign?.throttle?.maxRetries ?? 1);
        const cooldownMin = Number(campaign?.throttle?.retryCooldownMinutes ?? 120);
        const shouldRetry = callStatus === "missed" && rec.attemptCount <= maxRetries;

        await VoiceCampaignRecipient.findByIdAndUpdate(rec._id, {
          $set: {
            status: shouldRetry ? "queued" : "completed",
            callStatus,
            durationSeconds,
            outcome: postCall?.call_outcome || callStatus,
            nextRetryAt: shouldRetry ? new Date(Date.now() + cooldownMin * 60 * 1000) : null,
          },
        });

        await VoiceCampaign.findByIdAndUpdate(meta.campaignId, {
          $inc: {
            "metrics.calling": -1,
            ...(shouldRetry
              ? { "metrics.queued": 1 }
              : {
                  "metrics.completed": 1,
                  "metrics.connected": callStatus === "connected" ? 1 : 0,
                  "metrics.missed": callStatus === "missed" ? 1 : 0,
                  "metrics.demosBooked": postCall?.demo_confirmed ? 1 : 0,
                }),
          },
        }).catch(() => {});
      }
    }
  }

  if (attemptId && CallRecord) {
    await CallRecord.findOneAndUpdate(
      { callEventId: attemptId },
      {
        $set: updateSet,
        $setOnInsert: {
          callEventId: attemptId,
          providerCallId: attemptId,
          organizationId: orgId,
          customerPhone: customerPhone || "Unknown",
          callType: "outgoing",
          calledAt: new Date(),
        },
      },
      { upsert: true, returnDocument: "after" }
    );
  }

  return { processed: true, attemptId, callStatus };
}

export async function syncSarvamInteractions({
  organizationId,
  tenantModels,
  startDate = "",
  endDate = "",
}) {
  const { TelephonyConfig } = getMasterModels();
  const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
  const sarvam = cfg?.sarvam || {};

  if (!sarvam.apiKey || !sarvam.orgId || !sarvam.workspaceId || !sarvam.appId) {
    throw new Error("Sarvam API Key, Org ID, Workspace ID, and App ID are required.");
  }

  const end = endDate ? new Date(`${endDate}T23:59:59+05:30`) : new Date();
  const start = startDate
    ? new Date(`${startDate}T00:00:00+05:30`)
    : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const base = `${SARVAM_ANALYTICS_BASE}/v1/${encodeURIComponent(
    sarvam.orgId
  )}/${encodeURIComponent(sarvam.workspaceId)}/${encodeURIComponent(sarvam.appId)}`;

  const params = new URLSearchParams({
    start_datetime: start.toISOString(),
    end_datetime: end.toISOString(),
  });

  const res = await fetch(`${base}/interactions?${params.toString()}`, {
    method: "GET",
    headers: {
      "X-API-Key": String(sarvam.apiKey).trim(),
      Accept: "application/json",
    },
  });

  const rawText = await res.text().catch(() => "");
  let data = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { rawText };
  }

  if (!res.ok) {
    throw new Error(
      data?.message || data?.detail || data?.error || `Sarvam Analytics API error (${res.status})`
    );
  }

  const interactions = Array.isArray(data)
    ? data
    : Array.isArray(data?.interactions)
    ? data.interactions
    : Array.isArray(data?.items)
    ? data.items
    : Array.isArray(data?.data)
    ? data.data
    : [];

  console.log("[SarvamSync] Interactions response:", {
    appId: sarvam.appId,
    count: interactions.length,
    sampleKeys: interactions[0] ? Object.keys(interactions[0]) : [],
  });

  const { CallRecord } = tenantModels;
  let synced = 0;

  for (const item of interactions.slice(0, 50)) {
    const interactionId = String(item?.interaction_id || item?.id || "").trim();
    if (!interactionId || !CallRecord) continue;

    let transcriptText = formatSarvamTranscript(item?.transcript || item?.messages);
    if (!transcriptText) {
      try {
        const encodedId = interactionId.split("/").map(encodeURIComponent).join("/");
        const tRes = await fetch(`${base}/transcripts/${encodedId}`, {
          method: "GET",
          headers: {
            "X-API-Key": String(sarvam.apiKey).trim(),
            Accept: "application/json",
          },
        });
        if (tRes.ok) {
          const tData = await tRes.json().catch(() => ({}));
          const rawTurns = Array.isArray(tData)
            ? tData
            : tData?.messages ||
              tData?.transcript ||
              tData?.turns ||
              tData?.conversation ||
              tData?.data?.messages ||
              tData?.data?.transcript ||
              tData?.data;
          transcriptText = formatSarvamTranscript(rawTurns);
          if (!transcriptText) {
            console.log("[SarvamSync] Empty transcript payload:", {
              interactionId,
              keys: tData && typeof tData === "object" ? Object.keys(tData) : typeof tData,
            });
          }
        } else {
          console.warn("[SarvamSync] Transcript HTTP error:", interactionId, tRes.status);
        }
      } catch {
        // Ignore transcript fetch error for individual item
      }
    }

    const durationSeconds = Math.round(Number(item?.duration_in_seconds || item?.duration || 0) || 0);
    const variablesSummary = formatVariablesSummary(item?.agent_variables || item?.variables);
    const customerPhone = String(
      item?.user_contact ||
        item?.user_phone_number ||
        item?.user_contact_masked ||
        item?.user_identifier ||
        "Unknown"
    ).trim();
    const calledAtRaw = item?.start_datetime || item?.attempted_at || item?.created_at || item?.timestamp;
    const calledAt = calledAtRaw && !Number.isNaN(new Date(calledAtRaw).getTime())
      ? new Date(calledAtRaw)
      : new Date();

    const dirRaw = String(item?.channel_direction || item?.direction || item?.call_type || "").toLowerCase();
    const callType = dirRaw.includes("in") ? "incoming" : "outgoing";

    const rawAudioUrl = String(item?.audio_url || item?.recording_url || "").trim();
    const isDashboardUrl = /^https?:\/\/indus\.sarvam\.ai/i.test(rawAudioUrl);
    const resolvedRecordingUrl =
      rawAudioUrl && !isDashboardUrl
        ? rawAudioUrl.startsWith("/")
          ? `https://apps.sarvam.ai${rawAudioUrl}`
          : rawAudioUrl
        : `sarvam://${interactionId}`;

    const updateSet = {
      provider: "sarvam",
      source: "SarvamVoiceAgent",
      callStatus: durationSeconds > 0 ? "connected" : "missed",
      duration: durationSeconds,
      durationSeconds,
      talkDurationSeconds: durationSeconds,
      salespersonName: "Sarvam AI Agent",
      recordingUrl: resolvedRecordingUrl,
      calledAt,
      callType,
    };
    if (transcriptText) updateSet.notes = transcriptText;
    const statusNote = item?.failure_reason
      ? `Failure: ${item.failure_reason}`
      : item?.goal_overall_status
      ? `Goal: ${item.goal_overall_status}`
      : "";
    const syncedSummary =
      item?.summary ||
      item?.ai_summary ||
      variablesSummary ||
      (transcriptText ? transcriptText.slice(0, 400) : statusNote);
    if (syncedSummary) {
      updateSet.aiSummary = syncedSummary;
      updateSet.aiAnalyzedAt = new Date();
    }

    let existingRecord = await CallRecord.findOne({ callEventId: interactionId }).lean();
    if (!existingRecord && (item?.job_id || item?.attempt_id)) {
      const jobOrAttempt = String(item.job_id || item.attempt_id).trim();
      existingRecord = await CallRecord.findOne({
        $or: [{ callEventId: jobOrAttempt }, { providerCallId: jobOrAttempt }],
      }).lean();
    }
    if (!existingRecord && customerPhone && customerPhone !== "Unknown") {
      const last10 = normalizePhoneDigits(customerPhone).slice(-10);
      if (last10.length === 10) {
        const winStart = new Date(calledAt.getTime() - 10 * 60 * 1000);
        const winEnd = new Date(calledAt.getTime() + 10 * 60 * 1000);
        existingRecord = await CallRecord.findOne({
          provider: "sarvam",
          customerPhone: { $regex: `${last10}$` },
          calledAt: { $gte: winStart, $lte: winEnd },
        })
          .sort({ calledAt: -1 })
          .lean();
      }
    }

    if (existingRecord) {
      await CallRecord.findByIdAndUpdate(existingRecord._id, {
        $set: {
          ...updateSet,
          providerCallId: interactionId,
        },
      });
    } else {
      await CallRecord.findOneAndUpdate(
        { callEventId: interactionId },
        {
          $set: updateSet,
          $setOnInsert: {
            callEventId: interactionId,
            providerCallId: interactionId,
            organizationId,
            customerPhone,
            customerName: item?.user_identifier || "",
            callType,
            calledAt,
          },
        },
        { upsert: true, returnDocument: "after" }
      );
    }
    synced += 1;
  }

  return { fetched: interactions.length, synced };
}

function extractInteractionIdFromSarvamUrl(raw = "") {
  const s = String(raw || "").trim();
  if (!/^https?:\/\/indus\.sarvam\.ai/i.test(s)) return "";
  try {
    const parsed = new URL(s);
    return parsed.searchParams.get("interaction_id") || "";
  } catch {
    return "";
  }
}

export async function fetchSarvamRecording({ organizationId, interactionId }) {
  const { TelephonyConfig } = getMasterModels();
  const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
  const sarvam = cfg?.sarvam || {};

  if (!sarvam.apiKey || !sarvam.orgId || !sarvam.workspaceId || !sarvam.appId) {
    throw new Error("Sarvam API Key, Org ID, Workspace ID, and App ID are required.");
  }

  let cleanId = String(interactionId || "").replace(/^sarvam:\/\//, "").trim();
  if (!cleanId) {
    throw new Error("interactionId is required.");
  }

  // Never fetch the Cloudflare-protected indus.sarvam.ai dashboard URL from the backend;
  // extract interaction_id and use the official apps.sarvam.ai Analytics API endpoint.
  const extractedFromIndus = extractInteractionIdFromSarvamUrl(cleanId);
  if (extractedFromIndus) {
    cleanId = extractedFromIndus;
  }

  let isDirectUrl = /^https?:\/\//i.test(cleanId);

  // If caller passed a UUID attempt_id/job_id instead of "YYYYMMDD/id", resolve it via /interactions
  if (!isDirectUrl && !/^\d{8}\//.test(cleanId)) {
    try {
      const end = new Date();
      const start = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const listUrl = `${SARVAM_ANALYTICS_BASE}/v1/${encodeURIComponent(
        sarvam.orgId
      )}/${encodeURIComponent(sarvam.workspaceId)}/${encodeURIComponent(
        sarvam.appId
      )}/interactions?start_datetime=${encodeURIComponent(start.toISOString())}&end_datetime=${encodeURIComponent(end.toISOString())}`;

      const listRes = await fetch(listUrl, {
        method: "GET",
        headers: { "X-API-Key": String(sarvam.apiKey).trim(), Accept: "application/json" },
      });
      if (listRes.ok) {
        const listData = await listRes.json().catch(() => ({}));
        const items = Array.isArray(listData)
          ? listData
          : listData?.interactions || listData?.items || listData?.data || [];
        const match = items.find(
          (x) =>
            String(x?.job_id || "") === cleanId ||
            String(x?.attempt_id || "") === cleanId ||
            String(x?.interaction_id || "") === cleanId
        );
        if (match) {
          const resolvedAudio = String(match.audio_url || match.recording_url || "").trim();
          const isDashboardUrl = /^https?:\/\/indus\.sarvam\.ai/i.test(resolvedAudio);
          if (resolvedAudio && !isDashboardUrl) {
            cleanId = resolvedAudio.startsWith("/")
              ? `https://apps.sarvam.ai${resolvedAudio}`
              : resolvedAudio;
            isDirectUrl = /^https?:\/\//i.test(cleanId);
          } else if (match.interaction_id) {
            cleanId = String(match.interaction_id);
            isDirectUrl = false;
          }
        }
      }
    } catch {
      // Fall through to standard recording fetch
    }
  }

  const encodedCleanId = cleanId.split("/").map(encodeURIComponent).join("/");
  const url = isDirectUrl
    ? cleanId
    : `${SARVAM_ANALYTICS_BASE}/v1/${encodeURIComponent(
        sarvam.orgId
      )}/${encodeURIComponent(sarvam.workspaceId)}/${encodeURIComponent(
        sarvam.appId
      )}/recordings/${encodedCleanId}`;

  const needsApiKey = !isDirectUrl || /sarvam\.ai/i.test(url);
  const res = await fetch(url, {
    method: "GET",
    headers: needsApiKey ? { "X-API-Key": String(sarvam.apiKey).trim() } : {},
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    console.warn("[SarvamRecording] Fetch failed:", {
      url,
      status: res.status,
      body: errBody.slice(0, 300),
    });
    throw new Error(`Sarvam recording not available (${res.status})`);
  }

  const arrayBuffer = await res.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    contentType: res.headers.get("content-type") || "audio/wav",
  };
}

export async function fetchSarvamTranscript({ organizationId, tenantModels, interactionId, callRecordId = "" }) {
  const { TelephonyConfig } = getMasterModels();
  const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
  const sarvam = cfg?.sarvam || {};

  if (!sarvam.apiKey || !sarvam.orgId || !sarvam.workspaceId || !sarvam.appId) {
    throw new Error("Sarvam API Key, Org ID, Workspace ID, and App ID are required.");
  }

  let cleanId = String(interactionId || "").replace(/^sarvam:\/\//, "").trim();
  const extracted = extractInteractionIdFromSarvamUrl(cleanId);
  if (extracted) cleanId = extracted;

  if (!cleanId) {
    throw new Error("interactionId is required.");
  }

  const base = `${SARVAM_ANALYTICS_BASE}/v1/${encodeURIComponent(
    sarvam.orgId
  )}/${encodeURIComponent(sarvam.workspaceId)}/${encodeURIComponent(sarvam.appId)}`;

  let matchedItem = null;
  if (!/^\d{8}\//.test(cleanId)) {
    const end = new Date();
    const start = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const listUrl = `${base}/interactions?start_datetime=${encodeURIComponent(
      start.toISOString()
    )}&end_datetime=${encodeURIComponent(end.toISOString())}`;
    const listRes = await fetch(listUrl, {
      method: "GET",
      headers: { "X-API-Key": String(sarvam.apiKey).trim(), Accept: "application/json" },
    });
    if (listRes.ok) {
      const listData = await listRes.json().catch(() => ({}));
      const items = Array.isArray(listData)
        ? listData
        : listData?.interactions || listData?.items || listData?.data || [];
      matchedItem = items.find(
        (x) =>
          String(x?.job_id || "") === cleanId ||
          String(x?.attempt_id || "") === cleanId ||
          String(x?.interaction_id || "") === cleanId
      );
      if (matchedItem?.interaction_id) {
        cleanId = String(matchedItem.interaction_id);
      }
    }
  }

  const encodedId = cleanId.split("/").map(encodeURIComponent).join("/");
  const tRes = await fetch(`${base}/transcripts/${encodedId}`, {
    method: "GET",
    headers: { "X-API-Key": String(sarvam.apiKey).trim(), Accept: "application/json" },
  });

  if (!tRes.ok) {
    const errBody = await tRes.text().catch(() => "");
    console.warn("[SarvamTranscript] Fetch failed:", { cleanId, status: tRes.status, body: errBody.slice(0, 300) });
    throw new Error(`Sarvam transcript not available (${tRes.status})`);
  }

  const tData = await tRes.json().catch(() => ({}));
  const rawTurns = Array.isArray(tData)
    ? tData
    : tData?.messages ||
      tData?.transcript ||
      tData?.turns ||
      tData?.conversation ||
      tData?.data?.messages ||
      tData?.data?.transcript ||
      tData?.data;
  const transcript = formatSarvamTranscript(rawTurns);

  const variablesSummary = formatVariablesSummary(
    matchedItem?.agent_variables || matchedItem?.variables || tData?.agent_variables || tData?.variables
  );
  const aiSummary =
    tData?.summary ||
    tData?.ai_summary ||
    matchedItem?.summary ||
    variablesSummary ||
    (transcript ? transcript.slice(0, 400) : "");

  const { CallRecord } = tenantModels || {};
  if (CallRecord && callRecordId) {
    const upd = {
      recordingUrl: `sarvam://${cleanId}`,
      providerCallId: cleanId,
    };
    if (transcript) upd.notes = transcript;
    if (aiSummary) {
      upd.aiSummary = aiSummary;
      upd.aiAnalyzedAt = new Date();
    }
    await CallRecord.findByIdAndUpdate(callRecordId, { $set: upd }).catch(() => {});
  }

  return {
    interactionId: cleanId,
    transcript,
    aiSummary,
    recordingUrl: `sarvam://${cleanId}`,
  };
}

// --- Sarvam Knowledge Base (sarvam-kb) API ---
async function getSarvamKbCredentials(organizationId) {
  const { TelephonyConfig } = getMasterModels();
  const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
  const sarvam = cfg?.sarvam || {};
  if (!sarvam.apiKey || !sarvam.orgId || !sarvam.workspaceId) {
    throw new Error("Sarvam API Key, Org ID, and Workspace ID are required.");
  }
  return {
    apiKey: String(sarvam.apiKey).trim(),
    orgId: String(sarvam.orgId).trim(),
    workspaceId: String(sarvam.workspaceId).trim(),
  };
}

export async function listSarvamKnowledgeBases({ organizationId }) {
  const { apiKey, orgId, workspaceId } = await getSarvamKbCredentials(organizationId);
  const url = `${SARVAM_KB_BASE}/v1/orgs/${encodeURIComponent(
    orgId
  )}/workspaces/${encodeURIComponent(workspaceId)}/kb`;

  const res = await fetch(url, {
    method: "GET",
    headers: { "X-API-Key": apiKey, Accept: "application/json" },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      data?.message || data?.detail || data?.error || `Sarvam KB API error (${res.status})`
    );
  }

  return Array.isArray(data)
    ? data
    : data?.knowledge_bases || data?.kbs || data?.items || data?.data || [];
}

export async function createSarvamKnowledgeBase({ organizationId, kbName, description = "" }) {
  const name = String(kbName || "").trim();
  if (!name) throw new Error("Knowledge base name is required.");

  const { apiKey, orgId, workspaceId } = await getSarvamKbCredentials(organizationId);
  const url = `${SARVAM_KB_BASE}/v1/orgs/${encodeURIComponent(
    orgId
  )}/workspaces/${encodeURIComponent(workspaceId)}/kb`;

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "X-API-Key": apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      kb_name: name,
      description: String(description || "SalesBuster CRM product knowledge base").trim(),
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      data?.message || data?.detail || data?.error || `Sarvam KB create error (${res.status})`
    );
  }
  return data;
}

export async function uploadSarvamKnowledgeBaseFile({
  organizationId,
  kbId,
  filename = "salesbuster_kb_2026-12-16.md",
  content = "",
}) {
  const cleanKbId = String(kbId || "").trim();
  if (!cleanKbId) throw new Error("kbId is required.");
  if (!String(content || "").trim()) throw new Error("Knowledge base content is empty.");

  const { apiKey, orgId, workspaceId } = await getSarvamKbCredentials(organizationId);
  const url = `${SARVAM_KB_BASE}/v1/orgs/${encodeURIComponent(
    orgId
  )}/workspaces/${encodeURIComponent(workspaceId)}/kb/${encodeURIComponent(cleanKbId)}/files`;

  const form = new FormData();
  const blob = new Blob([String(content)], { type: "text/markdown" });
  form.append("file", blob, filename);

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "X-API-Key": apiKey,
      Accept: "application/json",
    },
    body: form,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      data?.message || data?.detail || data?.error || `Sarvam KB upload error (${res.status})`
    );
  }
  return data;
}
