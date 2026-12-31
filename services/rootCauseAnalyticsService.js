import mongoose from "mongoose";

const LOSS_STATUSES = [
  "Price Issue",
  "Not Interested",
  "Not Responding",
  "Not Attended",
  "Missed Call",
  "DND",
  "Future Leads",
];

const ACTIVE_PIPELINE_STATUSES = ["New", "Follow Up", "Missed Call"];

const canQueryModel = (model) => {
  if (!model) return false;
  if (model.prototype instanceof mongoose.Model || model.schema) {
    const readyState = model.db?.readyState ?? mongoose.connection?.readyState;
    return readyState === 1;
  }
  return true;
};

const normalizeStatus = (val) => String(val || "").trim();
const round1 = (num) => Number((Number(num) || 0).toFixed(1));
const pct = (part, total) => (total > 0 ? round1((part / total) * 100) : 0);

const isUnassignedValue = (val) => {
  if (val === null || val === undefined) return true;
  const s = String(val).trim().toLowerCase();
  return !s || s === "unassigned" || s === "none" || s === "null";
};

const formatDurationShort = (seconds) => {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
};

const buildLeadDateMatch = (startDateObj, endDateObj) => {
  if (!startDateObj) return {};
  return {
    createdAt: endDateObj
      ? { $gte: startDateObj, $lte: endDateObj }
      : { $gte: startDateObj },
  };
};

const buildCallDateMatch = (startDateObj, endDateObj) => {
  if (!startDateObj) return {};
  return {
    calledAt: endDateObj
      ? { $gte: startDateObj, $lte: endDateObj }
      : { $gte: startDateObj },
  };
};

const getTopReasonFromMap = (reasonCounts) => {
  let topReason = "";
  let topCount = 0;
  for (const [reason, count] of Object.entries(reasonCounts || {})) {
    if (count > topCount) {
      topReason = reason;
      topCount = count;
    }
  }
  return { topLossReason: topReason, topLossCount: topCount };
};

export const computeRootCauseAnalytics = async ({
  LeadModel,
  CallRecordModel,
  FollowupModel,
  UserModel,
  clientDate,
  startDateObj = null,
  endDateObj = null,
}) => {
  const now = new Date();
  const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const todayStr = clientDate || now.toISOString().split("T")[0];

  const leadMatch = buildLeadDateMatch(startDateObj, endDateObj);
  const callMatch = buildCallDateMatch(startDateObj, endDateObj);

  const [leads, callRecords, overdueFollowups, salesUsers] = await Promise.all([
    canQueryModel(LeadModel) && typeof LeadModel.find === "function"
      ? LeadModel.find(leadMatch)
          .select(
            "name phone source campaignName utmCampaign status assignedTo createdAt updatedAt lastActivity lastCallAt callCount dealValue sentiment probabilityOfConversion isOptedOut",
          )
          .lean()
      : Promise.resolve([]),
    canQueryModel(CallRecordModel) && typeof CallRecordModel.find === "function"
      ? CallRecordModel.find(callMatch)
          .select(
            "leadId salespersonId salespersonName callType callStatus duration calledAt",
          )
          .lean()
      : Promise.resolve([]),
    canQueryModel(FollowupModel) && typeof FollowupModel.find === "function"
      ? FollowupModel.find({
          done: false,
          date: { $lt: todayStr },
        })
          .select("leadId author priority date")
          .lean()
      : Promise.resolve([]),
    canQueryModel(UserModel) && typeof UserModel.find === "function"
      ? UserModel.find({
          role: {
            $in: [
              "sales person",
              "Sales Representative",
              "sales_person",
              "Sales Person",
            ],
          },
        })
          .select("_id name email")
          .lean()
      : Promise.resolve([]),
  ]);

  const totalLeads = leads.length;
  let convertedLeads = 0;
  let lostLeads = 0;
  let totalLostValue = 0;
  let hasDealValueData = false;
  let optedOutCount = 0;
  let unassignedCount = 0;
  let neverCalledCount = 0;
  let stalledLeads3d = 0;
  let stalledLeads7d = 0;

  const neverCalledBuckets = {
    under1h: 0,
    h1to24: 0,
    d1to3: 0,
    over3d: 0,
  };

  const lossMap = new Map();
  const sourceMap = new Map();
  const sentimentMap = new Map();
  const leadStatusById = new Map();
  const atRiskHighProbLeads = [];

  // Initialize rep lookup map by id and lowercased name
  const repById = new Map();
  const repByName = new Map();
  const repStatsMap = new Map();

  for (const user of salesUsers) {
    const id = String(user._id);
    const name = String(user.name || user.email || "Representative").trim();
    const stat = {
      id,
      name,
      assigned: 0,
      won: 0,
      neverCalled: 0,
      overdueFollowups: 0,
      totalCalls: 0,
      connectedCalls: 0,
      lossCounts: {},
    };
    repStatsMap.set(id, stat);
    repById.set(id, stat);
    if (name) repByName.set(name.toLowerCase(), stat);
  }

  const resolveRepStat = (idVal, nameVal) => {
    if (idVal !== null && idVal !== undefined) {
      const idStr = String(idVal).trim();
      if (repById.has(idStr)) return repById.get(idStr);
      const lower = idStr.toLowerCase();
      if (repByName.has(lower)) return repByName.get(lower);
    }
    if (nameVal) {
      const lower = String(nameVal).trim().toLowerCase();
      if (repByName.has(lower)) return repByName.get(lower);
    }
    return null;
  };

  for (const lead of leads) {
    const leadId = String(lead._id || lead.id || "");
    const status = normalizeStatus(lead.status) || "New";
    const statusCategory = String(lead.statusCategory || "").toLowerCase();
    const isConverted =
      statusCategory === "won" || status.toLowerCase() === "converted";
    const isLoss =
      statusCategory === "lost" ||
      LOSS_STATUSES.some((s) => s.toLowerCase() === status.toLowerCase());
    const isActive =
      ["new", "active", "followup"].includes(statusCategory) ||
      ACTIVE_PIPELINE_STATUSES.some(
        (s) => s.toLowerCase() === status.toLowerCase(),
      );
    const dealValue = Number(lead.dealValue) || 0;
    if (dealValue > 0) hasDealValueData = true;

    if (leadId) leadStatusById.set(leadId, status);

    if (isConverted) {
      convertedLeads += 1;
    }
    if (isLoss) {
      lostLeads += 1;
      totalLostValue += dealValue;
      const entry = lossMap.get(status) || { reason: status, count: 0, lostValue: 0 };
      entry.count += 1;
      entry.lostValue += dealValue;
      lossMap.set(status, entry);
    }
    if (lead.isOptedOut) {
      optedOutCount += 1;
    }

    // Leakage & speed-to-lead
    if (!isConverted && isUnassignedValue(lead.assignedTo)) {
      unassignedCount += 1;
    }

    const callCount = Number(lead.callCount) || 0;
    const isNeverCalled = callCount === 0 && !lead.lastCallAt;
    const createdAt = lead.createdAt ? new Date(lead.createdAt) : null;
    if (!isConverted && isNeverCalled) {
      neverCalledCount += 1;
      if (createdAt) {
        if (createdAt >= oneHourAgo) neverCalledBuckets.under1h += 1;
        else if (createdAt >= oneDayAgo) neverCalledBuckets.h1to24 += 1;
        else if (createdAt >= threeDaysAgo) neverCalledBuckets.d1to3 += 1;
        else neverCalledBuckets.over3d += 1;
      } else {
        neverCalledBuckets.over3d += 1;
      }
    }

    const lastTouch = lead.lastActivity || lead.lastCallAt || lead.updatedAt || lead.createdAt;
    const lastTouchDate = lastTouch ? new Date(lastTouch) : null;
    if (isActive && lastTouchDate) {
      if (lastTouchDate < threeDaysAgo) stalledLeads3d += 1;
      if (lastTouchDate < sevenDaysAgo) stalledLeads7d += 1;
    }

    // Source quality
    const sourceKey = String(lead.source || "Unknown").trim() || "Unknown";
    if (!sourceMap.has(sourceKey)) {
      sourceMap.set(sourceKey, {
        source: sourceKey,
        total: 0,
        converted: 0,
        contacted: 0,
        optedOut: 0,
        lostValue: 0,
        lossCounts: {},
      });
    }
    const src = sourceMap.get(sourceKey);
    src.total += 1;
    if (isConverted) src.converted += 1;
    if (!isNeverCalled) src.contacted += 1;
    if (lead.isOptedOut) src.optedOut += 1;
    if (isLoss) {
      src.lostValue += dealValue;
      src.lossCounts[status] = (src.lossCounts[status] || 0) + 1;
    }

    // Rep bottlenecks
    const repStat = resolveRepStat(lead.assignedTo, null);
    if (repStat) {
      repStat.assigned += 1;
      if (isConverted) repStat.won += 1;
      if (!isConverted && isNeverCalled) repStat.neverCalled += 1;
      if (isLoss) {
        repStat.lossCounts[status] = (repStat.lossCounts[status] || 0) + 1;
      }
    }

    // AI signals
    const sentiment = String(lead.sentiment || "").trim();
    if (sentiment) {
      const sKey = sentiment.charAt(0).toUpperCase() + sentiment.slice(1).toLowerCase();
      sentimentMap.set(sKey, (sentimentMap.get(sKey) || 0) + 1);
    }

    const prob = Number(lead.probabilityOfConversion);
    if (
      !isConverted &&
      !isLoss &&
      Number.isFinite(prob) &&
      prob >= 60 &&
      lastTouchDate &&
      lastTouchDate < threeDaysAgo
    ) {
      atRiskHighProbLeads.push({
        id: leadId,
        name: lead.name || lead.phone || "Unnamed Lead",
        phone: lead.phone || "",
        status,
        probabilityOfConversion: Math.round(prob),
        assignedTo: repStat?.name || (isUnassignedValue(lead.assignedTo) ? "Unassigned" : String(lead.assignedTo)),
        lastActivityAt: lastTouchDate.toISOString(),
        callCount,
      });
    }
  }

  atRiskHighProbLeads.sort(
    (a, b) => b.probabilityOfConversion - a.probabilityOfConversion,
  );

  // Overdue follow-ups breakdown
  const overduePriority = { total: 0, high: 0, medium: 0, low: 0 };
  for (const fw of overdueFollowups) {
    overduePriority.total += 1;
    const p = String(fw.priority || "Medium").toLowerCase();
    if (p === "high") overduePriority.high += 1;
    else if (p === "low") overduePriority.low += 1;
    else overduePriority.medium += 1;

    const repStat = resolveRepStat(null, fw.author) || resolveRepStat(fw.author, null);
    if (repStat) {
      repStat.overdueFollowups += 1;
    }
  }

  // Call execution metrics
  let totalCalls = 0;
  let connected = 0;
  let missed = 0;
  let notConnected = 0;
  let rejected = 0;
  let shortCallsUnder30s = 0;
  let connectedDurationSum = 0;
  let convertedDurSum = 0;
  let convertedDurCount = 0;
  let lostDurSum = 0;
  let lostDurCount = 0;

  for (const rec of callRecords) {
    totalCalls += 1;
    const st = String(rec.callStatus || "").toLowerCase();
    const ct = String(rec.callType || "").toLowerCase();
    const dur = Number(rec.duration) || 0;
    const isConn = st === "connected" || dur > 0;
    const isMiss = st === "missed" || ct === "missed";

    if (isMiss) missed += 1;
    else if (isConn) {
      connected += 1;
      connectedDurationSum += dur;
      if (dur > 0 && dur < 30) shortCallsUnder30s += 1;

      if (rec.leadId) {
        const lStatus = leadStatusById.get(String(rec.leadId));
        if (lStatus) {
          if (lStatus.toLowerCase() === "converted") {
            convertedDurSum += dur;
            convertedDurCount += 1;
          } else if (
            LOSS_STATUSES.some((s) => s.toLowerCase() === lStatus.toLowerCase())
          ) {
            lostDurSum += dur;
            lostDurCount += 1;
          }
        }
      }
    } else if (st === "rejected") rejected += 1;
    else notConnected += 1;

    const repStat = resolveRepStat(rec.salespersonId, rec.salespersonName);
    if (repStat) {
      repStat.totalCalls += 1;
      if (!isMiss && isConn) repStat.connectedCalls += 1;
    }
  }

  const lossReasons = Array.from(lossMap.values())
    .map((entry) => ({
      reason: entry.reason,
      count: entry.count,
      percentage: pct(entry.count, lostLeads),
      lostValue: entry.lostValue,
    }))
    .sort((a, b) => b.count - a.count);

  const sourceQuality = Array.from(sourceMap.values())
    .map((s) => {
      const { topLossReason, topLossCount } = getTopReasonFromMap(s.lossCounts);
      return {
        source: s.source,
        total: s.total,
        converted: s.converted,
        contacted: s.contacted,
        conversionRate: pct(s.converted, s.total),
        contactedRate: pct(s.contacted, s.total),
        topLossReason: topLossReason || "—",
        topLossCount,
        optedOut: s.optedOut,
        lostValue: s.lostValue,
      };
    })
    .sort((a, b) => b.total - a.total);

  const repBottlenecks = Array.from(repStatsMap.values())
    .map((r) => {
      const { topLossReason, topLossCount } = getTopReasonFromMap(r.lossCounts);
      return {
        id: r.id,
        name: r.name,
        assigned: r.assigned,
        won: r.won,
        conversionRate: pct(r.won, r.assigned),
        neverCalled: r.neverCalled,
        overdueFollowups: r.overdueFollowups,
        totalCalls: r.totalCalls,
        connectedCalls: r.connectedCalls,
        connectRate: pct(r.connectedCalls, r.totalCalls),
        topLossReason: topLossReason || "—",
        topLossCount,
      };
    })
    .sort(
      (a, b) =>
        b.neverCalled + b.overdueFollowups - (a.neverCalled + a.overdueFollowups),
    );

  const sentimentBreakdown = Array.from(sentimentMap.entries())
    .map(([sentiment, count]) => ({ sentiment, count }))
    .sort((a, b) => b.count - a.count);

  const callExecution = {
    hasData: totalCalls > 0,
    totalCalls,
    connected,
    missed,
    notConnected,
    rejected,
    connectRate: pct(connected, totalCalls),
    missedRate: pct(missed, totalCalls),
    shortCallsUnder30s,
    shortCallRate: pct(shortCallsUnder30s, connected),
    avgConnectedDurationSec:
      connected > 0 ? Math.round(connectedDurationSum / connected) : 0,
    avgDurationConvertedSec:
      convertedDurCount > 0 ? Math.round(convertedDurSum / convertedDurCount) : 0,
    avgDurationLostSec:
      lostDurCount > 0 ? Math.round(lostDurSum / lostDurCount) : 0,
  };

  // Deterministic, plain-English diagnostic insights
  const insights = [];

  if (neverCalledCount > 0) {
    const aged = neverCalledBuckets.d1to3 + neverCalledBuckets.over3d;
    insights.push({
      id: "never-called-leads",
      severity: aged >= 5 || neverCalledCount >= 10 ? "critical" : "warning",
      category: "Lead Leakage",
      title: `${neverCalledCount} lead${neverCalledCount === 1 ? "" : "s"} have never been called`,
      description:
        aged > 0
          ? `${aged} of them have been waiting more than 24 hours without a first call.`
          : "Reach out quickly while buyer intent is still fresh.",
      metric: `${neverCalledCount} untouched`,
      actionLabel: "View Leads",
      actionRoute: "/leads/new",
    });
  }

  if (unassignedCount > 0) {
    insights.push({
      id: "unassigned-leads",
      severity: unassignedCount >= 5 ? "critical" : "warning",
      category: "Ownership",
      title: `${unassignedCount} lead${unassignedCount === 1 ? "" : "s"} are unassigned`,
      description: "Unassigned leads have no owner responsible for follow-up or conversion.",
      metric: `${unassignedCount} unassigned`,
      actionLabel: "Assign Now",
      actionRoute: "/leads/new",
    });
  }

  if (lossReasons.length > 0) {
    const top = lossReasons[0];
    const matchingSource = sourceQuality
      .filter((s) => s.topLossReason === top.reason && s.topLossCount > 0)
      .sort((a, b) => b.topLossCount - a.topLossCount)[0];
    insights.push({
      id: "top-loss-reason",
      severity: top.percentage >= 35 ? "critical" : "warning",
      category: "Loss Driver",
      title: `"${top.reason}" is your #1 drop-off reason (${top.percentage}%)`,
      description: matchingSource
        ? `${top.count} of ${lostLeads} lost leads — highest volume in ${matchingSource.source} (${matchingSource.topLossCount}).`
        : `${top.count} of ${lostLeads} lost leads ended with ${top.reason}.`,
      metric: `${top.percentage}% of losses`,
      actionLabel: "Full Breakdown",
      actionRoute: "/performance?tab=root-cause",
    });
  }

  if (overduePriority.total > 0) {
    insights.push({
      id: "overdue-followups",
      severity: overduePriority.high >= 5 || overduePriority.total >= 15 ? "critical" : "warning",
      category: "Follow-Up Gap",
      title: `${overduePriority.total} overdue follow-up${overduePriority.total === 1 ? "" : "s"} pending`,
      description: `${overduePriority.high} high, ${overduePriority.medium} medium, and ${overduePriority.low} low priority tasks are past due.`,
      metric: `${overduePriority.total} overdue`,
      actionLabel: "Open Follow-Ups",
      actionRoute: "/followups",
    });
  }

  if (totalCalls >= 5 && callExecution.connectRate < 40) {
    insights.push({
      id: "low-connect-rate",
      severity: callExecution.connectRate < 25 ? "critical" : "warning",
      category: "Call Execution",
      title: `Call connect rate is ${callExecution.connectRate}%`,
      description: `${missed + notConnected} of ${totalCalls} calls were missed or not connected. Avg connected call lasts ${formatDurationShort(callExecution.avgConnectedDurationSec)}.`,
      metric: `${callExecution.connectRate}% connected`,
      actionLabel: "Call Reports",
      actionRoute: "/performance?tab=daily",
    });
  }

  if (atRiskHighProbLeads.length > 0) {
    insights.push({
      id: "at-risk-high-prob",
      severity: "warning",
      category: "AI Signal",
      title: `${atRiskHighProbLeads.length} high-probability lead${atRiskHighProbLeads.length === 1 ? "" : "s"} went quiet`,
      description: "Active leads with ≥60% AI conversion probability haven't been touched in 3+ days.",
      metric: `${atRiskHighProbLeads.length} at risk`,
      actionLabel: "Review Leads",
      actionRoute: "/ai-followups",
    });
  }

  if (insights.length === 0 && totalLeads > 0) {
    insights.push({
      id: "healthy-pipeline",
      severity: "info",
      category: "Pipeline Health",
      title: "No critical bottlenecks detected",
      description: `All ${totalLeads} leads in this period are being worked cleanly with no major drop-off spikes.`,
      metric: `${pct(convertedLeads, totalLeads)}% win rate`,
      actionLabel: "View Insights",
      actionRoute: "/performance?tab=root-cause",
    });
  }

  const severityOrder = { critical: 0, warning: 1, info: 2 };
  insights.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

  return {
    summary: {
      totalLeads,
      convertedLeads,
      lostLeads,
      conversionRate: pct(convertedLeads, totalLeads),
      totalLostValue,
      avgLossDealValue: lostLeads > 0 ? Math.round(totalLostValue / lostLeads) : 0,
      hasDealValueData,
    },
    lossReasons,
    leakage: {
      unassignedCount,
      neverCalledCount,
      neverCalledBuckets,
      stalledLeads3d,
      stalledLeads7d,
      overdueFollowups: overduePriority,
    },
    sourceQuality,
    callExecution,
    repBottlenecks,
    aiSignals: {
      hasData: sentimentBreakdown.length > 0 || atRiskHighProbLeads.length > 0,
      optedOutCount,
      sentimentBreakdown,
      atRiskHighProbLeads: atRiskHighProbLeads.slice(0, 10),
    },
    insights,
  };
};
