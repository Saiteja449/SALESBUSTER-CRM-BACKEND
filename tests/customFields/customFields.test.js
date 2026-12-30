import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { FIELD_TYPES, getFieldTypeDef, slugifyInternalName, RESERVED_INTERNAL_NAMES } from "../../services/customFields/fieldTypeRegistry.js";
import { validateAndNormalizeFieldValue, extractStoredValue } from "../../services/customFields/customFieldValueService.js";
import { evaluateConditions, detectCircularConditionDependencies } from "../../services/customFields/conditionalLogicEngine.js";
import { applyFieldPermissionsToCustomValues, assertWritableCustomFields, maskFieldValue } from "../../services/customFields/fieldPermissionService.js";
import { evaluateFormula } from "../../services/customFields/formulaEngine.js";
import { INDUSTRY_TEMPLATES, getTemplateByKey } from "../../services/customFields/industryTemplateLibrary.js";
import { parseIndianNumberExpression } from "../../services/customFields/dependencyService.js";

test("Field Type Registry registers all 76 field types with storage strategies", () => {
  assert.equal(FIELD_TYPES.length, 76);
  assert.equal(getFieldTypeDef("currency").storageType, "decimal");
  assert.equal(getFieldTypeDef("date").storageType, "date");
  assert.equal(getFieldTypeDef("checkbox").storageType, "boolean");
  assert.equal(getFieldTypeDef("formula").readonly, true);
  assert.equal(slugifyInternalName("Interested Property Type"), "interested_property_type");
  assert.ok(RESERVED_INTERNAL_NAMES.has("organization_id"));
});

test("Validation distinguishes omitted, null, empty string, 0, false, and []", () => {
  assert.equal(validateAndNormalizeFieldValue({ label: "Budget", fieldType: "currency" }, undefined).omitted, true);
  assert.equal(validateAndNormalizeFieldValue({ label: "Budget", fieldType: "currency" }, null).cleared, true);

  const zeroRes = validateAndNormalizeFieldValue({ label: "BHK", fieldType: "integer" }, 0);
  assert.equal(zeroRes.value, 0);
  assert.equal(zeroRes.doc.isCleared, false);
  assert.equal(extractStoredValue(zeroRes.doc), 0);

  const falseRes = validateAndNormalizeFieldValue({ label: "Loan", fieldType: "checkbox" }, false);
  assert.equal(falseRes.value, false);
  assert.equal(extractStoredValue(falseRes.doc), false);

  const decRes = validateAndNormalizeFieldValue({ label: "Budget", fieldType: "currency" }, "8000000.50");
  assert.equal(decRes.value, "8000000.50");
  assert.equal(decRes.doc.valueDecimal instanceof mongoose.Types.Decimal128, true);

  const emptyArr = validateAndNormalizeFieldValue({ label: "Tags", fieldType: "multi_select" }, []);
  assert.equal(emptyArr.doc.isCleared, true);

  assert.throws(() => validateAndNormalizeFieldValue({ label: "Close Date", fieldType: "date" }, "12/30/2026"));
  assert.throws(() => validateAndNormalizeFieldValue({ label: "Email", fieldType: "email" }, "not-an-email"));
});

test("Conditional logic evaluates nested AND/OR rules and detects cycles", () => {
  const rules = [
    {
      name: "Apartment shows BHK",
      isActive: true,
      priority: 1,
      conditions: { combinator: "AND", rules: [{ field: "property_type", operator: "eq", value: "apartment" }] },
      actions: [{ type: "show", targetField: "bhk" }, { type: "require", targetField: "bhk" }],
      elseActions: [{ type: "hide", targetField: "bhk" }],
    },
    {
      name: "High deal requires approval",
      isActive: true,
      priority: 2,
      conditions: {
        combinator: "AND",
        rules: [
          { field: "stage", operator: "eq", value: "won" },
          { field: "amount", operator: "gt", value: 100000 },
        ],
      },
      actions: [{ type: "require", targetField: "approval_ref" }],
    },
  ];

  const evalApt = evaluateConditions(rules, { property_type: "apartment", stage: "won", amount: 250000 });
  assert.ok(evalApt.shownFields.includes("bhk"));
  assert.ok(evalApt.requiredFields.includes("bhk"));
  assert.ok(evalApt.requiredFields.includes("approval_ref"));

  const evalPlot = evaluateConditions(rules, { property_type: "plot", stage: "new", amount: 50000 });
  assert.ok(evalPlot.hiddenFields.includes("bhk"));

  const cyclicRules = [
    { isActive: true, conditions: { field: "a", operator: "eq", value: "1" }, actions: [{ type: "show", targetField: "b" }] },
    { isActive: true, conditions: { field: "b", operator: "eq", value: "1" }, actions: [{ type: "show", targetField: "a" }] },
  ];
  assert.equal(detectCircularConditionDependencies(cyclicRules).hasCycle, true);
});

test("Field permissions strip no_access, mask sensitive values, and block unauthorized writes", () => {
  const fidBudget = new mongoose.Types.ObjectId();
  const fidPan = new mongoose.Types.ObjectId();
  const defs = [
    { _id: fidBudget, internalName: "budget" },
    { _id: fidPan, internalName: "pan_number" },
  ];
  const perms = [
    { fieldId: fidBudget, subjectType: "role", subjectId: "sales person", accessMode: "no_access", canView: false, canEdit: false },
    { fieldId: fidPan, subjectType: "role", subjectId: "sales person", accessMode: "masked", canView: true, canEdit: false, maskPattern: "last4" },
  ];

  const telecaller = { _id: "u1", role: "sales person", isOrgOwner: false };
  const serialized = applyFieldPermissionsToCustomValues({ budget: "8000000", pan_number: "ABCDE1234F" }, defs, perms, telecaller);
  assert.equal(serialized.budget, undefined);
  assert.equal(serialized.pan_number, "••••••234F");
  assert.equal(maskFieldValue("1234567890", "full"), "••••••••");

  assert.throws(
    () => assertWritableCustomFields({ budget: "9999999" }, defs, perms, telecaller),
    (err) => err.statusCode === 403 && err.code === "FIELD_PERMISSION_DENIED"
  );

  // Org owner retains full access
  const owner = { _id: "u2", role: "sales manager", isOrgOwner: true };
  const ownerView = applyFieldPermissionsToCustomValues({ budget: "8000000", pan_number: "ABCDE1234F" }, defs, perms, owner);
  assert.equal(ownerView.budget, "8000000");
  assert.equal(ownerView.pan_number, "ABCDE1234F");
});

test("Safe formula engine computes math/text/logic safely and blocks arbitrary code", () => {
  assert.equal(evaluateFormula("deal_amount * commission / 100", { deal_amount: 500000, commission: 10 }), 50000);
  assert.equal(evaluateFormula("ROUND(100 / 3, 2)"), 33.33);
  assert.equal(evaluateFormula("10 / 0"), null);
  assert.equal(evaluateFormula('CONCAT(first_name, " ", last_name)', { first_name: "Vijay", last_name: "K" }), "Vijay K");
  assert.equal(evaluateFormula("IF(budget > 5000000, 'VIP', 'Standard')", { budget: 8000000 }), "VIP");
  assert.throws(() => evaluateFormula("process.exit(1)"));
});

test("Industry Template Library includes all 22 templates and Indian number parsing works", () => {
  assert.equal(INDUSTRY_TEMPLATES.length, 22);
  assert.ok(getTemplateByKey("real_estate").fields.length >= 8);
  assert.equal(parseIndianNumberExpression("80 lakhs"), 8000000);
  assert.equal(parseIndianNumberExpression("1.5 crore"), 15000000);
  assert.equal(parseIndianNumberExpression("25 thousand"), 25000);
});
