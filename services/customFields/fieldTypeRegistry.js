/**
 * Central Registry of all 76 supported CRM field types.
 * Defines storage strategy, operators, sorting/reporting capabilities, and validation rules.
 */

const TEXT_OPS = ["eq", "neq", "contains", "not_contains", "starts_with", "ends_with", "is_empty", "is_not_empty"];
const NUM_OPS = ["eq", "neq", "gt", "lt", "gte", "lte", "between", "is_empty", "is_not_empty"];
const SELECT_OPS = ["eq", "neq", "in", "not_in", "is_empty", "is_not_empty"];
const MULTI_OPS = ["in", "not_in", "contains_all", "is_empty", "is_not_empty"];
const DATE_OPS = ["eq", "before", "after", "between", "within_last_days", "within_next_days", "is_empty", "is_not_empty"];
const BOOL_OPS = ["eq", "is_empty", "is_not_empty"];

const def = (key, label, category, storageType, operators, extra = {}) => ({
  key,
  label,
  category,
  storageType,
  operators,
  searchable: extra.searchable ?? (storageType === "text" || storageType === "json"),
  filterable: extra.filterable ?? true,
  sortable: extra.sortable ?? (storageType !== "multi" && storageType !== "attachment" && storageType !== "json"),
  reportable: extra.reportable ?? (storageType !== "attachment"),
  ...extra,
});

export const FIELD_TYPES = [
  // TEXT (1-10)
  def("text", "Single-line text", "text", "text", TEXT_OPS),
  def("textarea", "Multi-line text", "text", "text", TEXT_OPS, { sortable: false }),
  def("rich_text", "Rich text", "text", "text", TEXT_OPS, { sortable: false }),
  def("email", "Email", "text", "text", TEXT_OPS),
  def("phone", "Phone number", "text", "text", TEXT_OPS),
  def("whatsapp", "WhatsApp number", "text", "text", TEXT_OPS),
  def("url", "Website URL", "text", "text", TEXT_OPS),
  def("social_url", "Social media URL", "text", "text", TEXT_OPS),
  def("alphanumeric", "Alphanumeric text", "text", "text", TEXT_OPS),
  def("masked_text", "Masked text", "text", "text", ["is_empty", "is_not_empty"], { sensitive: true, searchable: false }),

  // NUMERIC (11-17)
  def("integer", "Integer", "numeric", "number", NUM_OPS),
  def("decimal", "Decimal", "numeric", "decimal", NUM_OPS),
  def("currency", "Currency", "numeric", "decimal", NUM_OPS),
  def("percentage", "Percentage", "numeric", "decimal", NUM_OPS),
  def("number_range", "Number range", "numeric", "json", NUM_OPS, { sortable: false }),
  def("rating", "Rating", "numeric", "number", NUM_OPS),
  def("slider", "Slider", "numeric", "number", NUM_OPS),

  // SELECTION (18-27)
  def("select", "Single dropdown", "selection", "text", SELECT_OPS),
  def("searchable_select", "Searchable dropdown", "selection", "text", SELECT_OPS),
  def("multi_select", "Multi-select dropdown", "selection", "multi", MULTI_OPS),
  def("radio", "Radio buttons", "selection", "text", SELECT_OPS),
  def("checkbox", "Single checkbox", "selection", "boolean", BOOL_OPS),
  def("multi_checkbox", "Multiple checkboxes", "selection", "multi", MULTI_OPS),
  def("toggle", "Toggle switch", "selection", "boolean", BOOL_OPS),
  def("tags", "Tags", "selection", "multi", MULTI_OPS),
  def("dependent_select", "Dependent dropdown", "selection", "text", SELECT_OPS),
  def("color", "Colour selection", "selection", "text", SELECT_OPS),

  // DATE & TIME (28-34)
  def("date", "Date", "datetime", "date", DATE_OPS),
  def("time", "Time", "datetime", "text", TEXT_OPS),
  def("datetime", "Date and time", "datetime", "datetime", DATE_OPS),
  def("date_range", "Date range", "datetime", "json", DATE_OPS, { sortable: false }),
  def("duration", "Duration", "datetime", "number", NUM_OPS),
  def("month_year", "Month and year", "datetime", "text", TEXT_OPS),
  def("year", "Year", "datetime", "number", NUM_OPS),

  // LOCATION (35-41)
  def("address", "Address", "location", "json", ["contains", "is_empty", "is_not_empty"], { sortable: false }),
  def("country", "Country", "location", "text", SELECT_OPS),
  def("state", "State", "location", "text", SELECT_OPS),
  def("city", "City", "location", "text", TEXT_OPS),
  def("postal_code", "Postal code", "location", "text", TEXT_OPS),
  def("map_location", "Map location", "location", "json", ["is_empty", "is_not_empty"], { sortable: false }),
  def("lat_lng", "Latitude and longitude", "location", "json", ["is_empty", "is_not_empty"], { sortable: false }),

  // RELATIONSHIPS (42-51)
  def("user", "User selector", "relationship", "reference", SELECT_OPS),
  def("team", "Team selector", "relationship", "reference", SELECT_OPS),
  def("owner", "Record owner", "relationship", "reference", SELECT_OPS),
  def("contact_lookup", "Contact lookup", "relationship", "reference", SELECT_OPS),
  def("company_lookup", "Company lookup", "relationship", "reference", SELECT_OPS),
  def("lead_lookup", "Lead lookup", "relationship", "reference", SELECT_OPS),
  def("deal_lookup", "Deal lookup", "relationship", "reference", SELECT_OPS),
  def("product_lookup", "Product lookup", "relationship", "reference", SELECT_OPS),
  def("custom_object_lookup", "Custom object lookup", "relationship", "reference", SELECT_OPS),
  def("multi_record_lookup", "Multiple record lookup", "relationship", "multi", MULTI_OPS),

  // FILES (52-58)
  def("file", "File upload", "file", "attachment", ["is_empty", "is_not_empty"]),
  def("multi_file", "Multiple file upload", "file", "attachment", ["is_empty", "is_not_empty"]),
  def("image", "Image upload", "file", "attachment", ["is_empty", "is_not_empty"]),
  def("document", "Document upload", "file", "attachment", ["is_empty", "is_not_empty"]),
  def("audio", "Audio attachment", "file", "attachment", ["is_empty", "is_not_empty"]),
  def("video", "Video attachment", "file", "attachment", ["is_empty", "is_not_empty"]),
  def("signature", "Signature", "file", "attachment", ["is_empty", "is_not_empty"]),

  // ADVANCED (59-68)
  def("auto_number", "Auto-number", "advanced", "text", TEXT_OPS, { readonly: true }),
  def("unique_id", "Unique identifier", "advanced", "text", TEXT_OPS, { readonly: true }),
  def("formula", "Formula", "advanced", "computed", NUM_OPS, { readonly: true }),
  def("calculated", "Calculated field", "advanced", "computed", NUM_OPS, { readonly: true }),
  def("rollup", "Rollup", "advanced", "computed", NUM_OPS, { readonly: true }),
  def("record_count", "Record count", "advanced", "computed", NUM_OPS, { readonly: true }),
  def("lookup_derived", "Lookup-derived field", "advanced", "computed", TEXT_OPS, { readonly: true }),
  def("readonly", "Read-only field", "advanced", "text", TEXT_OPS, { readonly: true }),
  def("qr_code", "QR code", "advanced", "text", TEXT_OPS),
  def("barcode", "Barcode", "advanced", "text", TEXT_OPS),

  // AI-POWERED (69-76)
  def("ai_lead_score", "AI lead score", "ai", "number", NUM_OPS, { aiPowered: true }),
  def("ai_sentiment", "AI sentiment", "ai", "text", SELECT_OPS, { aiPowered: true }),
  def("ai_intent", "AI intent", "ai", "text", TEXT_OPS, { aiPowered: true }),
  def("ai_call_summary", "AI call summary", "ai", "text", TEXT_OPS, { aiPowered: true, sortable: false }),
  def("ai_extracted", "AI extracted information", "ai", "json", ["is_empty", "is_not_empty"], { aiPowered: true, sortable: false }),
  def("ai_classification", "AI classification", "ai", "text", SELECT_OPS, { aiPowered: true }),
  def("ai_generated_text", "AI-generated text", "ai", "text", TEXT_OPS, { aiPowered: true, sortable: false }),
  def("ai_next_action", "AI next recommended action", "ai", "text", TEXT_OPS, { aiPowered: true }),
];

export const FIELD_TYPE_MAP = new Map(FIELD_TYPES.map((t) => [t.key, t]));

export const RESERVED_INTERNAL_NAMES = new Set([
  "_id", "id", "__v", "organizationid", "organization_id", "tenantdbname",
  "password", "webhookkey", "custom_fields", "customfields", "createdat", "updatedat",
  "__proto__", "constructor", "prototype",
]);

export function getFieldTypeDef(typeKey) {
  return FIELD_TYPE_MAP.get(String(typeKey || "").trim().toLowerCase()) || null;
}

export function slugifyInternalName(label = "") {
  return String(label || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
}
