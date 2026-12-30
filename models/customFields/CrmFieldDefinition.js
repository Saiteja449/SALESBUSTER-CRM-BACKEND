import mongoose from "mongoose";

const crmFieldDefinitionSchema = new mongoose.Schema(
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
    groupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CrmFieldGroup",
      default: null,
      index: true,
    },
    label: { type: String, required: true, trim: true },
    localizedLabels: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    internalName: { type: String, required: true, trim: true, lowercase: true },
    description: { type: String, default: "", trim: true },
    placeholder: { type: String, default: "", trim: true },
    helpText: { type: String, default: "", trim: true },
    exampleValue: { type: mongoose.Schema.Types.Mixed, default: null },
    fieldType: { type: String, required: true, trim: true, index: true },
    fieldSource: {
      type: String,
      enum: ["system", "standard", "custom", "computed"],
      default: "custom",
      index: true,
    },
    storageType: {
      type: String,
      enum: ["column", "text", "number", "decimal", "boolean", "date", "datetime", "json", "reference", "multi", "attachment", "computed"],
      default: "text",
    },
    existingColumnMapping: { type: String, default: "", trim: true },
    configuration: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    defaultValue: { type: mongoose.Schema.Types.Mixed, default: undefined },
    validationRules: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    aiExtractionConfig: { type: mongoose.Schema.Types.Mixed, default: () => ({ enabled: false }) },
    formulaExpression: { type: String, default: "", trim: true },
    rollupConfig: { type: mongoose.Schema.Types.Mixed, default: null },
    isSystem: { type: Boolean, default: false },
    isStandard: { type: Boolean, default: false },
    isCustom: { type: Boolean, default: true },
    isRequired: { type: Boolean, default: false },
    requiredPolicy: {
      type: String,
      enum: ["always", "new_records_only", "manual_form", "explicit_edit", "pipeline_stage"],
      default: "new_records_only",
    },
    isUnique: { type: Boolean, default: false },
    isReadonly: { type: Boolean, default: false },
    isSensitive: { type: Boolean, default: false },
    isSearchable: { type: Boolean, default: true },
    isFilterable: { type: Boolean, default: true },
    isSortable: { type: Boolean, default: true },
    isReportable: { type: Boolean, default: true },
    isVisibleInTable: { type: Boolean, default: false },
    isVisibleInForm: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true, index: true },
    status: {
      type: String,
      enum: ["draft", "published", "archived"],
      default: "published",
      index: true,
    },
    displayOrder: { type: Number, default: 0 },
    version: { type: Number, default: 1 },
    templateId: { type: String, default: "", trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "crm_field_definitions" }
);

crmFieldDefinitionSchema.index(
  { organizationId: 1, objectId: 1, internalName: 1 },
  { unique: true }
);
crmFieldDefinitionSchema.index({ organizationId: 1, objectKey: 1, isActive: 1, displayOrder: 1 });

crmFieldDefinitionSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: (_, ret) => {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const CrmFieldDefinition =
  mongoose.models.CrmFieldDefinition ||
  mongoose.model("CrmFieldDefinition", crmFieldDefinitionSchema);
export { crmFieldDefinitionSchema };
export default CrmFieldDefinition;
