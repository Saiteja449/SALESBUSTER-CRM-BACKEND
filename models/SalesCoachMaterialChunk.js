import mongoose from "mongoose";

const salesCoachMaterialChunkSchema = new mongoose.Schema(
  {
    materialId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SalesCoachMaterial",
      required: true,
      index: true,
    },
    title: {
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
      default: "document",
    },
    chunkIndex: {
      type: Number,
      default: 0,
    },
    content: {
      type: String,
      required: true,
      trim: true,
    },
  },
  { timestamps: true }
);

// MongoDB text index for fast Qdrant-free retrieval strictly inside this tenant DB
salesCoachMaterialChunkSchema.index(
  { content: "text", title: "text", serviceName: "text" },
  { weights: { title: 5, serviceName: 3, content: 1 } }
);
salesCoachMaterialChunkSchema.index({ materialId: 1, chunkIndex: 1 });

const SalesCoachMaterialChunk = mongoose.model(
  "SalesCoachMaterialChunk",
  salesCoachMaterialChunkSchema
);
export default SalesCoachMaterialChunk;
