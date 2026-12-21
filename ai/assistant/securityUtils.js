/**
 * Security and Data Sanitization Utilities for AI CRM Assistant
 */

/**
 * Escapes characters that have special meaning in regular expressions
 * to prevent ReDoS (Regular Expression Denial of Service) and unintended regex wildcards.
 *
 * @param {string} str - Raw user search input
 * @returns {string} - Escaped string safe for RegExp and MongoDB $regex
 */
export const escapeRegex = (str) => {
  if (typeof str !== "string") return "";
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};

/**
 * Encapsulates untrusted customer-generated or external text (lead notes, WhatsApp message previews)
 * inside structured delimiters to protect against indirect prompt injection.
 *
 * @param {string} text - Raw untrusted content
 * @returns {string} - Tagged, sanitized text
 */
export const wrapUntrustedData = (text) => {
  if (!text) return "";
  const cleaned = String(text)
    .replace(/<\/untrusted_content>/gi, "")
    .slice(0, 1000);
  return `<untrusted_content>${cleaned}</untrusted_content>`;
};

/**
 * Enforces a strict character length cap on tool output string payloads
 * to protect the LLM context window from overflowing.
 * Preserves valid JSON structure when possible by truncating records array.
 *
 * @param {string} payload - Serialized tool output JSON string
 * @param {number} [maxChars=12000] - Maximum allowed characters
 * @returns {string} - Truncated payload with pagination/continuation hint if truncated
 */
export const truncatePayload = (payload, maxChars = 12000) => {
  if (typeof payload !== "string") {
    payload = JSON.stringify(payload || "");
  }
  if (payload.length <= maxChars) {
    return payload;
  }
  try {
    const obj = JSON.parse(payload);
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      // The service envelope exposes a legacy alias for the same page.
      if (Array.isArray(obj.records)) {
        const records = JSON.stringify(obj.records);
        if (JSON.stringify(obj.leads) === records) delete obj.leads;
        if (JSON.stringify(obj.summary?.salespersonPerformance) === records) delete obj.summary.salespersonPerformance;
        const compact = JSON.stringify(obj);
        if (compact.length <= maxChars) return compact;
      }
      const key = ["records", "leads", "calls", "items", "data", "followups", "messages", "conversations"]
        .find(k => Array.isArray(obj[k]) && obj[k].length > 1);
      if (key) {
        const rows = obj[key];
        const offset = ((obj.page || 1) - 1) * (obj.limit || rows.length);
        const total = obj.totalMatchingCount ?? obj.totalCount;
        // Resize the page only when the same starting offset is representable.
        // Subsequent requests must use the new limit as well as the new page.
        for (let limit = rows.length - 1; limit > 0; limit--) {
          if (offset % limit) continue;
          const page = offset / limit + 1;
          const hint = "Continue with page " + (page + 1) + " and limit " + limit + " using identical filters.";
          const candidate = JSON.stringify({
            ...obj, [key]: rows.slice(0, limit), page, limit,
            totalMatchingCount: total, totalPages: total == null ? undefined : Math.ceil(total / limit),
            isTruncated: true, hasMore: true, coverage: "partial", dataCoverage: "partial",
            returnedCount: limit, showingCount: limit, continuationHint: hint,
            truncationNotice: "Page shortened to fit the response budget.",
          });
          if (candidate.length <= maxChars) return candidate;
        }
      }
      return JSON.stringify({
        ok: false, error_code: "PAYLOAD_TOO_LARGE", coverage: "partial", isTruncated: true,
        totalMatchingCount: obj.totalMatchingCount ?? obj.totalCount,
        message: "Response too large. Narrow the filters or request fewer fields. No rows delivered.",
      });
    }
  } catch {
    // Plain text tools do not have a structured page.
  }
  const suffix = "... [TRUNCATED: narrow the query]";
  return payload.slice(0, Math.max(0, maxChars - suffix.length)) + suffix;
};

/**
 * Creates a deterministic hash/fingerprint of a tool call name and args
 * to detect stuck repetition loops.
 *
 * @param {string} toolName
 * @param {Object} args
 * @returns {string}
 */
export const fingerprintToolCall = (toolName, args = {}) => {
  try {
    const keys = Object.keys(args || {}).sort();
    const sortedObj = {};
    for (const k of keys) {
      sortedObj[k] = args[k];
    }
    return `${toolName}:${JSON.stringify(sortedObj)}`;
  } catch {
    return `${toolName}:${String(args)}`;
  }
};
