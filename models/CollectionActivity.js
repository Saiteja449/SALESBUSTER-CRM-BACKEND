import mongoose from "mongoose";

const bucketBalanceMapSchema = {
  "0_30": { type: Number, default: 0 },
  "31_60": { type: Number, default: 0 },
  "61_90": { type: Number, default: 0 },
  "91_120": { type: Number, default: 0 },
  "121_150": { type: Number, default: 0 },
  "151_180": { type: Number, default: 0 },
  over_180: { type: Number, default: 0 },
};

/**
 * Append-only ledger for customer-level Collections events.
 * Payments, adjustments, aging/status changes, follow-ups, notes, promises, and imports
 * are never overwritten or erased when a customer's current balance is edited.
 */
const collectionActivitySchema = new mongoose.Schema(
  {
    leadId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Lead",
      required: true,
      index: true,
    },
    leadName: { type: String, default: "", trim: true },
    leadPhone: { type: String, default: "", trim: true },
    eventType: {
      type: String,
      enum: [
        "payment",
        "balance_adjustment",
        "opening_balance",
        "aging_update",
        "status_change",
        "followup",
        "note",
        "promise",
        "import_update",
      ],
      required: true,
      index: true,
    },
    amount: { type: Number, default: 0 },
    balanceBefore: { type: Number, default: 0 },
    balanceAfter: { type: Number, default: 0 },
    currency: { type: String, default: "INR" },
    paymentDate: { type: Date, default: null },
    paymentMethod: { type: String, default: "", trim: true },
    referenceId: { type: String, default: "", trim: true },
    bucketAllocation: { type: bucketBalanceMapSchema, default: undefined },
    bucketBalancesBefore: { type: bucketBalanceMapSchema, default: undefined },
    bucketBalancesAfter: { type: bucketBalanceMapSchema, default: undefined },
    agingBucketSnapshot: { type: String, default: null, index: true },
    agingModeSnapshot: {
      type: String,
      enum: ["auto", "manual", "unset"],
      default: "unset",
    },
    collectionStatusBefore: { type: String, default: "" },
    collectionStatusAfter: { type: String, default: "", index: true },
    channel: {
      type: String,
      enum: ["call", "whatsapp", "sms", "other", ""],
      default: "",
    },
    outcome: {
      type: String,
      enum: [
        "reminder_sent",
        "customer_unreachable",
        "no_response",
        "payment_promised",
        "partial_payment_received",
        "paid",
        "legal_escalation",
        "",
      ],
      default: "",
      index: true,
    },
    promisedPaymentDate: { type: Date, default: null },
    promisedPaymentAmount: { type: Number, default: null },
    followupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Followup",
      default: null,
    },
    reason: { type: String, default: "", trim: true },
    note: { type: String, default: "", trim: true },
    // Snapshot of the representative assigned to the customer at the time of the event
    // so historical reports do not shift when a customer is reassigned.
    assignedToId: { type: String, default: "Unassigned", index: true },
    assignedToName: { type: String, default: "Unassigned" },
    // Actor who recorded this entry
    recordedById: { type: String, default: "" },
    recordedByName: { type: String, default: "" },
    recordedByRole: { type: String, default: "" },
    // Business date used for period reporting (paymentDate for payments, event creation otherwise)
    eventDate: { type: Date, default: Date.now, index: true },
    importBatchId: { type: String, default: "" },
    metadata: { type: mongoose.Schema.Types.Mixed, default: undefined },
  },
  { timestamps: true }
);

collectionActivitySchema.index({ leadId: 1, eventDate: -1, createdAt: -1 });
collectionActivitySchema.index({ eventType: 1, eventDate: -1 });
collectionActivitySchema.index({ assignedToId: 1, eventDate: -1 });
collectionActivitySchema.index({ eventType: 1, assignedToId: 1, eventDate: -1 });

collectionActivitySchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: function (_doc, ret) {
    ret.id = ret._id.toString();
    if (ret.leadId) ret.leadId = ret.leadId.toString();
    if (ret.followupId) ret.followupId = ret.followupId.toString();
    delete ret._id;
  },
});

export { collectionActivitySchema };
const CollectionActivity = mongoose.model(
  "CollectionActivity",
  collectionActivitySchema
);
export default CollectionActivity;
