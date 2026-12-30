import mongoose from "mongoose";

const crmFieldValueSchema = new mongoose.Schema(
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
    recordId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    fieldId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CrmFieldDefinition",
      required: true,
      index: true,
    },
    internalName: { type: String, required: true, trim: true, lowercase: true, index: true },
    storageType: { type: String, default: "text" },
    valueText: { type: String, default: undefined },
    valueNumber: { type: Number, default: undefined },
    valueDecimal: { type: mongoose.Schema.Types.Decimal128, default: undefined },
    valueBoolean: { type: Boolean, default: undefined },
    valueDate: { type: String, default: undefined }, // YYYY-MM-DD (no TZ shift)
    valueDatetime: { type: Date, default: undefined },
    valueJson: { type: mongoose.Schema.Types.Mixed, default: undefined },
    valueReference: { type: mongoose.Schema.Types.ObjectId, default: undefined },
    valueMulti: { type: [String], default: undefined },
    normalizedValue: { type: String, default: undefined },
    isCleared: { type: Boolean, default: false },
    version: { type: Number, default: 1 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_field_values" }
);

crmFieldValueSchema.index(
  { organizationId: 1, objectId: 1, recordId: 1, fieldId: 1 },
  { unique: true }
);
crmFieldValueSchema.index({ organizationId: 1, objectKey: 1, fieldId: 1, normalizedValue: 1 });
crmFieldValueSchema.index({ organizationId: 1, objectKey: 1, fieldId: 1, valueNumber: 1 });
crmFieldValueSchema.index({ organizationId: 1, objectKey: 1, fieldId: 1, valueDecimal: 1 });
crmFieldValueSchema.index({ organizationId: 1, objectKey: 1, fieldId: 1, valueDate: 1 });
crmFieldValueSchema.index({ organizationId: 1, objectKey: 1, fieldId: 1, valueBoolean: 1 });
crmFieldValueSchema.index({ organizationId: 1, objectKey: 1, recordId: 1 });

crmFieldValueSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: (_, ret) => {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const CrmFieldValue =
  mongoose.models.CrmFieldValue ||
  mongoose.model("CrmFieldValue", crmFieldValueSchema);
export { crmFieldValueSchema };
export default CrmFieldValue;
