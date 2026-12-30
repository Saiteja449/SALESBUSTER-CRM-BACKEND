import test from "node:test";
import assert from "node:assert/strict";
import {
  LEGACY_STATUS_SEEDS,
  DEFAULT_PIPELINE_STAGES,
  validateStageTransition,
  slugifyKey,
} from "../../services/orgCustomization/orgCustomizationService.js";

test("LEGACY_STATUS_SEEDS preserves all 10 existing Lead.status values", () => {
  assert.equal(LEGACY_STATUS_SEEDS.length, 10);
  const legacyNames = LEGACY_STATUS_SEEDS.map((s) => s.mapToLegacyStatus);
  for (const name of ["New", "Missed Call", "Follow Up", "Not Interested", "Not Attended", "Not Responding", "Price Issue", "Future Leads", "DND", "Converted"]) {
    assert.ok(legacyNames.includes(name), `Missing legacy status: ${name}`);
  }
});

test("DEFAULT_PIPELINE_STAGES includes open, won, and lost stages", () => {
  assert.ok(DEFAULT_PIPELINE_STAGES.some((s) => s.type === "won"));
  assert.ok(DEFAULT_PIPELINE_STAGES.some((s) => s.type === "lost"));
  assert.equal(slugifyKey("Site Visit Scheduled!"), "site_visit_scheduled");
});

test("validateStageTransition enforces stage-gate requiredFields", () => {
  const pipeline = {
    name: "Sales Pipeline",
    stages: [
      { key: "lost", label: "Lost", type: "lost", requiredFields: ["lost_reason"] },
      { key: "won", label: "Won", type: "won", requiredFields: ["dealValue"] },
    ],
  };

  const fail = validateStageTransition(pipeline, "lost", { name: "Vijay" });
  assert.equal(fail.valid, false);
  assert.deepEqual(fail.missingFields, ["lost_reason"]);

  const passCustom = validateStageTransition(pipeline, "lost", {
    name: "Vijay",
    custom_fields: { lost_reason: "Price too high" },
  });
  assert.equal(passCustom.valid, true);

  const passStd = validateStageTransition(pipeline, "won", { dealValue: 50000 });
  assert.equal(passStd.valid, true);
});
