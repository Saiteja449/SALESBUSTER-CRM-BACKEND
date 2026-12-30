import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  extractCustomFieldsFromTranscript,
  aggregateCustomFieldReport,
} from "../../controllers/customFieldController.js";

function createMockRes() {
  return {
    statusCode: 200,
    data: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(p) {
      this.data = p;
      return this;
    },
  };
}

test("AI transcript extraction parses Indian lakh/crore + BHK and requires human approval", async () => {
  const orgId = new mongoose.Types.ObjectId();
  const req = {
    organization: { _id: orgId },
    user: { _id: new mongoose.Types.ObjectId(), role: "sales manager" },
    tenantModels: {
      CrmFieldDefinition: {
        find: () => ({
          lean: async () => [
            { internalName: "bhk", label: "BHK", fieldType: "integer" },
            { internalName: "max_budget", label: "Maximum Budget", fieldType: "currency" },
          ],
        }),
      },
    },
    body: {
      objectKey: "leads",
      transcript: "I am looking for a 3 BHK apartment. My budget is 80 lakhs.",
    },
  };
  const res = createMockRes();
  await extractCustomFieldsFromTranscript(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.data.data.requiresHumanApproval, true);
  assert.equal(res.data.data.suggestions.length, 2);
  const bhk = res.data.data.suggestions.find((s) => s.field === "bhk");
  const budget = res.data.data.suggestions.find((s) => s.field === "max_budget");
  assert.equal(bhk.suggestedValue, 3);
  assert.equal(budget.suggestedValue, 8000000);
  assert.equal(budget.requiresApproval, true);
});

test("Custom field aggregation report respects strict tenant isolation and computes sum/avg", async () => {
  const orgA = new mongoose.Types.ObjectId();
  const orgB = new mongoose.Types.ObjectId();
  const fieldIdA = new mongoose.Types.ObjectId();

  const storedValues = [
    { organizationId: orgA, objectKey: "leads", fieldId: fieldIdA, isCleared: false, valueDecimal: mongoose.Types.Decimal128.fromString("100.50") },
    { organizationId: orgA, objectKey: "leads", fieldId: fieldIdA, isCleared: false, valueDecimal: mongoose.Types.Decimal128.fromString("199.50") },
    // Org B row MUST never be included in Org A's report
    { organizationId: orgB, objectKey: "leads", fieldId: fieldIdA, isCleared: false, valueDecimal: mongoose.Types.Decimal128.fromString("999999.00") },
  ];

  const req = {
    organization: { _id: orgA },
    user: { role: "sales manager" },
    params: { objectKey: "leads" },
    query: { field: "budget" },
    tenantModels: {
      CrmFieldDefinition: {
        findOne: (q) => ({
          lean: async () =>
            String(q.organizationId) === String(orgA)
              ? { _id: fieldIdA, internalName: "budget", label: "Budget" }
              : null,
        }),
      },
      CrmFieldValue: {
        find: (q) => ({
          lean: async () =>
            storedValues.filter(
              (r) =>
                String(r.organizationId) === String(q.organizationId) &&
                String(r.fieldId) === String(q.fieldId) &&
                r.isCleared === false
            ),
        }),
      },
    },
  };
  const res = createMockRes();
  await aggregateCustomFieldReport(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.data.data.totalPopulated, 2);
  assert.equal(res.data.data.numericSum, 300);
  assert.equal(res.data.data.numericAvg, 150);
});
