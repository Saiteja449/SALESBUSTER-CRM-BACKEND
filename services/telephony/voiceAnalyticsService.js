import { getMasterModels } from "../tenantManager.js";

const SARVAM_USAGE_PROVIDER = "sarvam_voice";
const DEFAULT_MONTHLY_MINUTE_LIMIT = 1000;

function getMonthPrefixIST(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 7); // YYYY-MM
}

function getTodayIST(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10); // YYYY-MM-DD
}

export async function getCurrentMonthVoiceUsage({
  organizationId,
  ProviderUsageModel = null,
  TelephonyConfigModel = null,
} = {}) {
  const master = !ProviderUsageModel || !TelephonyConfigModel ? getMasterModels() : {};
  const ProviderUsage = ProviderUsageModel || master.ProviderUsage;
  const TelephonyConfig = TelephonyConfigModel || master.TelephonyConfig;

  const monthPrefix = getMonthPrefixIST();
  let minutesUsed = 0;
  let callsPlaced = 0;

  if (ProviderUsage && organizationId) {
    const rows = await ProviderUsage.find({
      organizationId,
      provider: SARVAM_USAGE_PROVIDER,
      date: { $regex: `^${monthPrefix}` },
    }).lean();

    for (const r of rows) {
      minutesUsed += Number(r.creditsUsed || 0);
      callsPlaced += Number(r.requests || 0);
    }
  }

  let monthlyMinuteLimit = DEFAULT_MONTHLY_MINUTE_LIMIT;
  if (TelephonyConfig && organizationId) {
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    if (cfg?.sarvam?.monthlyMinuteLimit !== undefined) {
      monthlyMinuteLimit = Number(cfg.sarvam.monthlyMinuteLimit);
    }
  }

  const hasCap = monthlyMinuteLimit > 0;
  const remainingMinutes = hasCap ? Math.max(0, monthlyMinuteLimit - minutesUsed) : null;
  const quotaExceeded = hasCap && minutesUsed >= monthlyMinuteLimit;

  return {
    month: monthPrefix,
    minutesUsed,
    callsPlaced,
    monthlyMinuteLimit,
    remainingMinutes,
    quotaExceeded,
  };
}

export async function assertVoiceQuotaAvailable(opts = {}) {
  const usage = await getCurrentMonthVoiceUsage(opts);
  if (usage.quotaExceeded) {
    const err = new Error(
      `Monthly AI Voice Agent minute cap reached (${usage.minutesUsed}/${usage.monthlyMinuteLimit} mins). Upgrade or increase limit to continue.`
    );
    err.statusCode = 429;
    err.code = "VOICE_QUOTA_EXCEEDED";
    throw err;
  }
  return usage;
}

export async function recordVoiceUsage({
  organizationId,
  durationSeconds = 0,
  callsDelta = 1,
  ProviderUsageModel = null,
} = {}) {
  if (!organizationId) return null;
  const ProviderUsage = ProviderUsageModel || getMasterModels().ProviderUsage;
  if (!ProviderUsage) return null;

  const today = getTodayIST();
  const minutes = durationSeconds > 0 ? Math.ceil(Number(durationSeconds) / 60) : 0;

  return ProviderUsage.findOneAndUpdate(
    { organizationId, provider: SARVAM_USAGE_PROVIDER, date: today },
    {
      $inc: {
        requests: Number(callsDelta) || 0,
        creditsUsed: minutes,
      },
    },
    { upsert: true, returnDocument: "after" }
  ).lean();
}

export async function getVoiceAgentsAnalytics({
  tenantModels,
  startDate = "",
  endDate = "",
  agentId = "",
} = {}) {
  const { CallRecord, VoiceAgent } = tenantModels;
  const query = {
    $or: [{ provider: "sarvam" }, { source: "SarvamVoiceAgent" }],
  };

  if (agentId) {
    query.voiceAgentId = agentId;
  }
  if (startDate || endDate) {
    query.calledAt = {};
    if (startDate) query.calledAt.$gte = new Date(startDate);
    if (endDate) query.calledAt.$lte = new Date(`${endDate}T23:59:59.999Z`);
  }

  const [calls, agents] = await Promise.all([
    CallRecord.find(query).lean(),
    VoiceAgent ? VoiceAgent.find({}).lean() : Promise.resolve([]),
  ]);

  const agentMap = new Map(agents.map((a) => [String(a._id), a]));
  const perAgent = new Map();

  const sentimentCounts = { positive: 0, neutral: 0, negative: 0 };
  const temperatureCounts = { hot: 0, warm: 0, cold: 0, not_interested: 0 };
  const objectionCounts = new Map();

  let totalCalls = 0;
  let connectedCalls = 0;
  let missedCalls = 0;
  let totalDurationSeconds = 0;
  let demosBooked = 0;
  let callbacksRequired = 0;

  for (const c of calls) {
    totalCalls++;
    const isConnected = c.callStatus === "connected";
    if (isConnected) connectedCalls++;
    else if (c.callStatus === "missed") missedCalls++;

    const dur = Number(c.duration || c.talkDurationSeconds || c.durationSeconds || 0);
    totalDurationSeconds += dur;

    const ai = c.aiAnalysis || {};
    if (ai.demoConfirmed) demosBooked++;
    if (ai.callbackRequired) callbacksRequired++;

    const sent = String(ai.sentiment || "").toLowerCase();
    if (sent in sentimentCounts) sentimentCounts[sent]++;

    const temp = String(ai.leadTemperature || "").toLowerCase();
    if (temp in temperatureCounts) temperatureCounts[temp]++;

    if (Array.isArray(ai.objections)) {
      for (const obj of ai.objections) {
        const key = String(obj || "").trim();
        if (key) objectionCounts.set(key, (objectionCounts.get(key) || 0) + 1);
      }
    }

    const aKey = c.voiceAgentId ? String(c.voiceAgentId) : c.voiceAgentName || c.salespersonName || "default";
    if (!perAgent.has(aKey)) {
      const meta = agentMap.get(aKey);
      perAgent.set(aKey, {
        agentId: c.voiceAgentId ? String(c.voiceAgentId) : null,
        agentName: meta?.name || c.voiceAgentName || c.salespersonName || "Sarvam AI Agent",
        persona: meta?.persona || "Ananya",
        agentPhoneNumber: meta?.agentPhoneNumber || c.virtualNumber || "",
        totalCalls: 0,
        connectedCalls: 0,
        missedCalls: 0,
        totalDurationSeconds: 0,
        demosBooked: 0,
        callbacksRequired: 0,
      });
    }
    const row = perAgent.get(aKey);
    row.totalCalls++;
    if (isConnected) row.connectedCalls++;
    else if (c.callStatus === "missed") row.missedCalls++;
    row.totalDurationSeconds += dur;
    if (ai.demoConfirmed) row.demosBooked++;
    if (ai.callbackRequired) row.callbacksRequired++;
  }

  const agentBreakdown = Array.from(perAgent.values()).map((r) => ({
    ...r,
    connectionRate: r.totalCalls ? Math.round((r.connectedCalls / r.totalCalls) * 100) : 0,
    avgDurationSeconds: r.connectedCalls ? Math.round(r.totalDurationSeconds / r.connectedCalls) : 0,
  }));

  const topObjections = Array.from(objectionCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([label, count]) => ({ label, count }));

  return {
    overview: {
      totalCalls,
      connectedCalls,
      missedCalls,
      connectionRate: totalCalls ? Math.round((connectedCalls / totalCalls) * 100) : 0,
      totalMinutes: Math.ceil(totalDurationSeconds / 60),
      avgDurationSeconds: connectedCalls ? Math.round(totalDurationSeconds / connectedCalls) : 0,
      demosBooked,
      callbacksRequired,
    },
    sentimentCounts,
    temperatureCounts,
    topObjections,
    agents: agentBreakdown,
  };
}

export async function getVoiceUsageSummary({
  organizationId,
  tenantModels,
  days = 30,
  ProviderUsageModel = null,
  TelephonyConfigModel = null,
} = {}) {
  const master = !ProviderUsageModel || !TelephonyConfigModel ? getMasterModels() : {};
  const ProviderUsage = ProviderUsageModel || master.ProviderUsage;
  const TelephonyConfig = TelephonyConfigModel || master.TelephonyConfig;

  const monthly = await getCurrentMonthVoiceUsage({
    organizationId,
    ProviderUsageModel: ProviderUsage,
    TelephonyConfigModel: TelephonyConfig,
  });

  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000 + 5.5 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const daily = ProviderUsage && organizationId
    ? await ProviderUsage.find({
        organizationId,
        provider: SARVAM_USAGE_PROVIDER,
        date: { $gte: cutoff },
      })
        .sort({ date: 1 })
        .lean()
    : [];

  const analytics = await getVoiceAgentsAnalytics({ tenantModels });

  return {
    monthly,
    daily: daily.map((d) => ({
      date: d.date,
      calls: Number(d.requests || 0),
      minutes: Number(d.creditsUsed || 0),
    })),
    byAgent: analytics.agents.map((a) => ({
      agentId: a.agentId,
      agentName: a.agentName,
      calls: a.totalCalls,
      minutes: Math.ceil(a.totalDurationSeconds / 60),
    })),
  };
}
