import mongoose from "mongoose";

const voiceCampaignRecipientSchema = new mongoose.Schema(
  {
    campaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "VoiceCampaign",
      required: true,
      index: true,
    },
    leadId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Lead",
      default: null,
      index: true,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
    },
    phoneNormalized: {
      type: String,
      trim: true,
      default: "",
      index: true,
    },
    name: {
      type: String,
      trim: true,
      default: "",
    },
    status: {
      type: String,
      enum: ["queued", "calling", "completed", "failed", "skipped_dnc"],
      default: "queued",
      index: true,
    },
    attemptCount: {
      type: Number,
      default: 0,
    },
    lastAttemptAt: {
      type: Date,
      default: null,
    },
    nextRetryAt: {
      type: Date,
      default: null,
      index: true,
    },
    callEventId: {
      type: String,
      trim: true,
      default: "",
      index: true,
    },
    callStatus: {
      type: String,
      trim: true,
      default: "",
    },
    durationSeconds: {
      type: Number,
      default: 0,
    },
    outcome: {
      type: String,
      trim: true,
      default: "",
    },
    error: {
      type: String,
      trim: true,
      default: "",
    },
  },
  { timestamps: true }
);

voiceCampaignRecipientSchema.index({ campaignId: 1, status: 1, nextRetryAt: 1 });

const VoiceCampaignRecipient =
  mongoose.models.VoiceCampaignRecipient ||
  mongoose.model("VoiceCampaignRecipient", voiceCampaignRecipientSchema);

export { voiceCampaignRecipientSchema };
export default VoiceCampaignRecipient;
