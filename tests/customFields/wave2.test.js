import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeSpreadsheetCell,
  buildCsvFromRecords,
  resolveTemplateVariables,
} from "../../services/customFields/templateAndExportService.js";

test("sanitizeSpreadsheetCell prevents CSV/Excel formula injection", () => {
  assert.equal(sanitizeSpreadsheetCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
  assert.equal(sanitizeSpreadsheetCell("+1234"), "'+1234");
  assert.equal(sanitizeSpreadsheetCell("@cmd"), "'@cmd");
  assert.equal(sanitizeSpreadsheetCell("Normal Text"), "Normal Text");
  assert.equal(sanitizeSpreadsheetCell(100), 100);
});

test("buildCsvFromRecords exports standard and custom fields safely", () => {
  const csv = buildCsvFromRecords({
    columns: [
      { key: "name", label: "Name", isCustom: false },
      { key: "budget", label: "Budget", isCustom: true },
    ],
    records: [
      { name: "Vijay", custom_fields: { budget: 8000000 } },
      { name: "=EVIL()", custom_fields: { budget: "50,000" } },
    ],
  });
  const lines = csv.split("\n");
  assert.equal(lines[0], "Name,Budget");
  assert.equal(lines[1], "Vijay,8000000");
  assert.equal(lines[2], "'=EVIL(),\"50,000\"");
});

test("resolveTemplateVariables resolves standard, custom, fallbacks, and reports missing", () => {
  const res = resolveTemplateVariables(
    "Hi {{lead.name}}, budget {{lead.custom.budget}}, city {{lead.custom.city|Hyderabad}}, note {{lead.custom.note}}",
    { lead: { name: "Priya", custom: { budget: "8000000" } } }
  );
  assert.equal(res.rendered, "Hi Priya, budget 8000000, city Hyderabad, note ");
  assert.deepEqual(res.missing, ["lead.custom.note"]);
});
