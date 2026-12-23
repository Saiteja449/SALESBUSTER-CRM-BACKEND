import mongoose from "mongoose";

function buildBaseMatch({ organizationId, startDate, endDate, salespersonId, sourceType }) {
  const match = {
    status: "completed",
  };
  if (organizationId) {
    match.organizationId = mongoose.isValidObjectId(organizationId)
      ? new mongoose.Types.ObjectId(organizationId)
      : organizationId;
  }
  if (sourceType && ["call_recording", "whatsapp_thread", "instagram_thread", "meeting_conversation"].includes(sourceType)) {
    match.sourceType = sourceType;
  }
  if (salespersonId) {
    match.salespersonId = mongoose.isValidObjectId(salespersonId)
      ? new mongoose.Types.ObjectId(salespersonId)
      : salespersonId;
  }
  if (startDate || endDate) {
    match.analyzedAt = {};
    if (startDate) match.analyzedAt.$gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      match.analyzedAt.$lte = end;
    }
  }
  return match;
}

/**
 * Pure aggregator over an array of completed CoachingReview docs.
 * Used directly by unit tests and after fetching matching docs.
 */
export function computeTeamCoachingOverview(reviews = [], assignedRecordingUserIds = []) {
  const assignedSet = new Set((assignedRecordingUserIds || []).map(String));

  const channelBreakdown = {
    call_recording: 0,
    whatsapp_thread: 0,
    instagram_thread: 0,
    meeting_conversation: 0,
  };

  let scoreSum = 0;
  let needsCoachingCount = 0;
  let unreviewedCount = 0;

  const criteriaStats = new Map();
  const repMap = new Map();
  const dailyMap = new Map();

  for (const r of reviews) {
    const score = Number(r.overallScore) || 0;
    scoreSum += score;
    if (r.sourceType && channelBreakdown[r.sourceType] !== undefined) {
      channelBreakdown[r.sourceType] += 1;
    }
    if (r.ratingLabel === "needs_coaching" || r.managerFeedback?.status === "needs_coaching") {
      needsCoachingCount += 1;
    }
    if (!r.managerFeedback?.status || r.managerFeedback.status === "unreviewed") {
      unreviewedCount += 1;
    }

    const repKey = String(r.salespersonId || r.salespersonName || "unassigned");
    if (!repMap.has(repKey)) {
      repMap.set(repKey, {
        salespersonId: r.salespersonId ? String(r.salespersonId) : null,
        salespersonName: r.salespersonName || "Unassigned",
        hasRecordingSeat: r.salespersonId ? assignedSet.has(String(r.salespersonId)) : false,
        reviewCount: 0,
        scoreSum: 0,
        criteria: {},
      });
    }
    const rep = repMap.get(repKey);
    rep.reviewCount += 1;
    rep.scoreSum += score;

    const dateKey = r.analyzedAt
      ? new Date(r.analyzedAt).toISOString().slice(0, 10)
      : "unknown";
    if (dateKey !== "unknown") {
      if (!dailyMap.has(dateKey)) {
        dailyMap.set(dateKey, { date: dateKey, count: 0, scoreSum: 0 });
      }
      const bucket = dailyMap.get(dateKey);
      bucket.count += 1;
      bucket.scoreSum += score;
    }

    for (const c of r.criteriaResults || []) {
      if (!c || c.status === "not_applicable") continue;
      if (!criteriaStats.has(c.key)) {
        criteriaStats.set(c.key, {
          key: c.key,
          label: c.label || c.key,
          total: 0,
          missed: 0,
          partial: 0,
          hit: 0,
          scoreSum: 0,
        });
      }
      const stat = criteriaStats.get(c.key);
      stat.total += 1;
      stat.scoreSum += Number(c.score) || 0;
      if (c.status === "missed") stat.missed += 1;
      else if (c.status === "partial") stat.partial += 1;
      else if (c.status === "hit") stat.hit += 1;

      if (!rep.criteria[c.key]) {
        rep.criteria[c.key] = { count: 0, scoreSum: 0, missed: 0 };
      }
      rep.criteria[c.key].count += 1;
      rep.criteria[c.key].scoreSum += Number(c.score) || 0;
      if (c.status === "missed") rep.criteria[c.key].missed += 1;
    }
  }

  const totalReviews = reviews.length;
  const averageScore = totalReviews > 0 ? Math.round(scoreSum / totalReviews) : 0;

  const topMissedCriteria = [...criteriaStats.values()]
    .map((s) => ({
      key: s.key,
      label: s.label,
      totalEvaluated: s.total,
      missedCount: s.missed,
      partialCount: s.partial,
      hitCount: s.hit,
      missedRate: s.total > 0 ? Math.round((s.missed / s.total) * 100) : 0,
      avgScore: s.total > 0 ? Math.round(s.scoreSum / s.total) : 0,
    }))
    .sort((a, b) => b.missedRate - a.missedRate || a.avgScore - b.avgScore);

  const repMatrix = [...repMap.values()]
    .map((rep) => {
      const skills = {};
      for (const [k, v] of Object.entries(rep.criteria)) {
        skills[k] = {
          avgScore: v.count > 0 ? Math.round(v.scoreSum / v.count) : 0,
          missedCount: v.missed,
          count: v.count,
        };
      }
      return {
        salespersonId: rep.salespersonId,
        salespersonName: rep.salespersonName,
        hasRecordingSeat: rep.hasRecordingSeat,
        reviewCount: rep.reviewCount,
        avgScore: rep.reviewCount > 0 ? Math.round(rep.scoreSum / rep.reviewCount) : 0,
        skills,
      };
    })
    .sort((a, b) => a.avgScore - b.avgScore);

  const scoreTrend = [...dailyMap.values()]
    .map((d) => ({
      date: d.date,
      avgScore: d.count > 0 ? Math.round(d.scoreSum / d.count) : 0,
      reviewCount: d.count,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    totalReviews,
    averageScore,
    needsCoachingCount,
    unreviewedCount,
    topMissedSkill: topMissedCriteria[0] || null,
    channelBreakdown,
    topMissedCriteria,
    repMatrix,
    scoreTrend,
  };
}

/**
 * Batch-resolves real salesperson names from User collection so even existing
 * reviews whose senderName stored the org/WABA label (e.g. "Infasta Advisor")
 * display the actual rep's name in the UI and Rep x Skill Matrix.
 */
async function hydrateSalespersonNames(tenantModels, reviews = []) {
  if (!tenantModels?.User || !Array.isArray(reviews) || reviews.length === 0) {
    return reviews;
  }
  const objectIds = [
    ...new Set(
      reviews
        .map((r) => (r.salespersonId ? String(r.salespersonId) : ""))
        .filter((id) => mongoose.isValidObjectId(id))
    ),
  ];
  if (objectIds.length === 0) return reviews;

  try {
    const users = await tenantModels.User.find({ _id: { $in: objectIds } })
      .select("_id name")
      .lean();
    const nameMap = new Map(
      users
        .filter((u) => u?.name)
        .map((u) => [String(u._id), u.name])
    );

    return reviews.map((r) => {
      const idStr = r.salespersonId ? String(r.salespersonId) : "";
      const resolved = nameMap.get(idStr);
      if (resolved) {
        return { ...r, salespersonName: resolved };
      }
      if (idStr && !mongoose.isValidObjectId(idStr) && idStr !== "Unassigned") {
        return { ...r, salespersonName: idStr };
      }
      return r;
    });
  } catch {
    return reviews;
  }
}

export async function getTeamCoachingOverview({
  tenantModels,
  organizationId,
  startDate,
  endDate,
  salespersonId,
  sourceType,
  assignedRecordingUserIds = [],
}) {
  const match = buildBaseMatch({ organizationId, startDate, endDate, salespersonId, sourceType });
  const rawReviews = await tenantModels.CoachingReview.find(match)
    .select(
      "salespersonId salespersonName sourceType overallScore ratingLabel managerFeedback criteriaResults analyzedAt"
    )
    .lean();

  const reviews = await hydrateSalespersonNames(tenantModels, rawReviews);
  return computeTeamCoachingOverview(reviews, assignedRecordingUserIds);
}

export async function getCoachingQueue({
  tenantModels,
  organizationId,
  filters = {},
  page = 1,
  limit = 20,
}) {
  const match = buildBaseMatch({
    organizationId,
    startDate: filters.startDate,
    endDate: filters.endDate,
    salespersonId: filters.salespersonId,
    sourceType: filters.sourceType,
  });

  if (filters.leadId && mongoose.isValidObjectId(filters.leadId)) {
    match.leadId = new mongoose.Types.ObjectId(filters.leadId);
  }
  if (filters.reviewStatus) {
    match["managerFeedback.status"] = filters.reviewStatus;
  }
  if (filters.missedCriterion) {
    match.criteriaResults = {
      $elemMatch: { key: filters.missedCriterion, status: { $in: ["missed", "partial"] } },
    };
  }
  if (filters.maxScore !== undefined && filters.maxScore !== "") {
    match.overallScore = { ...(match.overallScore || {}), $lte: Number(filters.maxScore) };
  }

  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const skip = (safePage - 1) * safeLimit;

  const [items, total] = await Promise.all([
    tenantModels.CoachingReview.find(match)
      .sort({ analyzedAt: -1 })
      .skip(skip)
      .limit(safeLimit)
      .lean(),
    tenantModels.CoachingReview.countDocuments(match),
  ]);

  const hydratedItems = await hydrateSalespersonNames(tenantModels, items);

  return {
    items: hydratedItems.map((doc) => ({ ...doc, id: String(doc._id) })),
    total,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.ceil(total / safeLimit) || 1,
  };
}
