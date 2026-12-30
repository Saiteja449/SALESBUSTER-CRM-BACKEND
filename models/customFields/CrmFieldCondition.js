import mongoose from "mongoose";

const crmFieldConditionSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    objectKey: { type: String, required: true, trim: true, lowercase: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    priority: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true, index: true },
    // Supports nested AND/OR groups: { combinator: "AND"|"OR", rules: [{ field, operator, value } | group] }
    conditions: { type: mongoose.Schema.Types.Mixed, required: true },
    // Actions: [{ type: "show"|"hide"|"require"|"optional"|"readonly"|"enable"|"disable"|"set_default"|"message"|"error"|"filter_options", targetField, targetSection, value }]
    actions: { type: [mongoose.Schema.Types.Mixed], default: [] },
    elseActions: { type: [mongoose.Schema.Types.Mixed], default: [] },
    version: { type: Number, default: 1 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_field_conditions" }
);

const CrmFieldCondition =
  mongoose.models.CrmFieldCondition ||
  mongoose.model("CrmFieldCondition", crmFieldConditionSchema);
export { crmFieldConditionSchema };
export default CrmFieldCondition;
