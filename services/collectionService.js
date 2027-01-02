import {
  AGING_BUCKETS,
  AGING_BUCKET_KEYS,
  AGING_BUCKET_LABEL_MAP,
  COLLECTION_STATUSES,
  METRIC_DEFINITIONS,
  allocatePaymentToBuckets,
  createEmptyBucketBalances,
  formatCollectionSnapshot,
  normalizeAgingBucketKey,
  normalizeBucketBalances,
  normalizeCollectionStatus,
  resolveEffectiveAging,
  roundInr,
  sumBucketBalances,
} from "../utils/collections.js";
import { toInternationalPhone } from "../utils/phoneUtils.js";

const isManagerOrOwner = (user) => {
  const role = String(user?.role || "").toLowerCase().trim();
  return (
    role === "sales manager" ||
    role === "super_admin" ||
    role === "super admin" ||
    role === "admin" ||
    role === "developer" ||
    Boolean(user?.isOrgOwner)
  );
};

export const isRepAssignedToLead = (lead, user) => {
  if (!lead || !user) return false;
  const assigned = String(lead.assignedTo || "").trim();
  const userId = String(user._id || user.id || "").trim();
  const userName = user.name ? user.name.trim().toLowerCase() : "";
  if (assigned && userId && assigned === userId) return true;
  if (userName && assigned.toLowerCase() === userName) return true;
  return false;
};

export const canAccessLeadCollection = (lead, user) => {
  if (!lead || !user) return false;
  if (isManagerOrOwner(user)) return true;
  return isRepAssignedToLead(lead, user);
};

export const canModifyBalance = (user) => isManagerOrOwner(user);

export const resolveRepSnapshot = async (UserModel, assignedToValue) => {
  const raw = String(assignedToValue || "").trim();
  if (!raw || raw.toLowerCase() === "unassigned") {
    return { id: "Unassigned", name: "Unassigned" };
  }
  try {
    const isObjectId = /^[a-fA-F0-9]{24}$/.test(raw);
    const userDoc = isObjectId
      ? await UserModel.findById(raw).select("name email").lean()
      : await UserModel.findOne({
          name: new RegExp(`^${raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
        })
          .select("name email")
          .lean();
    if (userDoc) {
      return {
        id: String(userDoc._id),
        name: userDoc.name || raw,
      };
    }
  } catch {
    // Fallback to raw value
  }
  return { id: raw, name: raw };
};

export const parseDateSafe = (raw) => {
  if (!raw) return null;
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw;
  }
  const s = String(raw).trim();
  if (!s) return null;
  // Support Excel serial numbers
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Number(s);
    const excelEpoch = Date.UTC(1899, 11, 30);
    const d = new Date(excelEpoch + serial * 86400000);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  // Support DD/MM/YYYY or DD-MM-YYYY
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const [, dd, mm, yyyy] = dmy;
    const d = new Date(`${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

export const formatDateYMD = (raw) => {
  const d = parseDateSafe(raw);
  if (!d) return "";
  return d.toISOString().slice(0, 10);
};

export const parseMoney = (raw) => {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? roundInr(raw) : null;
  const trimmedRaw = String(raw).trim();
  if (!trimmedRaw || ["-", "–", "—", "n/a", "na"].includes(trimmedRaw.toLowerCase())) return null;
  const cleaned = trimmedRaw
    .replace(/[₹,\sINRinr]/g, "")
    .replace(/^\((.*)\)$/, "-$1")
    .trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? roundInr(num) : null;
};

export const getDateRangeBounds = (dateRange = "30d", from = "", to = "") => {
  const now = new Date();
  const endOfToday = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999)
  );

  if (dateRange === "all") {
    return { start: new Date("2000-01-01T00:00:00.000Z"), end: endOfToday, label: "All Time" };
  }

  if (dateRange === "today") {
    const start = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0)
    );
    return { start, end: endOfToday, label: "Today" };
  }

  if (dateRange === "7d") {
    const start = new Date(endOfToday);
    start.setUTCDate(start.getUTCDate() - 6);
    start.setUTCHours(0, 0, 0, 0);
    return { start, end: endOfToday, label: "Last 7 Days" };
  }

  if (dateRange === "custom" && from && to) {
    const s = parseDateSafe(from);
    const e = parseDateSafe(to);
    if (s && e) {
      const start = s <= e ? s : e;
      const end = s <= e ? e : s;
      start.setUTCHours(0, 0, 0, 0);
      end.setUTCHours(23, 59, 59, 999);
      return {
        start,
        end,
        label: `${start.toISOString().slice(0, 10)} to ${end.toISOString().slice(0, 10)}`,
      };
    }
  }

  // Default 30d
  const start = new Date(endOfToday);
  start.setUTCDate(start.getUTCDate() - 29);
  start.setUTCHours(0, 0, 0, 0);
  return { start, end: endOfToday, label: "Last 30 Days" };
};

/**
 * Preview & validate Excel/CSV rows for collections import without writing to DB.
 */
export const buildCollectionsImportPreview = async ({
  LeadModel,
  UserModel,
  rows = [],
  mapping = {},
}) => {
  const existingLeads = await LeadModel.find({})
    .select("_id name phone phoneNormalized company assignedTo status collection")
    .lean();

  const users = await UserModel.find({}).select("_id name email role status").lean();
  const userByName = new Map();
  const userByEmail = new Map();
  for (const u of users) {
    if (u.name) userByName.set(u.name.trim().toLowerCase(), u);
    if (u.email) userByEmail.set(u.email.trim().toLowerCase(), u);
  }

  const byPhone = new Map();
  for (const lead of existingLeads) {
    const norm = lead.phoneNormalized || toInternationalPhone(lead.phone || "");
    if (norm) byPhone.set(norm, lead);
    const rawDigits = String(lead.phone || "").replace(/\D/g, "");
    if (rawDigits.length >= 10) {
      byPhone.set(rawDigits.slice(-10), lead);
    }
  }

  const getCell = (row, field) => {
    const key = mapping[field];
    if (!key) return "";
    return row[key] !== undefined && row[key] !== null ? row[key] : "";
  };

  const previewRows = [];
  const seenPhonesInFile = new Set();
  const summary = {
    totalRows: rows.length,
    toCreate: 0,
    toUpdate: 0,
    toSkip: 0,
    errorCount: 0,
  };

  rows.forEach((row, idx) => {
    const rowNumber = idx + 2; // 1-indexed header + row
    const errors = [];
    const warnings = [];

    const name = String(getCell(row, "name") || "").trim();
    const company = String(getCell(row, "company") || "").trim();
    const city = String(getCell(row, "city") || "").trim();
    const rawPhone = String(getCell(row, "phone") || "").trim();
    const phoneDigits = rawPhone.replace(/\D/g, "");
    const phoneNormalized = rawPhone ? toInternationalPhone(rawPhone) : "";

    if (!rawPhone || phoneDigits.length < 10) {
      errors.push("Valid phone number (min 10 digits) is required.");
    }

    if (phoneNormalized && seenPhonesInFile.has(phoneNormalized)) {
      warnings.push("Duplicate phone within uploaded file.");
    }
    if (phoneNormalized) seenPhonesInFile.add(phoneNormalized);

    // Bucket-wise amounts
    const bucketBalances = createEmptyBucketBalances();
    let hasBucketAmounts = false;
    for (const bKey of AGING_BUCKET_KEYS) {
      const val = parseMoney(getCell(row, `bucket_${bKey}`));
      if (val !== null) {
        if (val < 0) {
          errors.push(`Bucket ${AGING_BUCKET_LABEL_MAP[bKey]} cannot be negative.`);
        } else {
          bucketBalances[bKey] = val;
          if (val > 0 || String(getCell(row, `bucket_${bKey}`)).trim() !== "") {
            hasBucketAmounts = true;
          }
        }
      }
    }
    const bucketSum = sumBucketBalances(bucketBalances);

    const rawTotal = parseMoney(getCell(row, "totalOutstanding"));
    if (rawTotal !== null && rawTotal < 0) {
      errors.push("Total outstanding cannot be negative.");
    }

    let outstandingBalance = 0;
    if (hasBucketAmounts) {
      outstandingBalance = bucketSum;
      if (rawTotal !== null && Math.abs(rawTotal - bucketSum) > 0.01) {
        warnings.push(
          `Total outstanding (₹${rawTotal}) differs from sum of bucket balances (₹${bucketSum}). Using bucket sum ₹${bucketSum} to maintain consistency.`
        );
      }
    } else if (rawTotal !== null) {
      outstandingBalance = rawTotal;
    }

    // Aging
    const rawOverdueSince = getCell(row, "overdueSinceDate");
    const overdueSinceDate = parseDateSafe(rawOverdueSince);
    if (rawOverdueSince && !overdueSinceDate) {
      errors.push(`Invalid overdue-since date: "${rawOverdueSince}".`);
    }

    const rawSingleBucket = getCell(row, "agingBucket");
    const manualAgingBucket = rawSingleBucket
      ? normalizeAgingBucketKey(rawSingleBucket)
      : null;
    if (rawSingleBucket && !manualAgingBucket) {
      errors.push(`Unrecognized aging bucket: "${rawSingleBucket}".`);
    }

    // If single bucket supplied without bucket-wise columns, preserve it as manual aging bucket
    let agingMode = "unset";
    if (overdueSinceDate) {
      agingMode = "auto";
    } else if (manualAgingBucket) {
      agingMode = "manual";
    } else if (hasBucketAmounts) {
      agingMode = "manual";
    }

    // Status (separate from lead status)
    const rawStatus = String(getCell(row, "collectionStatus") || "").trim();
    const collectionStatus = rawStatus
      ? normalizeCollectionStatus(rawStatus)
      : outstandingBalance > 0
      ? "overdue"
      : "current";
    const legalStatus = String(getCell(row, "legalStatus") || rawStatus || "").trim();

    // Last payment
    const rawLastPayDate = getCell(row, "lastPaymentDate");
    const lastPaymentDate = parseDateSafe(rawLastPayDate);
    if (rawLastPayDate && !lastPaymentDate) {
      warnings.push(`Could not parse last payment date: "${rawLastPayDate}".`);
    }
    const lastPaymentAmount = parseMoney(getCell(row, "lastPaymentAmount")) || 0;
    if (lastPaymentAmount < 0) {
      errors.push("Last payment amount cannot be negative.");
    }

    // Promise
    const rawPromiseDate = getCell(row, "promisedPaymentDate");
    const promisedPaymentDate = parseDateSafe(rawPromiseDate);
    const promisedPaymentAmount = parseMoney(getCell(row, "promisedPaymentAmount")) || 0;

    // Follow-up & Rep
    const nextFollowUpDate = formatDateYMD(getCell(row, "nextFollowUpDate"));
    const latestNote = String(getCell(row, "latestNote") || "").trim();
    const rawRep = String(getCell(row, "assignedTo") || "").trim();
    let matchedRep = null;
    if (rawRep) {
      matchedRep =
        userByName.get(rawRep.toLowerCase()) ||
        userByEmail.get(rawRep.toLowerCase()) ||
        null;
      if (!matchedRep) {
        warnings.push(`Representative "${rawRep}" not found in workspace; will store as provided or keep existing.`);
      }
    }

    // Duplicate match using existing SalesBuster phone matching
    const matchedLead =
      (phoneNormalized && byPhone.get(phoneNormalized)) ||
      (phoneDigits.length >= 10 && byPhone.get(phoneDigits.slice(-10))) ||
      null;

    const action =
      errors.length > 0 ? "error" : matchedLead ? "update" : "create";

    if (action === "error") summary.errorCount += 1;
    else if (action === "update") summary.toUpdate += 1;
    else summary.toCreate += 1;

    previewRows.push({
      rowNumber,
      action,
      errors,
      warnings,
      matchedLeadId: matchedLead ? String(matchedLead._id) : null,
      matchedLeadName: matchedLead ? matchedLead.name || "" : "",
      matchedLeadStatus: matchedLead ? matchedLead.status || "" : "",
      data: {
        name: name || matchedLead?.name || "",
        company: company || matchedLead?.company || "",
        city: city || matchedLead?.city || "",
        phone: rawPhone,
        phoneNormalized,
        outstandingBalance,
        useBucketBalances: hasBucketAmounts,
        bucketBalances,
        agingMode,
        overdueSinceDate: overdueSinceDate ? overdueSinceDate.toISOString() : null,
        manualAgingBucket,
        collectionStatus,
        legalStatus,
        latestNote,
        lastPaymentDate: lastPaymentDate ? lastPaymentDate.toISOString() : null,
        lastPaymentAmount,
        promisedPaymentDate: promisedPaymentDate ? promisedPaymentDate.toISOString() : null,
        promisedPaymentAmount,
        nextFollowUpDate,
        assignedToId: matchedRep ? String(matchedRep._id) : rawRep || "",
        assignedToName: matchedRep ? matchedRep.name : rawRep || "",
      },
    });
  });

  return { summary, previewRows };
};

/**
 * Computes Collection-Only Performance Reports (no sales revenue / lead conversion / deal value).
 */
export const buildCollectionPerformanceReport = async ({
  LeadModel,
  CollectionActivityModel,
  FollowupModel,
  UserModel,
  query = {},
  user,
}) => {
  const managerAccess = isManagerOrOwner(user);
  const {
    dateRange = "30d",
    from = "",
    to = "",
    repId = "all",
    status = "all",
    agingBucket = "all",
  } = query;

  const { start, end, label: periodLabel } = getDateRangeBounds(dateRange, from, to);

  // Scoped rep filter: sales reps can only view their own customers/activities
  const effectiveRepId = managerAccess ? String(repId || "all") : String(user?._id || user?.id || "");
  const isAllReps = managerAccess && effectiveRepId === "all";

  const users = await UserModel.find({}).select("_id name role status").lean();
  const userNameMap = new Map(users.map((u) => [String(u._id), u.name]));

  // Fetch matching leads with collections enabled or having any balance
  const leadFilter = {
    $or: [
      { "collection.enabled": true },
      { "collection.outstandingBalance": { $gt: 0 } },
      { "collection.overdueSinceDate": { $ne: null } },
      { "collection.manualAgingBucket": { $ne: null } },
    ],
  };

  if (!isAllReps && effectiveRepId) {
    const repName = userNameMap.get(effectiveRepId) || user?.name || "";
    leadFilter.$and = [
      {
        $or: [
          { assignedTo: effectiveRepId },
          ...(repName ? [{ assignedTo: repName }] : []),
        ],
      },
    ];
  }

  const allCollectionLeads = await LeadModel.find(leadFilter)
    .select("_id name phone assignedTo collection createdAt")
    .lean();

  const asOfNow = new Date();
  const enrichedLeads = allCollectionLeads.map((lead) => {
    const snap = formatCollectionSnapshot(lead, asOfNow);
    return {
      ...lead,
      _snap: snap,
    };
  });

  // Apply collection status & aging bucket filters
  const filteredLeads = enrichedLeads.filter((l) => {
    if (status && status !== "all" && l._snap.status !== status) return false;
    if (agingBucket && agingBucket !== "all" && l._snap.agingBucket !== agingBucket) return false;
    return true;
  });

  const filteredLeadIds = filteredLeads.map((l) => l._id);

  // Fetch collection activities within selected period (and after period start for opening balance reconstruction)
  const activityBaseFilter = {};
  if (!isAllReps && effectiveRepId) {
    const repName = userNameMap.get(effectiveRepId) || user?.name || "";
    activityBaseFilter.$or = [
      { assignedToId: effectiveRepId },
      ...(repName ? [{ assignedToName: repName }] : []),
    ];
  }
  if (status && status !== "all") {
    activityBaseFilter.collectionStatusAfter = status;
  }
  if (agingBucket && agingBucket !== "all") {
    activityBaseFilter.agingBucketSnapshot = agingBucket;
  }

  const periodActivities = await CollectionActivityModel.find({
    ...activityBaseFilter,
    eventDate: { $gte: start, $lte: end },
  }).lean();

  // For opening balance reconstruction on matching customers, fetch events from `start` to now
  const eventsSinceStart = await CollectionActivityModel.find({
    leadId: { $in: filteredLeadIds },
    eventDate: { $gte: start },
  })
    .select("leadId eventType amount eventDate")
    .lean();

  let currentClosingBalance = 0;
  let customersWithOutstanding = 0;

  const agingBucketStats = {};
  for (const b of AGING_BUCKETS) {
    agingBucketStats[b.key] = {
      key: b.key,
      label: b.label,
      totalBalance: 0,
      customerCount: 0,
      autoCount: 0,
      autoBalance: 0,
      manualCount: 0,
      manualBalance: 0,
    };
  }

  for (const lead of filteredLeads) {
    const s = lead._snap;
    const bal = roundInr(s.outstandingBalance);
    currentClosingBalance = roundInr(currentClosingBalance + bal);
    if (bal > 0) customersWithOutstanding += 1;

    if (s.useBucketBalances) {
      for (const bKey of AGING_BUCKET_KEYS) {
        const bAmt = roundInr(s.bucketBalances[bKey] || 0);
        if (bAmt > 0) {
          agingBucketStats[bKey].totalBalance = roundInr(
            agingBucketStats[bKey].totalBalance + bAmt
          );
          agingBucketStats[bKey].customerCount += 1;
          if (s.isManualAging) {
            agingBucketStats[bKey].manualCount += 1;
            agingBucketStats[bKey].manualBalance = roundInr(
              agingBucketStats[bKey].manualBalance + bAmt
            );
          } else {
            agingBucketStats[bKey].autoCount += 1;
            agingBucketStats[bKey].autoBalance = roundInr(
              agingBucketStats[bKey].autoBalance + bAmt
            );
          }
        }
      }
    } else if (bal > 0 && s.agingBucket && agingBucketStats[s.agingBucket]) {
      const target = agingBucketStats[s.agingBucket];
      target.totalBalance = roundInr(target.totalBalance + bal);
      target.customerCount += 1;
      if (s.isManualAging) {
        target.manualCount += 1;
        target.manualBalance = roundInr(target.manualBalance + bal);
      } else {
        target.autoCount += 1;
        target.autoBalance = roundInr(target.autoBalance + bal);
      }
    }
  }

  // Reconstruct period flows
  let amountCollected = 0;
  let paymentCount = 0;
  let newBalanceAdded = 0;
  let negativeAdjustments = 0;
  let netChangeSinceStart = 0;

  for (const ev of eventsSinceStart) {
    if (ev.eventType === "payment") {
      netChangeSinceStart = roundInr(netChangeSinceStart - roundInr(ev.amount));
    } else if (ev.eventType === "opening_balance" || ev.eventType === "balance_adjustment") {
      netChangeSinceStart = roundInr(netChangeSinceStart + roundInr(ev.amount));
    }
  }

  const openingBalance = roundInr(Math.max(0, currentClosingBalance - netChangeSinceStart));

  // Rep attribution map using event-time assignedToId/assignedToName snapshot
  const repMap = new Map();
  const ensureRep = (id, name) => {
    const key = String(id || "Unassigned");
    if (!repMap.has(key)) {
      repMap.set(key, {
        repId: key,
        repName: name || userNameMap.get(key) || key,
        amountCollected: 0,
        paymentCount: 0,
        newBalanceAdded: 0,
        followupsCompleted: 0,
        followupsOverdue: 0,
        reached: 0,
        unreachable: 0,
        noResponse: 0,
        promisesMade: 0,
        promisesFulfilled: 0,
        promisesMissed: 0,
      });
    }
    return repMap.get(key);
  };

  let reachedCount = 0;
  let unreachableCount = 0;
  let noResponseCount = 0;
  let promisesMadeCount = 0;

  for (const ev of periodActivities) {
    const repRow = ensureRep(ev.assignedToId, ev.assignedToName);
    if (ev.eventType === "payment") {
      const amt = roundInr(ev.amount);
      amountCollected = roundInr(amountCollected + amt);
      paymentCount += 1;
      repRow.amountCollected = roundInr(repRow.amountCollected + amt);
      repRow.paymentCount += 1;
    } else if (ev.eventType === "opening_balance" || ev.eventType === "balance_adjustment") {
      const amt = roundInr(ev.amount);
      if (amt > 0) {
        newBalanceAdded = roundInr(newBalanceAdded + amt);
        repRow.newBalanceAdded = roundInr(repRow.newBalanceAdded + amt);
      } else {
        negativeAdjustments = roundInr(negativeAdjustments + Math.abs(amt));
      }
    }

    if (ev.outcome === "customer_unreachable") {
      unreachableCount += 1;
      repRow.unreachable += 1;
    } else if (ev.outcome === "no_response") {
      noResponseCount += 1;
      repRow.noResponse += 1;
    } else if (
      ev.outcome === "reminder_sent" ||
      ev.outcome === "payment_promised" ||
      ev.outcome === "partial_payment_received" ||
      ev.outcome === "paid" ||
      ev.outcome === "legal_escalation"
    ) {
      reachedCount += 1;
      repRow.reached += 1;
    }

    if (ev.outcome === "payment_promised" || ev.eventType === "promise") {
      promisesMadeCount += 1;
      repRow.promisesMade += 1;
    }
  }

  // Follow-ups completed & overdue in period
  const startYmd = start.toISOString().slice(0, 10);
  const endYmd = end.toISOString().slice(0, 10);
  const todayYmd = new Date().toISOString().slice(0, 10);

  const followupFilter = {
    isCollection: true,
    date: { $gte: startYmd, $lte: endYmd },
  };
  if (!isAllReps && effectiveRepId) {
    followupFilter.assignedToId = effectiveRepId;
  }

  const periodFollowups = await FollowupModel.find(followupFilter).lean();
  let followupsCompleted = 0;
  let followupsOverdue = 0;

  for (const fu of periodFollowups) {
    const repRow = ensureRep(fu.assignedToId || "Unassigned", fu.assignedToName || "Unassigned");
    if (fu.done) {
      followupsCompleted += 1;
      repRow.followupsCompleted += 1;
    } else if (fu.date && fu.date < todayYmd) {
      followupsOverdue += 1;
      repRow.followupsOverdue += 1;
    }
  }

  // Promised payments due, fulfilled, or missed in period
  const paymentsByLead = new Map();
  for (const ev of periodActivities) {
    if (ev.eventType === "payment") {
      const lid = String(ev.leadId);
      paymentsByLead.set(lid, roundInr((paymentsByLead.get(lid) || 0) + roundInr(ev.amount)));
    }
  }

  let promisedDue = 0;
  let promisedFulfilled = 0;
  let promisedMissed = 0;

  for (const lead of filteredLeads) {
    const s = lead._snap;
    if (s.promisedPaymentDate) {
      const pYmd = new Date(s.promisedPaymentDate).toISOString().slice(0, 10);
      if (pYmd >= startYmd && pYmd <= endYmd) {
        promisedDue += 1;
        const paidInPeriod = paymentsByLead.get(String(lead._id)) || 0;
        const repSnap = s.assignedToSnapshot || String(lead.assignedTo || "Unassigned");
        const repRow = ensureRep(repSnap, userNameMap.get(repSnap) || repSnap);
        const promisedAmt = roundInr(s.promisedPaymentAmount || 0);
        if (s.outstandingBalance <= 0 || (promisedAmt > 0 && paidInPeriod >= promisedAmt)) {
          promisedFulfilled += 1;
          repRow.promisesFulfilled += 1;
        } else if (pYmd < todayYmd) {
          promisedMissed += 1;
          repRow.promisesMissed += 1;
        }
      }
    }
  }

  const denominator = roundInr(openingBalance + newBalanceAdded);
  const collectionRate =
    denominator > 0 ? roundInr((amountCollected / denominator) * 100) : null;

  return {
    period: {
      dateRange,
      label: periodLabel,
      from: startYmd,
      to: endYmd,
    },
    filters: {
      repId: effectiveRepId || "all",
      status,
      agingBucket,
    },
    kpis: {
      openingBalance,
      newBalanceAdded,
      negativeAdjustments,
      amountCollected,
      paymentCount,
      closingBalance: currentClosingBalance,
      customersWithOutstanding,
      totalCustomersTracked: filteredLeads.length,
      collectionRate, // null => display "N/A"
      collectionRateDisplay: collectionRate === null ? "N/A" : `${collectionRate.toFixed(1)}%`,
      collectionRateDenominator: denominator,
    },
    followups: {
      completed: followupsCompleted,
      overdue: followupsOverdue,
      totalInPeriod: periodFollowups.length,
      reached: reachedCount,
      unreachable: unreachableCount,
      noResponse: noResponseCount,
    },
    promises: {
      due: promisedDue,
      fulfilled: promisedFulfilled,
      missed: promisedMissed,
      madeInPeriod: promisesMadeCount,
    },
    agingBuckets: AGING_BUCKETS.map((b) => agingBucketStats[b.key]),
    representatives: Array.from(repMap.values()).sort(
      (a, b) => b.amountCollected - a.amountCollected
    ),
    definitions: METRIC_DEFINITIONS,
    statusOptions: COLLECTION_STATUSES,
  };
};
