import { getMasterModels, getTenantModels } from "../tenantManager.js";
import { toInternationalPhone, normalizePhoneDigits } from "../../utils/phoneUtils.js";
import { triggerSarvamOutboundCall } from "./sarvamVoiceAgentService.js";

function createHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function isWithinCallingWindowIST(
  windowStart = "09:00",
  windowEnd = "20:00",
  now = new Date()
) {
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const hhmm = ist.toISOString().slice(11, 16); // HH:MM in IST
  return hhmm >= windowStart && hhmm <= windowEnd;
}

export async function createVoiceCampaign(tenantModels, organizationId, userId, payload = {}) {
  const { VoiceAgent, VoiceCampaign, VoiceCampaignRecipient, Lead, WhatsAppOptOut } = tenantModels;
  const name = String(payload.name || "").trim();
  if (!name) throw createHttpError("Campaign name is required.", 400);

  const agentId = payload.agentId;
  if (!agentId) throw createHttpError("Please select a Voice Agent for this campaign.", 400);
  const agent = await VoiceAgent.findById(agentId).lean();
  if (!agent) throw createHttpError("Selected Voice Agent not found.", 404);

  const criteria = payload.audienceCriteria || {};
  const leadQuery = {};
  if (Array.isArray(criteria.manualLeadIds) && criteria.manualLeadIds.length > 0) {
    leadQuery._id = { $in: criteria.manualLeadIds };
  } else {
    if (Array.isArray(criteria.folders) && criteria.folders.length > 0) {
      leadQuery.folder = { $in: criteria.folders };
    }
    if (Array.isArray(criteria.sources) && criteria.sources.length > 0) {
      leadQuery.source = { $in: criteria.sources };
    }
    if (Array.isArray(criteria.services) && criteria.services.length > 0) {
      leadQuery.service = { $in: criteria.services };
    }
    if (Array.isArray(criteria.tags) && criteria.tags.length > 0) {
      leadQuery.tags = { $in: criteria.tags };
    }
  }

  const leads = await Lead.find({ ...leadQuery, phone: { $exists: true, $ne: "" } }).lean();
  if (leads.length === 0) {
    throw createHttpError("No leads with valid phone numbers matched the selected audience.", 400);
  }

  const optOutSet = new Set();
  if (WhatsAppOptOut) {
    const optOuts = await WhatsAppOptOut.find({}).select("phone").lean();
    for (const o of optOuts) {
      if (o.phone) {
        optOutSet.add(o.phone);
        optOutSet.add(toInternationalPhone(o.phone));
        optOutSet.add(normalizePhoneDigits(o.phone));
      }
    }
  }

  const schedule = payload.schedule || {};
  const initialStatus = schedule.startAt ? "scheduled" : payload.startImmediately ? "running" : "draft";

  const campaign = await VoiceCampaign.create({
    organizationId,
    name,
    agentId: agent._id,
    agentName: agent.name,
    status: initialStatus,
    audienceCriteria: {
      folders: criteria.folders || [],
      sources: criteria.sources || [],
      services: criteria.services || [],
      tags: criteria.tags || [],
      manualLeadIds: criteria.manualLeadIds || [],
      excludeDnc: criteria.excludeDnc !== false,
    },
    schedule: {
      startAt: schedule.startAt ? new Date(schedule.startAt) : null,
      callingWindowStart: schedule.callingWindowStart || "09:00",
      callingWindowEnd: schedule.callingWindowEnd || "20:00",
      timezone: "Asia/Kolkata",
    },
    throttle: {
      maxConcurrent: Number(payload.throttle?.maxConcurrent) || 2,
      delayMs: Number(payload.throttle?.delayMs) || 3000,
      maxRetries: payload.throttle?.maxRetries !== undefined ? Number(payload.throttle.maxRetries) : 1,
      retryCooldownMinutes: Number(payload.throttle?.retryCooldownMinutes) || 120,
    },
    createdBy: userId || null,
    startedAt: initialStatus === "running" ? new Date() : null,
  });

  const seenPhones = new Set();
  const recipientDocs = [];
  let queued = 0;
  let skippedDnc = 0;

  for (const lead of leads) {
    const rawPhone = String(lead.phone || "").trim();
    const norm = lead.phoneNormalized || toInternationalPhone(rawPhone);
    if (!norm || seenPhones.has(norm)) continue;
    seenPhones.add(norm);

    const local = normalizePhoneDigits(rawPhone);
    const isDnc =
      Boolean(lead.doNotCall) ||
      optOutSet.has(rawPhone) ||
      optOutSet.has(norm) ||
      optOutSet.has(local);

    if (isDnc) {
      skippedDnc++;
      recipientDocs.push({
        campaignId: campaign._id,
        leadId: lead._id,
        phone: rawPhone,
        phoneNormalized: norm,
        name: lead.name || "",
        status: "skipped_dnc",
        error: "Lead opted out (Do Not Call)",
      });
    } else {
      queued++;
      recipientDocs.push({
        campaignId: campaign._id,
        leadId: lead._id,
        phone: rawPhone,
        phoneNormalized: norm,
        name: lead.name || "",
        status: "queued",
      });
    }
  }

  if (recipientDocs.length > 0) {
    await VoiceCampaignRecipient.insertMany(recipientDocs);
  }

  const updatedCampaign = await VoiceCampaign.findByIdAndUpdate(
    campaign._id,
    {
      $set: {
        "metrics.total": recipientDocs.length,
        "metrics.queued": queued,
        "metrics.skippedDnc": skippedDnc,
      },
    },
    { returnDocument: "after" }
  ).lean();

  return updatedCampaign;
}

export async function listVoiceCampaigns(tenantModels) {
  const { VoiceCampaign } = tenantModels;
  return VoiceCampaign.find({}).sort({ createdAt: -1 }).lean();
}

export async function getVoiceCampaignDetails(tenantModels, campaignId) {
  const { VoiceCampaign, VoiceCampaignRecipient } = tenantModels;
  const campaign = await VoiceCampaign.findById(campaignId).lean();
  if (!campaign) throw createHttpError("Voice campaign not found.", 404);
  const recipients = await VoiceCampaignRecipient.find({ campaignId })
    .sort({ updatedAt: -1 })
    .limit(200)
    .lean();
  return { campaign, recipients };
}

export async function updateVoiceCampaignStatus(tenantModels, campaignId, nextStatus) {
  const { VoiceCampaign } = tenantModels;
  const update = { status: nextStatus };
  if (nextStatus === "running") update.startedAt = new Date();
  if (["completed", "cancelled"].includes(nextStatus)) update.completedAt = new Date();

  const updated = await VoiceCampaign.findByIdAndUpdate(
    campaignId,
    { $set: update },
    { returnDocument: "after" }
  ).lean();
  if (!updated) throw createHttpError("Voice campaign not found.", 404);
  return updated;
}

export async function processVoiceCampaignTick({
  tenantModels,
  organizationId,
  webhookUrl = "",
  now = new Date(),
  dialFn = triggerSarvamOutboundCall,
} = {}) {
  const { VoiceCampaign, VoiceCampaignRecipient, VoiceAgent } = tenantModels;
  if (!VoiceCampaign || !VoiceCampaignRecipient || !VoiceAgent) return { processed: 0 };

  // Promote due scheduled campaigns
  await VoiceCampaign.updateMany(
    { status: "scheduled", "schedule.startAt": { $lte: now } },
    { $set: { status: "running", startedAt: now } }
  );

  const runningCampaigns = await VoiceCampaign.find({ status: "running" }).lean();
  let totalDialed = 0;

  for (const campaign of runningCampaigns) {
    const winStart = campaign.schedule?.callingWindowStart || "09:00";
    const winEnd = campaign.schedule?.callingWindowEnd || "20:00";
    if (!isWithinCallingWindowIST(winStart, winEnd, now)) {
      continue;
    }

    const agent = await VoiceAgent.findById(campaign.agentId).lean();
    if (!agent || agent.status !== "active") {
      continue;
    }

    const activeCalls = await VoiceCampaignRecipient.countDocuments({
      campaignId: campaign._id,
      status: "calling",
    });
    const maxConcurrent = Number(campaign.throttle?.maxConcurrent) || 2;
    const slots = Math.max(0, maxConcurrent - activeCalls);

    if (slots === 0) continue;

    const dueRecipients = await VoiceCampaignRecipient.find({
      campaignId: campaign._id,
      status: "queued",
      $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
    })
      .limit(slots)
      .lean();

    if (dueRecipients.length === 0 && activeCalls === 0) {
      await VoiceCampaign.findByIdAndUpdate(campaign._id, {
        $set: { status: "completed", completedAt: now },
      });
      continue;
    }

    for (const rec of dueRecipients) {
      try {
        const result = await dialFn({
          organizationId,
          tenantModels,
          user: { _id: campaign.createdBy },
          leadId: rec.leadId,
          customerPhone: rec.phone,
          customerName: rec.name,
          webhookUrl,
          voiceAgent: agent,
          voiceCampaignId: campaign._id,
          recipientId: rec._id,
        });

        await VoiceCampaignRecipient.findByIdAndUpdate(rec._id, {
          $set: {
            status: "calling",
            lastAttemptAt: now,
            callEventId: result?.attemptId || "",
          },
          $inc: { attemptCount: 1 },
        });

        await VoiceCampaign.findByIdAndUpdate(campaign._id, {
          $inc: { "metrics.queued": -1, "metrics.calling": 1 },
        });

        totalDialed++;
      } catch (err) {
        const isQuota = err?.code === "VOICE_QUOTA_EXCEEDED" || err?.statusCode === 429;
        const isDnc = /opted out|do not call/i.test(err?.message || "");

        if (isQuota) {
          await VoiceCampaign.findByIdAndUpdate(campaign._id, {
            $set: { status: "paused" },
          });
          break;
        }

        await VoiceCampaignRecipient.findByIdAndUpdate(rec._id, {
          $set: {
            status: isDnc ? "skipped_dnc" : "failed",
            lastAttemptAt: now,
            error: err?.message || "Failed to dial",
          },
          $inc: { attemptCount: 1 },
        });

        await VoiceCampaign.findByIdAndUpdate(campaign._id, {
          $inc: {
            "metrics.queued": -1,
            ...(isDnc ? { "metrics.skippedDnc": 1 } : { "metrics.failed": 1 }),
          },
        });
      }
    }
  }

  return { processed: totalDialed };
}

let voiceCampaignTimer = null;

export function startVoiceCampaignScheduler() {
  if (voiceCampaignTimer) return;
  const intervalMs = 30000;
  const baseWebhookUrl = (
    process.env.WEBHOOK_BASE_URL ||
    process.env.API_BASE_URL ||
    process.env.BACKEND_URL ||
    ""
  ).replace(/\/$/, "");
  const webhookUrl = baseWebhookUrl
    ? `${baseWebhookUrl}/api/telephony/webhooks/sarvam/status`
    : "";

  voiceCampaignTimer = setInterval(async () => {
    try {
      const { TelephonyConfig, Organization } = getMasterModels();
      const enabledConfigs = await TelephonyConfig.find({ "sarvam.enabled": true })
        .select("organizationId")
        .lean();

      for (const cfg of enabledConfigs) {
        const org = await Organization.findById(cfg.organizationId).lean();
        if (!org?.tenantDbName) continue;
        const tenantModels = await getTenantModels(org.tenantDbName);
        await processVoiceCampaignTick({
          tenantModels,
          organizationId: org._id,
          webhookUrl,
        });
      }
    } catch (err) {
      console.error("[VoiceCampaignWorker] Tick error:", err.message);
    }
  }, intervalMs);
}

export function stopVoiceCampaignScheduler() {
  if (voiceCampaignTimer) {
    clearInterval(voiceCampaignTimer);
    voiceCampaignTimer = null;
  }
}
