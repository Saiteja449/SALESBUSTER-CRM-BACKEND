import {
  uploadResumableMedia,
  createMessageTemplate,
  deleteMessageTemplate,
} from "../services/whatsappCloudService.js";
import { getMetaPaymentStatus } from "../services/whatsappPaymentGuardService.js";
import {
  extractTemplateVariables,
  resolveActiveWabaId,
  syncTemplatesForWaba,
} from "../services/whatsappTemplateSyncService.js";
import {
  decryptApiKey,
  maskApiKey,
} from "../utils/encryption.js";
import { getMasterModels } from "../services/tenantManager.js";
import WAAccount from "../models/WhatsAppAccount.js";
import { findActiveWhatsAppAccount } from "../utils/whatsappAccountLookup.js";
import {
  EXCEL_IMPORT_SOURCES,
  IMPORTED_LEAD_MATCH,
  NON_IMPORTED_LEAD_MATCH,
} from "../utils/leadFilters.js";

/**
 * Normalizes phone string to clean digits only.
 */
export const normalizePhoneNumber = (phone) => {
  if (!phone) return "";
  let clean = String(phone).replace(/\D/g, "");
  if (clean.length === 10) {
    clean = "91" + clean; // Default country code 91 for 10-digit Indian numbers
  }
  return clean;
};

export { extractTemplateVariables };

/**
 * Gets WhatsApp Cloud API configuration status for the authenticated organization.
 */
export const getCloudStatus = async (req, res) => {
  try {
    if (req.user?.role === "sales person" && !req.user?.isOrgOwner) {
      return res.status(403).json({
        success: false,
        message:
          "Access forbidden: Manager or Administrator privileges required",
      });
    }

    const org = req.organization;
    if (!org) {
      return res
        .status(404)
        .json({ success: false, message: "Organization not found." });
    }

    let cloud = org.whatsappCloudSettings || {};
    const orgId = org._id ? org._id.toString() : "";
    const webhookCallbackUrl = `https://betaapi.salesbuster.ai/api/whatsapp/cloud/webhook/${orgId}`;

    // Seamless Coexistence fallback: check if official WhatsApp Coexistence account is connected
    if (!cloud.isConfigured) {
      try {
        const { WAAccount: MasterWA } = getMasterModels();
        const waAccount = await findActiveWhatsAppAccount(
          [req.tenantModels?.WAAccount, MasterWA, WAAccount],
          org._id
        );

        if (waAccount && waAccount.wabaId && waAccount.phoneNumberId) {
          const { Organization } = getMasterModels();
          await Organization.findByIdAndUpdate(org._id, {
            $set: {
              "whatsappCloudSettings.isConfigured": true,
              "whatsappCloudSettings.wabaId": waAccount.wabaId,
              "whatsappCloudSettings.phoneNumberId": waAccount.phoneNumberId,
              "whatsappCloudSettings.displayPhoneNumber": waAccount.displayPhone || "",
              "whatsappCloudSettings.accessTokenEncrypted": waAccount.accessTokenEncrypted,
              "whatsappCloudSettings.lastSyncedAt": waAccount.lastActivityAt || new Date(),
            },
          });
          cloud = {
            ...cloud,
            isConfigured: true,
            wabaId: waAccount.wabaId,
            phoneNumberId: waAccount.phoneNumberId,
            displayPhoneNumber: waAccount.displayPhone || "",
            accessTokenEncrypted: waAccount.accessTokenEncrypted,
            lastSyncedAt: waAccount.lastActivityAt || new Date(),
          };
        }
      } catch (fallbackErr) {
        console.warn("[getCloudStatus] Error checking WAAccount coexistence fallback:", fallbackErr.message);
      }
    }

    const paymentStatusInfo = await getMetaPaymentStatus(
      { ...org.toObject?.() || org, whatsappCloudSettings: cloud },
      { forceRefresh: req.query?.refresh === "true" }
    );

    res.status(200).json({
      success: true,
      data: {
        orgId,
        webhookCallbackUrl,
        isConfigured: !!cloud.isConfigured,
        wabaId: cloud.wabaId || "",
        phoneNumberId: cloud.phoneNumberId || "",
        displayPhoneNumber: cloud.displayPhoneNumber || "",
        verifiedName: cloud.verifiedName || "",
        qualityRating: cloud.qualityRating || "UNKNOWN",
        messagingLimitTier: cloud.messagingLimitTier || "TIER_1K",
        messagesPerSecond: cloud.messagesPerSecond || 5,
        hasToken: !!cloud.accessTokenEncrypted,
        maskedToken: cloud.accessTokenEncrypted
          ? maskApiKey(decryptApiKey(cloud.accessTokenEncrypted))
          : "",
        hasWebhookVerifyToken: !!cloud.webhookVerifyToken,
        maskedWebhookVerifyToken: cloud.webhookVerifyToken
          ? maskApiKey(cloud.webhookVerifyToken)
          : "",
        lastSyncedAt: cloud.lastSyncedAt || null,
        ...paymentStatusInfo,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Disconnects Cloud API account from the organization.
 */
export const disconnectCloudAccount = async (req, res) => {
  try {
    const { Organization } = getMasterModels();
    const org = await Organization.findById(req.organization._id);
    if (!org) {
      return res
        .status(404)
        .json({ success: false, message: "Organization not found." });
    }

    org.whatsappCloudSettings = {
      isConfigured: false,
      wabaId: "",
      phoneNumberId: "",
      displayPhoneNumber: "",
      verifiedName: "",
      accessTokenEncrypted: "",
      qualityRating: "UNKNOWN",
      messagingLimitTier: "TIER_1K",
      messagesPerSecond: 5,
      webhookVerifyToken: "",
      lastSyncedAt: null,
    };

    await org.save();

    res.status(200).json({
      success: true,
      message: "WhatsApp Business Account disconnected successfully.",
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Synchronizes approved message templates from Meta WABA into the tenant database.
 */
export const syncTemplates = async (req, res) => {
  try {
    const org = req.organization;
    const cloud = org?.whatsappCloudSettings;

    if (
      !cloud ||
      !cloud.isConfigured ||
      !cloud.wabaId ||
      !cloud.accessTokenEncrypted
    ) {
      return res.status(400).json({
        success: false,
        message:
          "WhatsApp Cloud API is not connected. Please connect credentials first.",
      });
    }

    const accessToken = decryptApiKey(cloud.accessTokenEncrypted);
    const result = await syncTemplatesForWaba({
      organizationId: org._id,
      wabaId: cloud.wabaId,
      accessToken,
      tenantModels: req.tenantModels,
    });

    res.status(200).json({
      success: true,
      message: `Successfully synchronized ${result.count} message templates.`,
      count: result.count,
      deactivatedCount: result.deactivatedCount,
      templates: result.syncedTemplates,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Gets cached templates from tenant database.
 */
export const getTemplates = async (req, res) => {
  try {
    const { WhatsAppTemplate } = req.tenantModels;
    const { status, category, search, includeArchived } = req.query;
    const activeWabaId = resolveActiveWabaId(req.organization);

    if (!activeWabaId && includeArchived !== "true") {
      return res.status(200).json({ success: true, data: [] });
    }

    const filter = {};
    if (includeArchived !== "true") {
      filter.wabaId = activeWabaId;
      filter.isActive = true;
    }
    if (status) filter.status = status;
    if (category) filter.category = category;
    if (search) filter.name = new RegExp(search.trim(), "i");

    const templates = await WhatsAppTemplate.find(filter).sort({ name: 1 });
    res.status(200).json({ success: true, data: templates });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Creates a new WhatsApp Message Template on Meta and persists it in the tenant DB.
 */
export const createTemplate = async (req, res) => {
  try {
    const org = req.organization;
    const cloud = org?.whatsappCloudSettings;

    if (
      !cloud ||
      !cloud.isConfigured ||
      !cloud.wabaId ||
      !cloud.accessTokenEncrypted
    ) {
      return res.status(400).json({
        success: false,
        message:
          "WhatsApp Cloud API is not connected. Please configure your Meta credentials in Settings first.",
      });
    }

    const accessToken = decryptApiKey(cloud.accessTokenEncrypted);

    // Parse body if sent via FormData
    let templatePayload = req.body;
    if (req.body.template && typeof req.body.template === "string") {
      try {
        templatePayload = JSON.parse(req.body.template);
      } catch (e) {
        return res
          .status(400)
          .json({ success: false, message: "Invalid JSON in template field." });
      }
    }

    let { name, category, language, components, sampleVariables } =
      templatePayload;

    if (!name || typeof name !== "string") {
      return res
        .status(400)
        .json({ success: false, message: "Template name is required." });
    }

    // Sanitize name: Meta requires lowercase letters, numbers, and underscores only
    const sanitizedName = name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9_]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "");

    if (!sanitizedName) {
      return res.status(400).json({
        success: false,
        message: "Template name must contain valid alphanumeric characters.",
      });
    }

    const validCategories = ["MARKETING", "UTILITY", "AUTHENTICATION"];
    const templateCategory = validCategories.includes(category)
      ? category
      : "MARKETING";
    const templateLanguage = language || "en_US";

    let metaComponents = Array.isArray(components) ? [...components] : [];

    // Handle uploaded media sample file if present
    if (req.file) {
      const mimeType = req.file.mimetype || "image/jpeg";
      const originalName = req.file.originalname || "sample_file";
      const handle = await uploadResumableMedia(
        accessToken,
        req.file.buffer,
        mimeType,
        originalName,
      );

      const headerIdx = metaComponents.findIndex((c) => c.type === "HEADER");
      if (headerIdx !== -1) {
        metaComponents[headerIdx].example = {
          header_handle: [handle],
        };
      }
    }

    // Ensure variable examples are properly formatted for Meta review
    const bodyIdx = metaComponents.findIndex((c) => c.type === "BODY");
    if (bodyIdx !== -1) {
      const bodyText = metaComponents[bodyIdx].text || "";
      const varMatches = bodyText.match(/\{\{(\d+)\}\}/g);
      if (varMatches && varMatches.length > 0) {
        const uniqueVars = Array.from(new Set(varMatches)).sort((a, b) => {
          return (
            parseInt(a.replace(/\D/g, "")) - parseInt(b.replace(/\D/g, ""))
          );
        });

        const samplesArray = [];
        uniqueVars.forEach((v, idx) => {
          const varNum = v.replace(/\D/g, "");
          const val =
            (sampleVariables &&
              (sampleVariables[varNum] || sampleVariables[idx])) ||
            `Sample${varNum}`;
          samplesArray.push(String(val));
        });

        metaComponents[bodyIdx].example = {
          body_text: [samplesArray],
        };
      }
    }

    // Ensure TEXT header with variables has example
    const headerIdx = metaComponents.findIndex((c) => c.type === "HEADER");
    if (headerIdx !== -1 && metaComponents[headerIdx].format === "TEXT") {
      const headerText = metaComponents[headerIdx].text || "";
      const varMatches = headerText.match(/\{\{(\d+)\}\}/g);
      if (varMatches && varMatches.length > 0) {
        const sampleVal =
          (sampleVariables &&
            (sampleVariables["header"] || sampleVariables["h1"])) ||
          "Header Sample";
        metaComponents[headerIdx].example = {
          header_text: [String(sampleVal)],
        };
      }
    }

    const metaRequestData = {
      name: sanitizedName,
      category: templateCategory,
      language: templateLanguage,
      components: metaComponents,
    };

    // Submit to Meta Graph API
    const metaResult = await createMessageTemplate(
      cloud.wabaId,
      accessToken,
      metaRequestData,
    );

    // Save to local tenant database
    const { WhatsAppTemplate } = req.tenantModels;
    const { count, variableNames } = extractTemplateVariables(metaComponents);

    const templateDoc = await WhatsAppTemplate.findOneAndUpdate(
      { wabaId: cloud.wabaId, name: sanitizedName, language: templateLanguage },
      {
        $set: {
          wabaId: cloud.wabaId,
          metaTemplateId: metaResult.id,
          name: sanitizedName,
          language: templateLanguage,
          category: metaResult.category || templateCategory,
          status: metaResult.status || "APPROVED",
          isActive: true,
          components: metaComponents,
          variableCount: count,
          variableNames,
          lastSyncedAt: new Date(),
        },
      },
      { upsert: true, returnDocument: "after" },
    );

    res.status(201).json({
      success: true,
      message: `Template "${sanitizedName}" created successfully with status: ${metaResult.status || "PENDING"}.`,
      data: templateDoc,
      meta: metaResult,
    });
  } catch (error) {
    console.error("Create template error:", error);
    const metaMessage = error.meta?.message || error.message;
    res.status(400).json({
      success: false,
      message: `Failed to create WhatsApp template: ${metaMessage}`,
      error: error.meta || null,
    });
  }
};

/**
 * Deletes a WhatsApp template from Meta and the tenant DB.
 */
export const deleteTemplate = async (req, res) => {
  try {
    const org = req.organization;
    const cloud = org?.whatsappCloudSettings;

    if (
      !cloud ||
      !cloud.isConfigured ||
      !cloud.wabaId ||
      !cloud.accessTokenEncrypted
    ) {
      return res.status(400).json({
        success: false,
        message: "WhatsApp Cloud API is not connected.",
      });
    }

    const { id } = req.params;
    const { WhatsAppTemplate } = req.tenantModels;
    const template = await WhatsAppTemplate.findById(id);

    if (!template) {
      return res
        .status(404)
        .json({ success: false, message: "Template not found." });
    }

    if (template.wabaId && template.wabaId !== cloud.wabaId) {
      return res.status(400).json({
        success: false,
        message:
          "This template belongs to a previously connected WhatsApp Business Account and cannot be deleted from the active account.",
      });
    }

    const accessToken = decryptApiKey(cloud.accessTokenEncrypted);

    // Delete on Meta
    try {
      await deleteMessageTemplate(
        cloud.wabaId,
        accessToken,
        template.name,
        template.metaTemplateId,
      );
    } catch (metaErr) {
      console.warn(
        "Warning deleting template from Meta (may already be deleted):",
        metaErr.message,
      );
    }

    // Delete from tenant DB
    await WhatsAppTemplate.findByIdAndDelete(id);

    res.status(200).json({
      success: true,
      message: `Template "${template.name}" deleted successfully.`,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Uploads a reusable media file (image, video, or PDF) for WhatsApp template headers
 * and returns a public URL served from /uploads/whatsapp-headers/.
 */
export const uploadHeaderMedia = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "No file provided.",
      });
    }

    const mimeType = req.file.mimetype || "";
    if (mimeType.startsWith("image/") && req.file.size > 5 * 1024 * 1024) {
      return res.status(400).json({
        success: false,
        message: "Image size must not exceed 5 MB (Meta limit).",
      });
    }

    const relativeUrl = `/uploads/whatsapp-headers/${req.file.filename}`;
    const configuredBase = String(
      process.env.BACKEND_URL || process.env.API_BASE_URL || "",
    )
      .trim()
      .replace(/\/+$/, "");

    let baseUrl = configuredBase;
    if (!baseUrl) {
      const host = req.get("host") || "";
      const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
        .split(",")[0]
        .trim();
      const isLocal =
        host.includes("localhost") ||
        host.includes("127.0.0.1") ||
        host.startsWith("192.168.");
      const protocol = forwardedProto || (host && !isLocal ? "https" : req.protocol);
      baseUrl = `${protocol}://${host}`;
    }

    const fullUrl = `${baseUrl}${relativeUrl}`;
    const isLocalhost =
      /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.)/i.test(fullUrl);

    return res.status(200).json({
      success: true,
      url: fullUrl,
      relativeUrl,
      fileName: req.file.filename,
      originalName: req.file.originalname,
      mimeType,
      size: req.file.size,
      isLocalhost,
    });
  } catch (error) {
    console.error("Error in uploadHeaderMedia:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to upload header media.",
    });
  }
};

/**
 * Estimates audience size and excludes opted-out/invalid contacts based on filter criteria.
 */
export const estimateAudience = async (req, res) => {
  try {
    const { audienceCriteria } = req.body;
    const { Lead, WhatsAppOptOut } = req.tenantModels;

    const leadFilter = buildLeadAudienceQuery(audienceCriteria);
    const leads = await Lead.find(leadFilter).select(
      "phone isOptedOut hasWhatsAppConsent",
    );

    const optOutRecords = await WhatsAppOptOut.find({}).select("phone");
    const optOutSet = new Set(optOutRecords.map((r) => r.phone));

    const requireConsent = audienceCriteria?.requireConsent !== false;

    let totalMatching = leads.length;
    let optedOutCount = 0;
    let unconsentedCount = 0;
    let invalidPhoneCount = 0;
    let eligibleCount = 0;

    for (const lead of leads) {
      const clean = normalizePhoneNumber(lead.phone);
      if (!clean || clean.length < 10) {
        invalidPhoneCount++;
        continue;
      }
      if (lead.isOptedOut || optOutSet.has(clean)) {
        optedOutCount++;
        continue;
      }
      if (requireConsent && lead.hasWhatsAppConsent === false) {
        unconsentedCount++;
        continue;
      }
      eligibleCount++;
    }

    res.status(200).json({
      success: true,
      data: {
        totalMatching,
        optedOutCount,
        unconsentedCount,
        invalidPhoneCount,
        eligibleCount,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Retrieves all distinct Excel import batches / tags with count of leads and upload dates.
 */
export const getAudienceBatches = async (req, res) => {
  try {
    const { Lead } = req.tenantModels;

    const batches = await Lead.aggregate([
      {
        $match: {
          ...IMPORTED_LEAD_MATCH,
          tags: { $exists: true, $ne: [] },
        },
      },
      { $unwind: "$tags" },
      {
        $match: {
          tags: { $nin: [...EXCEL_IMPORT_SOURCES, "", null] },
        },
      },
      {
        $group: {
          _id: "$tags",
          count: { $sum: 1 },
          lastImported: { $max: { $ifNull: ["$joinedAt", "$createdAt"] } },
        },
      },
      {
        $project: {
          _id: 0,
          batchTag: "$_id",
          count: 1,
          lastImported: 1,
        },
      },
      { $sort: { lastImported: -1, count: -1 } },
    ]);

    const totalOldLeadsCount = await Lead.countDocuments(IMPORTED_LEAD_MATCH);
    const rawSources = await Lead.distinct("source");
    const availableSources = (rawSources || []).filter(Boolean).sort();

    res.status(200).json({
      success: true,
      data: {
        totalOldLeadsCount,
        batches,
        availableSources,
      },
    });
  } catch (error) {
    console.error("[getAudienceBatches] Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Helper to construct MongoDB Lead query from audienceCriteria.
 */
export const buildLeadAudienceQuery = (criteria = {}) => {
  const query = {};

  // Respect explicit opt-in consent requirement (default: true)
  if (criteria.requireConsent !== false) {
    query.hasWhatsAppConsent = { $ne: false };
  }

  if (criteria.filterType === "all") {
    return query;
  }

  if (
    criteria.filterType === "manual_selection" &&
    Array.isArray(criteria.manualLeadIds)
  ) {
    query._id = { $in: criteria.manualLeadIds };
    return query;
  }

  if (criteria.leadType === "none") {
    return { _id: { $in: [] } };
  }

  if (criteria.leadType === "old_leads_only") {
    query.$and = [...(query.$and || []), IMPORTED_LEAD_MATCH];
  } else if (criteria.leadType === "new_leads_only") {
    query.$and = [...(query.$and || []), NON_IMPORTED_LEAD_MATCH];
  }

  if (Array.isArray(criteria.sources) && criteria.sources.length > 0) {
    query.source = { $in: criteria.sources };
  }

  if (Array.isArray(criteria.leadStatus) && criteria.leadStatus.length > 0) {
    query.status = { $in: criteria.leadStatus };
  }

  if (Array.isArray(criteria.services) && criteria.services.length > 0) {
    query.service = { $in: criteria.services };
  }

  if (Array.isArray(criteria.assignedTo) && criteria.assignedTo.length > 0) {
    query.assignedTo = { $in: criteria.assignedTo };
  }

  if (Array.isArray(criteria.cities) && criteria.cities.length > 0) {
    query.city = { $in: criteria.cities };
  }

  if (Array.isArray(criteria.tags) && criteria.tags.length > 0) {
    query.tags = { $in: criteria.tags };
  }

  if (criteria.dateRange?.start || criteria.dateRange?.end) {
    query.createdAt = {};
    if (criteria.dateRange.start) {
      query.createdAt.$gte = new Date(criteria.dateRange.start);
    }
    if (criteria.dateRange.end) {
      query.createdAt.$lte = new Date(criteria.dateRange.end);
    }
  }

  return query;
};
