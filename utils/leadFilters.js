/**
 * Shared MongoDB query predicates for distinguishing Excel-imported leads
 * (tagged with "Excel Import" / source "Excel Import(s)") and legacy isOldLead: true records
 * from standard incoming leads.
 */

export const EXCEL_IMPORT_MARKER_TAG = "Excel Import";
export const EXCEL_IMPORT_SOURCES = ["Excel Import", "Excel Imports"];

export const IMPORTED_LEAD_MATCH = {
  $or: [
    { tags: EXCEL_IMPORT_MARKER_TAG },
    { source: { $in: EXCEL_IMPORT_SOURCES } },
    { isOldLead: true },
  ],
};

export const NON_IMPORTED_LEAD_MATCH = {
  tags: { $ne: EXCEL_IMPORT_MARKER_TAG },
  source: { $nin: EXCEL_IMPORT_SOURCES },
  isOldLead: { $ne: true },
};
