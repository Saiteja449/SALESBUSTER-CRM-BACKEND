import mongoose from "mongoose";

const followupSchema = new mongoose.Schema(
  {
    callFollowupKey: { type: String, unique: true, sparse: true, select: false },
    leadId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Lead",
      required: true,
    },
    leadName: {
      type: String,
    },
    type: {
      type: String,
      default: "Call",
    },
    date: {
      type: String, // String to easily match the 'YYYY-MM-DD' HTML format
      required: true,
    },
    time: {
      type: String,
    },
    priority: {
      type: String,
      enum: ["Low", "Medium", "High"],
      default: "Medium",
    },
    notes: {
      type: String,
    },
    author: {
      type: String,
    },
    done: {
      type: Boolean,
      default: false,
    },
    // Collection-specific follow-up fields (integrated with existing Followup workflow)
    isCollection: {
      type: Boolean,
      default: false,
      index: true,
    },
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
    },
    promisedPaymentDate: {
      type: String,
      default: "",
    },
    promisedPaymentAmount: {
      type: Number,
      default: null,
    },
    assignedToId: {
      type: String,
      default: "",
      index: true,
    },
    assignedToName: {
      type: String,
      default: "",
    },
    completedAt: {
      type: Date,
      default: null,
    },
    completedById: {
      type: String,
      default: "",
    },
    completedByName: {
      type: String,
      default: "",
    },
  },
  { timestamps: true },
);

// Indexes for fast dashboard aggregations, date-based queries, and lead association
followupSchema.index({ date: 1, done: 1 });
followupSchema.index({ leadId: 1 });
followupSchema.index({ author: 1 });
followupSchema.index({ done: 1, updatedAt: -1 });
followupSchema.index({ isCollection: 1, date: 1, done: 1 });
followupSchema.index({ isCollection: 1, assignedToId: 1, done: 1 });

followupSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: function (doc, ret) {
    ret.id = ret._id.toString();
    // Also convert leadId to string to match frontend expectations
    ret.leadId = ret.leadId.toString();
    delete ret._id;
  },
});

const Followup = mongoose.model("Followup", followupSchema);
export default Followup;
