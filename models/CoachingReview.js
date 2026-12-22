import mongoose from "mongoose";

const criterionResultSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    label: { type: String, required: true },
    weight: { type: Number, default: 10 },
    status: {
      type: String,
      enum: ["hit", "partial", "missed", "not_applicable"],
      default: "missed",
    },
    score: { type: Number, default: 0, min: 0, max: 100 },
    evidenceQuote: { type: String, default: "" },
    feedback: { type: String, default: "" },
    suggestedQuestion: { type: String, default: "" },
  },
  { _id: false }
);

const missedOpportunitySchema = new mongoose.Schema(
  {
    category: { type: String, default: "general" },
    severity: {
      type: String,
      enum: ["high", "medium", "low"],
      default: "medium",
    },
    title: { type: String, required: true },
    explanation: { type: String, default: "" },
    suggestedFollowUp: { type: String, default: "" },
  },
  { _id: false }
);

const nextBestActionSchema = new mongoose.Schema(
  {
    channel: {
      type: String,
      enum: ["whatsapp", "instagram", "call", "sms"],
      default: "whatsapp",
    },
    label: { type: String, default: "" },
    draftMessage: { type: String, default: "" },
    language: { type: String, default: "en" },
  },
  { _id: false }
);

export const coachingReviewSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    leadId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Lead",
      default: null,
      index: true,
    },
    contactName: {
      type: String,
      default: "",
      trim: true,
    },
    salespersonId: {
      type: mongoose.Schema.Types.Mixed,
      ref: "User",
      default: null,
      index: true,
    },
    salespersonName: {
      type: String,
      default: "Unassigned",
      trim: true,
    },
    sourceType: {
      type: String,
      enum: [
        "call_recording",
        "whatsapp_thread",
        "instagram_thread",
        "meeting_conversation",
      ],
      required: true,
      index: true,
    },
    sourceId: {
      type: String,
      required: true,
      trim: true,
    },
    detectedLanguage: {
      type: String,
      default: "en",
    },
    playbookId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CoachingPlaybook",
      default: null,
    },
    playbookName: {
      type: String,
      default: "Default BANT Sales Playbook",
    },
    overallScore: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
      index: true,
    },
    ratingLabel: {
      type: String,
      enum: ["needs_coaching", "developing", "strong", "excellent"],
      default: "needs_coaching",
      index: true,
    },
    summary: {
      type: String,
      default: "",
    },
    strengths: [{ type: String }],
    criteriaResults: {
      type: [criterionResultSchema],
      default: [],
    },
    missedOpportunities: {
      type: [missedOpportunitySchema],
      default: [],
    },
    nextBestActions: {
      type: [nextBestActionSchema],
      default: [],
    },
    managerFeedback: {
      status: {
        type: String,
        enum: ["unreviewed", "needs_coaching", "good_example", "acknowledged"],
        default: "unreviewed",
        index: true,
      },
      note: { type: String, default: "" },
      reviewedBy: {
        type: mongoose.Schema.Types.Mixed,
        ref: "User",
        default: null,
      },
      reviewedByName: { type: String, default: "" },
      reviewedAt: { type: Date, default: null },
    },
    transcriptPreview: {
      type: String,
      default: "",
    },
    messageCount: {
      type: Number,
      default: 0,
    },
    modelUsed: {
      type: String,
      default: "",
    },
    status: {
      type: String,
      enum: ["completed", "failed"],
      default: "completed",
    },
    error: {
      type: String,
      default: "",
    },
    analyzedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  { timestamps: true }
);

coachingReviewSchema.index(
  { organizationId: 1, sourceType: 1, sourceId: 1 },
  { unique: true }
);
coachingReviewSchema.index({ organizationId: 1, analyzedAt: -1 });
coachingReviewSchema.index({ organizationId: 1, salespersonId: 1, analyzedAt: -1 });
coachingReviewSchema.index({ organizationId: 1, sourceType: 1, analyzedAt: -1 });

coachingReviewSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: function (_doc, ret) {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const CoachingReview =
  mongoose.models.CoachingReview ||
  mongoose.model("CoachingReview", coachingReviewSchema);

export default CoachingReview;
