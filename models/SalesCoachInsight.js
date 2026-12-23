import mongoose from "mongoose";

const weaknessSchema = new mongoose.Schema(
  {
    area: { type: String, default: "", trim: true },
    severity: { type: String, enum: ["low", "medium", "high"], default: "medium" },
    explanation: { type: String, default: "", trim: true },
    evidenceSnippet: { type: String, default: "", trim: true },
  },
  { _id: false }
);

const chatInsightSchema = new mongoose.Schema(
  {
    repSent: { type: String, default: "", trim: true },
    issue: { type: String, default: "", trim: true },
    betterReply: { type: String, default: "", trim: true },
    channel: { type: String, default: "whatsapp", trim: true },
  },
  { _id: false }
);

const recordingInsightSchema = new mongoose.Schema(
  {
    callSummarySnippet: { type: String, default: "", trim: true },
    issue: { type: String, default: "", trim: true },
    betterApproach: { type: String, default: "", trim: true },
  },
  { _id: false }
);

const salesCoachInsightSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    userName: {
      type: String,
      default: "Sales Executive",
      trim: true,
    },
    windowStart: {
      type: Date,
      required: true,
    },
    windowEnd: {
      type: Date,
      required: true,
    },
    sourcesSummary: {
      chatConversationsCount: { type: Number, default: 0 },
      humanMessagesCount: { type: Number, default: 0 },
      recordingSeatActive: { type: Boolean, default: false },
      recordingsCount: { type: Number, default: 0 },
    },
    summary: {
      type: String,
      default: "",
      trim: true,
    },
    topWeaknesses: {
      type: [weaknessSchema],
      default: [],
    },
    chatInsights: {
      type: [chatInsightSchema],
      default: [],
    },
    recordingInsights: {
      type: [recordingInsightSchema],
      default: [],
    },
    recommendedLevel: {
      type: Number,
      enum: [1, 2, 3],
      default: 1,
    },
    recommendedPersona: {
      type: String,
      default: "Skeptical",
      trim: true,
    },
    recommendedService: {
      type: String,
      default: "",
      trim: true,
    },
    recommendedObjections: {
      type: [String],
      default: [],
    },
    suggestedScenarioBrief: {
      type: String,
      default: "",
      trim: true,
    },
    assignmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SalesCoachAssignment",
      default: null,
      index: true,
    },
    status: {
      type: String,
      enum: ["pending_review", "viewed", "in_progress", "completed"],
      default: "pending_review",
      index: true,
    },
    viewedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    completedSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SalesCoachSession",
      default: null,
    },
  },
  { timestamps: true }
);

salesCoachInsightSchema.index({ userId: 1, status: 1, createdAt: -1 });

const SalesCoachInsight = mongoose.model("SalesCoachInsight", salesCoachInsightSchema);
export default SalesCoachInsight;
