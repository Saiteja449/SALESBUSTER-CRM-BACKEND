import fs from "fs";
import path from "path";
import crypto from "crypto";
import { QdrantClient } from "@qdrant/js-client-rest";
import { QdrantVectorStore } from "@langchain/qdrant";
import { GoogleGenerativeAIEmbeddings } from "@langchain/google-genai";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { PDFLoader } from "@langchain/community/document_loaders/fs/pdf";
import { Document } from "@langchain/core/documents";
import mammoth from "mammoth";
import {
  checkWalletBalance,
  deductAiWalletUsage,
  estimateTokensFromText,
} from "./aiWalletService.js";

const getQdrantConfig = (requireEmbeddings = true) => {
  const qdrantUrl = process.env.CLUSTER_ENDPOINT;
  const qdrantApiKey = process.env.QDRANT_API_KEY;

  if (!qdrantUrl || !qdrantApiKey) {
    throw new Error("Missing CLUSTER_ENDPOINT or QDRANT_API_KEY in environment");
  }

  const client = new QdrantClient({
    url: qdrantUrl,
    apiKey: qdrantApiKey,
  });

  if (!requireEmbeddings) {
    return { client, embeddings: null };
  }

  const geminiApiKey = process.env.GEMINI_API_KEY;
  if (!geminiApiKey) {
    throw new Error(
      "Platform Google Gemini API Key is not configured in environment.",
    );
  }

  const embeddings = new GoogleGenerativeAIEmbeddings({
    apiKey: geminiApiKey,
    model: "gemini-embedding-2",
  });

  return { client, embeddings };
};

/**
 * Validates that a Qdrant collection name does not reference another organization's collection.
 */
export const sanitizeOrgCollectionName = (collectionName, organizationId) => {
  const orgId = organizationId ? organizationId.toString() : "default";
  const trimmed = typeof collectionName === "string" ? collectionName.trim() : "";
  if (!trimmed) return "";
  const match = trimmed.match(/^org_([a-fA-F0-9]{24})_kb$/);
  if (match && match[1].toLowerCase() !== orgId.toLowerCase()) {
    console.warn(
      `[KnowledgeService] Blocked cross-org qdrantCollection '${trimmed}' for org ${orgId}`,
    );
    return "";
  }
  return trimmed;
};

/**
 * Returns clean, safe collection name for an organization
 */
export const getOrgCollectionName = (organization) => {
  const orgId = organization?._id ? organization._id.toString() : "default";
  const safe = sanitizeOrgCollectionName(organization?.aiSettings?.qdrantCollection, orgId);
  return safe || `org_${orgId}_kb`;
};

/**
 * Extracts raw text documents from a file based on its extension
 */
const loadFileDocuments = async (filePath, originalName) => {
  const ext = path.extname(originalName || filePath).toLowerCase();

  if (ext === ".pdf") {
    const loader = new PDFLoader(filePath);
    return await loader.load();
  }

  if (ext === ".docx") {
    const result = await mammoth.extractRawText({ path: filePath });
    return [new Document({ pageContent: result.value || "", metadata: { source: originalName } })];
  }

  // Fallback for .txt, .md, .json, .csv
  const content = fs.readFileSync(filePath, "utf-8");
  return [new Document({ pageContent: content, metadata: { source: originalName } })];
};

/**
 * Ingests an uploaded document into the organization's Qdrant vector store
 */
export const ingestDocumentForOrg = async ({ organization, filePath, originalName, fileSize }) => {
  const orgId = organization?._id || organization;
  if (orgId) {
    const walletCheck = await checkWalletBalance(orgId);
    if (!walletCheck.allowed) {
      throw new Error(walletCheck.reason);
    }
  }
  const { client, embeddings } = getQdrantConfig(true);
  const collectionName = getOrgCollectionName(organization);
  const docId = `doc_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;

  console.log(`[KnowledgeService] Ingesting "${originalName}" for Org: ${organization.name} (${collectionName})`);

  // 1. Load document content
  const rawDocs = await loadFileDocuments(filePath, originalName);

  // 2. Split into chunks and filter out empty/whitespace-only chunks
  const textSplitter = new RecursiveCharacterTextSplitter({
    chunkSize: 1000,
    chunkOverlap: 200,
  });
  const allSplitDocs = await textSplitter.splitDocuments(rawDocs);
  const splitDocs = allSplitDocs.filter(
    (doc) => doc.pageContent && doc.pageContent.trim().length > 0,
  );

  if (splitDocs.length === 0) {
    throw new Error("No readable text content found in document.");
  }

  // 3. Attach metadata
  for (const doc of splitDocs) {
    doc.metadata = {
      ...(doc.metadata || {}),
      docId,
      docName: originalName,
      organizationId: organization._id.toString(),
      organizationName: organization.name,
      uploadedAt: new Date().toISOString(),
    };
  }

  // 4. Ensure Qdrant collection exists (dimension 3072 for gemini-embedding-2)
  const VECTOR_DIMENSION = 3072;
  try {
    const collectionsRes = await client.getCollections();
    const exists = collectionsRes.collections?.some((c) => c.name === collectionName);

    if (exists) {
      try {
        const collInfo = await client.getCollection(collectionName);
        const existingSize = collInfo.config?.params?.vectors?.size;
        if (existingSize && existingSize !== VECTOR_DIMENSION && (collInfo.points_count === 0 || !collInfo.points_count)) {
          console.log(
            `[KnowledgeService] Self-healing mismatched empty collection '${collectionName}' (was ${existingSize}, recreating as ${VECTOR_DIMENSION})...`,
          );
          await client.deleteCollection(collectionName);
          await client.createCollection(collectionName, {
            vectors: {
              size: VECTOR_DIMENSION,
              distance: "Cosine",
            },
          });
          try {
            await client.createPayloadIndex(collectionName, {
              field_name: "metadata.docId",
              field_schema: "keyword",
            });
          } catch (idxErr) {}
        }
      } catch (inspectErr) {
        console.warn(`[KnowledgeService] Inspect error:`, inspectErr.message);
      }
    } else {
      console.log(`[KnowledgeService] Creating Qdrant collection: ${collectionName} with size: ${VECTOR_DIMENSION}`);
      await client.createCollection(collectionName, {
        vectors: {
          size: VECTOR_DIMENSION,
          distance: "Cosine",
        },
      });
      try {
        await client.createPayloadIndex(collectionName, {
          field_name: "metadata.docId",
          field_schema: "keyword",
        });
      } catch (idxErr) {}
    }
  } catch (collErr) {
    console.warn(`[KnowledgeService] Error checking collection '${collectionName}':`, collErr.message);
  }

  // 5. Ingest chunks in batches with rate-limit retries
  const BATCH_SIZE = 20;
  const DELAY_MS = 2500;

  for (let i = 0; i < splitDocs.length; i += BATCH_SIZE) {
    const batch = splitDocs.slice(i, i + BATCH_SIZE);
    let success = false;
    let attempts = 0;

    while (!success && attempts < 3) {
      try {
        attempts++;
        await QdrantVectorStore.fromDocuments(batch, embeddings, {
          client,
          collectionName,
        });
        success = true;
      } catch (batchErr) {
        console.warn(
          `[KnowledgeService] Batch ${Math.floor(i / BATCH_SIZE) + 1} attempt ${attempts} failed:`,
          batchErr.message,
        );
        if (attempts >= 3) {
          throw new Error(
            `Indexing failed at chunk batch ${Math.floor(i / BATCH_SIZE) + 1}: ${batchErr.message}. If this was a rate limit, please wait a moment and try again.`,
          );
        }
        await new Promise((r) => setTimeout(r, 4000 * attempts));
      }
    }

    if (i + BATCH_SIZE < splitDocs.length) {
      await new Promise((r) => setTimeout(r, DELAY_MS));
    }
  }

  if (orgId && splitDocs.length > 0) {
    const totalChars = splitDocs.reduce((sum, d) => sum + (d.pageContent?.length || 0), 0);
    const embTokens = Math.max(1, Math.ceil(totalChars / 4));
    await deductAiWalletUsage({
      organizationId: orgId,
      model: "gemini-embedding-2",
      feature: "embeddings",
      inputTokens: embTokens,
      outputTokens: 0,
      totalTokens: embTokens,
      metadata: { originalName, chunks: splitDocs.length },
    });
  }

  // 6. Record document in Organization aiSettings
  if (!organization.aiSettings) organization.aiSettings = {};
  if (!organization.aiSettings.knowledgeDocs) organization.aiSettings.knowledgeDocs = [];
  if (!organization.aiSettings.qdrantCollection) {
    organization.aiSettings.qdrantCollection = collectionName;
  }

  const docRecord = {
    docId,
    name: originalName,
    originalName,
    fileSize: fileSize || 0,
    chunkCount: splitDocs.length,
    status: "indexed",
    uploadedAt: new Date(),
  };

  organization.aiSettings.knowledgeDocs.push(docRecord);
  await organization.save();

  console.log(`[KnowledgeService] Successfully indexed ${splitDocs.length} chunks for ${originalName}`);
  return docRecord;
};

/**
 * Deletes a document from the organization's Qdrant vector store and schema
 */
export const deleteDocumentForOrg = async ({ organization, docId }) => {
  const { client } = getQdrantConfig(null, false);
  const collectionName = getOrgCollectionName(organization);

  console.log(`[KnowledgeService] Deleting docId: ${docId} from collection: ${collectionName}`);

  try {
    // Delete vector points matching docId metadata
    await client.delete(collectionName, {
      filter: {
        must: [
          {
            key: "metadata.docId",
            match: { value: docId },
          },
        ],
      },
    });
  } catch (err) {
    console.warn(`[KnowledgeService] Qdrant point delete warning: ${err.message}`);
  }

  // Remove from organization metadata
  if (organization.aiSettings?.knowledgeDocs) {
    organization.aiSettings.knowledgeDocs = organization.aiSettings.knowledgeDocs.filter(
      (d) => d.docId !== docId,
    );
    await organization.save();
  }

  return { success: true, docId };
};

/**
 * Returns list of knowledge documents for organization
 */
export const listDocumentsForOrg = (organization) => {
  return organization?.aiSettings?.knowledgeDocs || [];
};
