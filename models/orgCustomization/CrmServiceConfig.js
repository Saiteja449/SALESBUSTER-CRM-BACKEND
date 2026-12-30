import mongoose from "mongoose";

const crmServiceConfigSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    key: { type: String, required: true, trim: true, lowercase: true },
    name: { type: String, required: true, trim: true },
    category: { type: String, default: "General", trim: true },
    description: { type: String, default: "", trim: true },
    keywords: { type: [String], default: [] },
    defaultPipelineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CrmPipeline",
      default: null,
    },
    defaultStageKey: { type: String, default: "", trim: true },
    assignedFieldKeys: { type: [String], default: [] },
    requiredFieldKeys: { type: [String], default: [] },
    assignmentRule: {
      type: String,
      enum: ["default", "round_robin", "team", "specific_user"],
      default: "default",
    },
    welcomeTemplateName: { type: String, default: "", trim: true },
    followupEnabled: { type: Boolean, default: true },
    coachMaterialIds: { type: [String], default: [] },
    isActive: { type: Boolean, default: true, index: true },
    order: { type: Number, default: 0 },
  },
  { timestamps: true, collection: "crm_service_configs" }
);

crmServiceConfigSchema.index({ organizationId: 1, key: 1 }, { unique: true });

crmServiceConfigSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: (_, ret) => {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const CrmServiceConfig =
  mongoose.models.CrmServiceConfig ||
  mongoose.model("CrmServiceConfig", crmServiceConfigSchema);
export { crmServiceConfigSchema };
export default CrmServiceConfig;
