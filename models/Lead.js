import { toInternationalPhone } from "../utils/phoneUtils.js";
import mongoose from "mongoose";

const leadSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      trim: true,
      default: "",
    },
    phone: {
      type: String,
      required: function () {
        return this.source !== "Instagram" && this.source !== "Meta Ads";
      },
      default: "",
      index: true,
      set: function (val) {
        if (val) {
          this.phoneNormalized = toInternationalPhone(val);
        }
        return val;
      },
    },
    phoneNormalized: {
      type: String,
      index: true,
      default: "",
    },
    instagramIgsid: {
      type: String,
      index: true,
      default: "",
    },
    instagramUsername: {
      type: String,
      default: "",
    },
    callLeadKey: {
      type: String,
      unique: true,
      sparse: true,
      select: false,
    },
    email: {
      type: String,
    },
    company: {
      type: String,
      trim: true,
      default: "",
    },
    source: {
      type: String,
      enum: [
        "Email",
        "WhatsApp",
        "Instagram",
        "Meta Ads",
        "Google Ads",
        "YouTube",
        "Justdial",
        "LinkedIn Ads",
        "Website Form",
        "Website Chat",
        "Call",
        "Manual Entry",
        "Mobile App",
        "Excel Import",
        "Excel Imports",
        // "Target Intelligence",
      ],
      default: "Manual Entry",
    },
    campaignName: {
      type: String,
      trim: true,
      default: "",
      index: true,
    },
    // Meta lead IDs are unique per CRM tenant and make webhook retries idempotent.
    metaLeadId: { type: String, default: undefined, select: false },
    metaIdentityKey: { type: String, default: undefined, select: false },
    metaPageId: { type: String, default: "", select: false },
    metaFormId: { type: String, default: "", index: true },
    metaCampaignId: { type: String, default: "", index: true },
    metaAdId: { type: String, default: "", index: true },
    utmSource: {
      type: String,
      trim: true,
      default: "",
    },
    utmMedium: {
      type: String,
      trim: true,
      default: "",
    },
    utmCampaign: {
      type: String,
      trim: true,
      default: "",
    },
    service: {
      type: String,
      required: true,
      default: "General Enquiry",
      trim: true,
    },
    services: {
      type: [String],
      default: [],
    },

    assignedTo: {
      type: mongoose.Schema.Types.Mixed,
      ref: "User",
      default: "Unassigned",
      index: true,
    },
    joinedAt: {
      type: Date,
    },
    status: {
      type: String,
      enum: [
        "New",
        "Missed Call",
        "Follow Up",
        "Not Interested",
        "Not Attended",
        "Not Responding",
        "Price Issue",
        "Future Leads",
        "DND",
        "Converted",
      ],
      default: "New",
    },
    convertedAt: {
      type: Date,
      default: null,
      index: true,
    },
    leadType: {
      type: String,
      default: "Client",
    },
    providerService: {
      type: String,
    },
    nextFollowUp: {
      type: String, // Kept as string to easily map to HTML date input format "YYYY-MM-DD"
    },
    followupTime: {
      type: String,
    },
    notes: {
      type: String,
    },
    city: {
      type: String,
    },
    preferredContactMethod: {
      type: String,
      enum: ["Email", "SMS", "WhatsApp", "Phone", "Call",""],
      default: "",
    },
    priority: {
      type: String,
      enum: ["High", "Medium", "Low"],
      default: "Medium",
    },
    dealValue: {
      type: Number,
    },
    expectedCloseDate: {
      type: Date,
    },
    tags: {
      type: [String],
      default: [],
    },
    unreadCount: {
      type: Number,
      default: 0,
    },
    hasUnread: {
      type: Boolean,
      default: false,
    },
    importantLead: {
      type: Boolean,
      default: false,
    },
    appointmentDate: {
      type: String,
    },
    appointmentTime: {
      type: String,
    },
    lastMessage: {
      type: String,
    },
    lastActivity: {
      type: Date,
    },
    aiEnabled: {
      type: Boolean,
      default: true,
    },
    aiPausedUntil: {
      type: Date,
      default: null,
    },
    aiQualification: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    aiTags: {
      type: [String],
      default: [],
    },
    isOptedOut: {
      type: Boolean,
      default: false,
      index: true,
    },
    optedOutAt: {
      type: Date,
      default: null,
    },
    lastCloudInboundAt: {
      type: Date,
      default: null,
    },
    serviceWindowExpiresAt: {
      type: Date,
      default: null,
      index: true,
    },
    hasWhatsAppConsent: {
      type: Boolean,
      default: true,
      index: true,
    },
    consentSource: {
      type: String,
      default: "Inquiry Form",
    },
    isOldLead: {
      type: Boolean,
      default: false,
    },
    conversationSummary: {
      type: String,
    },
    sentiment: {
      type: String,
    },
    probabilityOfConversion: {
      type: Number,
    },
    nextAction: {
      type: String,
    },
    followUpCount: {
      type: Number,
      default: 0,
    },
    lastFollowUpSentAt: {
      type: Date,
    },
    automatedFollowUpsActive: {
      type: Boolean,
      default: true,
    },
    callCount: {
      type: Number,
      default: 0,
      index: true,
    },
    repCallCounts: [
      {
        salespersonId: {
          type: mongoose.Schema.Types.Mixed,
          ref: "User",
        },
        salespersonName: {
          type: String,
          default: "",
        },
        count: {
          type: Number,
          default: 0,
        },
        lastCalledAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
    lastCallAt: {
      type: Date,
      default: null,
    },
    callHistory: [
      {
        callEventId: {
          type: String,
          default: null,
          index: true,
        },
        salespersonId: {
          type: mongoose.Schema.Types.Mixed,
          ref: "User",
          default: null,
        },
        salespersonName: {
          type: String,
          default: "",
        },
        callType: {
          type: String,
          default: "outgoing",
        },
        status: {
          type: String,
          default: "connected",
        },
        duration: {
          type: Number,
          default: 0,
        },
        calledAt: {
          type: Date,
          default: Date.now,
        },
        recordingUrl: {
          type: String,
          default: null,
        },
        recordingName: {
          type: String,
          default: null,
        },
        recordingId: {
          type: mongoose.Schema.Types.ObjectId,
          default: null,
        },
      },
    ],
    recordings: [
      {
        callEventId: {
          type: String,
          default: null,
        },
        name: String,
        url: String,
        audioDeletedAt: Date,
        transcription: String,
        analysis: String,
        analysisStatus: { type: String, default: "pending" }, // pending, completed, failed
        analysisError: String,
        duration: Number,
        salespersonId: {
          type: mongoose.Schema.Types.Mixed,
          ref: "User",
          default: null,
        },
        salespersonName: {
          type: String,
          default: "",
        },
        uploadedAt: { type: Date, default: Date.now },
      },
    ],
    // Customer-level Collections (strictly separate from sales lead `status`)
    collection: {
      enabled: {
        type: Boolean,
        default: false,
        index: true,
      },
      outstandingBalance: {
        type: Number,
        default: 0,
        min: 0,
        index: true,
      },
      currency: {
        type: String,
        default: "INR",
      },
      agingMode: {
        type: String,
        enum: ["auto", "manual", "unset"],
        default: "unset",
      },
      overdueSinceDate: {
        type: Date,
        default: null,
      },
      agingBucket: {
        type: String,
        enum: ["0_30", "31_60", "61_90", "91_120", "121_150", "151_180", "over_180", null],
        default: null,
        index: true,
      },
      manualAgingBucket: {
        type: String,
        enum: ["0_30", "31_60", "61_90", "91_120", "121_150", "151_180", "over_180", null],
        default: null,
      },
      useBucketBalances: {
        type: Boolean,
        default: false,
      },
      bucketBalances: {
        "0_30": { type: Number, default: 0, min: 0 },
        "31_60": { type: Number, default: 0, min: 0 },
        "61_90": { type: Number, default: 0, min: 0 },
        "91_120": { type: Number, default: 0, min: 0 },
        "121_150": { type: Number, default: 0, min: 0 },
        "151_180": { type: Number, default: 0, min: 0 },
        over_180: { type: Number, default: 0, min: 0 },
      },
      status: {
        type: String,
        enum: [
          "current",
          "overdue",
          "follow_up",
          "promised",
          "partial_paid",
          "paid",
          "disputed",
          "legal_notice",
          "legal_escalation",
          "written_off",
        ],
        default: "current",
        index: true,
      },
      legalStatus: {
        type: String,
        default: "",
        trim: true,
      },
      lastPaymentDate: {
        type: Date,
        default: null,
      },
      lastPaymentAmount: {
        type: Number,
        default: 0,
      },
      totalCollected: {
        type: Number,
        default: 0,
      },
      promisedPaymentDate: {
        type: Date,
        default: null,
      },
      promisedPaymentAmount: {
        type: Number,
        default: 0,
      },
      latestNote: {
        type: String,
        default: "",
        trim: true,
      },
      latestNoteAt: {
        type: Date,
        default: null,
      },
      nextFollowUpDate: {
        type: String,
        default: "",
        index: true,
      },
      assignedToSnapshot: {
        type: String,
        default: "",
      },
      updatedAt: {
        type: Date,
        default: null,
      },
    },
  },
  { timestamps: true },
);

// Supports the common lead-list filter and newest-first ordering.
leadSchema.index({ assignedTo: 1, createdAt: -1, _id: -1 });
leadSchema.index({ createdAt: -1, _id: -1 });
leadSchema.index({ status: 1 });
leadSchema.index({ status: 1, isOldLead: 1, joinedAt: 1, createdAt: 1 });
leadSchema.index({ tags: 1 });
leadSchema.index({ status: 1, source: 1, createdAt: -1 });
leadSchema.index({ service: 1 });
leadSchema.index({ source: 1 });
leadSchema.index({ phoneNormalized: 1, source: 1 });
leadSchema.index({ assignedTo: 1, status: 1 });
leadSchema.index({ status: 1, createdAt: -1 });
leadSchema.index({ "recordings.uploadedAt": 1 });
leadSchema.index({ "callHistory.recordingUrl": 1 }, { sparse: true });
leadSchema.index({ metaLeadId: 1 }, { unique: true, sparse: true });
leadSchema.index({ metaIdentityKey: 1 }, { unique: true, sparse: true });
leadSchema.index({ "collection.enabled": 1, "collection.status": 1, "collection.agingBucket": 1 });
leadSchema.index({ "collection.enabled": 1, assignedTo: 1, "collection.outstandingBalance": -1 });

const normalizeLeadPhone = function () {
  if (this.phone) {
    this.phoneNormalized = toInternationalPhone(this.phone);
  }
};

leadSchema.pre("save", function setConversionTimestamp() {
  if (this.isModified("status")) {
    this.convertedAt = String(this.status || "").toLowerCase() === "converted" ? new Date() : null;
  }
});

const syncConversionTimestampOnQueryUpdate = function () {
  const update = this.getUpdate();
  if (!update || Array.isArray(update)) return;
  const nextStatus = update.$set?.status ?? update.status;
  if (nextStatus === undefined) return;
  update.$set = update.$set || {};
  update.$set.convertedAt = String(nextStatus).toLowerCase() === "converted" ? new Date() : null;
  this.setUpdate(update);
};
leadSchema.pre("findOneAndUpdate", syncConversionTimestampOnQueryUpdate);
leadSchema.pre("updateOne", syncConversionTimestampOnQueryUpdate);
leadSchema.pre("updateMany", syncConversionTimestampOnQueryUpdate);
leadSchema.pre("validate", normalizeLeadPhone);
leadSchema.pre("save", normalizeLeadPhone);

// Cascade delete associated records when a lead is deleted
leadSchema.pre("findOneAndDelete", async function () {
  const doc = await this.model.findOne(this.getQuery());
  if (doc) {
    const id = doc._id;
    const db = this.model?.db || mongoose.connection;
    const getModel = (name) => db.models[name] || mongoose.model(name);
    await getModel("Followup").deleteMany({ leadId: id });
    await getModel("Conversation").deleteMany({ leadId: id });
    await getModel("Message").deleteMany({ leadId: id });
  }
});

leadSchema.pre("deleteOne", { document: true, query: true }, async function () {
  const id =
    this._id ||
    (this.getQuery && (await this.model.findOne(this.getQuery()))?._id);
  if (id) {
    const db = this.model?.db || this.db || mongoose.connection;
    const getModel = (name) => db.models[name] || mongoose.model(name);
    await getModel("Followup").deleteMany({ leadId: id });
    await getModel("Conversation").deleteMany({ leadId: id });
    await getModel("Message").deleteMany({ leadId: id });
  }
});

// Convert _id to id for frontend compatibility
leadSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: function (doc, ret) {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const Lead = mongoose.model("Lead", leadSchema);
export default Lead;
