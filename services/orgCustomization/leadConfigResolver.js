import {
  LEGACY_STATUS_SEEDS,
  seedOrgCustomizationDefaults,
  slugifyKey,
} from "./orgCustomizationService.js";
import { upsertCustomFieldValues } from "../customFields/customFieldValueService.js";

// Deduplication aliases between legacy default keys in Organization.js and aiService.js
const QUAL_FIELD_ALIASES = {
  city: ["city", "cityandarea", "city_and_area", "location"],
  intent: ["intent", "primaryintent", "primary_intent"],
  urgency: ["urgency", "urgencylevel", "urgency_level"],
  interestScore: ["interestscore", "interest_score"],
  preferredCallDate: ["preferredcalldate", "preferred_call_date"],
  preferredCallTime: ["preferredcalltime", "preferred_call_time"],
  callbackDateTime: ["callbackdatetime", "callback_date_time"],
};

function normalizeLookup(val = "") {
  return String(val || "").trim().toLowerCase();
}

function normalizeSlug(val = "") {
  return slugifyKey(val);
}

/**
 * Fetches active statuses for an organization, falling back to LEGACY_STATUS_SEEDS
 * if the tenant has not yet seeded CrmLeadStatus.
 */
export async function getOrgLeadStatuses(tenantModels = {}, organization = null, { includeArchived = false } = {}) {
  const orgId = organization?._id || organization;
  const StatusModel = tenantModels?.CrmLeadStatus;
  if (!StatusModel || !orgId) {
    return LEGACY_STATUS_SEEDS.map((s) => ({ ...s, isSystem: true, isActive: true }));
  }

  try {
    const query = { organizationId: orgId };
    if (!includeArchived) query.isActive = true;
    const rows = await StatusModel.find(query).sort({ order: 1, label: 1 }).lean();
    if (rows && rows.length > 0) return rows;

    // Seed once lazily for existing organizations that never clicked "Seed Defaults"
    if (organization && typeof organization === "object" && tenantModels.CrmPipeline && tenantModels.CrmServiceConfig) {
      await seedOrgCustomizationDefaults(tenantModels, organization);
      const seeded = await StatusModel.find(query).sort({ order: 1, label: 1 }).lean();
      if (seeded && seeded.length > 0) return seeded;
    }
  } catch (err) {
    console.warn("[leadConfigResolver] getOrgLeadStatuses fallback:", err.message);
  }

  return LEGACY_STATUS_SEEDS.map((s) => ({ ...s, isSystem: true, isActive: true }));
}

/**
 * Resolves a raw status label, key, or legacy alias against the organization's CrmLeadStatus list.
 * Returns { matched, status, statusKey, statusCategory, mapToLegacyStatus, allowedLabels }.
 */
export async function resolveLeadStatus(tenantModels = {}, organization = null, rawStatusOrKey = "") {
  const statuses = await getOrgLeadStatuses(tenantModels, organization);
  const allowedLabels = statuses.map((s) => s.label);
  const trimmed = String(rawStatusOrKey || "").trim();
  if (!trimmed) {
    const def = statuses.find((s) => s.key === "new") || statuses[0];
    return {
      matched: Boolean(def),
      status: def?.label || "New",
      statusKey: def?.key || "new",
      statusCategory: def?.category || "new",
      mapToLegacyStatus: def?.mapToLegacyStatus || "New",
      color: def?.color || "#3b82f6",
      allowedLabels,
    };
  }

  const lower = normalizeLookup(trimmed);
  const slug = normalizeSlug(trimmed);

  const match = statuses.find(
    (s) =>
      normalizeLookup(s.label) === lower ||
      normalizeLookup(s.key) === lower ||
      normalizeLookup(s.key) === slug ||
      (s.key === "dnd" && (lower === "do not disturb" || slug === "do_not_disturb")) ||
      (s.key === "follow_up" && (lower === "followup" || slug === "followup")) ||
      (s.key === "not_responding" && lower === "notresponding") ||
      (s.key === "future_leads" && lower === "futureleads")
  );

  if (!match) {
    return {
      matched: false,
      status: null,
      statusKey: null,
      statusCategory: null,
      mapToLegacyStatus: null,
      allowedLabels,
    };
  }

  return {
    matched: true,
    status: match.label,
    statusKey: match.key,
    statusCategory: match.category || "active",
    mapToLegacyStatus: match.mapToLegacyStatus || match.label,
    color: match.color || "#6366f1",
    allowedLabels,
  };
}

/**
 * Returns the effective service catalog merging CrmServiceConfig with Organization.aiSettings.services.
 * CrmServiceConfig fields (defaultPipelineId, defaultStageKey, welcomeTemplateName, etc.) take precedence.
 */
export async function getEffectiveServices(tenantModels = {}, organization = null) {
  const orgId = organization?._id || organization;
  const legacyServices = Array.isArray(organization?.aiSettings?.services)
    ? organization.aiSettings.services
    : [];

  let configServices = [];
  if (tenantModels?.CrmServiceConfig && orgId) {
    try {
      configServices = await tenantModels.CrmServiceConfig.find({
        organizationId: orgId,
        isActive: true,
      })
        .sort({ order: 1, name: 1 })
        .lean();
    } catch (err) {
      console.warn("[leadConfigResolver] getEffectiveServices fallback:", err.message);
    }
  }

  const byKey = new Map();

  for (const s of legacyServices) {
    const obj = typeof s?.toObject === "function" ? s.toObject() : s;
    if (!obj?.name || obj.isActive === false) continue;
    const key = normalizeSlug(obj.name);
    byKey.set(key, {
      ...obj,
      key,
      name: obj.name,
      category: obj.category || "General",
      description: obj.description || "",
      keywords: Array.isArray(obj.keywords) ? obj.keywords : [],
      images: Array.isArray(obj.images) ? obj.images : [],
      sendImagesEnabled: obj.sendImagesEnabled !== false,
      defaultPipelineId: null,
      defaultStageKey: "",
      welcomeTemplateName: "",
      requiredFieldKeys: [],
      assignedFieldKeys: [],
      followupEnabled: true,
    });
  }

  for (const cs of configServices) {
    const key = cs.key || normalizeSlug(cs.name);
    const existing = byKey.get(key) || {
      images: [],
      sendImagesEnabled: true,
    };
    byKey.set(key, {
      ...existing,
      key,
      name: cs.name || existing.name,
      category: cs.category || existing.category || "General",
      description: cs.description || existing.description || "",
      keywords: cs.keywords?.length ? cs.keywords : existing.keywords || [],
      defaultPipelineId: cs.defaultPipelineId || existing.defaultPipelineId || null,
      defaultStageKey: cs.defaultStageKey || existing.defaultStageKey || "",
      welcomeTemplateName: cs.welcomeTemplateName || existing.welcomeTemplateName || "",
      requiredFieldKeys: Array.isArray(cs.requiredFieldKeys) ? cs.requiredFieldKeys : [],
      assignedFieldKeys: Array.isArray(cs.assignedFieldKeys) ? cs.assignedFieldKeys : [],
      assignmentRule: cs.assignmentRule || "default",
      followupEnabled: cs.followupEnabled !== false,
    });
  }

  return Array.from(byKey.values());
}

function getCanonicalAliasKey(rawKey = "") {
  const clean = String(rawKey || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const [canonical, aliases] of Object.entries(QUAL_FIELD_ALIASES)) {
    if (aliases.some((a) => a.replace(/[^a-z0-9]/g, "") === clean)) {
      return canonical;
    }
  }
  return null;
}

/**
 * Unifies Organization.aiSettings.qualificationFields and CrmFieldDefinition
 * (where aiExtractionConfig.enabled === true) while deduplicating default alias keys.
 */
export async function getEffectiveQualificationFields(tenantModels = {}, organization = null) {
  const orgId = organization?._id || organization;
  const legacyFields = Array.isArray(organization?.aiSettings?.qualificationFields)
    ? organization.aiSettings.qualificationFields
    : [];

  let customExtractFields = [];
  if (tenantModels?.CrmFieldDefinition && orgId) {
    try {
      const defs = await tenantModels.CrmFieldDefinition.find({
        organizationId: orgId,
        objectKey: "leads",
        isCustom: true,
        isActive: true,
        "aiExtractionConfig.enabled": true,
      }).lean();

      let optionsMap = new Map();
      if (defs.length > 0 && tenantModels.CrmFieldOption) {
        const opts = await tenantModels.CrmFieldOption.find({
          organizationId: orgId,
          fieldId: { $in: defs.map((d) => d._id) },
          isActive: true,
        })
          .sort({ displayOrder: 1 })
          .lean();
        for (const o of opts) {
          const fid = String(o.fieldId);
          if (!optionsMap.has(fid)) optionsMap.set(fid, []);
          optionsMap.get(fid).push(o.label);
        }
      }

      customExtractFields = defs.map((d) => ({
        key: d.internalName,
        label: d.label,
        type:
          d.storageType === "number" || d.storageType === "decimal"
            ? "number"
            : d.storageType === "boolean"
              ? "boolean"
              : d.fieldType === "select"
                ? "select"
                : "string",
        description: d.aiExtractionConfig?.extractionHint || d.description || d.label,
        options: optionsMap.get(String(d._id)) || [],
        required: Boolean(d.isRequired),
        isCustomField: true,
        internalName: d.internalName,
      }));
    } catch (err) {
      console.warn("[leadConfigResolver] getEffectiveQualificationFields fallback:", err.message);
    }
  }

  const merged = [];
  const seenKeys = new Set();
  const seenCanonical = new Set();

  for (const f of [...legacyFields, ...customExtractFields]) {
    const obj = typeof f?.toObject === "function" ? f.toObject() : f;
    if (!obj?.key) continue;
    const keyLower = String(obj.key).trim().toLowerCase();
    const canonical = getCanonicalAliasKey(obj.key);

    // Skip legacy default keys that duplicate the hardcoded base schema fields in aiService
    if (canonical && ["city", "intent", "urgency", "interestScore", "preferredCallDate", "preferredCallTime"].includes(canonical)) {
      if (!obj.isCustomField) {
        seenCanonical.add(canonical);
        continue;
      }
    }

    if (seenKeys.has(keyLower)) continue;
    if (canonical && seenCanonical.has(canonical) && !obj.isCustomField) continue;

    seenKeys.add(keyLower);
    if (canonical) seenCanonical.add(canonical);
    merged.push(obj);
  }

  return merged;
}

/**
 * Applies organization defaults (status, statusKey, statusCategory, pipelineId, stageKey)
 * onto lead creation data without mutating unrelated fields.
 */
export async function applyLeadDefaults({ leadData = {}, tenantModels = {}, organization = null }) {
  const orgId = organization?._id || organization;
  const resolved = await resolveLeadStatus(tenantModels, organization, leadData.status || leadData.statusKey || "New");
  if (resolved.matched) {
    leadData.status = resolved.status;
    leadData.statusKey = resolved.statusKey;
    leadData.statusCategory = resolved.statusCategory;
  } else if (!leadData.status) {
    leadData.status = "New";
    leadData.statusKey = "new";
    leadData.statusCategory = "new";
  }

  if (!leadData.pipelineId && orgId) {
    try {
      // Check service-specific default pipeline first
      if (leadData.service && tenantModels?.CrmServiceConfig) {
        const svcKey = normalizeSlug(leadData.service);
        const svcCfg = await tenantModels.CrmServiceConfig.findOne({
          organizationId: orgId,
          key: svcKey,
          isActive: true,
        }).lean();
        if (svcCfg?.defaultPipelineId) {
          leadData.pipelineId = svcCfg.defaultPipelineId;
          if (!leadData.stageKey && svcCfg.defaultStageKey) {
            leadData.stageKey = svcCfg.defaultStageKey;
            leadData.stageEnteredAt = new Date();
          }
        }
      }

      // Fallback to org default pipeline
      if (!leadData.pipelineId && tenantModels?.CrmPipeline) {
        const defPipeline = await tenantModels.CrmPipeline.findOne({
          organizationId: orgId,
          isDefault: true,
          isActive: true,
        }).lean();
        if (defPipeline) {
          leadData.pipelineId = defPipeline._id;
          const firstStage = (defPipeline.stages || [])
            .filter((s) => s.isActive !== false)
            .sort((a, b) => (a.order || 0) - (b.order || 0))[0];
          if (!leadData.stageKey && firstStage?.key) {
            leadData.stageKey = firstStage.key;
            leadData.stageEnteredAt = new Date();
          }
        }
      }
    } catch (err) {
      console.warn("[leadConfigResolver] applyLeadDefaults pipeline lookup warning:", err.message);
    }
  }

  return leadData;
}

/**
 * Persists a map of custom field values for a lead and logs to CrmLeadActivity when available.
 */
export async function syncCustomFieldValuesSafe({
  tenantModels = {},
  organizationId,
  leadId,
  values = {},
  source = "manual",
  userId = null,
  userName = "",
}) {
  if (!organizationId || !leadId || !values || typeof values !== "object") return {};
  if (!Object.keys(values).length) return {};
  if (!tenantModels?.CrmObject || !tenantModels?.CrmFieldDefinition || !tenantModels?.CrmFieldValue) {
    return {};
  }

  try {
    return await upsertCustomFieldValues({
      tenantModels,
      organizationId,
      objectKey: "leads",
      recordId: leadId,
      values,
      source,
      userId,
      userName,
    });
  } catch (err) {
    if (err?.statusCode === 400) throw err;
    console.warn("[leadConfigResolver] syncCustomFieldValuesSafe warning:", err.message);
    return {};
  }
}

/**
 * Logs an automatic timeline event to CrmLeadActivity without blocking the caller.
 */
export async function logLeadActivitySafe({
  tenantModels = {},
  organizationId,
  leadId,
  eventType,
  title,
  summary = "",
  source = "system",
  actorId = null,
  actorName = "System",
  metadata = {},
}) {
  if (!tenantModels?.CrmLeadActivity || !organizationId || !leadId || !eventType) return null;
  try {
    return await tenantModels.CrmLeadActivity.create({
      organizationId,
      leadId,
      eventType,
      title: String(title || eventType).trim(),
      summary: String(summary || "").trim(),
      source,
      actorId,
      actorName,
      metadata,
      occurredAt: new Date(),
    });
  } catch (err) {
    console.warn("[leadConfigResolver] logLeadActivitySafe warning:", err.message);
    return null;
  }
}

/**
 * Returns status keys belonging to a specific category (e.g. "lost", "won", "dnd").
 */
export async function getStatusKeysByCategory(tenantModels = {}, organization = null, category = "") {
  const statuses = await getOrgLeadStatuses(tenantModels, organization);
  return statuses
    .filter((s) => String(s.category || "").toLowerCase() === String(category || "").toLowerCase())
    .map((s) => ({ key: s.key, label: s.label }));
}
