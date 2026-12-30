import mongoose from "mongoose";

const crmFieldOptionSchema = new mongoose.Schema(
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
    optionKey: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    value: { type: String, required: true, trim: true },
    color: { type: String, default: "#6366f1", trim: true },
    icon: { type: String, default: "", trim: true },
    parentValue: { type: String, default: "", trim: true },
    displayOrder: { type: Number, default: 0 },
    isDefault: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "crm_field_options" }
);

crmFieldOptionSchema.index({ organizationId: 1, fieldId: 1, optionKey: 1 }, { unique: true });

crmFieldOptionSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: (_, ret) => {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const CrmFieldOption =
  mongoose.models.CrmFieldOption ||
  mongoose.model("CrmFieldOption", crmFieldOptionSchema);
export { crmFieldOptionSchema };
export default CrmFieldOption;
