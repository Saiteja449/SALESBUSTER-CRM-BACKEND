import mongoose from "mongoose";
import { toInternationalPhone } from "../utils/phoneUtils.js";

const voiceAgentSchema = new mongoose.Schema(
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
    persona: {
      type: String,
      trim: true,
      default: "Ananya",
    },
    role: {
      type: String,
      enum: ["sales", "support", "qualification", "custom"],
      default: "sales",
    },
    direction: {
      type: String,
      enum: ["inbound", "outbound", "both"],
      default: "both",
    },
    status: {
      type: String,
      enum: ["active", "paused", "draft"],
      default: "active",
      index: true,
    },
    sarvamAppId: {
      type: String,
      trim: true,
      default: "",
    },
    sarvamAppVersion: {
      type: Number,
      default: 1,
    },
    connectionId: {
      type: String,
      trim: true,
      default: "",
    },
    agentPhoneNumber: {
      type: String,
      trim: true,
      default: "",
    },
    agentPhoneNormalized: {
      type: String,
      trim: true,
      default: "",
      index: true,
    },
    defaultLanguage: {
      type: String,
      trim: true,
      default: "English",
    },
    languages: {
      type: [String],
      default: ["English", "Telugu", "Hindi", "Tamil", "Kannada", "Malayalam"],
    },
    speakingSpeed: {
      type: Number,
      default: 1.0,
    },
    llmTemperature: {
      type: Number,
      default: 0.3,
    },
    systemPrompt: {
      type: String,
      default: "",
    },
    postCallPrompt: {
      type: String,
      default: "",
    },
    knowledgeBaseRef: {
      type: String,
      trim: true,
      default: "salesbuster_kb_2026-12-16",
    },
    isDefault: {
      type: Boolean,
      default: false,
    },
    stats: {
      totalCalls: { type: Number, default: 0 },
      connectedCalls: { type: Number, default: 0 },
      totalDurationSeconds: { type: Number, default: 0 },
      demosBooked: { type: Number, default: 0 },
    },
  },
  { timestamps: true }
);

const syncNormalizedPhone = function () {
  if (this.agentPhoneNumber) {
    this.agentPhoneNormalized = toInternationalPhone(this.agentPhoneNumber);
  } else {
    this.agentPhoneNormalized = "";
  }
};

voiceAgentSchema.pre("validate", syncNormalizedPhone);
voiceAgentSchema.pre("save", syncNormalizedPhone);
voiceAgentSchema.index({ agentPhoneNormalized: 1, status: 1 });

const VoiceAgent =
  mongoose.models.VoiceAgent || mongoose.model("VoiceAgent", voiceAgentSchema);

export { voiceAgentSchema };
export default VoiceAgent;
