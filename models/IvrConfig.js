import mongoose from "mongoose";

const ivrOptionSchema = new mongoose.Schema(
  {
    digit: {
      type: String,
      required: true,
      trim: true,
    },
    label: {
      type: String,
      required: true,
      trim: true,
    },
    department: {
      type: String,
      trim: true,
      default: "",
    },
    targetType: {
      type: String,
      enum: ["department", "team", "executive"],
      default: "executive",
    },
    targetId: {
      type: String,
      trim: true,
      default: "",
    },
    routingStrategy: {
      type: String,
      enum: ["lead_owner", "round_robin", "available", "team"],
      default: "lead_owner",
    },
    backupTargetType: {
      type: String,
      enum: ["none", "department", "team", "executive"],
      default: "none",
    },
    backupTargetId: {
      type: String,
      trim: true,
      default: "",
    },
  },
  { _id: false }
);

const ivrConfigSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      unique: true,
      index: true,
    },
    enabled: {
      type: Boolean,
      default: false,
    },
    greetingText: {
      type: String,
      trim: true,
      default: "Welcome. Please select an option to connect with our team.",
    },
    greetingAudioUrl: {
      type: String,
      trim: true,
      default: "",
    },
    timeoutSeconds: {
      type: Number,
      default: 8,
      min: 3,
      max: 30,
    },
    maxRetries: {
      type: Number,
      default: 2,
      min: 1,
      max: 5,
    },
    options: {
      type: [ivrOptionSchema],
      default: [],
    },
    roundRobinCursor: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

const IvrConfig = mongoose.model("IvrConfig", ivrConfigSchema);
export { ivrConfigSchema };
export default IvrConfig;
