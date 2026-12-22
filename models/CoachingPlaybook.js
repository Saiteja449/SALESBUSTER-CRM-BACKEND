import mongoose from "mongoose";

const criterionSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      trim: true,
    },
    label: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    weight: {
      type: Number,
      default: 10,
      min: 0,
      max: 100,
    },
    required: {
      type: Boolean,
      default: false,
    },
    scoringGuide: {
      hit: { type: String, default: "" },
      partial: { type: String, default: "" },
      missed: { type: String, default: "" },
    },
    sampleQuestions: [{ type: String }],
  },
  { _id: false }
);

export const coachingPlaybookSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      default: "Default BANT Sales Playbook",
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    channel: {
      type: String,
      enum: ["all", "call", "whatsapp", "instagram", "meeting"],
      default: "all",
    },
    isDefault: {
      type: Boolean,
      default: false,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    autoAnalyzeCalls: {
      type: Boolean,
      default: false,
    },
    autoAnalyzeChats: {
      type: Boolean,
      default: false,
    },
    criteria: {
      type: [criterionSchema],
      default: [],
    },
  },
  { timestamps: true }
);

coachingPlaybookSchema.index({ organizationId: 1, isDefault: 1, isActive: 1 });

coachingPlaybookSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: function (_doc, ret) {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const CoachingPlaybook =
  mongoose.models.CoachingPlaybook ||
  mongoose.model("CoachingPlaybook", coachingPlaybookSchema);

export default CoachingPlaybook;
