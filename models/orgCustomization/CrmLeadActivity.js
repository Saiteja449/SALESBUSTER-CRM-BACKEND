import mongoose from "mongoose";

const crmLeadActivitySchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    leadId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Lead",
      required: true,
      index: true,
    },
    eventType: {
      type: String,
      enum: [
        "lead_created",
        "status_changed",
        "stage_changed",
        "field_updated",
        "assignment_changed",
        "call_logged",
        "recording_analyzed",
        "whatsapp_sent",
        "whatsapp_received",
        "followup_scheduled",
        "followup_completed",
        "note_added",
        "daily_remark",
        "monthly_remark",
        "payment_collected",
        "ai_handoff",
        "ai_qualification_updated",
        "missed_call",
        "automation_triggered",
        "outcome_recorded",
      ],
      required: true,
      index: true,
    },
    title: { type: String, required: true, trim: true },
    summary: { type: String, default: "", trim: true },
    metadata: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    source: { type: String, default: "manual", trim: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    actorName: { type: String, default: "", trim: true },
    occurredAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true, collection: "crm_lead_activities" }
);

crmLeadActivitySchema.index({ organizationId: 1, leadId: 1, occurredAt: -1 });

const CrmLeadActivity =
  mongoose.models.CrmLeadActivity ||
  mongoose.model("CrmLeadActivity", crmLeadActivitySchema);
export { crmLeadActivitySchema };
export default CrmLeadActivity;
