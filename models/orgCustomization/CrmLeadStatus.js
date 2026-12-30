import mongoose from "mongoose";

const crmLeadStatusSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    key: { type: String, required: true, trim: true, lowercase: true },
    label: { type: String, required: true, trim: true },
    color: { type: String, default: "#6366f1", trim: true },
    icon: { type: String, default: "Circle", trim: true },
    category: {
      type: String,
      enum: ["new", "active", "followup", "won", "lost", "dnd"],
      default: "active",
    },
    mapToLegacyStatus: { type: String, default: "New", trim: true },
    order: { type: Number, default: 0 },
    isSystem: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "crm_lead_statuses" }
);

crmLeadStatusSchema.index({ organizationId: 1, key: 1 }, { unique: true });

crmLeadStatusSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: (_, ret) => {
    ret.id = ret._id.toString();
    delete ret._id;
  },
});

const CrmLeadStatus =
  mongoose.models.CrmLeadStatus || mongoose.model("CrmLeadStatus", crmLeadStatusSchema);
export { crmLeadStatusSchema };
export default CrmLeadStatus;
