import mongoose from "mongoose";

const crmFormLayoutSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    objectKey: { type: String, required: true, trim: true, lowercase: true, index: true },
    name: { type: String, required: true, trim: true },
    surface: {
      type: String,
      enum: ["create", "edit", "quick_create", "detail", "mobile_create", "mobile_edit", "public_form", "website_form"],
      default: "create",
      index: true,
    },
    assignmentScope: {
      role: { type: String, default: "" },
      teamId: { type: String, default: "" },
      userId: { type: String, default: "" },
      pipelineStage: { type: String, default: "" },
    },
    isDefault: { type: Boolean, default: false },
    status: { type: String, enum: ["draft", "published", "archived"], default: "draft", index: true },
    version: { type: Number, default: 1 },
    sections: { type: [mongoose.Schema.Types.Mixed], default: [] },
    versionHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
    publishedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_form_layouts" }
);

crmFormLayoutSchema.index({ organizationId: 1, objectKey: 1, surface: 1, status: 1 });

const CrmFormLayout =
  mongoose.models.CrmFormLayout ||
  mongoose.model("CrmFormLayout", crmFormLayoutSchema);
export { crmFormLayoutSchema };
export default CrmFormLayout;
