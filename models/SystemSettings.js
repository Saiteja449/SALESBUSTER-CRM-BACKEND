import mongoose from "mongoose";

const systemSettingsSchema = new mongoose.Schema(
  {
    globalAIEnabled: {
      type: Boolean,
      default: true,
    },
    welcomeMessageEnabled: {
      type: Boolean,
      default: true,
    },
    welcomeMessageTemplate: {
      type: String,
      default: "",
    },
    welcomeMessageFallbackService: {
      type: String,
      default: "",
    },
    missedCallMessageEnabled: {
      type: Boolean,
      default: true,
    },
    missedCallMessageTemplate: {
      type: String,
      default: "",
    },
    missedCallDifferentNumberTemplate: {
      type: String,
      default: "",
    },
    gstRate: {
      type: Number,
      default: 18, // Configurable GST percentage (e.g. 18 for 18%)
      min: 0,
      max: 100,
    },
    extraRepMonthlyPriceYearly: {
      type: Number,
      default: 899, // ₹899/month for yearly plan (₹10,788/yr)
      min: 0,
    },
    extraRepMonthlyPriceQuarterly: {
      type: Number,
      default: 1199, // ₹1,199/month for quarterly plan (₹3,597/quarter)
      min: 0,
    },
    addonCatalogConfigured: {
      type: Boolean,
      default: false,
    },
    addonCatalog: [
      {
        id: { type: String, required: true, trim: true },
        title: { type: String, required: true, trim: true },
        price: { type: Number, min: 0 }, // Monthly add-on rate; checkout multiplies by plan months.
        description: { type: String, default: "", trim: true },
        icon: { type: String, default: "Sparkles", trim: true },
        features: [{ type: String, trim: true }],
        isActive: { type: Boolean, default: true },
      },
    ],
    planCatalogConfigured: {
      type: Boolean,
      default: false,
    },
    planCatalog: [
      {
        id: { type: String, required: true, trim: true },
        title: { type: String, required: true, trim: true },
        price: { type: Number, required: true, min: 0 },
        period: { type: String, default: "year", trim: true },
        durationMonths: { type: Number, default: 12, min: 1 },
        description: { type: String, default: "", trim: true },
        popular: { type: Boolean, default: false },
        saveBadge: { type: String, default: "", trim: true },
        features: [{ type: String, trim: true }],
        aiWalletCreditsInr: { type: Number, default: 0, min: 0 },
        isActive: { type: Boolean, default: true },
      },
    ],
    aiModelPricing: [
      {
        modelId: { type: String, required: true, trim: true },
        displayName: { type: String, required: true, trim: true },
        provider: { type: String, default: "google", trim: true },
        inputRatePer1MInr: { type: Number, default: 0, min: 0 },
        outputRatePer1MInr: { type: Number, default: 0, min: 0 },
        perRequestFlatInr: { type: Number, default: 0, min: 0 },
        isActive: { type: Boolean, default: true },
      },
    ],
    updatedBy: {
      type: String,
      default: "System",
    },
  },
  { timestamps: true }
);

systemSettingsSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: function (doc, ret) {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const SystemSettings = mongoose.model("SystemSettings", systemSettingsSchema);
export default SystemSettings;
