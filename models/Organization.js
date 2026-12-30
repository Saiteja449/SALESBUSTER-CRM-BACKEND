import mongoose from "mongoose";
import crypto from "crypto";

// Sub-Schema for Service Images & Descriptions
export const serviceImageSubSchema = new mongoose.Schema(
  {
    url: {
      type: String,
      required: [true, "Image URL or path is required"],
      trim: true,
    },
    title: {
      type: String,
      default: "",
      trim: true,
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    order: {
      type: Number,
      default: 0,
    },
  },
  { _id: true }
);

// Formal Sub-Schema for Organization Services Catalog
export const serviceSubSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Service name is required"],
      trim: true,
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    keywords: [
      {
        type: String,
        trim: true,
      },
    ],
    category: {
      type: String,
      default: "General",
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    sendImagesEnabled: {
      type: Boolean,
      default: true,
    },
    images: {
      type: [serviceImageSubSchema],
      default: [],
    },
  },
  { _id: true }
);

// Formal Sub-Schema for Lead Qualification Fields / Questions
export const qualificationFieldSubSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: [true, "Field key is required"],
      trim: true,
    },
    label: {
      type: String,
      required: [true, "Field label is required"],
      trim: true,
    },
    type: {
      type: String,
      enum: ["string", "number", "boolean", "select"],
      default: "string",
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    options: [
      {
        type: String,
        trim: true,
      },
    ],
    required: {
      type: Boolean,
      default: false,
    },
  },
  { _id: true }
);

const organizationSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Organization name is required"],
      trim: true,
    },
    email: {
      type: String,
      required: function () {
        return this.accountType !== "guest";
      },
      trim: true,
      lowercase: true,
    },
    mobile: {
      type: String,
      required: [true, "Mobile phone number is required"],
      trim: true,
    },
    website: {
      type: String,
      trim: true,
      default: "",
    },
    seats: {
      type: Number,
      required: [true, "Number of user seats is required"],
      min: [1, "An organization must have at least 1 seat"],
      default: 1,
    },
    amountPaid: {
      type: Number,
      required: [true, "Amount paid is required"],
      min: [0, "Amount paid cannot be negative"],
      default: 0,
    },
    pricingPerSeat: {
      type: Number,
      default: 0,
    },
    paymentMethod: {
      type: String,
      default: "Manual",
    },
    subscriptionPlan: {
      type: String,
      enum: ["monthly", "quarterly", "annually", "annual", "yearly", "starter", "growth", "enterprise"],
      default: "monthly",
      lowercase: true,
      trim: true,
    },
    subscriptionStartDate: {
      type: Date,
      default: Date.now,
    },
    accountType: {
      type: String,
      enum: ["crm", "guest"],
      default: "crm",
      index: true,
    },
    subscriptionEndDate: {
      type: Date,
      required: function () {
        return this.accountType !== "guest";
      },
      index: true,
    },
    isTrial: {
      type: Boolean,
      default: false,
      index: true,
    },
    trialStartDate: {
      type: Date,
      default: null,
    },
    trialEndsAt: {
      type: Date,
      default: null,
      index: true,
    },
    trialConverted: {
      type: Boolean,
      default: false,
    },
    initialCredentialsEmailSent: {
      type: Boolean,
      default: false,
    },
    initialCredentialsEmailSentAt: {
      type: Date,
      default: null,
    },
    credentialsProvisionOrderId: {
      type: String,
      default: "",
    },
    nextBillingDate: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ["active", "inactive", "suspended"],
      default: "active",
      index: true,
    },
    tenantDbName: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AuthUser",
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AuthUser",
    },
    notes: {
      type: String,
      default: "",
    },
    whatsappLineLimit: {
      type: Number,
      enum: [1],
      default: 1,
    },
    addons: {
      whatsappCampaigns: {
        type: Boolean,
        default: false,
        index: true,
      },
      biAnalyst: {
        type: Boolean,
        default: false,
        index: true,
      },
      targetIntelligence: {
        type: Boolean,
        default: false,
        index: true,
      },
      marketingRoi: {
        type: Boolean,
        default: false,
        index: true,
      },
      extraAppConnections: {
        type: Boolean,
        default: false,
        index: true,
      },
      salesCoach: {
        type: Boolean,
        default: false,
        index: true,
      },
    },
    callRecordingUserIds: [{ type: mongoose.Schema.Types.ObjectId }],
    callRecordingAssignmentExpiresAt: { type: Date, default: null },
    addonEntitlements: [
      {
        addonId: { type: String, required: true, trim: true },
        quantity: { type: Number, min: 1 },
        userIds: [{ type: mongoose.Schema.Types.ObjectId }],
        startsAt: { type: Date, required: true },
        expiresAt: { type: Date, required: true, index: true },
        orderId: { type: String, default: "" },
        source: { type: String, enum: ["payment", "admin"], default: "payment" },
      },
    ],
    seatEntitlements: [
      {
        quantity: { type: Number, required: true, min: 1 },
        startsAt: { type: Date, required: true },
        expiresAt: { type: Date, required: true, index: true },
        orderId: { type: String, default: "" },
        source: { type: String, enum: ["payment", "admin"], default: "payment" },
      },
    ],
    manualSeatPausedUserIds: [{ type: mongoose.Schema.Types.ObjectId }],
    currentBillingTerm: {
      startsAt: { type: Date, default: null },
      expiresAt: { type: Date, default: null },
      term: { type: String, default: "" },
      durationMonths: { type: Number, default: null },
    },
    channelAccessSchedule: {
      effectiveAt: { type: Date, default: null },
      allowedChannel: { type: String, enum: ["whatsapp", "instagram", null], default: null },
      previousChannel: { type: String, enum: ["whatsapp", "instagram", null], default: null },
      orderId: { type: String, default: "" },
    },
    seatAccessSchedule: {
      effectiveAt: { type: Date, default: null },
      seatLimit: { type: Number, min: 1, default: null },
      pausedUserIds: [{ type: mongoose.Schema.Types.ObjectId }],
      orderId: { type: String, default: "" },
    },
    aiWallet: {
      balanceInr: {
        type: Number,
        default: 0,
        min: 0,
      },
      totalCreditedInr: {
        type: Number,
        default: 0,
        min: 0,
      },
      totalDeductedInr: {
        type: Number,
        default: 0,
        min: 0,
      },
      totalProviderCostInr: {
        type: Number,
        default: 0,
        min: 0,
      },
      lastRechargedAt: {
        type: Date,
        default: null,
      },
      lastDeductedAt: {
        type: Date,
        default: null,
      },
    },
    aiSettings: {
      isAiConfigured: {
        type: Boolean,
        default: false,
        index: true,
      },
      aiSetupCompletedAt: {
        type: Date,
        default: null,
      },
      companyName: {
        type: String,
        default: "",
        trim: true,
      },
      businessDescription: {
        type: String,
        default: "",
        trim: true,
      },
      agentPersona: {
        type: String,
        default: "friendly, human sales representative",
        trim: true,
      },
      customInstructions: {
        type: String,
        default: "",
        trim: true,
      },
      services: [serviceSubSchema],
      qualificationFields: [qualificationFieldSubSchema],
      welcomeMessageEnabled: {
        type: Boolean,
        default: false,
      },
      welcomeTemplateName: {
        type: String,
        default: "",
        trim: true,
      },
      welcomeHeaderMediaUrl: {
        type: String,
        default: "",
        trim: true,
      },
      missedCallMessageEnabled: {
        type: Boolean,
        default: false,
      },
      missedCallTemplateName: {
        type: String,
        default: "",
        trim: true,
      },
      missedCallHeaderMediaUrl: {
        type: String,
        default: "",
        trim: true,
      },
      unansweredFollowupEnabled: {
        type: Boolean,
        default: false,
      },
      unansweredFollowupTemplateName: {
        type: String,
        default: "",
        trim: true,
      },
      unansweredFollowupHeaderMediaUrl: {
        type: String,
        default: "",
        trim: true,
      },
      serviceImagesAutoSendEnabled: {
        type: Boolean,
        default: true,
      },
      qdrantCollection: {
        type: String,
        default: "",
        trim: true,
      },
      knowledgeDocs: [
        {
          docId: { type: String, required: true },
          name: { type: String, required: true },
          originalName: { type: String, required: true },
          fileUrl: { type: String, default: "" },
          fileSize: { type: Number, default: 0 },
          chunkCount: { type: Number, default: 0 },
          status: {
            type: String,
            enum: ["processing", "indexed", "failed"],
            default: "indexed",
          },
          uploadedAt: { type: Date, default: Date.now },
        },
      ],
      dailyAiUsage: {
        date: {
          type: String,
          default: () => new Date().toISOString().slice(0, 10),
        },
        chatApiCalls: {
          type: Number,
          default: 0,
        },
        audioApiCalls: {
          type: Number,
          default: 0,
        },
        whatsappAiCalls: {
          type: Number,
          default: 0,
        },
        callsApiCalls: {
          type: Number,
          default: 0,
        },
        biAnalystCalls: {
          type: Number,
          default: 0,
        },
        totalApiCalls: {
          type: Number,
          default: 0,
        },
        dailyQuotaLimit: {
          type: Number,
          default: 500,
        },
        lastResetAt: {
          type: Date,
          default: Date.now,
        },
      },
    },
    whatsappCloudSettings: {
      isConfigured: {
        type: Boolean,
        default: false,
        index: true,
      },
      wabaId: {
        type: String,
        default: "",
        trim: true,
        index: true,
      },
      phoneNumberId: {
        type: String,
        default: "",
        trim: true,
        index: true,
      },
      displayPhoneNumber: {
        type: String,
        default: "",
        trim: true,
      },
      verifiedName: {
        type: String,
        default: "",
        trim: true,
      },
      accessTokenEncrypted: {
        type: String,
        default: "",
      },
      qualityRating: {
        type: String,
        default: "UNKNOWN",
      },
      messagingLimitTier: {
        type: String,
        default: "TIER_1K",
      },
      messagesPerSecond: {
        type: Number,
        default: 5,
        min: 1,
        max: 80,
      },
      webhookVerifyToken: {
        type: String,
        default: "",
      },
      lastSyncedAt: {
        type: Date,
        default: null,
      },
      paymentStatus: {
        type: String,
        enum: ["unknown", "active", "missing"],
        default: "unknown",
      },
      paymentErrorCode: {
        type: Number,
        default: null,
      },
      paymentErrorMessage: {
        type: String,
        default: "",
      },
      paymentCheckedAt: {
        type: Date,
        default: null,
      },
    },
    webhookKey: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
      index: true,
      default: () => "sb_whk_" + crypto.randomBytes(16).toString("hex"),
    },
    featureFlags: {
      custom_fields_enabled: { type: Boolean, default: false },
      custom_field_builder_enabled: { type: Boolean, default: false },
      dynamic_layouts_enabled: { type: Boolean, default: false },
      conditional_fields_enabled: { type: Boolean, default: false },
      formula_fields_enabled: { type: Boolean, default: false },
      custom_objects_enabled: { type: Boolean, default: false },
      ai_field_extraction_enabled: { type: Boolean, default: false },
      industry_templates_enabled: { type: Boolean, default: false },
    },
  },
  {
    timestamps: true,
  },
);

/**
 * Returns default AI configuration depending on organization name/type
 */
export const getDefaultAISettings = (orgName = "") => {
  return {
    isAiConfigured: false,
    aiSetupCompletedAt: null,
    companyName: orgName || "Our Company",
    businessDescription: `${orgName || "Our company"} provides premium quality products, consultations, and professional services tailored to our clients' needs.`,
    agentPersona: "friendly, professional sales representative",
    customInstructions: `1. HUMAN TONE: Communicate warmly, politely, and conversationally. Never say you are an AI or bot.
2. PACING: Ask at most 1-2 questions per message to gather customer requirements naturally.
3. PRICING: Do not quote definitive prices without full requirement assessment. Suggest scheduling a call with our team.
4. HUMAN HANDOFF: If the user requests human assistance, transfer them and set disableAI=true.
5. WHATSAPP FORMATTING: Keep messages short (maximum 50-60 words), clean bullet points, bold key terms (*term*), and emojis.`,
    qdrantCollection: "",
    services: [
      {
        name: "General Enquiry",
        description:
          "General inquiry or consultation regarding products, services, and customer requirements.",
        keywords: [
          "enquiry",
          "inquiry",
          "information",
          "help",
          "details",
          "consultation",
        ],
      },
    ],
    qualificationFields: [
      {
        key: "cityAndArea",
        label: "City & Area",
        type: "string",
        description: "Customer's city, area, or preferred project location.",
      },
      {
        key: "primaryIntent",
        label: "Primary Intent",
        type: "string",
        description:
          "Customer's primary objective, service requirement, or product needed.",
      },
      {
        key: "urgencyLevel",
        label: "Urgency Level",
        type: "select",
        options: ["Immediate", "Within 1 Month", "Planning / Just Exploring"],
        description: "Customer's purchasing urgency or required timeframe.",
      },
      {
        key: "interestScore",
        label: "Interest Score (1-10)",
        type: "number",
        description:
          "Assessed customer interest or buying readiness score from 1 to 10.",
      },
      {
        key: "callbackDateTime",
        label: "Callback Date/Time",
        type: "string",
        description:
          "Best callback date and time requested by customer for consultation.",
      },
    ],
    knowledgeDocs: [],
    welcomeMessageEnabled: false,
    welcomeTemplateName: "",
    missedCallMessageEnabled: false,
    missedCallTemplateName: "",
    unansweredFollowupEnabled: false,
    unansweredFollowupTemplateName: "",
    unansweredFollowupHeaderMediaUrl: "",
    serviceImagesAutoSendEnabled: true,
    dailyAiUsage: {
      date: new Date().toISOString().slice(0, 10),
      chatApiCalls: 0,
      audioApiCalls: 0,
      whatsappAiCalls: 0,
      callsApiCalls: 0,
      biAnalystCalls: 0,
      totalApiCalls: 0,
      dailyQuotaLimit: 500,
      lastResetAt: new Date(),
    },
  };
};

organizationSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: function (doc, ret) {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

organizationSchema.index(
  { email: 1 },
  { unique: true, partialFilterExpression: { email: { $type: "string", $gt: "" } } }
);
organizationSchema.index(
  { mobile: 1 },
  { unique: true, partialFilterExpression: { mobile: { $type: "string", $gt: "" } } }
);

export { organizationSchema };
const Organization = mongoose.model("Organization", organizationSchema);
export default Organization;
