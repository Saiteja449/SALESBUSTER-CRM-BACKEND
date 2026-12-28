import mongoose from "mongoose";

const salesCoachMaterialSchema = new mongoose.Schema(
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
    serviceName: {
      type: String,
      default: "",
      trim: true,
      index: true,
    },
    type: {
      type: String,
      enum: ["document", "image", "video"],
      required: true,
      index: true,
    },
    // Local file metadata (stored under uploads/sales-coach/<orgId>/)
    filePath: {
      type: String,
      default: "",
      trim: true,
    },
    originalName: {
      type: String,
      default: "",
      trim: true,
    },
    mimeType: {
      type: String,
      default: "",
      trim: true,
    },
    fileSize: {
      type: Number,
      default: 0,
      min: 0,
    },
    // External video URL (YouTube, Loom, Vimeo, Google Drive, direct MP4 URL)
    videoUrl: {
      type: String,
      default: "",
      trim: true,
    },
    // Extra notes / key points for AI grounding (especially helpful for images & videos)
    aiNotes: {
      type: String,
      default: "",
      trim: true,
    },
    extractedTextLength: {
      type: Number,
      default: 0,
      min: 0,
    },
    chunkCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    status: {
      type: String,
      enum: ["ready", "processing", "failed"],
      default: "ready",
      index: true,
    },
    errorMessage: {
      type: String,
      default: "",
      trim: true,
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    uploadedByName: {
      type: String,
      default: "Sales Manager",
      trim: true,
    },
  },
  { timestamps: true }
);

salesCoachMaterialSchema.index({ serviceName: 1, type: 1, createdAt: -1 });

const SalesCoachMaterial = mongoose.model("SalesCoachMaterial", salesCoachMaterialSchema);
export default SalesCoachMaterial;
