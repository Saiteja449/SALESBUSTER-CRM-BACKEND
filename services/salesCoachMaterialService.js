import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { PDFLoader } from "@langchain/community/document_loaders/fs/pdf";
import { Document } from "@langchain/core/documents";
import mammoth from "mammoth";

const SALES_COACH_UPLOAD_ROOT = path.resolve("uploads", "sales-coach");

export const ensureOrgMaterialDir = (organizationId) => {
  const safeOrgId = String(organizationId || "default").replace(/[^a-zA-Z0-9_-]/g, "_");
  const dir = path.join(SALES_COACH_UPLOAD_ROOT, safeOrgId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
};

export const safeUnlinkMaterialFile = (filePath) => {
  if (!filePath) return;
  try {
    const resolved = path.resolve(filePath);
    if (resolved.startsWith(SALES_COACH_UPLOAD_ROOT) && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch (err) {
    console.warn("[SalesCoachMaterial] File cleanup warning:", err.message);
  }
};

export const detectMaterialType = ({ explicitType = "", mimeType = "", originalName = "", videoUrl = "" }) => {
  const normalized = String(explicitType || "").toLowerCase().trim();
  if (["document", "image", "video"].includes(normalized)) {
    return normalized;
  }
  if (videoUrl && !originalName) {
    return "video";
  }
  const mime = String(mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  const ext = path.extname(originalName || "").toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)) return "image";
  if ([".mp4", ".webm", ".mov", ".m4v"].includes(ext)) return "video";
  return "document";
};

const extractDocumentText = async (filePath, originalName) => {
  const ext = path.extname(originalName || filePath).toLowerCase();

  if (ext === ".pdf") {
    const loader = new PDFLoader(filePath);
    const docs = await loader.load();
    return docs.map((d) => d.pageContent || "").join("\n\n");
  }

  if (ext === ".docx") {
    const result = await mammoth.extractRawText({ path: filePath });
    return result?.value || "";
  }

  if ([".txt", ".md", ".csv", ".json"].includes(ext)) {
    return fs.readFileSync(filePath, "utf-8");
  }

  throw new Error("Unsupported document format. Please upload PDF, DOCX, TXT, MD, or CSV files.");
};

const buildSearchTokens = (query = "") => {
  return String(query || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3)
    .slice(0, 12);
};

/**
 * Indexes a SalesCoachMaterial into tenant-scoped MongoDB chunks ONLY (zero Qdrant).
 * - For documents: extracts full text (PDF/DOCX/TXT/MD/CSV) and splits into chunks.
 * - For images/videos: indexes title + description + aiNotes so AI knows what they cover.
 */
export const indexSalesCoachMaterialChunks = async ({ tenantModels, material }) => {
  const { SalesCoachMaterialChunk } = tenantModels;
  if (!SalesCoachMaterialChunk || !material?._id) {
    return { chunkCount: 0, extractedTextLength: 0 };
  }

  // Clear any prior chunks for this material (safe for re-indexing)
  await SalesCoachMaterialChunk.deleteMany({ materialId: material._id });

  const headerParts = [];
  if (material.title) headerParts.push(`Title: ${material.title}`);
  if (material.serviceName) headerParts.push(`Service/Product: ${material.serviceName}`);
  if (material.description) headerParts.push(`Description: ${material.description}`);
  if (material.aiNotes) headerParts.push(`Key Notes: ${material.aiNotes}`);
  const headerText = headerParts.join("\n").trim();

  let bodyText = "";
  if (material.type === "document" && material.filePath && fs.existsSync(material.filePath)) {
    bodyText = await extractDocumentText(material.filePath, material.originalName);
  }

  const combinedText = [headerText, bodyText].filter(Boolean).join("\n\n").trim();
  if (!combinedText) {
    return { chunkCount: 0, extractedTextLength: 0 };
  }

  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: 900,
    chunkOverlap: 150,
  });

  const rawDocs = await splitter.splitDocuments([
    new Document({ pageContent: combinedText }),
  ]);

  const chunks = rawDocs
    .map((doc) => String(doc?.pageContent || "").trim())
    .filter(Boolean)
    .slice(0, 300) // safety cap per material
    .map((content, idx) => ({
      materialId: material._id,
      title: material.title || "",
      serviceName: material.serviceName || "",
      type: material.type || "document",
      chunkIndex: idx,
      content,
    }));

  if (chunks.length > 0) {
    await SalesCoachMaterialChunk.insertMany(chunks);
  }

  return {
    chunkCount: chunks.length,
    extractedTextLength: combinedText.length,
  };
};

/**
 * Deletes a SalesCoachMaterial, its MongoDB chunks, and its file on disk.
 */
export const deleteSalesCoachMaterialById = async ({ tenantModels, materialId }) => {
  const { SalesCoachMaterial, SalesCoachMaterialChunk } = tenantModels;
  const material = await SalesCoachMaterial.findById(materialId);
  if (!material) {
    return null;
  }

  if (SalesCoachMaterialChunk) {
    await SalesCoachMaterialChunk.deleteMany({ materialId: material._id });
  }
  safeUnlinkMaterialFile(material.filePath);
  await SalesCoachMaterial.findByIdAndDelete(material._id);
  return material;
};

/**
 * Retrieves Sales Coach training material excerpts from tenant MongoDB (NO Qdrant).
 * Priority:
 *  1) Explicitly linked `materialIds` on the scenario/session
 *  2) Service-matching or general org SalesCoachMaterial chunks matching `query`
 */
export const retrieveSalesCoachMaterialContext = async ({
  tenantModels,
  query = "",
  materialIds = [],
  serviceName = "",
  limit = 5,
}) => {
  const { SalesCoachMaterialChunk } = tenantModels || {};
  if (!SalesCoachMaterialChunk) return [];

  const validMaterialIds = (Array.isArray(materialIds) ? materialIds : [])
    .map((id) => String(id?._id || id || "").trim())
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  const formatChunk = (chunk, isLinked = false) => ({
    source: `${isLinked ? "Attached " : ""}${chunk.type === "document" ? "Product Doc" : chunk.type === "video" ? "Training Video" : "Product Image"}: ${chunk.title || "Sales Coach Material"}`,
    content: String(chunk.content || "").trim().slice(0, 700),
    materialId: String(chunk.materialId || ""),
  });

  const collected = [];
  const seenKeys = new Set();
  const pushUnique = (chunks, isLinked = false) => {
    for (const c of chunks) {
      const key = `${c.materialId}:${c.chunkIndex}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      if (c?.content?.trim()) {
        collected.push(formatChunk(c, isLinked));
      }
      if (collected.length >= limit) break;
    }
  };

  const searchTokens = buildSearchTokens(query);
  const regexPattern = searchTokens.length > 0
    ? searchTokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")
    : "";

  const searchWithScope = async (scopeFilter, isLinked = false) => {
    if (collected.length >= limit) return;
    const remaining = limit - collected.length;

    // 1. Try MongoDB text index first when query is meaningful
    if (String(query || "").trim()) {
      try {
        const textMatches = await SalesCoachMaterialChunk.find(
          { ...scopeFilter, $text: { $search: String(query).trim() } },
          { score: { $meta: "textScore" } }
        )
          .sort({ score: { $meta: "textScore" } })
          .limit(remaining)
          .lean();
        pushUnique(textMatches, isLinked);
      } catch (err) {
        // Text index may not be built yet on fresh tenant DB — fall back gracefully
      }
    }

    // 2. Regex keyword fallback if still under limit
    if (collected.length < limit && regexPattern) {
      const regexMatches = await SalesCoachMaterialChunk.find({
        ...scopeFilter,
        content: { $regex: regexPattern, $options: "i" },
      })
        .sort({ chunkIndex: 1 })
        .limit(limit - collected.length)
        .lean();
      pushUnique(regexMatches, isLinked);
    }

    // 3. For explicitly attached materials, always include leading chunks so AI sees the doc
    if (collected.length < limit && isLinked) {
      const leading = await SalesCoachMaterialChunk.find(scopeFilter)
        .sort({ chunkIndex: 1 })
        .limit(limit - collected.length)
        .lean();
      pushUnique(leading, true);
    }
  };

  // Priority 1: Scenario-attached materials
  if (validMaterialIds.length > 0) {
    await searchWithScope({ materialId: { $in: validMaterialIds } }, true);
  }

  // Priority 2: Target service materials (when still need more context)
  if (collected.length < limit && String(serviceName || "").trim()) {
    const escapedService = String(serviceName).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    await searchWithScope(
      { serviceName: { $regex: `^${escapedService}$`, $options: "i" } },
      false
    );
  }

  // Priority 3: General org Sales Coach materials (still strictly inside tenant DB)
  if (collected.length < limit && validMaterialIds.length === 0) {
    await searchWithScope({}, false);
  }

  return collected;
};
