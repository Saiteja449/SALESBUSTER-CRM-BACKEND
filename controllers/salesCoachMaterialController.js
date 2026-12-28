import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import {
  detectMaterialType,
  indexSalesCoachMaterialChunks,
  deleteSalesCoachMaterialById,
  safeUnlinkMaterialFile,
} from "../services/salesCoachMaterialService.js";

const isValidHttpUrl = (raw) => {
  try {
    const parsed = new URL(String(raw || "").trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
};

const serializeMaterial = (doc) => {
  const m = doc?.toObject ? doc.toObject() : doc;
  if (!m) return null;
  return {
    _id: m._id,
    title: m.title,
    description: m.description || "",
    serviceName: m.serviceName || "",
    type: m.type,
    originalName: m.originalName || "",
    mimeType: m.mimeType || "",
    fileSize: m.fileSize || 0,
    hasFile: Boolean(m.filePath),
    videoUrl: m.videoUrl || "",
    aiNotes: m.aiNotes || "",
    extractedTextLength: m.extractedTextLength || 0,
    chunkCount: m.chunkCount || 0,
    status: m.status || "ready",
    errorMessage: m.errorMessage || "",
    uploadedBy: m.uploadedBy || null,
    uploadedByName: m.uploadedByName || "Sales Manager",
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
};

export const listMaterials = async (req, res) => {
  try {
    const { SalesCoachMaterial } = req.tenantModels;
    const filter = {};
    if (req.query.type && ["document", "image", "video"].includes(String(req.query.type))) {
      filter.type = String(req.query.type);
    }
    if (req.query.serviceName) {
      filter.serviceName = String(req.query.serviceName).trim();
    }
    if (req.query.search) {
      const escaped = String(req.query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [
        { title: { $regex: escaped, $options: "i" } },
        { description: { $regex: escaped, $options: "i" } },
        { serviceName: { $regex: escaped, $options: "i" } },
      ];
    }

    const materials = await SalesCoachMaterial.find(filter)
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    return res.status(200).json({
      success: true,
      data: materials.map(serializeMaterial),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const createMaterial = async (req, res) => {
  try {
    const { SalesCoachMaterial } = req.tenantModels;
    const {
      title = "",
      description = "",
      serviceName = "",
      type: explicitType = "",
      videoUrl = "",
      aiNotes = "",
    } = req.body || {};

    const uploadedFile = req.file || null;
    const trimmedVideoUrl = String(videoUrl || "").trim();

    if (!uploadedFile && !trimmedVideoUrl) {
      return res.status(400).json({
        success: false,
        message: "Please upload a file (PDF/DOCX/TXT/Image/MP4) or provide a video URL.",
      });
    }

    if (!uploadedFile && trimmedVideoUrl && !isValidHttpUrl(trimmedVideoUrl)) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid http(s) video URL.",
      });
    }

    const resolvedType = detectMaterialType({
      explicitType,
      mimeType: uploadedFile?.mimetype || "",
      originalName: uploadedFile?.originalname || "",
      videoUrl: trimmedVideoUrl,
    });

    const resolvedTitle =
      String(title || "").trim() ||
      (uploadedFile?.originalname
        ? path.basename(uploadedFile.originalname, path.extname(uploadedFile.originalname))
        : "Training Material");

    const material = await SalesCoachMaterial.create({
      title: resolvedTitle,
      description: String(description || "").trim(),
      serviceName: String(serviceName || "").trim(),
      type: resolvedType,
      filePath: uploadedFile?.path || "",
      originalName: uploadedFile?.originalname || "",
      mimeType: uploadedFile?.mimetype || "",
      fileSize: uploadedFile?.size || 0,
      videoUrl: trimmedVideoUrl,
      aiNotes: String(aiNotes || "").trim(),
      status: "processing",
      uploadedBy: req.user._id || req.user.id,
      uploadedByName: req.user.name || "Sales Manager",
    });

    try {
      const { chunkCount, extractedTextLength } = await indexSalesCoachMaterialChunks({
        tenantModels: req.tenantModels,
        material,
      });
      material.chunkCount = chunkCount;
      material.extractedTextLength = extractedTextLength;
      material.status = "ready";
      material.errorMessage = "";
      await material.save();
    } catch (indexErr) {
      material.status = "failed";
      material.errorMessage = indexErr.message || "Failed to extract text for AI.";
      await material.save();
    }

    return res.status(201).json({
      success: true,
      data: serializeMaterial(material),
    });
  } catch (err) {
    if (req.file?.path) {
      safeUnlinkMaterialFile(req.file.path);
    }
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const updateMaterial = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid material ID." });
    }
    const { SalesCoachMaterial } = req.tenantModels;
    const material = await SalesCoachMaterial.findById(id);
    if (!material) {
      return res.status(404).json({ success: false, message: "Material not found." });
    }

    const { title, description, serviceName, aiNotes, videoUrl } = req.body || {};
    if (title !== undefined && String(title).trim()) material.title = String(title).trim();
    if (description !== undefined) material.description = String(description).trim();
    if (serviceName !== undefined) material.serviceName = String(serviceName).trim();
    if (aiNotes !== undefined) material.aiNotes = String(aiNotes).trim();
    if (videoUrl !== undefined) {
      const trimmed = String(videoUrl).trim();
      if (trimmed && !isValidHttpUrl(trimmed)) {
        return res.status(400).json({ success: false, message: "Invalid video URL." });
      }
      material.videoUrl = trimmed;
    }

    await material.save();

    try {
      const { chunkCount, extractedTextLength } = await indexSalesCoachMaterialChunks({
        tenantModels: req.tenantModels,
        material,
      });
      material.chunkCount = chunkCount;
      material.extractedTextLength = extractedTextLength;
      material.status = "ready";
      material.errorMessage = "";
      await material.save();
    } catch (indexErr) {
      material.status = "failed";
      material.errorMessage = indexErr.message || "Failed to refresh AI index.";
      await material.save();
    }

    return res.status(200).json({
      success: true,
      data: serializeMaterial(material),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const streamMaterialFile = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid material ID." });
    }
    const { SalesCoachMaterial } = req.tenantModels;
    const material = await SalesCoachMaterial.findById(id).lean();
    if (!material || !material.filePath) {
      return res.status(404).json({ success: false, message: "Material file not found." });
    }

    const resolvedPath = path.resolve(material.filePath);
    const allowedRoot = path.resolve("uploads", "sales-coach");
    if (!resolvedPath.startsWith(allowedRoot) || !fs.existsSync(resolvedPath)) {
      return res.status(404).json({ success: false, message: "File is no longer available on disk." });
    }

    if (material.mimeType) {
      res.setHeader("Content-Type", material.mimeType);
    }
    const isDownload = String(req.query.download || "") === "1";
    const safeName = String(material.originalName || material.title || "material").replace(/[^a-zA-Z0-9.\-_ ]/g, "_");
    res.setHeader(
      "Content-Disposition",
      `${isDownload ? "attachment" : "inline"}; filename="${safeName}"`
    );

    return res.sendFile(resolvedPath);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const deleteMaterial = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid material ID." });
    }
    const deleted = await deleteSalesCoachMaterialById({
      tenantModels: req.tenantModels,
      materialId: id,
    });
    if (!deleted) {
      return res.status(404).json({ success: false, message: "Material not found." });
    }
    return res.status(200).json({ success: true, message: "Material deleted." });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
