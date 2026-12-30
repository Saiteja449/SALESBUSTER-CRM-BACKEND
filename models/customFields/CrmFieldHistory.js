import mongoose from "mongoose";

const crmFieldHistorySchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    objectKey: { type: String, required: true, trim: true, lowercase: true, index: true },
    recordId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
    fieldId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CrmFieldDefinition",
      default: null,
      index: true,
    },
    internalName: { type: String, default: "", trim: true },
    scope: { type: String, enum: ["value", "schema", "layout", "permission", "condition", "template"], default: "value", index: true },
    action: { type: String, required: true, trim: true },
    previousValue: { type: mongoose.Schema.Types.Mixed, default: null },
    newValue: { type: mongoose.Schema.Types.Mixed, default: null },
    source: {
      type: String,
      enum: ["manual", "bulk_update", "import", "api", "workflow", "integration", "ai", "system", "migration"],
      default: "manual",
    },
    reason: { type: String, default: "", trim: true },
    correlationId: { type: String, default: "", trim: true },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    changedByName: { type: String, default: "", trim: true },
  },
  { timestamps: true, collection: "crm_field_history" }
);

crmFieldHistorySchema.index({ organizationId: 1, objectKey: 1, recordId: 1, createdAt: -1 });
crmFieldHistorySchema.index({ organizationId: 1, fieldId: 1, createdAt: -1 });

const CrmFieldHistory =
  mongoose.models.CrmFieldHistory ||
  mongoose.model("CrmFieldHistory", crmFieldHistorySchema);
export { crmFieldHistorySchema };
export default CrmFieldHistory;
