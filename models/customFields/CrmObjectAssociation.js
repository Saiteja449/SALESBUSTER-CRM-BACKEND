import mongoose from "mongoose";

const crmObjectAssociationSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    sourceObjectKey: { type: String, required: true, trim: true, lowercase: true },
    sourceRecordId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    targetObjectKey: { type: String, required: true, trim: true, lowercase: true },
    targetRecordId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    label: { type: String, default: "related", trim: true },
    relationshipType: {
      type: String,
      enum: ["one_to_one", "one_to_many", "many_to_many"],
      default: "many_to_many",
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_object_associations" }
);

crmObjectAssociationSchema.index(
  { organizationId: 1, sourceObjectKey: 1, sourceRecordId: 1, targetObjectKey: 1, targetRecordId: 1, label: 1 },
  { unique: true }
);

const CrmObjectAssociation =
  mongoose.models.CrmObjectAssociation ||
  mongoose.model("CrmObjectAssociation", crmObjectAssociationSchema);
export { crmObjectAssociationSchema };
export default CrmObjectAssociation;
