import mongoose from "mongoose";
import { getFieldTypeDef } from "./fieldTypeRegistry.js";

/**
 * Validates and normalizes a single custom field value while strictly distinguishing:
 * undefined (omitted), null (explicit clear), "", 0, false, [].
 */
export function validateAndNormalizeFieldValue(fieldDef, rawValue) {
  if (rawValue === undefined) return { omitted: true };
  if (rawValue === null) {
    return { cleared: true, doc: { isCleared: true, valueText: undefined, valueNumber: undefined, valueDecimal: undefined, valueBoolean: undefined, valueDate: undefined, valueDatetime: undefined, valueJson: undefined, valueReference: undefined, valueMulti: undefined, normalizedValue: undefined } };
  }

  const typeDef = getFieldTypeDef(fieldDef.fieldType);
  const storageType = typeDef?.storageType || fieldDef.storageType || "text";
  const rules = fieldDef.validationRules || {};

  if (storageType === "boolean") {
    if (typeof rawValue !== "boolean" && rawValue !== "true" && rawValue !== "false" && rawValue !== 0 && rawValue !== 1) {
      throw new Error(`Field "${fieldDef.label}" must be a boolean.`);
    }
    const boolVal = rawValue === true || rawValue === "true" || rawValue === 1;
    return { doc: { isCleared: false, valueBoolean: boolVal, normalizedValue: String(boolVal) }, value: boolVal };
  }

  if (storageType === "number") {
    if (rawValue === "") return { cleared: true, doc: { isCleared: true, valueNumber: undefined, normalizedValue: undefined } };
    const num = Number(rawValue);
    if (Number.isNaN(num) || !Number.isFinite(num)) {
      throw new Error(`Field "${fieldDef.label}" must be a valid number.`);
    }
    if (rules.min !== undefined && num < Number(rules.min)) throw new Error(`Field "${fieldDef.label}" must be >= ${rules.min}.`);
    if (rules.max !== undefined && num > Number(rules.max)) throw new Error(`Field "${fieldDef.label}" must be <= ${rules.max}.`);
    return { doc: { isCleared: false, valueNumber: num, normalizedValue: String(num) }, value: num };
  }

  if (storageType === "decimal") {
    if (rawValue === "") return { cleared: true, doc: { isCleared: true, valueDecimal: undefined, normalizedValue: undefined } };
    const str = String(rawValue).trim();
    if (!/^-?\d+(\.\d+)?$/.test(str)) {
      throw new Error(`Field "${fieldDef.label}" must be a valid decimal number.`);
    }
    const numCheck = Number(str);
    if (rules.min !== undefined && numCheck < Number(rules.min)) throw new Error(`Field "${fieldDef.label}" must be >= ${rules.min}.`);
    if (rules.max !== undefined && numCheck > Number(rules.max)) throw new Error(`Field "${fieldDef.label}" must be <= ${rules.max}.`);
    const dec = mongoose.Types.Decimal128.fromString(str);
    return { doc: { isCleared: false, valueDecimal: dec, normalizedValue: str }, value: str };
  }

  if (storageType === "date") {
    const str = String(rawValue).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
      throw new Error(`Field "${fieldDef.label}" must be in YYYY-MM-DD format.`);
    }
    return { doc: { isCleared: false, valueDate: str, normalizedValue: str }, value: str };
  }

  if (storageType === "datetime") {
    const d = new Date(rawValue);
    if (Number.isNaN(d.getTime())) {
      throw new Error(`Field "${fieldDef.label}" must be a valid date/time.`);
    }
    return { doc: { isCleared: false, valueDatetime: d, normalizedValue: d.toISOString() }, value: d.toISOString() };
  }

  if (storageType === "multi") {
    const arr = Array.isArray(rawValue) ? rawValue.map((v) => String(v)) : [String(rawValue)];
    return { doc: { isCleared: arr.length === 0, valueMulti: arr, normalizedValue: arr.map((s) => s.toLowerCase()).join("|") }, value: arr };
  }

  if (storageType === "reference") {
    if (rawValue === "") return { cleared: true, doc: { isCleared: true, valueReference: undefined, normalizedValue: undefined } };
    if (!mongoose.Types.ObjectId.isValid(rawValue)) {
      throw new Error(`Field "${fieldDef.label}" must be a valid reference ID.`);
    }
    const oid = new mongoose.Types.ObjectId(rawValue);
    return { doc: { isCleared: false, valueReference: oid, normalizedValue: String(oid) }, value: String(oid) };
  }

  if (storageType === "json" || storageType === "attachment") {
    return { doc: { isCleared: false, valueJson: rawValue, normalizedValue: "" }, value: rawValue };
  }

  // Default: text
  const text = fieldDef.configuration?.trim !== false ? String(rawValue).trim() : String(rawValue);
  if (rules.minLength !== undefined && text.length < Number(rules.minLength)) {
    throw new Error(`Field "${fieldDef.label}" must be at least ${rules.minLength} characters.`);
  }
  if (rules.maxLength !== undefined && text.length > Number(rules.maxLength)) {
    throw new Error(`Field "${fieldDef.label}" must be at most ${rules.maxLength} characters.`);
  }
  if (rules.regex) {
    // Reject overly complex/long regex patterns safely
    const pattern = String(rules.regex).slice(0, 120);
    if (new RegExp(pattern).test(text) === false) {
      throw new Error(`Field "${fieldDef.label}" does not match the required format.`);
    }
  }
  if (fieldDef.fieldType === "email" && text && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
    throw new Error(`Field "${fieldDef.label}" must be a valid email address.`);
  }
  return { doc: { isCleared: false, valueText: text, normalizedValue: text.toLowerCase() }, value: text };
}

export function extractStoredValue(row) {
  if (!row || row.isCleared) return null;
  if (row.valueBoolean !== undefined) return row.valueBoolean;
  if (row.valueNumber !== undefined) return row.valueNumber;
  if (row.valueDecimal !== undefined) return row.valueDecimal.toString();
  if (row.valueDate !== undefined) return row.valueDate;
  if (row.valueDatetime !== undefined) return row.valueDatetime instanceof Date ? row.valueDatetime.toISOString() : row.valueDatetime;
  if (row.valueMulti !== undefined) return row.valueMulti;
  if (row.valueReference !== undefined) return String(row.valueReference);
  if (row.valueJson !== undefined) return row.valueJson;
  if (row.valueText !== undefined) return row.valueText;
  return null;
}

export async function getCustomFieldValuesMap(tenantModels, organizationId, objectKey, recordIds = []) {
  const { CrmFieldValue } = tenantModels;
  if (!CrmFieldValue || !recordIds.length) return new Map();

  const rows = await CrmFieldValue.find({
    organizationId,
    objectKey,
    recordId: { $in: recordIds },
  }).lean();

  const byRecord = new Map();
  for (const r of rows) {
    const rid = String(r.recordId);
    if (!byRecord.has(rid)) byRecord.set(rid, {});
    const val = extractStoredValue(r);
    if (val !== null) byRecord.get(rid)[r.internalName] = val;
  }
  return byRecord;
}

export async function upsertCustomFieldValues({
  tenantModels,
  organizationId,
  objectKey,
  recordId,
  values = {},
  source = "manual",
  userId = null,
  userName = "",
}) {
  const { CrmObject, CrmFieldDefinition, CrmFieldValue, CrmFieldHistory } = tenantModels;
  const obj = await CrmObject.findOne({ organizationId, key: objectKey }).lean();
  if (!obj) throw new Error(`CRM object "${objectKey}" is not registered.`);

  const keys = Object.keys(values || {});
  if (!keys.length) return {};

  const defs = await CrmFieldDefinition.find({
    organizationId,
    objectId: obj._id,
    internalName: { $in: keys.map((k) => k.toLowerCase()) },
    isCustom: true,
    isActive: true,
  }).lean();

  const defMap = new Map(defs.map((d) => [d.internalName, d]));
  const errors = [];
  const prepared = [];

  for (const rawKey of keys) {
    const key = rawKey.toLowerCase();
    const fieldDef = defMap.get(key);
    if (!fieldDef) continue; // Ignore unknown keys silently only when not defined
    if (fieldDef.isReadonly) {
      errors.push({ field: key, message: `Field "${fieldDef.label}" is read-only.` });
      continue;
    }
    try {
      const result = validateAndNormalizeFieldValue(fieldDef, values[rawKey]);
      if (result.omitted) continue;

      if (fieldDef.isUnique && !result.cleared && result.doc.normalizedValue !== undefined) {
        const dup = await CrmFieldValue.findOne({
          organizationId,
          objectId: obj._id,
          fieldId: fieldDef._id,
          normalizedValue: result.doc.normalizedValue,
          recordId: { $ne: recordId },
          isCleared: false,
        }).lean();
        if (dup) {
          errors.push({ field: key, message: `Value for "${fieldDef.label}" must be unique.` });
          continue;
        }
      }
      prepared.push({ fieldDef, result });
    } catch (err) {
      errors.push({ field: key, message: err.message });
    }
  }

  if (errors.length > 0) {
    const e = new Error("Custom field validation failed.");
    e.statusCode = 400;
    e.validationErrors = errors;
    throw e;
  }

  const saved = {};
  for (const { fieldDef, result } of prepared) {
    const existing = await CrmFieldValue.findOne({
      organizationId,
      objectId: obj._id,
      recordId,
      fieldId: fieldDef._id,
    }).lean();

    const previousValue = extractStoredValue(existing);

    await CrmFieldValue.findOneAndUpdate(
      { organizationId, objectId: obj._id, recordId, fieldId: fieldDef._id },
      {
        $set: {
          ...result.doc,
          objectKey,
          internalName: fieldDef.internalName,
          storageType: fieldDef.storageType,
          updatedBy: userId,
        },
        $inc: { version: 1 },
        $setOnInsert: { createdBy: userId },
      },
      { upsert: true }
    );

    const newValue = result.cleared ? null : result.value;
    saved[fieldDef.internalName] = newValue;

    if (CrmFieldHistory) {
      await CrmFieldHistory.create({
        organizationId,
        objectKey,
        recordId,
        fieldId: fieldDef._id,
        internalName: fieldDef.internalName,
        scope: "value",
        action: result.cleared ? "cleared" : existing ? "updated" : "created",
        previousValue,
        newValue,
        source,
        changedBy: userId,
        changedByName: userName,
      });
    }
  }

  return saved;
}
