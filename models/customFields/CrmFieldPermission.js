import mongoose from "mongoose";

const crmFieldPermissionSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    fieldId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CrmFieldDefinition",
      required: true,
      index: true,
    },
    subjectType: {
      type: String,
      enum: ["role", "user", "team", "api"],
      required: true,
    },
    subjectId: { type: String, required: true, trim: true }, // e.g. "sales person", userId, teamId
    accessMode: {
      type: String,
      enum: ["full", "view_only", "no_access", "masked", "owner_only", "team_only"],
      default: "full",
    },
    canView: { type: Boolean, default: true },
    canCreate: { type: Boolean, default: true },
    canEdit: { type: Boolean, default: true },
    canClear: { type: Boolean, default: true },
    canExport: { type: Boolean, default: true },
    canImport: { type: Boolean, default: true },
    canSearch: { type: Boolean, default: true },
    canFilter: { type: Boolean, default: true },
    canReport: { type: Boolean, default: true },
    canUseInWorkflow: { type: Boolean, default: true },
    canUseInAi: { type: Boolean, default: true },
    canViewHistory: { type: Boolean, default: true },
    maskPattern: { type: String, default: "last4", trim: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_field_permissions" }
);

crmFieldPermissionSchema.index(
  { organizationId: 1, fieldId: 1, subjectType: 1, subjectId: 1 },
  { unique: true }
);

const CrmFieldPermission =
  mongoose.models.CrmFieldPermission ||
  mongoose.model("CrmFieldPermission", crmFieldPermissionSchema);
export { crmFieldPermissionSchema };
export default CrmFieldPermission;
