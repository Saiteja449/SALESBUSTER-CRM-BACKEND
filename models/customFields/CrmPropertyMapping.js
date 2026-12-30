import mongoose from "mongoose";

const crmPropertyMappingSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    sourceType: {
      type: String,
      enum: ["meta_ads", "instagram", "google_ads", "website_form", "whatsapp", "excel_import", "webhook", "api"],
      required: true,
      index: true,
    },
    sourceIdentifier: { type: String, default: "default", trim: true },
    objectKey: { type: String, default: "leads", trim: true, lowercase: true },
    externalField: { type: String, required: true, trim: true },
    targetFieldKey: { type: String, required: true, trim: true, lowercase: true },
    transform: { type: String, default: "", trim: true },
    defaultValue: { type: mongoose.Schema.Types.Mixed, default: null },
    optionMappings: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    isActive: { type: Boolean, default: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_property_mappings" }
);

crmPropertyMappingSchema.index(
  { organizationId: 1, sourceType: 1, sourceIdentifier: 1, externalField: 1 },
  { unique: true }
);

const CrmPropertyMapping =
  mongoose.models.CrmPropertyMapping ||
  mongoose.model("CrmPropertyMapping", crmPropertyMappingSchema);
export { crmPropertyMappingSchema };
export default CrmPropertyMapping;
