import mongoose from "mongoose";
import { getMasterModels } from "../services/tenantManager.js";
import {
  FIELD_TYPES,
  RESERVED_INTERNAL_NAMES,
  getFieldTypeDef,
  slugifyInternalName,
} from "../services/customFields/fieldTypeRegistry.js";
import { seedStandardObjectsAndFields } from "../services/customFields/standardFieldSeeder.js";
import {
  getCustomFieldValuesMap,
  upsertCustomFieldValues,
} from "../services/customFields/customFieldValueService.js";
import {
  detectCircularConditionDependencies,
  evaluateConditions,
} from "../services/customFields/conditionalLogicEngine.js";
import {
  applyFieldPermissionsToCustomValues,
  assertWritableCustomFields,
} from "../services/customFields/fieldPermissionService.js";
import { evaluateFormula } from "../services/customFields/formulaEngine.js";
import {
  INDUSTRY_TEMPLATES,
  getTemplateByKey,
} from "../services/customFields/industryTemplateLibrary.js";
import { getFieldDependencies, parseIndianNumberExpression } from "../services/customFields/dependencyService.js";
import {
  buildCsvFromRecords,
  resolveTemplateVariables,
} from "../services/customFields/templateAndExportService.js";

function canManageSchema(user = {}) {
  return (
    user.role === "super_admin" ||
    user.role === "sales manager" ||
    Boolean(user.isOrgOwner)
  );
}

function getOrgContext(req) {
  return {
    organizationId: req.organization?._id || req.user?.organizationId,
    organization: req.organization,
    tenantModels: req.tenantModels,
    user: req.user,
  };
}

function handleErr(res, err, fallback = "Operation failed.") {
  const status = Number(err?.statusCode) || 500;
  return res.status(status).json({
    success: false,
    code: err?.code,
    message: err?.message || fallback,
    validationErrors: err?.validationErrors,
    fields: err?.fields,
  });
}

// --- Feature Flags ---
export const getFeatureFlags = async (req, res) => {
  try {
    const { organizationId } = getOrgContext(req);
    const { Organization } = getMasterModels();
    const org = await Organization.findById(organizationId).select("featureFlags").lean();
    return res.status(200).json({
      success: true,
      data: {
        custom_fields_enabled: org?.featureFlags?.custom_fields_enabled ?? true,
        custom_field_builder_enabled: org?.featureFlags?.custom_field_builder_enabled ?? true,
        dynamic_layouts_enabled: org?.featureFlags?.dynamic_layouts_enabled ?? true,
        conditional_fields_enabled: org?.featureFlags?.conditional_fields_enabled ?? true,
        formula_fields_enabled: org?.featureFlags?.formula_fields_enabled ?? true,
        custom_objects_enabled: org?.featureFlags?.custom_objects_enabled ?? true,
        ai_field_extraction_enabled: org?.featureFlags?.ai_field_extraction_enabled ?? true,
        industry_templates_enabled: org?.featureFlags?.industry_templates_enabled ?? true,
      },
    });
  } catch (err) {
    return handleErr(res, err, "Failed to fetch feature flags.");
  }
};

export const updateFeatureFlags = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) {
      return res.status(403).json({ success: false, message: "Only managers or owners can update feature flags." });
    }
    const { organizationId } = getOrgContext(req);
    const allowed = [
      "custom_fields_enabled",
      "custom_field_builder_enabled",
      "dynamic_layouts_enabled",
      "conditional_fields_enabled",
      "formula_fields_enabled",
      "custom_objects_enabled",
      "ai_field_extraction_enabled",
      "industry_templates_enabled",
    ];
    const updates = {};
    for (const k of allowed) {
      if (req.body?.[k] !== undefined) updates[`featureFlags.${k}`] = Boolean(req.body[k]);
    }
    const { Organization } = getMasterModels();
    const updated = await Organization.findByIdAndUpdate(
      organizationId,
      { $set: updates },
      { returnDocument: "after" }
    ).select("featureFlags").lean();
    return res.status(200).json({ success: true, data: updated?.featureFlags || {} });
  } catch (err) {
    return handleErr(res, err, "Failed to update feature flags.");
  }
};

// --- Registry & Metadata ---
export const getFieldTypes = async (_req, res) => {
  return res.status(200).json({ success: true, data: FIELD_TYPES });
};

export const seedObjects = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) {
      return res.status(403).json({ success: false, message: "Insufficient permissions." });
    }
    const { tenantModels, organization, organizationId } = getOrgContext(req);
    const { Organization } = getMasterModels();
    const fullOrg = organization || (await Organization.findById(organizationId).lean());
    const result = await seedStandardObjectsAndFields(tenantModels, fullOrg);
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return handleErr(res, err, "Failed to seed standard objects.");
  }
};

export const listObjects = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const objects = await tenantModels.CrmObject.find({ organizationId, isActive: true }).sort({ isCustom: 1, singularName: 1 }).lean();
    return res.status(200).json({ success: true, data: objects });
  } catch (err) {
    return handleErr(res, err, "Failed to list CRM objects.");
  }
};

export const createCustomObject = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const singularName = String(req.body?.singularName || "").trim();
    const pluralName = String(req.body?.pluralName || `${singularName}s`).trim();
    const key = slugifyInternalName(req.body?.key || pluralName);
    if (!singularName || !key || RESERVED_INTERNAL_NAMES.has(key)) {
      return res.status(400).json({ success: false, message: "Valid singular name and unique key are required." });
    }
    const created = await tenantModels.CrmObject.create({
      organizationId,
      key,
      singularName,
      pluralName,
      description: String(req.body?.description || ""),
      icon: String(req.body?.icon || "Box"),
      isSystem: false,
      isCustom: true,
      primaryDisplayField: String(req.body?.primaryDisplayField || "name"),
      createdBy: user?._id || null,
    });
    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    return handleErr(res, err, "Failed to create custom object.");
  }
};

// --- Field Groups ---
export const listGroups = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const filter = { organizationId, isActive: true };
    if (req.query.objectKey) filter.objectKey = String(req.query.objectKey).toLowerCase();
    const groups = await tenantModels.CrmFieldGroup.find(filter).sort({ displayOrder: 1, name: 1 }).lean();
    return res.status(200).json({ success: true, data: groups });
  } catch (err) {
    return handleErr(res, err, "Failed to list field groups.");
  }
};

export const createGroup = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const objectKey = String(req.body?.objectKey || "leads").toLowerCase();
    const obj = await tenantModels.CrmObject.findOne({ organizationId, key: objectKey }).lean();
    if (!obj) return res.status(404).json({ success: false, message: `Object "${objectKey}" not found.` });
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ success: false, message: "Group name is required." });
    const internalName = slugifyInternalName(req.body?.internalName || name);
    const created = await tenantModels.CrmFieldGroup.create({
      organizationId,
      objectId: obj._id,
      objectKey,
      name,
      internalName,
      description: String(req.body?.description || ""),
      icon: String(req.body?.icon || "Folder"),
      displayOrder: Number(req.body?.displayOrder) || 0,
      createdBy: user?._id || null,
    });
    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    return handleErr(res, err, "Failed to create field group.");
  }
};

// --- Properties / Field Definitions ---
export const listProperties = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const filter = { organizationId };
    if (req.query.objectKey) filter.objectKey = String(req.query.objectKey).toLowerCase();
    if (req.query.fieldSource) filter.fieldSource = String(req.query.fieldSource);
    if (req.query.fieldType) filter.fieldType = String(req.query.fieldType);
    if (req.query.archived === "true") filter.isActive = false;
    else if (req.query.archived !== "all") filter.isActive = true;
    if (req.query.search) {
      const re = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [{ label: re }, { internalName: re }, { description: re }];
    }

    const [defs, options, groups] = await Promise.all([
      tenantModels.CrmFieldDefinition.find(filter).sort({ displayOrder: 1, label: 1 }).lean(),
      tenantModels.CrmFieldOption.find({ organizationId }).sort({ displayOrder: 1 }).lean(),
      tenantModels.CrmFieldGroup.find({ organizationId }).lean(),
    ]);

    const groupMap = new Map(groups.map((g) => [String(g._id), g]));
    const optsByField = new Map();
    for (const o of options) {
      const fid = String(o.fieldId);
      if (!optsByField.has(fid)) optsByField.set(fid, []);
      optsByField.get(fid).push(o);
    }

    const enriched = defs.map((d) => ({
      ...d,
      id: String(d._id),
      groupName: groupMap.get(String(d.groupId))?.name || "Unassigned",
      options: optsByField.get(String(d._id)) || [],
    }));

    return res.status(200).json({ success: true, data: enriched });
  } catch (err) {
    return handleErr(res, err, "Failed to list properties.");
  }
};

export const createProperty = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const objectKey = String(req.body?.objectKey || "leads").toLowerCase();
    const obj = await tenantModels.CrmObject.findOne({ organizationId, key: objectKey }).lean();
    if (!obj) return res.status(404).json({ success: false, message: `Object "${objectKey}" not found. Run seed first.` });

    const label = String(req.body?.label || "").trim();
    const internalName = slugifyInternalName(req.body?.internalName || label);
    if (!label || !internalName) return res.status(400).json({ success: false, message: "Label and internalName are required." });
    if (RESERVED_INTERNAL_NAMES.has(internalName)) {
      return res.status(400).json({ success: false, message: `Internal name "${internalName}" is reserved.` });
    }

    const typeDef = getFieldTypeDef(req.body?.fieldType || "text");
    if (!typeDef) return res.status(400).json({ success: false, message: `Unsupported field type "${req.body?.fieldType}".` });

    const dup = await tenantModels.CrmFieldDefinition.findOne({ organizationId, objectId: obj._id, internalName }).lean();
    if (dup) {
      return res.status(409).json({ success: false, message: `A property with internal name "${internalName}" already exists on ${objectKey}.` });
    }

    const field = await tenantModels.CrmFieldDefinition.create({
      organizationId,
      objectId: obj._id,
      objectKey,
      groupId: req.body?.groupId && mongoose.Types.ObjectId.isValid(req.body.groupId) ? req.body.groupId : null,
      label,
      internalName,
      description: String(req.body?.description || ""),
      placeholder: String(req.body?.placeholder || ""),
      helpText: String(req.body?.helpText || ""),
      fieldType: typeDef.key,
      fieldSource: typeDef.storageType === "computed" ? "computed" : "custom",
      storageType: typeDef.storageType,
      configuration: req.body?.configuration || {},
      defaultValue: req.body?.defaultValue,
      validationRules: req.body?.validationRules || {},
      formulaExpression: String(req.body?.formulaExpression || ""),
      aiExtractionConfig: req.body?.aiExtractionConfig || { enabled: false },
      isSystem: false,
      isStandard: false,
      isCustom: true,
      isRequired: Boolean(req.body?.isRequired),
      requiredPolicy: req.body?.requiredPolicy || "new_records_only",
      isUnique: Boolean(req.body?.isUnique),
      isReadonly: Boolean(req.body?.isReadonly || typeDef.readonly),
      isSensitive: Boolean(req.body?.isSensitive || typeDef.sensitive),
      isVisibleInTable: Boolean(req.body?.isVisibleInTable),
      isVisibleInForm: req.body?.isVisibleInForm !== false,
      displayOrder: Number(req.body?.displayOrder) || 0,
      status: req.body?.status === "draft" ? "draft" : "published",
      createdBy: user?._id || null,
      updatedBy: user?._id || null,
    });

    if (Array.isArray(req.body?.options) && req.body.options.length > 0) {
      const optDocs = req.body.options.map((opt, idx) => {
        const optLabel = typeof opt === "string" ? opt : opt.label;
        const optVal = typeof opt === "string" ? slugifyInternalName(opt) : (opt.value || slugifyInternalName(opt.label));
        return {
          organizationId,
          fieldId: field._id,
          optionKey: `opt_${idx}_${optVal}`,
          label: optLabel,
          value: optVal,
          color: typeof opt === "object" && opt.color ? opt.color : "#6366f1",
          displayOrder: idx,
          isActive: true,
        };
      });
      await tenantModels.CrmFieldOption.insertMany(optDocs);
    }

    await tenantModels.CrmFieldHistory.create({
      organizationId,
      objectKey,
      fieldId: field._id,
      internalName,
      scope: "schema",
      action: "created",
      newValue: { label, fieldType: typeDef.key },
      source: "manual",
      changedBy: user?._id || null,
      changedByName: user?.name || "",
    });

    return res.status(201).json({ success: true, data: field });
  } catch (err) {
    return handleErr(res, err, "Failed to create property.");
  }
};

export const updateProperty = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const existing = await tenantModels.CrmFieldDefinition.findOne({ _id: req.params.id, organizationId }).lean();
    if (!existing) return res.status(404).json({ success: false, message: "Property not found." });

    const allowed = [
      "label", "localizedLabels", "description", "placeholder", "helpText",
      "groupId", "configuration", "defaultValue", "validationRules",
      "aiExtractionConfig", "formulaExpression", "isRequired", "requiredPolicy",
      "isUnique", "isReadonly", "isSensitive", "isVisibleInTable", "isVisibleInForm",
      "displayOrder", "status",
    ];
    const updates = { updatedBy: user?._id || null };
    for (const k of allowed) {
      if (req.body?.[k] !== undefined) updates[k] = req.body[k];
    }

    // Internal names & system DB mappings are strictly immutable
    const updated = await tenantModels.CrmFieldDefinition.findByIdAndUpdate(
      existing._id,
      { $set: updates, $inc: { version: 1 } },
      { returnDocument: "after" }
    ).lean();

    await tenantModels.CrmFieldHistory.create({
      organizationId,
      objectKey: existing.objectKey,
      fieldId: existing._id,
      internalName: existing.internalName,
      scope: "schema",
      action: "updated",
      previousValue: { label: existing.label, isRequired: existing.isRequired },
      newValue: { label: updated.label, isRequired: updated.isRequired },
      source: "manual",
      changedBy: user?._id || null,
      changedByName: user?.name || "",
    });

    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return handleErr(res, err, "Failed to update property.");
  }
};

export const archiveProperty = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const existing = await tenantModels.CrmFieldDefinition.findOne({ _id: req.params.id, organizationId }).lean();
    if (!existing) return res.status(404).json({ success: false, message: "Property not found." });
    if (existing.isSystem || existing.isStandard) {
      return res.status(400).json({ success: false, message: "System and standard properties cannot be archived." });
    }
    const deps = await getFieldDependencies(tenantModels, organizationId, existing);
    const updated = await tenantModels.CrmFieldDefinition.findByIdAndUpdate(
      existing._id,
      { $set: { isActive: false, status: "archived", archivedAt: new Date(), updatedBy: user?._id || null } },
      { returnDocument: "after" }
    ).lean();
    return res.status(200).json({ success: true, data: updated, dependencies: deps });
  } catch (err) {
    return handleErr(res, err, "Failed to archive property.");
  }
};

export const restoreProperty = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId } = getOrgContext(req);
    const updated = await tenantModels.CrmFieldDefinition.findOneAndUpdate(
      { _id: req.params.id, organizationId },
      { $set: { isActive: true, status: "published", archivedAt: null } },
      { returnDocument: "after" }
    ).lean();
    if (!updated) return res.status(404).json({ success: false, message: "Property not found." });
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return handleErr(res, err, "Failed to restore property.");
  }
};

export const getPropertyDependencies = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const existing = await tenantModels.CrmFieldDefinition.findOne({ _id: req.params.id, organizationId }).lean();
    if (!existing) return res.status(404).json({ success: false, message: "Property not found." });
    const deps = await getFieldDependencies(tenantModels, organizationId, existing);
    return res.status(200).json({ success: true, data: deps });
  } catch (err) {
    return handleErr(res, err, "Failed to compute dependencies.");
  }
};

// --- Record Custom Field Values ---
export const getRecordValues = async (req, res) => {
  try {
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const { objectKey, recordId } = req.params;
    const [valuesMap, defs, perms] = await Promise.all([
      getCustomFieldValuesMap(tenantModels, organizationId, objectKey, [recordId]),
      tenantModels.CrmFieldDefinition.find({ organizationId, objectKey, isActive: true }).lean(),
      tenantModels.CrmFieldPermission.find({ organizationId }).lean(),
    ]);
    const raw = valuesMap.get(String(recordId)) || {};
    const filtered = applyFieldPermissionsToCustomValues(raw, defs, perms, user);
    return res.status(200).json({ success: true, data: filtered });
  } catch (err) {
    return handleErr(res, err, "Failed to fetch custom field values.");
  }
};

export const updateRecordValues = async (req, res) => {
  try {
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const { objectKey, recordId } = req.params;
    const values = req.body?.custom_fields || req.body?.values || req.body || {};
    const [defs, perms] = await Promise.all([
      tenantModels.CrmFieldDefinition.find({ organizationId, objectKey, isCustom: true, isActive: true }).lean(),
      tenantModels.CrmFieldPermission.find({ organizationId }).lean(),
    ]);
    assertWritableCustomFields(values, defs, perms, user);
    const saved = await upsertCustomFieldValues({
      tenantModels,
      organizationId,
      objectKey,
      recordId,
      values,
      source: "manual",
      userId: user?._id || null,
      userName: user?.name || "",
    });
    return res.status(200).json({ success: true, data: saved });
  } catch (err) {
    return handleErr(res, err, "Failed to update custom field values.");
  }
};

// --- Conditional Rules ---
export const listConditions = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const filter = { organizationId };
    if (req.query.objectKey) filter.objectKey = String(req.query.objectKey).toLowerCase();
    const list = await tenantModels.CrmFieldCondition.find(filter).sort({ priority: 1 }).lean();
    return res.status(200).json({ success: true, data: list });
  } catch (err) {
    return handleErr(res, err, "Failed to list conditional rules.");
  }
};

export const createCondition = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const existing = await tenantModels.CrmFieldCondition.find({ organizationId, objectKey: req.body?.objectKey || "leads" }).lean();
    const candidate = { ...req.body, isActive: true };
    const cycle = detectCircularConditionDependencies([...existing, candidate]);
    if (cycle.hasCycle) {
      return res.status(400).json({ success: false, message: `Circular dependency detected involving field "${cycle.field}".` });
    }
    const created = await tenantModels.CrmFieldCondition.create({
      organizationId,
      objectKey: String(req.body?.objectKey || "leads").toLowerCase(),
      name: String(req.body?.name || "Conditional Rule"),
      conditions: req.body?.conditions || { combinator: "AND", rules: [] },
      actions: req.body?.actions || [],
      elseActions: req.body?.elseActions || [],
      priority: Number(req.body?.priority) || 0,
      createdBy: user?._id || null,
    });
    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    return handleErr(res, err, "Failed to create conditional rule.");
  }
};

export const evaluateRules = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const rules = await tenantModels.CrmFieldCondition.find({
      organizationId,
      objectKey: String(req.body?.objectKey || "leads").toLowerCase(),
      isActive: true,
    }).lean();
    return res.status(200).json({ success: true, data: evaluateConditions(rules, req.body?.values || {}) });
  } catch (err) {
    return handleErr(res, err, "Failed to evaluate conditional rules.");
  }
};

// --- Permissions ---
export const setFieldPermission = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const { fieldId, subjectType, subjectId, accessMode = "full", maskPattern = "last4" } = req.body || {};
    const perm = await tenantModels.CrmFieldPermission.findOneAndUpdate(
      { organizationId, fieldId, subjectType, subjectId },
      {
        $set: {
          accessMode,
          maskPattern,
          canView: accessMode !== "no_access",
          canEdit: accessMode === "full",
          canCreate: accessMode === "full",
          canClear: accessMode === "full",
          canExport: accessMode === "full" || accessMode === "view_only",
          updatedBy: user?._id || null,
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean();
    return res.status(200).json({ success: true, data: perm });
  } catch (err) {
    return handleErr(res, err, "Failed to save field permission.");
  }
};

// --- Safe Formula Preview ---
export const validateFormula = async (req, res) => {
  try {
    const { expression = "", sampleContext = {} } = req.body || {};
    const result = evaluateFormula(expression, sampleContext);
    return res.status(200).json({ success: true, valid: true, result });
  } catch (err) {
    return res.status(400).json({ success: false, valid: false, message: err.message });
  }
};

// --- Industry Templates ---
export const listTemplates = async (_req, res) => {
  return res.status(200).json({ success: true, data: INDUSTRY_TEMPLATES });
};

export const installTemplate = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user, organization } = getOrgContext(req);
    const tpl = getTemplateByKey(req.params.templateKey);
    if (!tpl) return res.status(404).json({ success: false, message: "Industry template not found." });

    const { Organization } = getMasterModels();
    await seedStandardObjectsAndFields(tenantModels, organization || (await Organization.findById(organizationId).lean()));

    const objectKey = String(req.body?.objectKey || "leads").toLowerCase();
    const obj = await tenantModels.CrmObject.findOne({ organizationId, key: objectKey }).lean();
    if (!obj) return res.status(404).json({ success: false, message: `Object "${objectKey}" not found.` });

    const createdFieldIds = [];
    const createdGroupIds = [];
    const skipped = [];

    for (const f of tpl.fields) {
      const grpName = f.group || tpl.name;
      const grpKey = slugifyInternalName(grpName);
      const grp = await tenantModels.CrmFieldGroup.findOneAndUpdate(
        { organizationId, objectId: obj._id, internalName: grpKey },
        { $setOnInsert: { organizationId, objectId: obj._id, objectKey, name: grpName, internalName: grpKey, isActive: true } },
        { upsert: true, returnDocument: "after" }
      ).lean();
      createdGroupIds.push(grp._id);

      const exists = await tenantModels.CrmFieldDefinition.findOne({ organizationId, objectId: obj._id, internalName: f.internalName }).lean();
      if (exists) {
        skipped.push(f.internalName);
        continue;
      }

      const typeDef = getFieldTypeDef(f.fieldType) || getFieldTypeDef("text");
      const created = await tenantModels.CrmFieldDefinition.create({
        organizationId,
        objectId: obj._id,
        objectKey,
        groupId: grp._id,
        label: f.label,
        internalName: f.internalName,
        fieldType: typeDef.key,
        fieldSource: "custom",
        storageType: typeDef.storageType,
        isSystem: false,
        isStandard: false,
        isCustom: true,
        templateId: tpl.key,
        status: "published",
        isActive: true,
        createdBy: user?._id || null,
      });
      createdFieldIds.push(created._id);

      if (Array.isArray(f.options) && f.options.length > 0) {
        await tenantModels.CrmFieldOption.insertMany(
          f.options.map((opt, idx) => ({
            organizationId,
            fieldId: created._id,
            optionKey: `opt_${idx}_${slugifyInternalName(opt)}`,
            label: opt,
            value: slugifyInternalName(opt),
            displayOrder: idx,
            isActive: true,
          }))
        );
      }
    }

    await tenantModels.CrmTemplateInstallation.create({
      organizationId,
      templateKey: tpl.key,
      templateName: tpl.name,
      version: tpl.version,
      installedFieldIds: createdFieldIds,
      installedGroupIds: createdGroupIds,
      installedBy: user?._id || null,
    });

    return res.status(201).json({
      success: true,
      data: { template: tpl.key, fieldsCreated: createdFieldIds.length, fieldsSkipped: skipped },
    });
  } catch (err) {
    return handleErr(res, err, "Failed to install industry template.");
  }
};

// --- History & Data Quality ---
export const getHistory = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const filter = { organizationId };
    if (req.query.objectKey) filter.objectKey = String(req.query.objectKey).toLowerCase();
    if (req.query.recordId) filter.recordId = req.query.recordId;
    if (req.query.fieldId) filter.fieldId = req.query.fieldId;
    const rows = await tenantModels.CrmFieldHistory.find(filter).sort({ createdAt: -1 }).limit(200).lean();
    return res.status(200).json({ success: true, data: rows });
  } catch (err) {
    return handleErr(res, err, "Failed to fetch history.");
  }
};

export const getDataQuality = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const [totalProperties, customProperties, archivedProperties, withoutDescription, activeConditions] = await Promise.all([
      tenantModels.CrmFieldDefinition.countDocuments({ organizationId, isActive: true }),
      tenantModels.CrmFieldDefinition.countDocuments({ organizationId, isCustom: true, isActive: true }),
      tenantModels.CrmFieldDefinition.countDocuments({ organizationId, isActive: false }),
      tenantModels.CrmFieldDefinition.countDocuments({ organizationId, isActive: true, description: "" }),
      tenantModels.CrmFieldCondition.countDocuments({ organizationId, isActive: true }),
    ]);
    return res.status(200).json({
      success: true,
      data: { totalProperties, customProperties, archivedProperties, withoutDescription, activeConditions },
    });
  } catch (err) {
    return handleErr(res, err, "Failed to fetch data quality metrics.");
  }
};

// --- Layouts ---
export const listLayouts = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const filter = { organizationId };
    if (req.query.objectKey) filter.objectKey = String(req.query.objectKey).toLowerCase();
    const list = await tenantModels.CrmFormLayout.find(filter).sort({ updatedAt: -1 }).lean();
    return res.status(200).json({ success: true, data: list });
  } catch (err) {
    return handleErr(res, err, "Failed to list form layouts.");
  }
};

export const saveLayout = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const payload = req.body || {};
    const doc = await tenantModels.CrmFormLayout.create({
      organizationId,
      objectKey: String(payload.objectKey || "leads").toLowerCase(),
      name: String(payload.name || "Default Layout"),
      surface: payload.surface || "create",
      sections: Array.isArray(payload.sections) ? payload.sections : [],
      status: payload.publish ? "published" : "draft",
      publishedAt: payload.publish ? new Date() : null,
      isDefault: Boolean(payload.isDefault),
      createdBy: user?._id || null,
      updatedBy: user?._id || null,
    });
    return res.status(201).json({ success: true, data: doc });
  } catch (err) {
    return handleErr(res, err, "Failed to save form layout.");
  }
};

// --- Wave 2: Duplicate Property, Group Update/Archive, Bulk Update, Options, Saved Views, Export, Templates ---
export const duplicateProperty = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const src = await tenantModels.CrmFieldDefinition.findOne({ _id: req.params.id, organizationId }).lean();
    if (!src) return res.status(404).json({ success: false, message: "Property not found." });

    const newInternal = `${src.internalName}_copy_${Date.now().toString().slice(-4)}`;
    const copy = await tenantModels.CrmFieldDefinition.create({
      organizationId,
      objectId: src.objectId,
      objectKey: src.objectKey,
      groupId: src.groupId,
      label: `${src.label} (Copy)`,
      internalName: newInternal,
      description: src.description,
      placeholder: src.placeholder,
      helpText: src.helpText,
      fieldType: src.fieldType,
      fieldSource: "custom",
      storageType: src.storageType === "column" ? "text" : src.storageType,
      configuration: src.configuration || {},
      validationRules: src.validationRules || {},
      isSystem: false,
      isStandard: false,
      isCustom: true,
      isRequired: false,
      isUnique: false,
      isVisibleInTable: false,
      isVisibleInForm: true,
      status: "draft",
      isActive: true,
      createdBy: user?._id || null,
    });

    const srcOpts = await tenantModels.CrmFieldOption.find({ organizationId, fieldId: src._id, isActive: true }).lean();
    if (srcOpts.length > 0) {
      await tenantModels.CrmFieldOption.insertMany(
        srcOpts.map((o, idx) => ({
          organizationId,
          fieldId: copy._id,
          optionKey: `opt_${idx}_${o.value}`,
          label: o.label,
          value: o.value,
          color: o.color,
          displayOrder: idx,
          isActive: true,
        }))
      );
    }

    return res.status(201).json({ success: true, data: copy });
  } catch (err) {
    return handleErr(res, err, "Failed to duplicate property.");
  }
};

export const updateGroup = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const allowed = ["name", "description", "icon", "displayOrder", "isCollapsible", "defaultCollapsed", "isActive"];
    const updates = { updatedBy: user?._id || null };
    for (const k of allowed) {
      if (req.body?.[k] !== undefined) updates[k] = req.body[k];
    }
    const updated = await tenantModels.CrmFieldGroup.findOneAndUpdate(
      { _id: req.params.id, organizationId },
      { $set: updates },
      { returnDocument: "after" }
    ).lean();
    if (!updated) return res.status(404).json({ success: false, message: "Group not found." });
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return handleErr(res, err, "Failed to update group.");
  }
};

export const addPropertyOption = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId } = getOrgContext(req);
    const label = String(req.body?.label || "").trim();
    if (!label) return res.status(400).json({ success: false, message: "Option label is required." });
    const value = slugifyInternalName(req.body?.value || label);
    const count = await tenantModels.CrmFieldOption.countDocuments({ organizationId, fieldId: req.params.id });
    const opt = await tenantModels.CrmFieldOption.create({
      organizationId,
      fieldId: req.params.id,
      optionKey: `opt_${Date.now()}_${value}`,
      label,
      value,
      color: String(req.body?.color || "#6366f1"),
      displayOrder: count,
      isActive: true,
    });
    return res.status(201).json({ success: true, data: opt });
  } catch (err) {
    return handleErr(res, err, "Failed to add option.");
  }
};

export const renamePropertyOption = async (req, res) => {
  try {
    if (!canManageSchema(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId } = getOrgContext(req);
    const updates = {};
    if (req.body?.label !== undefined) updates.label = String(req.body.label).trim();
    if (req.body?.color !== undefined) updates.color = String(req.body.color);
    if (req.body?.isActive !== undefined) updates.isActive = Boolean(req.body.isActive);
    // NOTE: option `value` and `optionKey` remain immutable so historical selections stay intact.
    const updated = await tenantModels.CrmFieldOption.findOneAndUpdate(
      { _id: req.params.optionId, organizationId },
      { $set: updates },
      { returnDocument: "after" }
    ).lean();
    if (!updated) return res.status(404).json({ success: false, message: "Option not found." });
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return handleErr(res, err, "Failed to update option.");
  }
};

export const bulkUpdateRecordValues = async (req, res) => {
  try {
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const { objectKey } = req.params;
    const { recordIds = [], custom_fields = {} } = req.body || {};
    if (!Array.isArray(recordIds) || recordIds.length === 0) {
      return res.status(400).json({ success: false, message: "Provide at least one recordId." });
    }
    const [defs, perms] = await Promise.all([
      tenantModels.CrmFieldDefinition.find({ organizationId, objectKey, isCustom: true, isActive: true }).lean(),
      tenantModels.CrmFieldPermission.find({ organizationId }).lean(),
    ]);
    assertWritableCustomFields(custom_fields, defs, perms, user);

    let updated = 0;
    const failures = [];
    for (const rid of recordIds.slice(0, 500)) {
      try {
        await upsertCustomFieldValues({
          tenantModels,
          organizationId,
          objectKey,
          recordId: rid,
          values: custom_fields,
          source: "bulk_update",
          userId: user?._id || null,
          userName: user?.name || "",
        });
        updated++;
      } catch (e) {
        failures.push({ recordId: rid, message: e.message });
      }
    }

    return res.status(200).json({
      success: true,
      data: { requested: recordIds.length, updated, failed: failures.length, failures },
    });
  } catch (err) {
    return handleErr(res, err, "Bulk update failed.");
  }
};

export const listSavedViews = async (req, res) => {
  try {
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const filter = {
      organizationId,
      $or: [{ visibility: "organization" }, { ownerId: user?._id }],
    };
    if (req.query.objectKey) filter.objectKey = String(req.query.objectKey).toLowerCase();
    const views = await tenantModels.CrmSavedView.find(filter).sort({ createdAt: -1 }).lean();
    return res.status(200).json({ success: true, data: views });
  } catch (err) {
    return handleErr(res, err, "Failed to list saved views.");
  }
};

export const createSavedView = async (req, res) => {
  try {
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ success: false, message: "View name is required." });
    const view = await tenantModels.CrmSavedView.create({
      organizationId,
      objectKey: String(req.body?.objectKey || "leads").toLowerCase(),
      name,
      visibility: req.body?.visibility || "personal",
      ownerId: user?._id || null,
      columns: Array.isArray(req.body?.columns) ? req.body.columns : [],
      filters: req.body?.filters || {},
      sort: Array.isArray(req.body?.sort) ? req.body.sort : [],
    });
    return res.status(201).json({ success: true, data: view });
  } catch (err) {
    return handleErr(res, err, "Failed to create saved view.");
  }
};

export const deleteSavedView = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const deleted = await tenantModels.CrmSavedView.findOneAndDelete({ _id: req.params.id, organizationId }).lean();
    if (!deleted) return res.status(404).json({ success: false, message: "View not found." });
    return res.status(200).json({ success: true, data: deleted });
  } catch (err) {
    return handleErr(res, err, "Failed to delete saved view.");
  }
};

export const exportObjectCsv = async (req, res) => {
  try {
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const { objectKey } = req.params;
    const modelMap = {
      leads: tenantModels.Lead,
      followups: tenantModels.Followup,
      event_contacts: tenantModels.EventContact,
      support_tickets: tenantModels.SupportTicket,
      call_records: tenantModels.CallRecord,
    };
    const Model = modelMap[objectKey];
    if (!Model) return res.status(400).json({ success: false, message: `Export not supported for "${objectKey}".` });

    const [docs, defs, perms] = await Promise.all([
      Model.find({}).limit(1000).lean(),
      tenantModels.CrmFieldDefinition.find({ organizationId, objectKey, isActive: true }).sort({ displayOrder: 1 }).lean(),
      tenantModels.CrmFieldPermission.find({ organizationId }).lean(),
    ]);

    const ids = docs.map((d) => d._id);
    const valuesMap = await getCustomFieldValuesMap(tenantModels, organizationId, objectKey, ids);

    const allowedCustom = defs.filter((d) => d.isCustom);
    const columns = [
      { key: "name", label: "Name", isCustom: false },
      { key: "phone", label: "Phone", isCustom: false },
      { key: "email", label: "Email", isCustom: false },
      { key: "status", label: "Status", isCustom: false },
      ...allowedCustom.map((d) => ({ key: d.internalName, label: d.label, isCustom: true })),
    ];

    const records = docs.map((d) => ({
      ...d,
      custom_fields: applyFieldPermissionsToCustomValues(valuesMap.get(String(d._id)) || {}, allowedCustom, perms, user),
    }));

    const csv = buildCsvFromRecords({ columns, records });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="salesbuster_${objectKey}_export.csv"`);
    return res.status(200).send(csv);
  } catch (err) {
    return handleErr(res, err, "Failed to export CSV.");
  }
};

export const previewTemplateVariables = async (req, res) => {
  try {
    const { template = "", context = {} } = req.body || {};
    return res.status(200).json({ success: true, data: resolveTemplateVariables(template, context) });
  } catch (err) {
    return handleErr(res, err, "Failed to preview template.");
  }
};

// --- Wave 3: Custom Object Records, Associations, AI Transcript Extraction & Reports ---
export const listCustomObjectRecords = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const { objectKey } = req.params;
    const records = await tenantModels.CrmCustomObjectRecord.find({
      organizationId,
      objectKey: String(objectKey).toLowerCase(),
      isArchived: false,
    })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    const valuesMap = await getCustomFieldValuesMap(
      tenantModels,
      organizationId,
      String(objectKey).toLowerCase(),
      records.map((r) => r._id)
    );
    const enriched = records.map((r) => ({
      ...r,
      id: String(r._id),
      custom_fields: valuesMap.get(String(r._id)) || {},
    }));
    return res.status(200).json({ success: true, data: enriched });
  } catch (err) {
    return handleErr(res, err, "Failed to list custom object records.");
  }
};

export const createCustomObjectRecord = async (req, res) => {
  try {
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const objectKey = String(req.params.objectKey).toLowerCase();
    const obj = await tenantModels.CrmObject.findOne({ organizationId, key: objectKey, isCustom: true }).lean();
    if (!obj) return res.status(404).json({ success: false, message: `Custom object "${objectKey}" not found.` });

    const nextNum = (obj.autoNumberCounter || 0) + 1;
    await tenantModels.CrmObject.findByIdAndUpdate(obj._id, { $set: { autoNumberCounter: nextNum } });
    const recordNumber = `${(obj.autoNumberPrefix || objectKey.slice(0, 3)).toUpperCase()}-${String(nextNum).padStart(4, "0")}`;

    const created = await tenantModels.CrmCustomObjectRecord.create({
      organizationId,
      objectId: obj._id,
      objectKey,
      recordNumber,
      displayName: String(req.body?.displayName || req.body?.name || recordNumber).trim(),
      ownerId: user?._id || null,
      createdBy: user?._id || null,
    });

    let custom_fields = {};
    if (req.body?.custom_fields && typeof req.body.custom_fields === "object") {
      custom_fields = await upsertCustomFieldValues({
        tenantModels,
        organizationId,
        objectKey,
        recordId: created._id,
        values: req.body.custom_fields,
        source: "manual",
        userId: user?._id || null,
        userName: user?.name || "",
      });
    }

    return res.status(201).json({
      success: true,
      data: { ...created.toObject(), id: String(created._id), custom_fields },
    });
  } catch (err) {
    return handleErr(res, err, "Failed to create custom object record.");
  }
};

export const createObjectAssociation = async (req, res) => {
  try {
    const { tenantModels, organizationId, user } = getOrgContext(req);
    const {
      sourceObjectKey,
      sourceRecordId,
      targetObjectKey,
      targetRecordId,
      label = "related",
      relationshipType = "many_to_many",
    } = req.body || {};

    if (!sourceObjectKey || !sourceRecordId || !targetObjectKey || !targetRecordId) {
      return res.status(400).json({ success: false, message: "Source and target object keys & record IDs are required." });
    }

    const assoc = await tenantModels.CrmObjectAssociation.findOneAndUpdate(
      {
        organizationId,
        sourceObjectKey: String(sourceObjectKey).toLowerCase(),
        sourceRecordId,
        targetObjectKey: String(targetObjectKey).toLowerCase(),
        targetRecordId,
        label: String(label).trim(),
      },
      { $setOnInsert: { relationshipType, createdBy: user?._id || null } },
      { upsert: true, returnDocument: "after" }
    ).lean();

    return res.status(201).json({ success: true, data: assoc });
  } catch (err) {
    return handleErr(res, err, "Failed to create object association.");
  }
};

export const listObjectAssociations = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const filter = { organizationId };
    if (req.query.sourceObjectKey) filter.sourceObjectKey = String(req.query.sourceObjectKey).toLowerCase();
    if (req.query.sourceRecordId) filter.sourceRecordId = req.query.sourceRecordId;
    const rows = await tenantModels.CrmObjectAssociation.find(filter).lean();
    return res.status(200).json({ success: true, data: rows });
  } catch (err) {
    return handleErr(res, err, "Failed to list associations.");
  }
};

export const extractCustomFieldsFromTranscript = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const objectKey = String(req.body?.objectKey || "leads").toLowerCase();
    const transcript = String(req.body?.transcript || "").trim();
    if (!transcript) {
      return res.status(400).json({ success: false, message: "Transcript text is required." });
    }

    const fields = await tenantModels.CrmFieldDefinition.find({
      organizationId,
      objectKey,
      isCustom: true,
      isActive: true,
    }).lean();

    const suggestions = [];
    // Safe deterministic extraction for Indian budget/BHK patterns (never auto-overwrites records)
    const bhkMatch = transcript.match(/\b(\d)\s*bhk\b/i);
    const budgetMatch = transcript.match(/(?:budget|price|around|up\s*to)\s*(?:is|of)?\s*₹?\s*(\d+(?:\.\d+)?\s*(?:crores?|cr|lakhs?|lacs?|thousands?|k))/i);

    for (const f of fields) {
      if (bhkMatch && /bhk/i.test(f.internalName)) {
        suggestions.push({
          field: f.internalName,
          label: f.label,
          suggestedValue: Number(bhkMatch[1]),
          confidence: 0.9,
          evidence: bhkMatch[0],
          requiresApproval: true,
        });
      }
      if (budgetMatch && /budget|amount|price/i.test(f.internalName)) {
        const parsed = parseIndianNumberExpression(budgetMatch[1]);
        if (parsed !== null) {
          suggestions.push({
            field: f.internalName,
            label: f.label,
            suggestedValue: parsed,
            confidence: 0.85,
            evidence: budgetMatch[0],
            requiresApproval: true,
          });
        }
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        objectKey,
        requiresHumanApproval: true,
        suggestions,
      },
    });
  } catch (err) {
    return handleErr(res, err, "Failed to extract fields from transcript.");
  }
};

export const aggregateCustomFieldReport = async (req, res) => {
  try {
    const { tenantModels, organizationId } = getOrgContext(req);
    const { objectKey } = req.params;
    const fieldKey = String(req.query.field || "").trim().toLowerCase();
    if (!fieldKey) return res.status(400).json({ success: false, message: "Query param ?field=<internalName> is required." });

    const fieldDef = await tenantModels.CrmFieldDefinition.findOne({
      organizationId,
      objectKey: String(objectKey).toLowerCase(),
      internalName: fieldKey,
    }).lean();
    if (!fieldDef) return res.status(404).json({ success: false, message: `Field "${fieldKey}" not found.` });

    const rows = await tenantModels.CrmFieldValue.find({
      organizationId,
      objectKey: String(objectKey).toLowerCase(),
      fieldId: fieldDef._id,
      isCleared: false,
    }).lean();

    const buckets = new Map();
    let numericSum = 0;
    let numericCount = 0;

    for (const r of rows) {
      let display = "(empty)";
      if (r.valueBoolean !== undefined) display = String(r.valueBoolean);
      else if (r.valueNumber !== undefined) {
        display = String(r.valueNumber);
        numericSum += r.valueNumber;
        numericCount++;
      } else if (r.valueDecimal !== undefined) {
        const s = r.valueDecimal.toString();
        display = s;
        numericSum += Number(s);
        numericCount++;
      } else if (r.valueDate !== undefined) display = r.valueDate;
      else if (r.valueText !== undefined) display = r.valueText;
      else if (r.valueMulti !== undefined) {
        for (const item of r.valueMulti) buckets.set(item, (buckets.get(item) || 0) + 1);
        continue;
      }
      buckets.set(display, (buckets.get(display) || 0) + 1);
    }

    const breakdown = Array.from(buckets.entries())
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count);

    return res.status(200).json({
      success: true,
      data: {
        field: fieldKey,
        label: fieldDef.label,
        totalPopulated: rows.length,
        numericSum: numericCount > 0 ? numericSum : null,
        numericAvg: numericCount > 0 ? Number((numericSum / numericCount).toFixed(2)) : null,
        breakdown,
      },
    });
  } catch (err) {
    return handleErr(res, err, "Failed to aggregate custom field report.");
  }
};
