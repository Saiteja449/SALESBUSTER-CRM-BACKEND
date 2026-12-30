import mongoose from "mongoose";

const rubricCriterionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    weight: { type: Number, min: 0, max: 100, default: 25 },
    guidance: { type: String, default: "", trim: true },
  },
  { _id: false }
);

const scenarioSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    serviceKey: { type: String, default: "", trim: true },
    persona: { type: String, default: "Prospective Customer", trim: true },
    difficulty: { type: String, enum: ["easy", "medium", "hard"], default: "medium" },
    objections: { type: [String], default: [] },
    language: { type: String, default: "English", trim: true },
  },
  { _id: true }
);

const crmCoachAndCallConfigSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      unique: true,
      index: true,
    },
    coachRubric: {
      type: [rubricCriterionSchema],
      default: [
        { key: "communication", label: "Communication", weight: 25, guidance: "Clarity, tone, and active listening." },
        { key: "product_explanation", label: "Product Explanation", weight: 25, guidance: "Accurate explanation tied to customer needs." },
        { key: "objection_handling", label: "Objection Handling", weight: 25, guidance: "Addressing price, timing, and competitor concerns." },
        { key: "closing", label: "Closing", weight: 25, guidance: "Clear next step, demo, or follow-up commitment." },
      ],
    },
    coachScenarios: { type: [scenarioSchema], default: [] },
    coachRecommendationTemplate: { type: String, default: "", trim: true },
    callIntelligence: {
      autoRecord: { type: Boolean, default: true },
      autoTranscribe: { type: Boolean, default: true },
      preferredLanguages: { type: [String], default: ["English", "Hindi", "Telugu"] },
      analysisPrompt: { type: String, default: "", trim: true },
      summaryFormat: { type: String, enum: ["bullets", "paragraph", "structured_json"], default: "bullets" },
      retentionDays: { type: Number, default: 180 },
      requireApprovalForFieldUpdates: { type: Boolean, default: true },
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_coach_call_configs" }
);

const CrmCoachAndCallConfig =
  mongoose.models.CrmCoachAndCallConfig ||
  mongoose.model("CrmCoachAndCallConfig", crmCoachAndCallConfigSchema);
export { crmCoachAndCallConfigSchema };
export default CrmCoachAndCallConfig;
