import mongoose from "mongoose";

const stageSubSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true, lowercase: true },
    label: { type: String, required: true, trim: true },
    color: { type: String, default: "#6366f1", trim: true },
    order: { type: Number, default: 0 },
    type: {
      type: String,
      enum: ["open", "won", "lost", "paused"],
      default: "open",
    },
    probability: { type: Number, min: 0, max: 100, default: 0 },
    slaHours: { type: Number, default: 0 },
    requiredFields: { type: [String], default: [] },
    allowedNextStages: { type: [String], default: [] },
    isActive: { type: Boolean, default: true },
  },
  { _id: false }
);

const crmPipelineSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true },
    key: { type: String, required: true, trim: true, lowercase: true },
    description: { type: String, default: "", trim: true },
    serviceKeys: { type: [String], default: [] },
    isDefault: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
    stages: { type: [stageSubSchema], default: [] },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_pipelines" }
);

crmPipelineSchema.index({ organizationId: 1, key: 1 }, { unique: true });

crmPipelineSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: (_, ret) => {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const CrmPipeline =
  mongoose.models.CrmPipeline || mongoose.model("CrmPipeline", crmPipelineSchema);
export { crmPipelineSchema };
export default CrmPipeline;
