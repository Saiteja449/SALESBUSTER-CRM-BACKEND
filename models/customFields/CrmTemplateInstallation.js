import mongoose from "mongoose";

const crmTemplateInstallationSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    templateKey: { type: String, required: true, trim: true, lowercase: true, index: true },
    templateName: { type: String, required: true, trim: true },
    version: { type: String, default: "1.0.0" },
    installedFieldIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "CrmFieldDefinition" }],
    installedGroupIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "CrmFieldGroup" }],
    status: { type: String, enum: ["installed", "uninstalled"], default: "installed" },
    installedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_template_installations" }
);

const CrmTemplateInstallation =
  mongoose.models.CrmTemplateInstallation ||
  mongoose.model("CrmTemplateInstallation", crmTemplateInstallationSchema);
export { crmTemplateInstallationSchema };
export default CrmTemplateInstallation;
