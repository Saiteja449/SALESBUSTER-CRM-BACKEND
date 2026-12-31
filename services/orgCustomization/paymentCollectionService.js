import {
  resolveLeadStatus,
  syncCustomFieldValuesSafe,
  logLeadActivitySafe,
} from "./leadConfigResolver.js";
import { getCustomFieldValuesMap } from "../customFields/customFieldValueService.js";

// Oldest-first FIFO ordering for AR ageing buckets
export const AGEING_BUCKETS_FIFO = [
  "ageing_over_180",
  "ageing_150_180",
  "ageing_120_150",
  "ageing_90_120",
  "ageing_60_90",
  "ageing_30_60",
  "ageing_0_30",
];

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Pure helper computing bucket deductions for a payment amount.
 * - targetBucket === "fifo": deducts from oldest bucket (>180) down to newest (0-30).
 * - targetBucket === "on_account": adds entire amount to on_account credit.
 * - specific bucket key: deducts from that bucket first, then overflows FIFO, then excess to on_account.
 */
export function computeFifoBucketDeductions(currentFields = {}, rawAmount = 0, targetBucket = "fifo") {
  const amount = round2(rawAmount);
  if (amount <= 0) {
    throw new Error("Payment amount must be greater than 0.");
  }

  const updatedBuckets = {};
  for (const b of AGEING_BUCKETS_FIFO) {
    updatedBuckets[b] = Math.max(0, round2(currentFields[b] || 0));
  }
  let onAccount = Math.max(0, round2(currentFields.on_account || 0));

  const deductions = [];
  let remaining = amount;

  if (targetBucket === "on_account") {
    onAccount = round2(onAccount + amount);
    deductions.push({ bucket: "on_account", amount });
    remaining = 0;
  } else {
    const order =
      targetBucket && AGEING_BUCKETS_FIFO.includes(targetBucket)
        ? [targetBucket, ...AGEING_BUCKETS_FIFO.filter((b) => b !== targetBucket)]
        : AGEING_BUCKETS_FIFO;

    for (const bucket of order) {
      if (remaining <= 0) break;
      const available = updatedBuckets[bucket];
      if (available <= 0) continue;
      const take = round2(Math.min(available, remaining));
      updatedBuckets[bucket] = round2(available - take);
      deductions.push({ bucket, amount: take });
      remaining = round2(remaining - take);
    }
  }

  let excessToOnAccount = 0;
  if (remaining > 0) {
    excessToOnAccount = remaining;
    onAccount = round2(onAccount + remaining);
    deductions.push({ bucket: "on_account", amount: remaining });
  }

  const bucketsSum = round2(
    Object.values(updatedBuckets).reduce((acc, v) => acc + v, 0)
  );
  const computedBalance = Math.max(0, round2(bucketsSum - onAccount));

  return {
    updatedBuckets,
    onAccount,
    deductions,
    excessToOnAccount,
    computedBalance,
  };
}

/**
 * Records a payment collected on a lead, deducts from target/ageing buckets,
 * appends immutable CrmPaymentEntry + CrmLeadActivity, and updates status/dealValue.
 */
export async function recordLeadPayment({
  tenantModels = {},
  organization = null,
  leadId,
  payload = {},
  user = null,
}) {
  const orgId = organization?._id || organization;
  const amount = round2(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Payment amount must be a positive number.");
  }

  const lead = await tenantModels.Lead.findById(leadId);
  if (!lead) {
    const err = new Error("Lead not found.");
    err.statusCode = 404;
    throw err;
  }

  let currentFields = {};
  if (tenantModels.CrmFieldValue) {
    try {
      const cfMap = await getCustomFieldValuesMap(tenantModels, orgId, "leads", [lead._id]);
      currentFields = cfMap.get(String(lead._id)) || {};
    } catch {
      currentFields = {};
    }
  }

  const previousBalance = round2(
    currentFields.final_outstanding ?? lead.dealValue ?? 0
  );
  const hasBuckets = AGEING_BUCKETS_FIFO.some((b) => Number(currentFields[b] || 0) > 0);

  const targetBucket = String(payload.targetBucket || "fifo").trim();
  let result;
  let newBalance;

  if (hasBuckets) {
    result = computeFifoBucketDeductions(currentFields, amount, targetBucket);
    newBalance = result.computedBalance;
  } else {
    newBalance = Math.max(0, round2(previousBalance - amount));
    result = {
      updatedBuckets: {},
      onAccount: Math.max(0, round2(currentFields.on_account || 0)),
      deductions: [{ bucket: "balance", amount: Math.min(amount, previousBalance || amount) }],
      excessToOnAccount: 0,
      computedBalance: newBalance,
    };
  }

  const prevCollected = round2(currentFields.total_collected || 0);
  const totalCollected = round2(prevCollected + amount);
  const collectedAt = payload.collectedAt ? new Date(payload.collectedAt) : new Date();
  const collectedDateStr = collectedAt.toISOString().slice(0, 10);

  // Update custom fields (existing CrmFieldValue)
  const cfUpdates = {
    ...result.updatedBuckets,
    final_outstanding: newBalance,
    last_payment_amount: amount,
    last_payment_date: collectedDateStr,
    total_collected: totalCollected,
  };
  if (hasBuckets || targetBucket === "on_account") {
    cfUpdates.on_account = result.onAccount;
  }
  await syncCustomFieldValuesSafe({
    tenantModels,
    organizationId: orgId,
    leadId: lead._id,
    values: cfUpdates,
    source: "payment",
    userId: user?._id || user?.id || null,
    userName: user?.name || "User",
  });

  // Update lead balance & auto-status (unless caller explicitly opts out)
  lead.dealValue = newBalance;
  let nextStatusLabel = lead.status;
  if (payload.autoUpdateStatus !== false) {
    const desired = newBalance <= 0 ? "Fully Paid" : "Partial Payment";
    const resolved = await resolveLeadStatus(tenantModels, organization, desired);
    if (resolved.matched) {
      lead.status = resolved.status;
      lead.statusKey = resolved.statusKey;
      lead.statusCategory = resolved.statusCategory;
      nextStatusLabel = resolved.status;
    }
  }
  if (payload.nextFollowUpDate) {
    lead.nextFollowUp = String(payload.nextFollowUpDate).trim();
  }
  lead.lastActivity = new Date();
  await lead.save();

  // Log immutable payment entry directly in existing CrmLeadActivity (zero new models)
  const modeLabel = String(payload.mode || "upi").replace(/_/g, " ").toUpperCase();
  const refText = payload.reference ? ` · Ref ${payload.reference}` : "";
  const activity = await logLeadActivitySafe({
    tenantModels,
    organizationId: orgId,
    leadId: lead._id,
    eventType: "payment_collected",
    title: `Payment Collected: ₹${amount.toLocaleString("en-IN")} (${modeLabel})`,
    summary: `Balance: ₹${previousBalance.toLocaleString("en-IN")} → ₹${newBalance.toLocaleString("en-IN")}${refText}${payload.remarks ? ` — ${payload.remarks}` : ""}`,
    source: "payment",
    actorId: user?._id || user?.id || null,
    actorName: user?.name || "User",
    metadata: {
      amount,
      type: payload.type || "payment",
      mode: payload.mode || "upi",
      reference: String(payload.reference || "").trim(),
      collectedAt: collectedAt.toISOString(),
      targetBucket,
      bucketDeductions: result.deductions,
      previousBalance,
      newBalance,
      remarks: String(payload.remarks || "").trim(),
    },
  });

  const entry = {
    id: activity?._id ? String(activity._id) : `pay_${Date.now()}`,
    amount,
    type: payload.type || "payment",
    mode: payload.mode || "upi",
    reference: String(payload.reference || "").trim(),
    collectedAt,
    targetBucket,
    bucketDeductions: result.deductions,
    previousBalance,
    newBalance,
    remarks: String(payload.remarks || "").trim(),
    recordedByName: user?.name || "User",
  };

  // Optional follow-up scheduling
  if (payload.nextFollowUpDate && tenantModels.Followup) {
    await tenantModels.Followup.create({
      leadId: lead._id,
      leadName: lead.name || lead.phone || "Lead",
      type: "Call",
      date: String(payload.nextFollowUpDate).trim(),
      time: payload.nextFollowUpTime || "11:00 AM",
      priority: "Medium",
      notes: payload.remarks || `Follow-up after collecting ₹${amount.toLocaleString("en-IN")}`,
      author: user?.name || "User",
      done: false,
    }).catch(() => {});
  }

  return {
    payment: entry,
    summary: {
      previousBalance,
      newBalance,
      totalCollected,
      status: nextStatusLabel,
      bucketDeductions: result.deductions,
    },
    lead,
  };
}
