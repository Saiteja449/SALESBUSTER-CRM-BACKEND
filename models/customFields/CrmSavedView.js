import mongoose from "mongoose";

const crmSavedViewSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    objectKey: { type: String, required: true, trim: true, lowercase: true, index: true },
    name: { type: String, required: true, trim: true },
    visibility: { type: String, enum: ["personal", "team", "organization"], default: "personal" },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
    columns: { type: [String], default: [] },
    filters: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    sort: { type: [mongoose.Schema.Types.Mixed], default: [] },
    isDefault: { type: Boolean, default: false },
  },
  { timestamps: true, collection: "crm_saved_views" }
);

const CrmSavedView =
  mongoose.models.CrmSavedView ||
  mongoose.model("CrmSavedView", crmSavedViewSchema);
export { crmSavedViewSchema };
export default CrmSavedView;
