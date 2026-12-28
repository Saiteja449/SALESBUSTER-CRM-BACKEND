import mongoose from "mongoose";

const salesCoachAssignmentSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    source: {
      type: String,
      enum: ["manager", "auto_5day_insight"],
      default: "manager",
      index: true,
    },
    insightId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SalesCoachInsight",
      default: null,
      index: true,
    },
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    assignedByName: {
      type: String,
      default: "AI Sales Coach",
      trim: true,
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    assignedToName: {
      type: String,
      default: "Sales Executive",
      trim: true,
    },
    level: {
      type: Number,
      enum: [1, 2, 3],
      required: true,
      default: 1,
    },
    persona: {
      type: String,
      default: "auto",
      trim: true,
    },
    targetService: {
      type: String,
      default: "",
      trim: true,
    },
    objectionFocus: {
      type: [String],
      default: [],
    },
    materialIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "SalesCoachMaterial" }],
      default: [],
    },
    dueDate: {
      type: Date,
      default: null,
    },
    minimumPassingScore: {
      type: Number,
      default: 70,
      min: 0,
      max: 100,
    },
    status: {
      type: String,
      enum: ["pending", "in_progress", "completed"],
      default: "pending",
      index: true,
    },
    passed: {
      type: Boolean,
      default: false,
    },
    completedSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SalesCoachSession",
      default: null,
    },
    completedScore: {
      type: Number,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

salesCoachAssignmentSchema.index({ assignedTo: 1, status: 1, createdAt: -1 });

const SalesCoachAssignment = mongoose.model("SalesCoachAssignment", salesCoachAssignmentSchema);
export default SalesCoachAssignment;
