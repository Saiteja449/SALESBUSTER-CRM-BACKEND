import mongoose from "mongoose";

const crmFieldGroupSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    objectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CrmObject",
      required: true,
      index: true,
    },
    objectKey: { type: String, required: true, trim: true, lowercase: true, index: true },
    name: { type: String, required: true, trim: true },
    internalName: { type: String, required: true, trim: true, lowercase: true },
    description: { type: String, default: "", trim: true },
    icon: { type: String, default: "Folder", trim: true },
    displayOrder: { type: Number, default: 0 },
    isCollapsible: { type: Boolean, default: true },
    defaultCollapsed: { type: Boolean, default: false },
    visibilityRoles: { type: [String], default: [] },
    isSystem: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
    archivedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_field_groups" }
);

crmFieldGroupSchema.index({ organizationId: 1, objectId: 1, internalName: 1 }, { unique: true });

crmFieldGroupSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: (_, ret) => {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const CrmFieldGroup =
  mongoose.models.CrmFieldGroup || mongoose.model("CrmFieldGroup", crmFieldGroupSchema);
export { crmFieldGroupSchema };
export default CrmFieldGroup;
