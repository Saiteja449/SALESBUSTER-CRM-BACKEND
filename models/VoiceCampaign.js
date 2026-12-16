import mongoose from "mongoose";

const voiceCampaignSchema = new mongoose.Schema(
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
    },
    agentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "VoiceAgent",
      required: true,
      index: true,
    },
    agentName: {
      type: String,
      trim: true,
      default: "",
    },
    status: {
      type: String,
      enum: ["draft", "scheduled", "running", "paused", "completed", "cancelled"],
      default: "draft",
      index: true,
    },
    audienceCriteria: {
      folders: { type: [String], default: [] },
      sources: { type: [String], default: [] },
      services: { type: [String], default: [] },
      tags: { type: [String], default: [] },
      manualLeadIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Lead" }],
      excludeDnc: { type: Boolean, default: true },
    },
    schedule: {
      startAt: { type: Date, default: null },
      callingWindowStart: { type: String, default: "09:00" },
      callingWindowEnd: { type: String, default: "20:00" },
      timezone: { type: String, default: "Asia/Kolkata" },
    },
    throttle: {
      maxConcurrent: { type: Number, default: 2 },
      delayMs: { type: Number, default: 3000 },
      maxRetries: { type: Number, default: 1 },
      retryCooldownMinutes: { type: Number, default: 120 },
    },
    metrics: {
      total: { type: Number, default: 0 },
      queued: { type: Number, default: 0 },
      calling: { type: Number, default: 0 },
      completed: { type: Number, default: 0 },
      connected: { type: Number, default: 0 },
      missed: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
      skippedDnc: { type: Number, default: 0 },
      demosBooked: { type: Number, default: 0 },
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const VoiceCampaign =
  mongoose.models.VoiceCampaign ||
  mongoose.model("VoiceCampaign", voiceCampaignSchema);

export { voiceCampaignSchema };
export default VoiceCampaign;
