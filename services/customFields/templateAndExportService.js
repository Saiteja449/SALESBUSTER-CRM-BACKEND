/**
 * Communication template variable resolver & spreadsheet formula-injection guard.
 * Supports {{object.field}} and {{object.custom.field}} syntax with fallbacks.
 */

const FORMULA_PREFIXES = ["=", "+", "-", "@", "\t", "\r"];

export function sanitizeSpreadsheetCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return value;
  const str = String(value);
  if (FORMULA_PREFIXES.some((p) => str.startsWith(p))) {
    return `'${str}`;
  }
  return str;
}

export function buildCsvFromRecords({ columns = [], records = [] }) {
  const escape = (val) => {
    const safe = String(sanitizeSpreadsheetCell(val));
    if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
    return safe;
  };
  const header = columns.map((c) => escape(c.label)).join(",");
  const rows = records.map((rec) =>
    columns
      .map((c) => {
        const val = c.isCustom ? rec.custom_fields?.[c.key] : rec[c.key];
        return escape(Array.isArray(val) ? val.join("; ") : val);
      })
      .join(",")
  );
  return [header, ...rows].join("\n");
}

export function resolveTemplateVariables(template = "", context = {}) {
  const missing = [];
  const rendered = String(template || "").replace(
    /\{\{\s*([a-zA-Z0-9_]+)\.([a-zA-Z0-9_.]+)(?:\|([^}]+))?\s*\}\}/g,
    (_, objectKey, pathStr, fallback = "") => {
      const obj = context[objectKey] || {};
      const parts = pathStr.split(".");
      let val = obj;
      for (const p of parts) {
        if (val && typeof val === "object" && p in val) {
          val = val[p];
        } else {
          val = undefined;
          break;
        }
      }
      if (val === undefined || val === null || val === "") {
        if (fallback) return fallback.trim();
        missing.push(`${objectKey}.${pathStr}`);
        return "";
      }
      return Array.isArray(val) ? val.join(", ") : String(val);
    }
  );
  return { rendered, missing };
}
