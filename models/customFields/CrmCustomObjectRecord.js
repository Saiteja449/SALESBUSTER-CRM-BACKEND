import mongoose from "mongoose";

const crmCustomObjectRecordSchema = new mongoose.Schema(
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
    recordNumber: { type: String, default: "", trim: true, index: true },
    displayName: { type: String, default: "", trim: true },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
    status: { type: String, default: "active", index: true },
    isArchived: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_custom_object_records" }
);

crmCustomObjectRecordSchema.index({ organizationId: 1, objectKey: 1, createdAt: -1 });

const CrmCustomObjectRecord =
  mongoose.models.CrmCustomObjectRecord ||
  mongoose.model("CrmCustomObjectRecord", crmCustomObjectRecordSchema);
export { crmCustomObjectRecordSchema };
export default CrmCustomObjectRecord;
