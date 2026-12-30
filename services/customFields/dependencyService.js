/**
 * Dependency tracking ("Used In") and safe Indian-number AI extraction helper.
 */

export async function getFieldDependencies(tenantModels, organizationId, fieldDef) {
  const { CrmFieldValue, CrmFormLayout, CrmFieldCondition, CrmPropertyMapping } = tenantModels;
  const fieldId = fieldDef._id;
  const key = fieldDef.internalName;

  const [populatedRecords, layouts, conditions, mappings] = await Promise.all([
    CrmFieldValue ? CrmFieldValue.countDocuments({ organizationId, fieldId, isCleared: false }) : 0,
    CrmFormLayout ? CrmFormLayout.countDocuments({ organizationId, "sections.fields.internalName": key }) : 0,
    CrmFieldCondition
      ? CrmFieldCondition.find({ organizationId, isActive: true }).select("name conditions actions elseActions").lean()
      : [],
    CrmPropertyMapping ? CrmPropertyMapping.countDocuments({ organizationId, targetFieldKey: key }) : 0,
  ]);

  const matchingConditions = (conditions || []).filter((c) => {
    const serialized = JSON.stringify(c);
    return serialized.includes(`"${key}"`);
  });

  return {
    fieldId: String(fieldId),
    internalName: key,
    populatedRecords,
    layouts,
    conditions: matchingConditions.length,
    conditionNames: matchingConditions.map((c) => c.name),
    mappings,
    totalReferences: populatedRecords + layouts + matchingConditions.length + mappings,
    canSafelyArchive: true,
  };
}

export function parseIndianNumberExpression(raw = "") {
  const s = String(raw || "").trim().toLowerCase().replace(/,/g, "");
  const match = s.match(/(\d+(?:\.\d+)?)\s*(crores?|cr|lakhs?|lacs?|thousands?|k)?/i);
  if (!match) return null;
  const num = Number(match[1]);
  const unit = match[2] || "";
  if (/^cr|^crore/.test(unit)) return num * 10000000;
  if (/^lakh|^lac/.test(unit)) return num * 100000;
  if (/^thousand|^k/.test(unit)) return num * 1000;
  return num;
}
