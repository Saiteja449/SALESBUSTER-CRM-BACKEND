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
      enum: ["exotel"],
      default: "exotel",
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
    exotelSubdomain: {
      type: String,
      trim: true,
      default: "api.exotel.com",
    },
    exotelAccountSid: {
      type: String,
      trim: true,
      default: "",
    },
    exotelApiKey: {
      type: String,
      trim: true,
      default: "",
    },
    exotelApiToken: {
      type: String,
      trim: true,
      default: "",
    },
    exotelAppId: {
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
    webhookSecret: {
      type: String,
      trim: true,
      default: "",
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
