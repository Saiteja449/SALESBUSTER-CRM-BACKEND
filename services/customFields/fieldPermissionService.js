/**
 * Field-level RBAC permission & masking service.
 * Enforces restrictions at backend query and serialization levels.
 */

export function maskFieldValue(value, pattern = "last4") {
  if (value === null || value === undefined || value === "") return value;
  const str = String(value);
  if (pattern === "full") return "••••••••";
  if (str.length <= 4) return "••••";
  return `${"•".repeat(Math.min(str.length - 4, 8))}${str.slice(-4)}`;
}

export function resolveFieldPermission(fieldDef, permissions = [], user = {}) {
  // Org owners and super_admin retain full access
  if (user?.role === "super_admin" || user?.isOrgOwner) {
    return { accessMode: "full", canView: true, canEdit: true, canCreate: true, canClear: true, canExport: true };
  }

  const userPerm = permissions.find(
    (p) => String(p.fieldId) === String(fieldDef._id) && p.subjectType === "user" && p.subjectId === String(user?._id || user?.id)
  );
  if (userPerm) return userPerm;

  const rolePerm = permissions.find(
    (p) => String(p.fieldId) === String(fieldDef._id) && p.subjectType === "role" && p.subjectId === String(user?.role || "")
  );
  if (rolePerm) return rolePerm;

  return { accessMode: "full", canView: true, canEdit: true, canCreate: true, canClear: true, canExport: true };
}

export function applyFieldPermissionsToCustomValues(customValues = {}, fieldDefs = [], permissions = [], user = {}) {
  const defByKey = new Map(fieldDefs.map((d) => [d.internalName, d]));
  const output = {};

  for (const [key, val] of Object.entries(customValues || {})) {
    const fieldDef = defByKey.get(key);
    if (!fieldDef) continue;
    const perm = resolveFieldPermission(fieldDef, permissions, user);
    if (perm.accessMode === "no_access" || perm.canView === false) continue;
    if (perm.accessMode === "masked") {
      output[key] = maskFieldValue(val, perm.maskPattern || "last4");
      continue;
    }
    output[key] = val;
  }
  return output;
}

export function assertWritableCustomFields(incomingValues = {}, fieldDefs = [], permissions = [], user = {}) {
  const defByKey = new Map(fieldDefs.map((d) => [d.internalName, d]));
  const denied = [];

  for (const key of Object.keys(incomingValues || {})) {
    const fieldDef = defByKey.get(key.toLowerCase());
    if (!fieldDef) continue;
    const perm = resolveFieldPermission(fieldDef, permissions, user);
    if (perm.accessMode === "no_access" || perm.accessMode === "view_only" || perm.canEdit === false) {
      denied.push(key);
    }
  }

  if (denied.length > 0) {
    const err = new Error(`You do not have permission to modify field(s): ${denied.join(", ")}`);
    err.statusCode = 403;
    err.code = "FIELD_PERMISSION_DENIED";
    err.fields = denied;
    throw err;
  }
}
