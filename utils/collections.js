export const AGING_BUCKETS = [
  { key: "0_30", label: "0–30 days", minDays: 0, maxDays: 30, order: 1 },
  { key: "31_60", label: "31–60 days", minDays: 31, maxDays: 60, order: 2 },
  { key: "61_90", label: "61–90 days", minDays: 61, maxDays: 90, order: 3 },
  { key: "91_120", label: "91–120 days", minDays: 91, maxDays: 120, order: 4 },
  { key: "121_150", label: "121–150 days", minDays: 121, maxDays: 150, order: 5 },
  { key: "151_180", label: "151–180 days", minDays: 151, maxDays: 180, order: 6 },
  { key: "over_180", label: "Over 180 days", minDays: 181, maxDays: null, order: 7 },
];

export const AGING_BUCKET_KEYS = AGING_BUCKETS.map((b) => b.key);

// Oldest outstanding bucket first for default FIFO payment allocation
export const AGING_BUCKETS_OLDEST_FIRST = [
  "over_180",
  "151_180",
  "121_150",
  "91_120",
  "61_90",
  "31_60",
  "0_30",
];

export const AGING_BUCKET_LABEL_MAP = Object.fromEntries(
  AGING_BUCKETS.map((b) => [b.key, b.label])
);

export const COLLECTION_STATUSES = [
  { key: "current", label: "Current", color: "#10B981" },
  { key: "overdue", label: "Overdue", color: "#F59E0B" },
  { key: "follow_up", label: "Follow-Up In Progress", color: "#3B82F6" },
  { key: "promised", label: "Payment Promised", color: "#6366F1" },
  { key: "partial_paid", label: "Partially Paid", color: "#0EA5E9" },
  { key: "paid", label: "Paid", color: "#059669" },
  { key: "disputed", label: "Disputed", color: "#EC4899" },
  { key: "legal_notice", label: "Legal Notice", color: "#EA580C" },
  { key: "legal_escalation", label: "Legal Escalation", color: "#DC2626" },
  { key: "written_off", label: "Written Off", color: "#64748B" },
];

export const COLLECTION_STATUS_KEYS = COLLECTION_STATUSES.map((s) => s.key);

export const COLLECTION_CHANNELS = [
  { key: "call", label: "Call" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "sms", label: "SMS" },
  { key: "other", label: "Other" },
];

export const COLLECTION_CHANNEL_KEYS = COLLECTION_CHANNELS.map((c) => c.key);

export const COLLECTION_OUTCOMES = [
  { key: "reminder_sent", label: "Reminder Sent" },
  { key: "customer_unreachable", label: "Customer Unreachable" },
  { key: "no_response", label: "No Response" },
  { key: "payment_promised", label: "Payment Promised" },
  { key: "partial_payment_received", label: "Partial Payment Received" },
  { key: "paid", label: "Paid" },
  { key: "legal_escalation", label: "Legal Escalation" },
];

export const COLLECTION_OUTCOME_KEYS = COLLECTION_OUTCOMES.map((o) => o.key);

export const PAYMENT_METHODS = [
  { key: "upi", label: "UPI" },
  { key: "neft", label: "NEFT" },
  { key: "rtgs", label: "RTGS" },
  { key: "imps", label: "IMPS" },
  { key: "bank_transfer", label: "Bank Transfer" },
  { key: "cash", label: "Cash" },
  { key: "cheque", label: "Cheque" },
  { key: "card", label: "Card" },
  { key: "other", label: "Other" },
];

export const roundInr = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
};

export const createEmptyBucketBalances = () => ({
  "0_30": 0,
  "31_60": 0,
  "61_90": 0,
  "91_120": 0,
  "121_150": 0,
  "151_180": 0,
  over_180: 0,
});

export const normalizeBucketBalances = (input = {}) => {
  const result = createEmptyBucketBalances();
  if (!input || typeof input !== "object") return result;
  for (const key of AGING_BUCKET_KEYS) {
    const raw = input[key];
    const num = roundInr(raw);
    result[key] = num > 0 ? num : 0;
  }
  return result;
};

export const sumBucketBalances = (buckets = {}) => {
  let total = 0;
  for (const key of AGING_BUCKET_KEYS) {
    total += roundInr(buckets?.[key] || 0);
  }
  return roundInr(total);
};

export const getOldestNonZeroBucket = (buckets = {}) => {
  for (const key of AGING_BUCKETS_OLDEST_FIRST) {
    if (roundInr(buckets?.[key] || 0) > 0) {
      return key;
    }
  }
  return null;
};

export const normalizeAgingBucketKey = (raw) => {
  if (!raw) return null;
  const s = String(raw)
    .trim()
    .toLowerCase()
    .replace(/[–—]/g, "-")
    .replace(/\s*days?\s*/gi, "")
    .replace(/\s+/g, "");

  if (!s) return null;
  if (AGING_BUCKET_KEYS.includes(s)) return s;
  if (["0-30", "0to30", "0_30", "<=30", "0-30d"].includes(s)) return "0_30";
  if (["31-60", "31to60", "31_60", "30-60"].includes(s)) return "31_60";
  if (["61-90", "61to90", "61_90", "60-90"].includes(s)) return "61_90";
  if (["91-120", "91to120", "91_120", "90-120"].includes(s)) return "91_120";
  if (["121-150", "121to150", "121_150", "120-150"].includes(s)) return "121_150";
  if (["151-180", "151to180", "151_180", "150-180"].includes(s)) return "151_180";
  if (
    [
      ">180",
      "180+",
      "181+",
      "over180",
      "over_180",
      "above180",
      "morethan180",
      ">180d",
    ].includes(s)
  ) {
    return "over_180";
  }
  return null;
};

export const normalizeCollectionStatus = (raw) => {
  if (!raw) return "current";
  const s = String(raw)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (COLLECTION_STATUS_KEYS.includes(s)) return s;
  if (["open", "pending", "due", "unpaid"].includes(s)) return "overdue";
  if (
    [
      "followup",
      "in_progress",
      "contacted",
      "reminder_sent",
      "no_response",
      "customer_unreachable",
      "unreachable",
    ].includes(s)
  )
    return "follow_up";
  if (
    [
      "promise",
      "promise_to_pay",
      "ptp",
      "promised_to_pay",
      "payment_promised",
    ].includes(s)
  )
    return "promised";
  if (
    [
      "partial",
      "partially_paid",
      "part_paid",
      "partial_payment_received",
      "partial_payment",
    ].includes(s)
  )
    return "partial_paid";
  if (["settled", "closed", "cleared", "fully_paid", "complete"].includes(s))
    return "paid";
  if (["dispute", "on_hold"].includes(s)) return "disputed";
  if (
    ["legal", "legal_action", "escalated", "court", "recovery"].includes(s)
  )
    return "legal_escalation";
  if (
    ["notice", "notice_sent", "demand_notice", "legal_review"].includes(s)
  )
    return "legal_notice";
  if (["write_off", "writeoff", "bad_debt"].includes(s)) return "written_off";
  return "overdue";
};

/**
 * Computes aging bucket from an exact overdue-since date vs current/reference date.
 * Returns null if date is missing or invalid.
 */
export const calculateBucketFromDate = (overdueSinceDate, asOfDate = new Date()) => {
  if (!overdueSinceDate) return null;
  const start = new Date(overdueSinceDate);
  if (Number.isNaN(start.getTime())) return null;
  const end = new Date(asOfDate);
  if (Number.isNaN(end.getTime())) return null;

  const startUtc = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  const endUtc = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  const diffDays = Math.floor((endUtc - startUtc) / (1000 * 60 * 60 * 24));

  if (diffDays <= 30) return "0_30";
  if (diffDays <= 60) return "31_60";
  if (diffDays <= 90) return "61_90";
  if (diffDays <= 120) return "91_120";
  if (diffDays <= 150) return "121_150";
  if (diffDays <= 180) return "151_180";
  return "over_180";
};

/**
 * Returns days overdue when overdueSinceDate exists, otherwise null.
 */
export const calculateDaysOverdue = (overdueSinceDate, asOfDate = new Date()) => {
  if (!overdueSinceDate) return null;
  const start = new Date(overdueSinceDate);
  if (Number.isNaN(start.getTime())) return null;
  const end = new Date(asOfDate);
  const startUtc = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  const endUtc = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  return Math.max(0, Math.floor((endUtc - startUtc) / (1000 * 60 * 60 * 24)));
};

/**
 * Resolves effective aging bucket and mode without inventing exact dates for manual buckets.
 */
export const resolveEffectiveAging = (collection = {}, asOfDate = new Date()) => {
  const c = collection || {};
  const buckets = normalizeBucketBalances(c.bucketBalances);
  const hasBuckets = Boolean(c.useBucketBalances) || sumBucketBalances(buckets) > 0;

  if (c.overdueSinceDate) {
    const computedBucket = calculateBucketFromDate(c.overdueSinceDate, asOfDate);
    if (computedBucket) {
      return {
        agingMode: "auto",
        agingBucket: computedBucket,
        agingBucketLabel: AGING_BUCKET_LABEL_MAP[computedBucket] || computedBucket,
        daysOverdue: calculateDaysOverdue(c.overdueSinceDate, asOfDate),
        isManual: false,
      };
    }
  }

  if (c.manualAgingBucket && AGING_BUCKET_KEYS.includes(c.manualAgingBucket)) {
    return {
      agingMode: "manual",
      agingBucket: c.manualAgingBucket,
      agingBucketLabel: AGING_BUCKET_LABEL_MAP[c.manualAgingBucket] || c.manualAgingBucket,
      daysOverdue: null,
      isManual: true,
    };
  }

  if (c.agingBucket && AGING_BUCKET_KEYS.includes(c.agingBucket)) {
    return {
      agingMode: "manual",
      agingBucket: c.agingBucket,
      agingBucketLabel: AGING_BUCKET_LABEL_MAP[c.agingBucket] || c.agingBucket,
      daysOverdue: null,
      isManual: true,
    };
  }

  if (hasBuckets) {
    const oldest = getOldestNonZeroBucket(buckets);
    if (oldest) {
      return {
        agingMode: c.agingMode === "auto" ? "auto" : "manual",
        agingBucket: oldest,
        agingBucketLabel: AGING_BUCKET_LABEL_MAP[oldest] || oldest,
        daysOverdue: null,
        isManual: c.agingMode !== "auto",
      };
    }
  }

  return {
    agingMode: "unset",
    agingBucket: null,
    agingBucketLabel: "Not Set",
    daysOverdue: null,
    isManual: false,
  };
};

/**
 * Allocates a payment across aging buckets.
 * Default: oldest outstanding bucket first (FIFO).
 * Custom: validates non-negative amounts, no over-deduction per bucket, exact sum match.
 */
export const allocatePaymentToBuckets = (
  currentBuckets = {},
  paymentAmount,
  customAllocation = null
) => {
  const before = normalizeBucketBalances(currentBuckets);
  const amount = roundInr(paymentAmount);
  const totalBefore = sumBucketBalances(before);

  if (amount <= 0) {
    throw new Error("Payment amount must be greater than zero.");
  }

  const allocation = createEmptyBucketBalances();
  const after = { ...before };

  if (customAllocation && typeof customAllocation === "object") {
    let allocatedSum = 0;
    for (const key of AGING_BUCKET_KEYS) {
      const alloc = roundInr(customAllocation[key] || 0);
      if (alloc < 0) {
        throw new Error(`Allocation for ${AGING_BUCKET_LABEL_MAP[key]} cannot be negative.`);
      }
      if (alloc > roundInr(before[key] || 0) + 0.001) {
        throw new Error(
          `Allocation for ${AGING_BUCKET_LABEL_MAP[key]} (₹${alloc}) exceeds bucket balance (₹${before[key]}).`
        );
      }
      allocation[key] = alloc;
      after[key] = roundInr(Math.max(0, before[key] - alloc));
      allocatedSum = roundInr(allocatedSum + alloc);
    }

    if (Math.abs(allocatedSum - amount) > 0.01 && allocatedSum > 0) {
      throw new Error(
        `Custom bucket allocation total (₹${allocatedSum}) must equal payment amount (₹${amount}).`
      );
    }
    const totalAfter = sumBucketBalances(after);
    return {
      allocation,
      bucketBalancesBefore: before,
      bucketBalancesAfter: after,
      totalBefore,
      totalAfter,
      remainingUnallocated: roundInr(Math.max(0, amount - allocatedSum)),
    };
  }

  // Default FIFO: oldest bucket first
  let remaining = amount;
  for (const key of AGING_BUCKETS_OLDEST_FIRST) {
    if (remaining <= 0) break;
    const avail = roundInr(after[key] || 0);
    if (avail <= 0) continue;
    const take = roundInr(Math.min(avail, remaining));
    allocation[key] = take;
    after[key] = roundInr(avail - take);
    remaining = roundInr(remaining - take);
  }

  return {
    allocation,
    bucketBalancesBefore: before,
    bucketBalancesAfter: after,
    totalBefore,
    totalAfter: sumBucketBalances(after),
    remainingUnallocated: remaining,
  };
};

/**
 * Formats a clean collection snapshot enriched with dynamic aging resolution.
 */
export const formatCollectionSnapshot = (lead, asOfDate = new Date()) => {
  const raw = lead?.collection || {};
  const bucketBalances = normalizeBucketBalances(raw.bucketBalances);
  const bucketTotal = sumBucketBalances(bucketBalances);
  const useBucketBalances = Boolean(raw.useBucketBalances) || bucketTotal > 0;
  const outstandingBalance = useBucketBalances
    ? bucketTotal
    : roundInr(raw.outstandingBalance || 0);
  const aging = resolveEffectiveAging(
    { ...raw, bucketBalances, useBucketBalances },
    asOfDate
  );

  return {
    enabled: Boolean(raw.enabled || outstandingBalance > 0 || raw.overdueSinceDate || raw.manualAgingBucket || raw.agingBucket),
    outstandingBalance,
    currency: "INR",
    useBucketBalances,
    bucketBalances,
    bucketTotal,
    agingMode: aging.agingMode,
    agingBucket: aging.agingBucket,
    agingBucketLabel: aging.agingBucketLabel,
    isManualAging: aging.isManual,
    daysOverdue: aging.daysOverdue,
    overdueSinceDate: raw.overdueSinceDate || null,
    manualAgingBucket: raw.manualAgingBucket || null,
    status: raw.status || (outstandingBalance > 0 ? "overdue" : "current"),
    legalStatus: raw.legalStatus || "",
    lastPaymentDate: raw.lastPaymentDate || null,
    lastPaymentAmount: roundInr(raw.lastPaymentAmount || 0),
    totalCollected: roundInr(raw.totalCollected || 0),
    promisedPaymentDate: raw.promisedPaymentDate || null,
    promisedPaymentAmount: roundInr(raw.promisedPaymentAmount || 0),
    latestNote: raw.latestNote || "",
    latestNoteAt: raw.latestNoteAt || null,
    nextFollowUpDate: raw.nextFollowUpDate || "",
    assignedToSnapshot: raw.assignedToSnapshot || "",
    updatedAt: raw.updatedAt || null,
  };
};

export const METRIC_DEFINITIONS = {
  openingBalance:
    "Total outstanding balance at the start of the selected period, reconstructed from current balances minus net recorded changes (additions, adjustments, and payments) since period start.",
  newBalanceAdded:
    "Total positive balance additions recorded during the selected period (opening balances and positive adjustments).",
  amountCollected:
    "Sum of all payment amounts recorded during the selected period. Partial payments are summed by individual payment transaction to prevent double-counting.",
  closingBalance:
    "Total outstanding balance at the end of the selected period across matching customers.",
  collectionRate:
    "Amount Collected divided by (Opening Balance + New Balance Added). Displays N/A when the denominator is zero.",
  customersWithOutstanding:
    "Count of distinct customers whose current outstanding balance is greater than ₹0.",
  representativeAttribution:
    "Payments and collection activities are attributed to the representative assigned to the customer at the time the event was recorded, so historical reports stay accurate even if the customer is later reassigned.",
  agingClassification:
    "Auto aging is dynamically calculated from the customer's exact overdue-since date. Manual aging is a starting bucket supplied without an exact overdue date and does not auto-age.",
};
