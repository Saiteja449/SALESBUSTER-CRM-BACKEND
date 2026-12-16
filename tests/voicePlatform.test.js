import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { toInternationalPhone } from "../utils/phoneUtils.js";
import {
  createVoiceAgent,
  connectAgentToNumber,
  listVoiceAgents,
} from "../services/telephony/voiceAgentManagementService.js";
import {
  createVoiceCampaign,
  isWithinCallingWindowIST,
  processVoiceCampaignTick,
} from "../services/telephony/voiceCampaignWorker.js";
import {
  assertVoiceQuotaAvailable,
  getVoiceAgentsAnalytics,
  getVoiceUsageSummary,
  recordVoiceUsage,
} from "../services/telephony/voiceAnalyticsService.js";

function wrap(val) {
  return {
    lean: async () => val,
    select: () => ({ lean: async () => val }),
    sort: () => ({
      lean: async () => val,
      limit: () => ({ lean: async () => val }),
    }),
    limit: () => ({ lean: async () => val }),
  };
}

function createMocks() {
  const agents = [];
  const campaigns = [];
  const recipients = [];
  const leads = [];
  const optOuts = [];
  const callRecords = [];
  const providerUsages = [];
  const telephonyConfigs = [];

  const VoiceAgent = {
    countDocuments: async () => agents.length,
    find: () => wrap([...agents]),
    findById: (id) => wrap(agents.find((a) => String(a._id) === String(id)) || null),
    findOne: (q) => {
      const found =
        agents.find((a) => {
          if (q._id?.$ne && String(a._id) === String(q._id.$ne)) return false;
          if (q.agentPhoneNormalized && a.agentPhoneNormalized !== q.agentPhoneNormalized) return false;
          if (q.status && a.status !== q.status) return false;
          if (q.direction?.$in && !q.direction.$in.includes(a.direction)) return false;
          return true;
        }) || null;
      return wrap(found);
    },
    create: async (doc) => {
      const created = {
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        agentPhoneNormalized: doc.agentPhoneNumber ? toInternationalPhone(doc.agentPhoneNumber) : "",
      };
      agents.push(created);
      return created;
    },
    updateMany: async (q, upd) => {
      for (let i = 0; i < agents.length; i++) {
        if (q._id?.$ne && String(agents[i]._id) === String(q._id.$ne)) continue;
        agents[i] = { ...agents[i], ...(upd.$set || {}) };
      }
    },
    findByIdAndUpdate: (id, upd) => {
      const idx = agents.findIndex((a) => String(a._id) === String(id));
      if (idx === -1) return wrap(null);
      agents[idx] = { ...agents[idx], ...(upd.$set || {}) };
      return wrap(agents[idx]);
    },
  };

  const VoiceCampaign = {
    find: (q = {}) => wrap(campaigns.filter((c) => !q.status || c.status === q.status)),
    findById: (id) => wrap(campaigns.find((c) => String(c._id) === String(id)) || null),
    create: async (doc) => {
      const created = { _id: new mongoose.Types.ObjectId(), ...doc, metrics: { total: 0, queued: 0, calling: 0, completed: 0, connected: 0, missed: 0, failed: 0, skippedDnc: 0, demosBooked: 0 } };
      campaigns.push(created);
      return created;
    },
    updateMany: async () => {},
    findByIdAndUpdate: (id, upd) => {
      const idx = campaigns.findIndex((c) => String(c._id) === String(id));
      if (idx === -1) return wrap(null);
      const next = { ...campaigns[idx], ...(upd.$set || {}) };
      if (upd.$set) {
        for (const [k, v] of Object.entries(upd.$set)) {
          if (k.startsWith("metrics.")) {
            next.metrics = { ...next.metrics, [k.slice(8)]: v };
          }
        }
      }
      if (upd.$inc) {
        next.metrics = { ...next.metrics };
        for (const [k, v] of Object.entries(upd.$inc)) {
          if (k.startsWith("metrics.")) {
            const key = k.slice(8);
            next.metrics[key] = (next.metrics[key] || 0) + v;
          }
        }
      }
      campaigns[idx] = next;
      return wrap(next);
    },
  };

  const VoiceCampaignRecipient = {
    insertMany: async (docs) => {
      for (const d of docs) recipients.push({ _id: new mongoose.Types.ObjectId(), attemptCount: 0, ...d });
    },
    countDocuments: async (q) =>
      recipients.filter((r) => String(r.campaignId) === String(q.campaignId) && r.status === q.status).length,
    find: (q) =>
      wrap(
        recipients.filter(
          (r) => String(r.campaignId) === String(q.campaignId) && r.status === q.status
        )
      ),
    findByIdAndUpdate: async (id, upd) => {
      const idx = recipients.findIndex((r) => String(r._id) === String(id));
      if (idx >= 0) {
        recipients[idx] = {
          ...recipients[idx],
          ...(upd.$set || {}),
          attemptCount: (recipients[idx].attemptCount || 0) + (upd.$inc?.attemptCount || 0),
        };
      }
    },
  };

  const Lead = {
    find: () => wrap([...leads]),
  };
  const WhatsAppOptOut = {
    find: () => wrap([...optOuts]),
  };
  const CallRecord = {
    find: () => wrap([...callRecords]),
  };

  const ProviderUsage = {
    find: (q) =>
      wrap(
        providerUsages.filter(
          (u) =>
            String(u.organizationId) === String(q.organizationId) &&
            u.provider === q.provider
        )
      ),
    findOneAndUpdate: (q, upd) => {
      let idx = providerUsages.findIndex(
        (u) =>
          String(u.organizationId) === String(q.organizationId) &&
          u.provider === q.provider &&
          u.date === q.date
      );
      if (idx === -1) {
        providerUsages.push({
          organizationId: q.organizationId,
          provider: q.provider,
          date: q.date,
          requests: upd.$inc?.requests || 0,
          creditsUsed: upd.$inc?.creditsUsed || 0,
        });
        idx = providerUsages.length - 1;
      } else {
        providerUsages[idx].requests += upd.$inc?.requests || 0;
        providerUsages[idx].creditsUsed += upd.$inc?.creditsUsed || 0;
      }
      return wrap(providerUsages[idx]);
    },
  };

  const TelephonyConfig = {
    findOne: (q) => wrap(telephonyConfigs.find((t) => String(t.organizationId) === String(q.organizationId)) || null),
    updateOne: async () => {},
  };

  return {
    tenantModels: { VoiceAgent, VoiceCampaign, VoiceCampaignRecipient, Lead, WhatsAppOptOut, CallRecord },
    masterModels: { ProviderUsage, TelephonyConfig },
    stores: { agents, campaigns, recipients, leads, callRecords, providerUsages, telephonyConfigs },
  };
}

const ORG_ID = new mongoose.Types.ObjectId();

test("createVoiceAgent & connectAgentToNumber prevent inbound number collisions", async () => {
  const { tenantModels, masterModels } = createMocks();

  const a1 = await createVoiceAgent(tenantModels, ORG_ID, {
    name: "Ananya Sales",
    sarvamAppId: "app-1",
  });
  const a2 = await createVoiceAgent(tenantModels, ORG_ID, {
    name: "Ananya Support",
    sarvamAppId: "app-2",
  });

  const connected = await connectAgentToNumber(
    tenantModels,
    ORG_ID,
    a1._id,
    { agentPhoneNumber: "+918064271740", connectionId: "conn-1" },
    masterModels
  );
  assert.equal(connected.agentPhoneNormalized, "918064271740");

  await assert.rejects(
    () =>
      connectAgentToNumber(
        tenantModels,
        ORG_ID,
        a2._id,
        { agentPhoneNumber: "+91 8064271740", connectionId: "conn-1" },
        masterModels
      ),
    (err) => err.statusCode === 409
  );

  const list = await listVoiceAgents(tenantModels);
  assert.equal(list.length, 2);
});

test("createVoiceCampaign excludes DNC leads and processVoiceCampaignTick dials within IST window", async () => {
  const { tenantModels, stores } = createMocks();
  const agent = await createVoiceAgent(tenantModels, ORG_ID, {
    name: "Outbound Agent",
    agentPhoneNumber: "+918064271740",
  });

  stores.leads.push(
    { _id: new mongoose.Types.ObjectId(), name: "Lead One", phone: "9876543210", doNotCall: false },
    { _id: new mongoose.Types.ObjectId(), name: "Lead DNC", phone: "9876543211", doNotCall: true }
  );

  const campaign = await createVoiceCampaign(tenantModels, ORG_ID, null, {
    name: "Dec Outbound",
    agentId: agent._id,
    startImmediately: true,
  });

  assert.equal(campaign.metrics.total, 2);
  assert.equal(campaign.metrics.queued, 1);
  assert.equal(campaign.metrics.skippedDnc, 1);

  // 06:00 UTC = 11:30 IST (inside 09:00-20:00 IST)
  const istNoon = new Date("2026-12-16T06:00:00Z");
  assert.equal(isWithinCallingWindowIST("09:00", "20:00", istNoon), true);

  // 18:00 UTC = 23:30 IST (outside 09:00-20:00 IST)
  const istNight = new Date("2026-12-16T18:00:00Z");
  assert.equal(isWithinCallingWindowIST("09:00", "20:00", istNight), false);

  const dialed = [];
  const tickRes = await processVoiceCampaignTick({
    tenantModels,
    organizationId: ORG_ID,
    now: istNoon,
    dialFn: async (args) => {
      dialed.push(args.customerPhone);
      return { attemptId: "att_1" };
    },
  });

  assert.equal(tickRes.processed, 1);
  assert.deepEqual(dialed, ["9876543210"]);
});

test("Usage metering enforces monthly minute cap and computes analytics", async () => {
  const { tenantModels, masterModels, stores } = createMocks();
  stores.telephonyConfigs.push({
    organizationId: ORG_ID,
    sarvam: { monthlyMinuteLimit: 10 },
  });

  await recordVoiceUsage({
    organizationId: ORG_ID,
    durationSeconds: 600, // 10 minutes
    callsDelta: 5,
    ProviderUsageModel: masterModels.ProviderUsage,
  });

  await assert.rejects(
    () =>
      assertVoiceQuotaAvailable({
        organizationId: ORG_ID,
        ProviderUsageModel: masterModels.ProviderUsage,
        TelephonyConfigModel: masterModels.TelephonyConfig,
      }),
    (err) => err.code === "VOICE_QUOTA_EXCEEDED" && err.statusCode === 429
  );

  const agentId = new mongoose.Types.ObjectId();
  stores.callRecords.push(
    {
      provider: "sarvam",
      voiceAgentId: agentId,
      voiceAgentName: "Ananya",
      callStatus: "connected",
      duration: 120,
      aiAnalysis: { sentiment: "positive", leadTemperature: "hot", demoConfirmed: true, objections: ["Pricing"] },
    },
    {
      provider: "sarvam",
      voiceAgentId: agentId,
      voiceAgentName: "Ananya",
      callStatus: "missed",
      duration: 0,
      aiAnalysis: { sentiment: "neutral", leadTemperature: "warm", demoConfirmed: false, objections: [] },
    }
  );

  const analytics = await getVoiceAgentsAnalytics({ tenantModels });
  assert.equal(analytics.overview.totalCalls, 2);
  assert.equal(analytics.overview.connectionRate, 50);
  assert.equal(analytics.overview.demosBooked, 1);
  assert.equal(analytics.topObjections[0].label, "Pricing");

  const usage = await getVoiceUsageSummary({
    organizationId: ORG_ID,
    tenantModels,
    ProviderUsageModel: masterModels.ProviderUsage,
    TelephonyConfigModel: masterModels.TelephonyConfig,
  });
  assert.equal(usage.monthly.minutesUsed, 10);
  assert.equal(usage.monthly.quotaExceeded, true);
});
