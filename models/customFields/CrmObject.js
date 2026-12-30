import mongoose from "mongoose";

const crmObjectSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    key: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    singularName: { type: String, required: true, trim: true },
    pluralName: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    icon: { type: String, default: "Database", trim: true },
    isSystem: { type: Boolean, default: false },
    isCustom: { type: Boolean, default: false },
    collectionMapping: { type: String, default: "", trim: true },
    primaryDisplayField: { type: String, default: "name", trim: true },
    secondaryDisplayFields: { type: [String], default: [] },
    autoNumberPrefix: { type: String, default: "", trim: true },
    autoNumberCounter: { type: Number, default: 0 },
    isNavVisible: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_objects" }
);

crmObjectSchema.index({ organizationId: 1, key: 1 }, { unique: true });

crmObjectSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: (_, ret) => {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const CrmObject =
  mongoose.models.CrmObject || mongoose.model("CrmObject", crmObjectSchema);
export { crmObjectSchema };
export default CrmObject;
