import mongoose from "mongoose";

const widgetSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    enabled: { type: Boolean, default: true },
    size: { type: String, enum: ["sm", "md", "lg"], default: "md" },
    order: { type: Number, default: 0 },
  },
  { _id: false }
);

const crmDashboardLayoutSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    role: { type: String, required: true, trim: true, lowercase: true },
    widgets: {
      type: [widgetSchema],
      default: [
        { id: "kpi_leads", label: "Total Leads KPI", enabled: true, size: "sm", order: 1 },
        { id: "kpi_frt", label: "First Response Time", enabled: true, size: "sm", order: 2 },
        { id: "today_followups", label: "Today's Follow-ups", enabled: true, size: "md", order: 3 },
        { id: "pipeline_funnel", label: "Pipeline Stage Funnel", enabled: true, size: "lg", order: 4 },
        { id: "conversion_rate", label: "Conversion Rate", enabled: true, size: "sm", order: 5 },
        { id: "rep_leaderboard", label: "Rep Leaderboard", enabled: true, size: "lg", order: 6 },
      ],
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "crm_dashboard_layouts" }
);

crmDashboardLayoutSchema.index({ organizationId: 1, role: 1 }, { unique: true });

const CrmDashboardLayout =
  mongoose.models.CrmDashboardLayout ||
  mongoose.model("CrmDashboardLayout", crmDashboardLayoutSchema);
export { crmDashboardLayoutSchema };
export default CrmDashboardLayout;
