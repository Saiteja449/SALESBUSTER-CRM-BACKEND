import mongoose from "mongoose";

const crmAutomationRuleSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true },
    trigger: {
      type: String,
      enum: [
        "lead_created",
        "status_changed",
        "stage_changed",
        "missed_call",
        "followup_overdue",
        "no_response_days",
        "custom_field_changed",
      ],
      required: true,
      index: true,
    },
    serviceKeys: { type: [String], default: [] },
    pipelineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CrmPipeline",
      default: null,
    },
    stageKeys: { type: [String], default: [] },
    delayMinutes: { type: Number, default: 0 },
    quietHoursStart: { type: String, default: "21:00" },
    quietHoursEnd: { type: String, default: "09:00" },
    actionType: {
      type: String,
      enum: [
        "send_whatsapp_template",
        "create_followup",
        "assign_rep",
        "update_status",
        "notify_manager",
      ],
      default: "send_whatsapp_template",
    },
    templateName: { type: String, default: "", trim: true },
    actionPayload: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    respectOptOut: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_automation_rules" }
);

const CrmAutomationRule =
  mongoose.models.CrmAutomationRule ||
  mongoose.model("CrmAutomationRule", crmAutomationRuleSchema);
export { crmAutomationRuleSchema };
export default CrmAutomationRule;
