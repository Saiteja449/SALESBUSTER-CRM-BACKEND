import mongoose from "mongoose";
import * as XLSX from "xlsx";
import fs from "fs";
import Lead from "../models/Lead.js";
import Followup from "../models/Followup.js";
import User from "../models/User.js";
import CollectionActivity from "../models/CollectionActivity.js";
import { getMasterModels } from "../services/tenantManager.js";
import {
  AGING_BUCKETS,
  AGING_BUCKET_KEYS,
  COLLECTION_CHANNELS,
  COLLECTION_OUTCOMES,
  COLLECTION_STATUSES,
  METRIC_DEFINITIONS,
  PAYMENT_METHODS,
  allocatePaymentToBuckets,
  createEmptyBucketBalances,
  formatCollectionSnapshot,
  normalizeBucketBalances,
  resolveEffectiveAging,
  roundInr,
  sumBucketBalances,
} from "../utils/collections.js";
import {
  buildCollectionPerformanceReport,
  buildCollectionsImportPreview,
  canAccessLeadCollection,
  canModifyBalance,
  parseDateSafe,
  resolveRepSnapshot,
} from "../services/collectionService.js";
import { toInternationalPhone } from "../utils/phoneUtils.js";

const getModels = (req) => ({
  LeadModel: req?.tenantModels?.Lead || Lead,
  FollowupModel: req?.tenantModels?.Followup || Followup,
  UserModel: req?.tenantModels?.User || User,
  CollectionActivityModel:
    req?.tenantModels?.CollectionActivity ||
    mongoose.models.CollectionActivity ||
    CollectionActivity,
});

const getActor = (req) => ({
  id: String(req.user?._id || req.user?.id || ""),
  name: req.user?.name || req.user?.email || "Unknown User",
  role: req.user?.role || "",
});

/**
 * GET /api/collections/meta
 */
export const getCollectionsMeta = async (req, res) => {
  const settings = req.organization?.collectionsSettings || {
    enabled: false,
    enableCollectionOnlyReports: false,
  };
  return res.status(200).json({
    success: true,
    agingBuckets: AGING_BUCKETS,
    collectionStatuses: COLLECTION_STATUSES,
    channels: COLLECTION_CHANNELS,
    outcomes: COLLECTION_OUTCOMES,
    paymentMethods: PAYMENT_METHODS,
    definitions: METRIC_DEFINITIONS,
    settings,
    permissions: {
      canModifyBalance: canModifyBalance(req.user),
      canImport: canModifyBalance(req.user),
      canConfigure: canModifyBalance(req.user),
    },
  });
};

/**
 * GET /api/collections/settings
 */
export const getCollectionsSettings = async (req, res) => {
  const settings = req.organization?.collectionsSettings || {
    enabled: false,
    enableCollectionOnlyReports: false,
  };
  return res.status(200).json({ success: true, settings });
};

/**
 * PUT /api/collections/settings
 */
export const updateCollectionsSettings = async (req, res) => {
  if (!canModifyBalance(req.user)) {
    return res.status(403).json({
      success: false,
      message: "Only managers or administrators can update collection settings.",
    });
  }
  try {
    const orgId = req.organization?._id || req.user?.organizationId;
    if (!orgId) {
      return res.status(400).json({ success: false, message: "Organization context required." });
    }
    const { enabled, enableCollectionOnlyReports } = req.body || {};
    const update = {};
    if (typeof enabled === "boolean") update["collectionsSettings.enabled"] = enabled;
    if (typeof enableCollectionOnlyReports === "boolean") {
      update["collectionsSettings.enableCollectionOnlyReports"] = enableCollectionOnlyReports;
    }
    const { Organization } = getMasterModels();
    const updated = await Organization.findByIdAndUpdate(
      orgId,
      { $set: update },
      { returnDocument: "after" }
    ).select("collectionsSettings");
    return res.status(200).json({
      success: true,
      settings: updated?.collectionsSettings || {
        enabled: false,
        enableCollectionOnlyReports: false,
      },
    });
  } catch (err) {
    console.error("[Collections] updateCollectionsSettings error:", err);
    return res.status(500).json({ success: false, message: "Failed to update collection settings." });
  }
};

/**
 * GET /api/collections/leads/:leadId
 */
export const getCustomerCollectionDetails = async (req, res) => {
  try {
    const { LeadModel, CollectionActivityModel, FollowupModel, UserModel } = getModels(req);
    const { leadId } = req.params;

    const lead = await LeadModel.findById(leadId).lean();
    if (!lead) {
      return res.status(404).json({ success: false, message: "Customer not found." });
    }
    if (!canAccessLeadCollection(lead, req.user)) {
      return res.status(403).json({
        success: false,
        message: "Access forbidden: You are not assigned to this customer.",
      });
    }

    const collection = formatCollectionSnapshot(lead);
    const rep = await resolveRepSnapshot(UserModel, lead.assignedTo);

    const [activities, followups] = await Promise.all([
      CollectionActivityModel.find({ leadId: lead._id })
        .sort({ eventDate: -1, createdAt: -1 })
        .limit(250)
        .lean(),
      FollowupModel.find({ leadId: lead._id, isCollection: true })
        .sort({ date: -1, createdAt: -1 })
        .limit(100)
        .lean(),
    ]);

    return res.status(200).json({
      success: true,
      lead: {
        id: String(lead._id),
        name: lead.name || "",
        company: lead.company || "",
        phone: lead.phone || "",
        email: lead.email || "",
        salesStatus: lead.status || "New",
        assignedTo: lead.assignedTo || "Unassigned",
        assignedToName: rep.name,
        assignedToId: rep.id,
      },
      collection,
      activities: activities.map((a) => ({ ...a, id: String(a._id), leadId: String(a.leadId) })),
      followups: followups.map((f) => ({ ...f, id: String(f._id), leadId: String(f.leadId) })),
      permissions: {
        canModifyBalance: canModifyBalance(req.user),
        canRecordPayment: canAccessLeadCollection(lead, req.user),
      },
    });
  } catch (err) {
    console.error("[Collections] getCustomerCollectionDetails error:", err);
    return res.status(500).json({ success: false, message: "Failed to load collection details." });
  }
};

/**
 * PUT /api/collections/leads/:leadId
 * Updates collection details only — NEVER overwrites sales lead `status`.
 */
export const updateCustomerCollectionDetails = async (req, res) => {
  try {
    const { LeadModel, CollectionActivityModel, UserModel } = getModels(req);
    const { leadId } = req.params;
    const body = req.body || {};

    const lead = await LeadModel.findById(leadId);
    if (!lead) {
      return res.status(404).json({ success: false, message: "Customer not found." });
    }
    if (!canAccessLeadCollection(lead, req.user)) {
      return res.status(403).json({
        success: false,
        message: "Access forbidden: You are not assigned to this customer.",
      });
    }

    const actor = getActor(req);
    const rep = await resolveRepSnapshot(UserModel, lead.assignedTo);
    const current = formatCollectionSnapshot(lead);
    const balanceBefore = current.outstandingBalance;
    const statusBefore = current.status;
    const bucketsBefore = normalizeBucketBalances(current.bucketBalances);

    const next = {
      ...(lead.collection?.toObject ? lead.collection.toObject() : lead.collection || {}),
      enabled: true,
      currency: "INR",
      assignedToSnapshot: rep.id,
      updatedAt: new Date(),
    };

    const eventsToLog = [];

    // 1. Aging fields
    if (body.overdueSinceDate !== undefined) {
      if (body.overdueSinceDate === null || body.overdueSinceDate === "") {
        next.overdueSinceDate = null;
      } else {
        const parsed = parseDateSafe(body.overdueSinceDate);
        if (!parsed) {
          return res.status(400).json({ success: false, message: "Invalid overdue-since date." });
        }
        next.overdueSinceDate = parsed;
      }
    }
    if (body.manualAgingBucket !== undefined) {
      next.manualAgingBucket = body.manualAgingBucket || null;
    }

    // 2. Bucket balances & Outstanding balance (direct balance edits require manager/owner + reason)
    let balanceChanged = false;
    if (body.useBucketBalances !== undefined) {
      next.useBucketBalances = Boolean(body.useBucketBalances);
    }

    if (body.bucketBalances && typeof body.bucketBalances === "object") {
      const incomingBuckets = normalizeBucketBalances(body.bucketBalances);
      const newSum = sumBucketBalances(incomingBuckets);
      if (Math.abs(newSum - balanceBefore) > 0.01) {
        if (!canModifyBalance(req.user)) {
          return res.status(403).json({
            success: false,
            message: "Only managers or administrators can modify outstanding balances.",
          });
        }
        if (balanceBefore > 0 && (!body.adjustmentReason || body.adjustmentReason.trim().length < 3)) {
          return res.status(400).json({
            success: false,
            message: "A reason (min 3 characters) is required when changing the outstanding balance.",
          });
        }
        balanceChanged = true;
      }
      next.useBucketBalances = true;
      next.bucketBalances = incomingBuckets;
      next.outstandingBalance = newSum;
    } else if (body.outstandingBalance !== undefined) {
      const targetBal = roundInr(body.outstandingBalance);
      if (targetBal < 0) {
        return res.status(400).json({ success: false, message: "Outstanding balance cannot be negative." });
      }
      if (Math.abs(targetBal - balanceBefore) > 0.01) {
        if (!canModifyBalance(req.user)) {
          return res.status(403).json({
            success: false,
            message: "Only managers or administrators can modify outstanding balances.",
          });
        }
        if (balanceBefore > 0 && (!body.adjustmentReason || body.adjustmentReason.trim().length < 3)) {
          return res.status(400).json({
            success: false,
            message: "A reason (min 3 characters) is required when changing the outstanding balance.",
          });
        }
        balanceChanged = true;
        next.outstandingBalance = targetBal;
      }
    }

    const effectiveAging = resolveEffectiveAging(next);
    next.agingMode = effectiveAging.agingMode;
    next.agingBucket = effectiveAging.agingBucket;

    // 3. Status & legal status (separate from lead.status!)
    if (body.status !== undefined) {
      next.status = body.status;
    }
    if (body.legalStatus !== undefined) {
      next.legalStatus = body.legalStatus;
    }

    // 4. Promise & Note & Next Follow-up
    if (body.promisedPaymentDate !== undefined) {
      next.promisedPaymentDate = body.promisedPaymentDate
        ? parseDateSafe(body.promisedPaymentDate)
        : null;
    }
    if (body.promisedPaymentAmount !== undefined) {
      next.promisedPaymentAmount =
        body.promisedPaymentAmount === null ? 0 : roundInr(body.promisedPaymentAmount);
    }
    if (body.latestNote !== undefined && body.latestNote !== current.latestNote) {
      next.latestNote = body.latestNote;
      next.latestNoteAt = new Date();
      if (body.latestNote.trim()) {
        eventsToLog.push({
          eventType: "note",
          note: body.latestNote.trim(),
        });
      }
    }
    if (body.nextFollowUpDate !== undefined) {
      next.nextFollowUpDate = body.nextFollowUpDate || "";
    }

    lead.collection = next;
    await lead.save();

    const updatedSnap = formatCollectionSnapshot(lead);

    // Log append-only events
    if (balanceChanged) {
      const delta = roundInr(updatedSnap.outstandingBalance - balanceBefore);
      await CollectionActivityModel.create({
        leadId: lead._id,
        leadName: lead.name || "",
        leadPhone: lead.phone || "",
        eventType: balanceBefore === 0 && delta > 0 ? "opening_balance" : "balance_adjustment",
        amount: delta,
        balanceBefore,
        balanceAfter: updatedSnap.outstandingBalance,
        bucketBalancesBefore: bucketsBefore,
        bucketBalancesAfter: updatedSnap.bucketBalances,
        agingBucketSnapshot: updatedSnap.agingBucket,
        agingModeSnapshot: updatedSnap.agingMode,
        collectionStatusBefore: statusBefore,
        collectionStatusAfter: updatedSnap.status,
        reason: body.adjustmentReason || "Initial outstanding balance set",
        note: body.latestNote || "",
        assignedToId: rep.id,
        assignedToName: rep.name,
        recordedById: actor.id,
        recordedByName: actor.name,
        recordedByRole: actor.role,
        eventDate: new Date(),
      });
    }

    if (body.status !== undefined && body.status !== statusBefore) {
      await CollectionActivityModel.create({
        leadId: lead._id,
        leadName: lead.name || "",
        leadPhone: lead.phone || "",
        eventType: "status_change",
        balanceBefore: updatedSnap.outstandingBalance,
        balanceAfter: updatedSnap.outstandingBalance,
        agingBucketSnapshot: updatedSnap.agingBucket,
        agingModeSnapshot: updatedSnap.agingMode,
        collectionStatusBefore: statusBefore,
        collectionStatusAfter: updatedSnap.status,
        note: `Collection status changed from ${statusBefore} to ${updatedSnap.status}`,
        assignedToId: rep.id,
        assignedToName: rep.name,
        recordedById: actor.id,
        recordedByName: actor.name,
        recordedByRole: actor.role,
        eventDate: new Date(),
      });
    }

    if (
      (body.overdueSinceDate !== undefined || body.manualAgingBucket !== undefined) &&
      (effectiveAging.agingBucket !== current.agingBucket ||
        effectiveAging.agingMode !== current.agingMode)
    ) {
      await CollectionActivityModel.create({
        leadId: lead._id,
        leadName: lead.name || "",
        leadPhone: lead.phone || "",
        eventType: "aging_update",
        balanceBefore: updatedSnap.outstandingBalance,
        balanceAfter: updatedSnap.outstandingBalance,
        agingBucketSnapshot: updatedSnap.agingBucket,
        agingModeSnapshot: updatedSnap.agingMode,
        collectionStatusBefore: statusBefore,
        collectionStatusAfter: updatedSnap.status,
        note: `Aging updated to ${updatedSnap.agingBucketLabel} (${updatedSnap.agingMode})`,
        assignedToId: rep.id,
        assignedToName: rep.name,
        recordedById: actor.id,
        recordedByName: actor.name,
        recordedByRole: actor.role,
        eventDate: new Date(),
      });
    }

    for (const ev of eventsToLog) {
      await CollectionActivityModel.create({
        leadId: lead._id,
        leadName: lead.name || "",
        leadPhone: lead.phone || "",
        eventType: ev.eventType,
        balanceBefore: updatedSnap.outstandingBalance,
        balanceAfter: updatedSnap.outstandingBalance,
        agingBucketSnapshot: updatedSnap.agingBucket,
        agingModeSnapshot: updatedSnap.agingMode,
        collectionStatusBefore: statusBefore,
        collectionStatusAfter: updatedSnap.status,
        note: ev.note,
        assignedToId: rep.id,
        assignedToName: rep.name,
        recordedById: actor.id,
        recordedByName: actor.name,
        recordedByRole: actor.role,
        eventDate: new Date(),
      });
    }

    return res.status(200).json({
      success: true,
      collection: updatedSnap,
      message: "Collection details updated.",
    });
  } catch (err) {
    console.error("[Collections] updateCustomerCollectionDetails error:", err);
    return res.status(500).json({ success: false, message: "Failed to update collection details." });
  }
};

/**
 * POST /api/collections/leads/:leadId/payments
 * Records a payment against customer's total outstanding balance with FIFO/custom bucket allocation.
 */
export const recordPayment = async (req, res) => {
  try {
    const { LeadModel, CollectionActivityModel, UserModel } = getModels(req);
    const { leadId } = req.params;
    const {
      amount: rawAmount,
      paymentDate: rawPaymentDate,
      paymentMethod = "",
      referenceId = "",
      note = "",
      bucketAllocation = null,
      allowOverpaymentConfirmed = false,
      nextFollowUpDate,
      promisedPaymentDate,
      promisedPaymentAmount,
    } = req.body || {};

    const amount = roundInr(rawAmount);
    if (!amount || amount <= 0) {
      return res.status(400).json({
        success: false,
        message: "Payment amount must be greater than zero.",
      });
    }

    const lead = await LeadModel.findById(leadId);
    if (!lead) {
      return res.status(404).json({ success: false, message: "Customer not found." });
    }
    if (!canAccessLeadCollection(lead, req.user)) {
      return res.status(403).json({
        success: false,
        message: "Access forbidden: You are not assigned to this customer.",
      });
    }

    const current = formatCollectionSnapshot(lead);
    const balanceBefore = current.outstandingBalance;

    if (amount > balanceBefore + 0.001 && !allowOverpaymentConfirmed) {
      return res.status(409).json({
        success: false,
        code: "OVERPAYMENT_CONFIRMATION_REQUIRED",
        message: `Entered payment amount (₹${amount.toLocaleString("en-IN")}) exceeds the current outstanding balance (₹${balanceBefore.toLocaleString("en-IN")}). Please confirm or adjust the amount so the balance does not silently go negative.`,
        outstandingBalance: balanceBefore,
        enteredAmount: amount,
      });
    }

    const paymentDate = rawPaymentDate ? parseDateSafe(rawPaymentDate) || new Date() : new Date();
    const actor = getActor(req);
    const rep = await resolveRepSnapshot(UserModel, lead.assignedTo);

    let allocResult = {
      allocation: createEmptyBucketBalances(),
      bucketBalancesBefore: normalizeBucketBalances(current.bucketBalances),
      bucketBalancesAfter: normalizeBucketBalances(current.bucketBalances),
    };

    if (current.useBucketBalances && sumBucketBalances(current.bucketBalances) > 0) {
      try {
        allocResult = allocatePaymentToBuckets(
          current.bucketBalances,
          Math.min(amount, balanceBefore),
          bucketAllocation || null
        );
      } catch (allocErr) {
        return res.status(400).json({ success: false, message: allocErr.message });
      }
    }

    const newBalance = current.useBucketBalances
      ? sumBucketBalances(allocResult.bucketBalancesAfter)
      : roundInr(Math.max(0, balanceBefore - amount));

    const statusBefore = current.status;
    const statusAfter = newBalance <= 0 ? "paid" : "partial_paid";

    const next = {
      ...(lead.collection?.toObject ? lead.collection.toObject() : lead.collection || {}),
      enabled: true,
      currency: "INR",
      outstandingBalance: newBalance,
      bucketBalances: allocResult.bucketBalancesAfter,
      useBucketBalances: current.useBucketBalances,
      status: statusAfter,
      lastPaymentDate: paymentDate,
      lastPaymentAmount: amount,
      totalCollected: roundInr((current.totalCollected || 0) + amount),
      assignedToSnapshot: rep.id,
      updatedAt: new Date(),
    };

    if (note && note.trim()) {
      next.latestNote = note.trim();
      next.latestNoteAt = new Date();
    }
    if (nextFollowUpDate !== undefined) {
      next.nextFollowUpDate = nextFollowUpDate || "";
    }
    if (promisedPaymentDate !== undefined) {
      next.promisedPaymentDate = promisedPaymentDate ? parseDateSafe(promisedPaymentDate) : null;
    }
    if (promisedPaymentAmount !== undefined) {
      next.promisedPaymentAmount =
        promisedPaymentAmount === null ? 0 : roundInr(promisedPaymentAmount);
    }

    const effectiveAging = resolveEffectiveAging(next);
    next.agingMode = effectiveAging.agingMode;
    next.agingBucket = effectiveAging.agingBucket;

    lead.collection = next;
    await lead.save();

    const updatedSnap = formatCollectionSnapshot(lead);

    const activity = await CollectionActivityModel.create({
      leadId: lead._id,
      leadName: lead.name || "",
      leadPhone: lead.phone || "",
      eventType: "payment",
      amount,
      balanceBefore,
      balanceAfter: newBalance,
      currency: "INR",
      paymentDate,
      paymentMethod: String(paymentMethod || "").trim(),
      referenceId: String(referenceId || "").trim(),
      bucketAllocation: current.useBucketBalances ? allocResult.allocation : undefined,
      bucketBalancesBefore: current.useBucketBalances ? allocResult.bucketBalancesBefore : undefined,
      bucketBalancesAfter: current.useBucketBalances ? allocResult.bucketBalancesAfter : undefined,
      agingBucketSnapshot: current.agingBucket,
      agingModeSnapshot: current.agingMode,
      collectionStatusBefore: statusBefore,
      collectionStatusAfter: statusAfter,
      note: String(note || "").trim(),
      assignedToId: rep.id,
      assignedToName: rep.name,
      recordedById: actor.id,
      recordedByName: actor.name,
      recordedByRole: actor.role,
      eventDate: paymentDate,
      metadata: amount > balanceBefore ? { overpaymentAmount: roundInr(amount - balanceBefore) } : undefined,
    });

    return res.status(201).json({
      success: true,
      message: `Payment of ₹${amount.toLocaleString("en-IN")} recorded successfully.`,
      collection: updatedSnap,
      payment: { ...activity.toJSON() },
      allocation: current.useBucketBalances ? allocResult.allocation : null,
    });
  } catch (err) {
    console.error("[Collections] recordPayment error:", err);
    return res.status(500).json({ success: false, message: "Failed to record payment." });
  }
};

/**
 * POST /api/collections/leads/:leadId/adjustments
 * Manager/Owner only balance adjustment with mandatory reason. Never erases history.
 */
export const recordBalanceAdjustment = async (req, res) => {
  if (!canModifyBalance(req.user)) {
    return res.status(403).json({
      success: false,
      message: "Access forbidden: Only managers or administrators can adjust outstanding balances.",
    });
  }
  try {
    const { LeadModel, CollectionActivityModel, UserModel } = getModels(req);
    const { leadId } = req.params;
    const { delta, newBalance, bucketDeltas, reason, note = "" } = req.body || {};

    const lead = await LeadModel.findById(leadId);
    if (!lead) {
      return res.status(404).json({ success: false, message: "Customer not found." });
    }

    const current = formatCollectionSnapshot(lead);
    const balanceBefore = current.outstandingBalance;
    const bucketsBefore = normalizeBucketBalances(current.bucketBalances);
    let bucketsAfter = { ...bucketsBefore };
    let balanceAfter = balanceBefore;

    if (bucketDeltas && typeof bucketDeltas === "object") {
      for (const bKey of AGING_BUCKET_KEYS) {
        const d = roundInr(bucketDeltas[bKey] || 0);
        const nextVal = roundInr((bucketsBefore[bKey] || 0) + d);
        if (nextVal < 0) {
          return res.status(400).json({
            success: false,
            message: `Adjustment would make bucket ${bKey} negative.`,
          });
        }
        bucketsAfter[bKey] = nextVal;
      }
      balanceAfter = sumBucketBalances(bucketsAfter);
    } else if (newBalance !== undefined && newBalance !== null) {
      balanceAfter = roundInr(newBalance);
      if (balanceAfter < 0) {
        return res.status(400).json({ success: false, message: "Balance cannot be negative." });
      }
    } else if (delta !== undefined && delta !== null) {
      balanceAfter = roundInr(balanceBefore + roundInr(delta));
      if (balanceAfter < 0) {
        return res.status(400).json({
          success: false,
          message: "Adjustment would make the outstanding balance negative.",
        });
      }
    } else {
      return res.status(400).json({
        success: false,
        message: "Provide either delta, newBalance, or bucketDeltas.",
      });
    }

    const effectiveDelta = roundInr(balanceAfter - balanceBefore);
    const actor = getActor(req);
    const rep = await resolveRepSnapshot(UserModel, lead.assignedTo);

    const next = {
      ...(lead.collection?.toObject ? lead.collection.toObject() : lead.collection || {}),
      enabled: true,
      currency: "INR",
      outstandingBalance: balanceAfter,
      useBucketBalances: Boolean(bucketDeltas) || current.useBucketBalances,
      bucketBalances: bucketsAfter,
      status: balanceAfter === 0 ? "paid" : current.status === "paid" ? "overdue" : current.status,
      assignedToSnapshot: rep.id,
      updatedAt: new Date(),
    };
    const effectiveAging = resolveEffectiveAging(next);
    next.agingMode = effectiveAging.agingMode;
    next.agingBucket = effectiveAging.agingBucket;

    lead.collection = next;
    await lead.save();

    const updatedSnap = formatCollectionSnapshot(lead);

    const activity = await CollectionActivityModel.create({
      leadId: lead._id,
      leadName: lead.name || "",
      leadPhone: lead.phone || "",
      eventType: "balance_adjustment",
      amount: effectiveDelta,
      balanceBefore,
      balanceAfter,
      bucketBalancesBefore: bucketsBefore,
      bucketBalancesAfter: bucketsAfter,
      agingBucketSnapshot: updatedSnap.agingBucket,
      agingModeSnapshot: updatedSnap.agingMode,
      collectionStatusBefore: current.status,
      collectionStatusAfter: updatedSnap.status,
      reason: String(reason || "").trim(),
      note: String(note || "").trim(),
      assignedToId: rep.id,
      assignedToName: rep.name,
      recordedById: actor.id,
      recordedByName: actor.name,
      recordedByRole: actor.role,
      eventDate: new Date(),
    });

    return res.status(201).json({
      success: true,
      message: "Balance adjustment recorded.",
      collection: updatedSnap,
      adjustment: activity.toJSON(),
    });
  } catch (err) {
    console.error("[Collections] recordBalanceAdjustment error:", err);
    return res.status(500).json({ success: false, message: "Failed to record balance adjustment." });
  }
};

/**
 * POST /api/collections/leads/:leadId/followups
 * Creates a collection follow-up integrated with the existing Followup collection.
 */
export const createCollectionFollowup = async (req, res) => {
  try {
    const { LeadModel, FollowupModel, CollectionActivityModel, UserModel } = getModels(req);
    const { leadId } = req.params;
    const {
      date,
      time = "10:00 AM",
      channel = "call",
      outcome = "",
      note = "",
      promisedPaymentDate = null,
      promisedPaymentAmount = null,
      done = false,
      priority = "Medium",
      assignedToId,
    } = req.body || {};

    const lead = await LeadModel.findById(leadId);
    if (!lead) {
      return res.status(404).json({ success: false, message: "Customer not found." });
    }
    if (!canAccessLeadCollection(lead, req.user)) {
      return res.status(403).json({
        success: false,
        message: "Access forbidden: You are not assigned to this customer.",
      });
    }

    const actor = getActor(req);
    const rep = await resolveRepSnapshot(UserModel, assignedToId || lead.assignedTo);
    const current = formatCollectionSnapshot(lead);

    const followup = await FollowupModel.create({
      leadId: lead._id,
      leadName: lead.name || "",
      type: channel === "whatsapp" ? "WhatsApp" : channel === "sms" ? "SMS" : channel === "call" ? "Call" : "Other",
      date,
      time,
      priority,
      notes: note || "Collection follow-up",
      author: actor.name,
      done: Boolean(done),
      isCollection: true,
      channel,
      outcome,
      promisedPaymentDate: promisedPaymentDate || "",
      promisedPaymentAmount: promisedPaymentAmount !== null && promisedPaymentAmount !== "" ? roundInr(promisedPaymentAmount) : null,
      assignedToId: rep.id,
      assignedToName: rep.name,
      completedAt: done ? new Date() : null,
      completedById: done ? actor.id : "",
      completedByName: done ? actor.name : "",
    });

    // Update collection snapshot without touching sales lead.status
    const next = {
      ...(lead.collection?.toObject ? lead.collection.toObject() : lead.collection || {}),
      enabled: true,
      nextFollowUpDate: done ? current.nextFollowUpDate : date,
      assignedToSnapshot: rep.id,
      updatedAt: new Date(),
    };
    if (note && note.trim()) {
      next.latestNote = note.trim();
      next.latestNoteAt = new Date();
    }
    if (promisedPaymentDate) {
      next.promisedPaymentDate = parseDateSafe(promisedPaymentDate);
    }
    if (promisedPaymentAmount !== null && promisedPaymentAmount !== undefined && promisedPaymentAmount !== "") {
      next.promisedPaymentAmount = roundInr(promisedPaymentAmount);
    }
    if (outcome === "payment_promised") next.status = "promised";
    else if (outcome === "legal_escalation") next.status = "legal_escalation";
    else if (outcome === "paid" && current.outstandingBalance <= 0) next.status = "paid";

    lead.collection = next;
    await lead.save();

    await CollectionActivityModel.create({
      leadId: lead._id,
      leadName: lead.name || "",
      leadPhone: lead.phone || "",
      eventType: outcome === "payment_promised" ? "promise" : "followup",
      balanceBefore: current.outstandingBalance,
      balanceAfter: current.outstandingBalance,
      agingBucketSnapshot: current.agingBucket,
      agingModeSnapshot: current.agingMode,
      collectionStatusBefore: current.status,
      collectionStatusAfter: next.status || current.status,
      channel,
      outcome,
      promisedPaymentDate: promisedPaymentDate ? parseDateSafe(promisedPaymentDate) : null,
      promisedPaymentAmount:
        promisedPaymentAmount !== null && promisedPaymentAmount !== "" ? roundInr(promisedPaymentAmount) : null,
      followupId: followup._id,
      note: String(note || "").trim(),
      assignedToId: rep.id,
      assignedToName: rep.name,
      recordedById: actor.id,
      recordedByName: actor.name,
      recordedByRole: actor.role,
      eventDate: new Date(),
    });

    return res.status(201).json({
      success: true,
      followup: followup.toJSON(),
      collection: formatCollectionSnapshot(lead),
    });
  } catch (err) {
    console.error("[Collections] createCollectionFollowup error:", err);
    return res.status(500).json({ success: false, message: "Failed to create collection follow-up." });
  }
};

/**
 * PUT /api/collections/followups/:followupId
 */
export const updateCollectionFollowup = async (req, res) => {
  try {
    const { LeadModel, FollowupModel, CollectionActivityModel, UserModel } = getModels(req);
    const { followupId } = req.params;
    const { done, channel, outcome, note, date, time, promisedPaymentDate, promisedPaymentAmount } = req.body || {};

    const followup = await FollowupModel.findById(followupId);
    if (!followup) {
      return res.status(404).json({ success: false, message: "Follow-up not found." });
    }
    const lead = await LeadModel.findById(followup.leadId);
    if (!lead) {
      return res.status(404).json({ success: false, message: "Associated customer not found." });
    }
    if (!canAccessLeadCollection(lead, req.user)) {
      return res.status(403).json({ success: false, message: "Access forbidden." });
    }

    const actor = getActor(req);
    const rep = await resolveRepSnapshot(UserModel, followup.assignedToId || lead.assignedTo);
    const current = formatCollectionSnapshot(lead);

    if (done !== undefined) {
      followup.done = Boolean(done);
      if (followup.done) {
        followup.completedAt = new Date();
        followup.completedById = actor.id;
        followup.completedByName = actor.name;
      } else {
        followup.completedAt = null;
        followup.completedById = "";
        followup.completedByName = "";
      }
    }
    if (channel !== undefined) followup.channel = channel;
    if (outcome !== undefined) followup.outcome = outcome;
    if (note !== undefined) followup.notes = note;
    if (date !== undefined) followup.date = date;
    if (time !== undefined) followup.time = time;
    if (promisedPaymentDate !== undefined) followup.promisedPaymentDate = promisedPaymentDate || "";
    if (promisedPaymentAmount !== undefined) {
      followup.promisedPaymentAmount =
        promisedPaymentAmount === null ? null : roundInr(promisedPaymentAmount);
    }
    await followup.save();

    if (outcome || promisedPaymentDate || (note && note.trim())) {
      const next = {
        ...(lead.collection?.toObject ? lead.collection.toObject() : lead.collection || {}),
        enabled: true,
        updatedAt: new Date(),
      };
      if (note && note.trim()) {
        next.latestNote = note.trim();
        next.latestNoteAt = new Date();
      }
      if (promisedPaymentDate) next.promisedPaymentDate = parseDateSafe(promisedPaymentDate);
      if (promisedPaymentAmount !== undefined && promisedPaymentAmount !== null) {
        next.promisedPaymentAmount = roundInr(promisedPaymentAmount);
      }
      if (outcome === "payment_promised") next.status = "promised";
      else if (outcome === "legal_escalation") next.status = "legal_escalation";
      lead.collection = next;
      await lead.save();

      await CollectionActivityModel.create({
        leadId: lead._id,
        leadName: lead.name || "",
        leadPhone: lead.phone || "",
        eventType: outcome === "payment_promised" ? "promise" : "followup",
        balanceBefore: current.outstandingBalance,
        balanceAfter: current.outstandingBalance,
        agingBucketSnapshot: current.agingBucket,
        agingModeSnapshot: current.agingMode,
        collectionStatusBefore: current.status,
        collectionStatusAfter: next.status || current.status,
        channel: followup.channel || "",
        outcome: followup.outcome || "",
        promisedPaymentDate: promisedPaymentDate ? parseDateSafe(promisedPaymentDate) : null,
        promisedPaymentAmount: followup.promisedPaymentAmount,
        followupId: followup._id,
        note: String(note || followup.notes || "").trim(),
        assignedToId: rep.id,
        assignedToName: rep.name,
        recordedById: actor.id,
        recordedByName: actor.name,
        recordedByRole: actor.role,
        eventDate: new Date(),
      });
    }

    return res.status(200).json({
      success: true,
      followup: followup.toJSON(),
      collection: formatCollectionSnapshot(lead),
    });
  } catch (err) {
    console.error("[Collections] updateCollectionFollowup error:", err);
    return res.status(500).json({ success: false, message: "Failed to update follow-up." });
  }
};

/**
 * POST /api/collections/import/preview
 */
export const previewCollectionsImport = async (req, res) => {
  if (!canModifyBalance(req.user)) {
    return res.status(403).json({
      success: false,
      message: "Only managers or administrators can import collections.",
    });
  }
  let uploadedFilePath = null;
  try {
    const { LeadModel, UserModel } = getModels(req);
    let rows = [];
    let mapping = req.body.mapping || {};
    if (typeof mapping === "string") {
      try {
        mapping = JSON.parse(mapping);
      } catch {
        mapping = {};
      }
    }

    if (req.file) {
      uploadedFilePath = req.file.path;
      const workbook = XLSX.readFile(uploadedFilePath, { cellDates: true });
      const firstSheet = workbook.SheetNames[0];
      rows = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheet], { defval: "" });
    } else if (Array.isArray(req.body.rows)) {
      rows = req.body.rows;
    } else {
      return res.status(400).json({ success: false, message: "No Excel/CSV file or rows provided." });
    }

    if (rows.length > 2000) {
      return res.status(400).json({
        success: false,
        message: "Maximum 2,000 rows per preview batch. Please split the file.",
      });
    }

    const preview = await buildCollectionsImportPreview({
      LeadModel,
      UserModel,
      rows,
      mapping,
    });

    return res.status(200).json({
      success: true,
      ...preview,
    });
  } catch (err) {
    console.error("[Collections] previewCollectionsImport error:", err);
    return res.status(500).json({ success: false, message: "Failed to preview import file." });
  } finally {
    if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
      fs.unlink(uploadedFilePath, () => {});
    }
  }
};

/**
 * POST /api/collections/import/commit
 * Creates new customers or updates ONLY collection fields on existing customers.
 * Does NOT overwrite existing sales lead status or unrelated sales fields.
 */
export const commitCollectionsImport = async (req, res) => {
  if (!canModifyBalance(req.user)) {
    return res.status(403).json({
      success: false,
      message: "Only managers or administrators can commit collections imports.",
    });
  }
  try {
    const { LeadModel, CollectionActivityModel, UserModel } = getModels(req);
    const { rows = [], mapping = {}, updateExisting = true, batchName = "" } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ success: false, message: "No rows provided to import." });
    }

    const preview = await buildCollectionsImportPreview({ LeadModel, UserModel, rows, mapping });
    const actor = getActor(req);
    const importBatchId = batchName || `col_imp_${Date.now()}`;

    let created = 0;
    let updated = 0;
    let skipped = 0;
    const errors = [];

    for (const item of preview.previewRows) {
      if (item.action === "error") {
        errors.push({ rowNumber: item.rowNumber, errors: item.errors });
        skipped += 1;
        continue;
      }
      const d = item.data;
      const effectiveAging = resolveEffectiveAging({
        overdueSinceDate: d.overdueSinceDate,
        manualAgingBucket: d.manualAgingBucket,
        useBucketBalances: d.useBucketBalances,
        bucketBalances: d.bucketBalances,
        agingMode: d.agingMode,
      });

      const collectionPayload = {
        enabled: true,
        currency: "INR",
        outstandingBalance: d.outstandingBalance,
        useBucketBalances: d.useBucketBalances,
        bucketBalances: normalizeBucketBalances(d.bucketBalances),
        agingMode: effectiveAging.agingMode,
        overdueSinceDate: d.overdueSinceDate ? new Date(d.overdueSinceDate) : null,
        manualAgingBucket: d.manualAgingBucket || null,
        agingBucket: effectiveAging.agingBucket,
        status: d.collectionStatus,
        legalStatus: d.legalStatus,
        latestNote: d.latestNote,
        latestNoteAt: d.latestNote ? new Date() : null,
        lastPaymentDate: d.lastPaymentDate ? new Date(d.lastPaymentDate) : null,
        lastPaymentAmount: d.lastPaymentAmount || 0,
        promisedPaymentDate: d.promisedPaymentDate ? new Date(d.promisedPaymentDate) : null,
        promisedPaymentAmount: d.promisedPaymentAmount || 0,
        nextFollowUpDate: d.nextFollowUpDate || "",
        assignedToSnapshot: d.assignedToId || "",
        updatedAt: new Date(),
      };

      if (item.action === "update" && item.matchedLeadId) {
        if (!updateExisting) {
          skipped += 1;
          continue;
        }
        const existingLead = await LeadModel.findById(item.matchedLeadId);
        if (!existingLead) {
          skipped += 1;
          continue;
        }
        const beforeSnap = formatCollectionSnapshot(existingLead);
        const rep = await resolveRepSnapshot(UserModel, d.assignedToId || existingLead.assignedTo);

        // Preserve unrelated sales fields and lead.status completely!
        const mergedCollection = {
          ...(existingLead.collection?.toObject ? existingLead.collection.toObject() : existingLead.collection || {}),
          ...collectionPayload,
          // Keep existing notes/payments if import row left them blank
          latestNote: d.latestNote || beforeSnap.latestNote,
          latestNoteAt: d.latestNote ? new Date() : beforeSnap.latestNoteAt,
          lastPaymentDate: collectionPayload.lastPaymentDate || beforeSnap.lastPaymentDate,
          lastPaymentAmount: d.lastPaymentAmount > 0 ? d.lastPaymentAmount : beforeSnap.lastPaymentAmount,
          totalCollected: beforeSnap.totalCollected || 0,
          assignedToSnapshot: rep.id,
        };
        existingLead.collection = mergedCollection;
        await existingLead.save();

        await CollectionActivityModel.create({
          leadId: existingLead._id,
          leadName: existingLead.name || "",
          leadPhone: existingLead.phone || "",
          eventType: "import_update",
          amount: roundInr(d.outstandingBalance - beforeSnap.outstandingBalance),
          balanceBefore: beforeSnap.outstandingBalance,
          balanceAfter: d.outstandingBalance,
          bucketBalancesBefore: beforeSnap.bucketBalances,
          bucketBalancesAfter: mergedCollection.bucketBalances,
          agingBucketSnapshot: effectiveAging.agingBucket,
          agingModeSnapshot: effectiveAging.agingMode,
          collectionStatusBefore: beforeSnap.status,
          collectionStatusAfter: mergedCollection.status,
          note: d.latestNote || `Updated via collections import (${importBatchId})`,
          assignedToId: rep.id,
          assignedToName: rep.name,
          recordedById: actor.id,
          recordedByName: actor.name,
          recordedByRole: actor.role,
          eventDate: new Date(),
          importBatchId,
        });
        updated += 1;
      } else {
        const rep = await resolveRepSnapshot(UserModel, d.assignedToId || "Unassigned");
        collectionPayload.assignedToSnapshot = rep.id;
        const newLead = await LeadModel.create({
          name: d.name || d.company || `Customer ${String(d.phone).slice(-4)}`,
          company: d.company || "",
          city: d.city || "",
          phone: d.phone,
          phoneNormalized: toInternationalPhone(d.phone),
          source: "Excel Import",
          service: "Collections",
          status: "New",
          assignedTo: rep.id,
          collection: collectionPayload,
        });

        await CollectionActivityModel.create({
          leadId: newLead._id,
          leadName: newLead.name || "",
          leadPhone: newLead.phone || "",
          eventType: "opening_balance",
          amount: d.outstandingBalance,
          balanceBefore: 0,
          balanceAfter: d.outstandingBalance,
          bucketBalancesAfter: collectionPayload.bucketBalances,
          agingBucketSnapshot: effectiveAging.agingBucket,
          agingModeSnapshot: effectiveAging.agingMode,
          collectionStatusBefore: "",
          collectionStatusAfter: collectionPayload.status,
          note: d.latestNote || `Imported via collections import (${importBatchId})`,
          assignedToId: rep.id,
          assignedToName: rep.name,
          recordedById: actor.id,
          recordedByName: actor.name,
          recordedByRole: actor.role,
          eventDate: new Date(),
          importBatchId,
        });
        created += 1;
      }
    }

    return res.status(200).json({
      success: true,
      batchId: importBatchId,
      summary: {
        totalRows: preview.previewRows.length,
        created,
        updated,
        skipped,
        errorCount: errors.length,
      },
      errors,
    });
  } catch (err) {
    console.error("[Collections] commitCollectionsImport error:", err);
    return res.status(500).json({ success: false, message: "Failed to commit collections import." });
  }
};

/**
 * GET /api/collections/reports/performance
 * Collection-Only Performance Reports for Sales Insights.
 */
export const getCollectionPerformanceReport = async (req, res) => {
  try {
    const { LeadModel, CollectionActivityModel, FollowupModel, UserModel } = getModels(req);
    const report = await buildCollectionPerformanceReport({
      LeadModel,
      CollectionActivityModel,
      FollowupModel,
      UserModel,
      query: req.query || {},
      user: req.user,
    });
    return res.status(200).json({
      success: true,
      ...report,
    });
  } catch (err) {
    console.error("[Collections] getCollectionPerformanceReport error:", err);
    return res.status(500).json({ success: false, message: "Failed to generate collection performance report." });
  }
};
