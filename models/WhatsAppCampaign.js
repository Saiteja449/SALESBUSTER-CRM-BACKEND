import mongoose from "mongoose";

const variableMappingSubSchema = new mongoose.Schema(
  {
    paramIndex: {
      type: String,
      required: true, // "1", "2", etc.
    },
    sourceType: {
      type: String,
      enum: ["lead_field", "static_value", "organization_field"],
      default: "lead_field",
    },
    fieldKey: {
      type: String,
      default: "", // e.g. "name", "service", "companyName", "assignedTo"
    },
    staticValue: {
      type: String,
      default: "",
    },
    fallback: {
      type: String,
      default: "",
    },
  },
  { _id: false }
);

const audienceCriteriaSubSchema = new mongoose.Schema(
  {
    filterType: {
      type: String,
      enum: ["all", "filtered", "manual_selection", "csv_import"],
      default: "filtered",
    },
    leadStatus: [
      {
        type: String,
      },
    ],
    services: [
      {
        type: String,
      },
    ],
    assignedTo: [
      {
        type: mongoose.Schema.Types.Mixed,
      },
    ],
    cities: [
      {
        type: String,
      },
    ],
    tags: [
      {
        type: String,
      },
    ],
    sources: [
      {
        type: String,
      },
    ],
    leadType: {
      type: String,
      default: "all",
    },
    dateRange: {
      start: { type: Date, default: null },
      end: { type: Date, default: null },
    },
    manualLeadIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Lead",
      },
    ],
    requireConsent: {
      type: Boolean,
      default: true,
    },
  },
  { _id: false }
);

const whatsAppCampaignSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    wabaId: {
      type: String,
      default: "",
      trim: true,
      index: true,
    },
    templateId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "WhatsAppTemplate",
      required: true,
    },
    templateName: {
      type: String,
      required: true,
      trim: true,
    },
    templateLanguage: {
      type: String,
      default: "en_US",
      trim: true,
    },
    variableMappings: [variableMappingSubSchema],
    headerMedia: {
      type: {
        type: String,
        enum: ["IMAGE", "DOCUMENT", "VIDEO"],
      },
      url: {
        type: String,
        default: "",
      },
      fileName: {
        type: String,
        default: "",
      },
    },
    audienceCriteria: {
      type: audienceCriteriaSubSchema,
      default: () => ({}),
    },
    status: {
      type: String,
      enum: [
        "Draft",
        "Scheduled",
        "Queued",
        "Running",
        "Paused",
        "Completed",
        "Cancelled",
        "Failed",
      ],
      default: "Draft",
      index: true,
    },
    scheduleType: {
      type: String,
      enum: ["immediate", "once", "recurring", "specific_dates"],
      default: "immediate",
    },
    scheduledAt: {
      type: Date,
      default: null,
      index: true,
    },
    scheduledDates: [
      {
        type: Date,
      },
    ],
    recurringSchedule: {
      frequency: {
        type: String,
        enum: ["daily", "weekly", "custom_dates"],
        default: "daily",
      },
      daysOfWeek: [{ type: Number }], // 0 = Sun, 1 = Mon, ..., 6 = Sat
      time: { type: String, default: "10:00" }, // "HH:mm" in 24h
      startDate: { type: Date, default: null },
      endDate: { type: Date, default: null },
      lastRunAt: { type: Date, default: null },
      nextRunAt: { type: Date, default: null, index: true },
      completedRunsCount: { type: Number, default: 0 },
    },
    dynamicAudience: {
      type: Boolean,
      default: true,
    },
    preventDuplicateLeads: {
      type: Boolean,
      default: true,
    },
    messagesPerSecond: {
      type: Number,
      default: 5,
      min: 1,
      max: 80,
    },
    totalRecipients: {
      type: Number,
      default: 0,
    },
    queuedCount: {
      type: Number,
      default: 0,
    },
    sentCount: {
      type: Number,
      default: 0,
    },
    deliveredCount: {
      type: Number,
      default: 0,
    },
    readCount: {
      type: Number,
      default: 0,
    },
    failedCount: {
      type: Number,
      default: 0,
    },
    skippedCount: {
      type: Number,
      default: 0,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    createdByName: {
      type: String,
      default: "Agent",
    },
  },
  { timestamps: true }
);

whatsAppCampaignSchema.index({ status: 1, createdAt: -1 });
whatsAppCampaignSchema.index({ status: 1, scheduledAt: 1 });
whatsAppCampaignSchema.index({ status: 1, "recurringSchedule.nextRunAt": 1 });

whatsAppCampaignSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: function (doc, ret) {
    ret.id = ret._id ? ret._id.toString() : ret.id;
    ret._id = ret.id;
  },
});

const WhatsAppCampaign = mongoose.model("WhatsAppCampaign", whatsAppCampaignSchema);

export { whatsAppCampaignSchema };
export default WhatsAppCampaign;
