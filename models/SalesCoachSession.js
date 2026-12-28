import mongoose from "mongoose";

const transcriptTurnSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ["user", "assistant"],
      required: true,
    },
    text: {
      type: String,
      required: true,
      trim: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const mistakeSchema = new mongoose.Schema(
  {
    category: {
      type: String,
      enum: ["communication", "product_explanation", "objection_handling", "closing"],
      default: "communication",
    },
    severity: {
      type: String,
      enum: ["low", "medium", "high"],
      default: "medium",
    },
    repSaid: {
      type: String,
      default: "",
      trim: true,
    },
    issue: {
      type: String,
      default: "",
      trim: true,
    },
    betterResponse: {
      type: String,
      default: "",
      trim: true,
    },
  },
  { _id: false }
);

const objectionBreakdownSchema = new mongoose.Schema(
  {
    objection: {
      type: String,
      default: "",
      trim: true,
    },
    handledWell: {
      type: Boolean,
      default: false,
    },
    feedback: {
      type: String,
      default: "",
      trim: true,
    },
  },
  { _id: false }
);

const evaluationSchema = new mongoose.Schema(
  {
    overallScore: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },
    scores: {
      communication: { type: Number, min: 0, max: 100, default: 0 },
      productExplanation: { type: Number, min: 0, max: 100, default: 0 },
      objectionHandling: { type: Number, min: 0, max: 100, default: 0 },
      closing: { type: Number, min: 0, max: 100, default: 0 },
    },
    summary: { type: String, default: "", trim: true },
    strengths: [{ type: String, trim: true }],
    mistakes: { type: [mistakeSchema], default: [] },
    objectionsBreakdown: { type: [objectionBreakdownSchema], default: [] },
    actionableTips: [{ type: String, trim: true }],
    leadOutcome: {
      type: String,
      enum: ["won_next_step", "callback_scheduled", "undecided", "lost"],
      default: "undecided",
    },
    evaluatedAt: { type: Date, default: null },
  },
  { _id: false }
);

const salesCoachSessionSchema = new mongoose.Schema(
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
    assignmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SalesCoachAssignment",
      default: null,
      index: true,
    },
    insightId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SalesCoachInsight",
      default: null,
      index: true,
    },
    level: {
      type: Number,
      enum: [1, 2, 3],
      required: true,
      default: 1,
      index: true,
    },
    persona: {
      type: String,
      default: "auto",
      trim: true,
    },
    targetService: {
      type: String,
      default: "",
      trim: true,
    },
    objectionFocus: {
      type: [String],
      default: [],
    },
    materialIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "SalesCoachMaterial" }],
      default: [],
    },
    customScenarioBrief: {
      type: String,
      default: "",
      trim: true,
    },
    callVariationIndex: {
      type: Number,
      default: 0,
    },
    hiddenFocusAreas: {
      type: [String],
      default: [],
    },
    voiceName: {
      type: String,
      default: "Aoede",
      trim: true,
    },
    language: {
      type: String,
      default: "en-IN",
      immutable: true,
    },
    status: {
      type: String,
      enum: ["in_progress", "completed", "abandoned", "evaluation_failed"],
      default: "in_progress",
      index: true,
    },
    startedAt: {
      type: Date,
      default: Date.now,
    },
    endedAt: {
      type: Date,
      default: null,
    },
    durationSeconds: {
      type: Number,
      default: 0,
      min: 0,
    },
    kbContextUsed: {
      type: [String],
      default: [],
    },
    transcript: {
      type: [transcriptTurnSchema],
      default: [],
    },
    evaluation: {
      type: evaluationSchema,
      default: null,
    },
    evaluationError: {
      type: String,
      default: "",
    },
  },
  { timestamps: true }
);

salesCoachSessionSchema.index({ userId: 1, createdAt: -1 });
salesCoachSessionSchema.index({ level: 1, status: 1, createdAt: -1 });

const SalesCoachSession = mongoose.model("SalesCoachSession", salesCoachSessionSchema);
export default SalesCoachSession;
