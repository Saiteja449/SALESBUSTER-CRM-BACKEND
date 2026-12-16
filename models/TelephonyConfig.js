import mongoose from "mongoose";

const telephonyConfigSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      unique: true,
      index: true,
    },
    tenantDbName: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    provider: {
      type: String,
      enum: ["callerdesk"],
      default: "callerdesk",
    },
    mode: {
      type: String,
      enum: ["reseller", "byo"],
      default: "reseller",
    },
    enabled: {
      type: Boolean,
      default: true,
    },
    virtualNumber: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    existingBusinessNumber: {
      type: String,
      trim: true,
      default: "",
    },
    virtualNumberNormalized: {
      type: String,
      trim: true,
      index: true,
      default: "",
    },
    numberStatus: {
      type: String,
      enum: ["pending", "kyc_pending", "available", "assigned", "suspended", "released"],
      default: "assigned",
    },
    callerdeskBaseUrl: {
      type: String,
      trim: true,
      default: "https://app.callerdesk.io/api",
    },
    callerdeskAuthcode: {
      type: String,
      trim: true,
      default: "",
    },
    callerdeskApiKey: {
      type: String,
      trim: true,
      default: "",
    },
    recordingEnabled: {
      type: Boolean,
      default: true,
    },
    missedCallAutoFollowup: {
      type: Boolean,
      default: true,
    },
    fallbackExecutiveId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    roundRobinCursor: {
      type: Number,
      default: 0,
    },
    webhookSecret: {
      type: String,
      trim: true,
      default: "",
    },
    sarvam: {
      enabled: { type: Boolean, default: false },
      apiKey: { type: String, trim: true, default: "" },
      orgId: { type: String, trim: true, default: "" },
      workspaceId: { type: String, trim: true, default: "" },
      appId: { type: String, trim: true, default: "" },
      appVersion: { type: Number, default: 1 },
      connectionId: { type: String, trim: true, default: "" },
      agentPhoneNumber: { type: String, trim: true, default: "" },
      monthlyMinuteLimit: { type: Number, default: 1000 },
    },
  },
  { timestamps: true }
);

const normalizeVirtualNumber = function () {
  if (this.virtualNumber) {
    const digits = String(this.virtualNumber).replace(/\D/g, "");
    this.virtualNumberNormalized = digits.length >= 10 ? digits.slice(-10) : digits;
  }
};

telephonyConfigSchema.pre("validate", normalizeVirtualNumber);
telephonyConfigSchema.pre("save", normalizeVirtualNumber);

const TelephonyConfig = mongoose.model("TelephonyConfig", telephonyConfigSchema);
export { telephonyConfigSchema };
export default TelephonyConfig;
