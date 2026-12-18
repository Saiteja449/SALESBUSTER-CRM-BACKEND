import test from "node:test";
import assert from "node:assert/strict";
import Lead from "../models/Lead.js";
import { expireNewLeadsToNotAttendedForTenant } from "../services/leadStatusScheduler.js";
import { buildLeadAudienceQuery } from "../controllers/whatsappCloudController.js";

test("Lead model accepts 'Not Attended', 'Not Responding', 'Future Leads', and 'DND' statuses", () => {
  const enumValues = Lead.schema.path("status").enumValues;
  assert.ok(enumValues.includes("Not Attended"));
  assert.ok(enumValues.includes("Not Responding"));
  assert.ok(enumValues.includes("Future Leads"));
  assert.ok(enumValues.includes("DND"));

  for (const st of ["Not Responding", "Future Leads", "DND"]) {
    const doc = new Lead({ phone: "+919876543210", status: st });
    const err = doc.validateSync();
    assert.equal(err, undefined);
  }
});

test("expireNewLeadsToNotAttendedForTenant moves 24h+ New leads to Not Attended and skips Old Leads", async () => {
  const now = new Date("2026-12-11T10:00:00.000Z");
  const hoursAgo = (h) => new Date(now.getTime() - h * 60 * 60 * 1000);

  const docs = [
    { _id: "1", status: "New", isOldLead: false, joinedAt: hoursAgo(25), createdAt: hoursAgo(25) },
    { _id: "2", status: "New", isOldLead: false, joinedAt: hoursAgo(23), createdAt: hoursAgo(23) },
    { _id: "3", status: "New", isOldLead: false, joinedAt: null, createdAt: hoursAgo(26) },
    { _id: "4", status: "New", isOldLead: true, joinedAt: hoursAgo(48), createdAt: hoursAgo(48) },
    { _id: "5", status: "Follow Up", isOldLead: false, joinedAt: hoursAgo(48), createdAt: hoursAgo(48) },
    { _id: "6", status: "New", isOldLead: false, source: "Excel Imports", tags: ["Excel Import", "April_Batch"], joinedAt: hoursAgo(48), createdAt: hoursAgo(48) },
  ];

  const matchesOrClause = (doc, orList) =>
    orList.some((cond) => {
      if (cond.joinedAt?.$ne === null && cond.joinedAt?.$lte) {
        return doc.joinedAt !== null && doc.joinedAt !== undefined && doc.joinedAt <= cond.joinedAt.$lte;
      }
      if (cond.joinedAt === null && cond.createdAt?.$lte) {
        return doc.joinedAt === null && doc.createdAt <= cond.createdAt.$lte;
      }
      if (cond.joinedAt?.$exists === false && cond.createdAt?.$lte) {
        return !("joinedAt" in doc) && doc.createdAt <= cond.createdAt.$lte;
      }
      return false;
    });

  const mockLeadModel = {
    async updateMany(filter, update) {
      let modifiedCount = 0;
      for (const doc of docs) {
        const statusOk = filter.status.$regex.test(doc.status);
        const oldLeadOk =
          doc.isOldLead !== true &&
          !(Array.isArray(doc.tags) && doc.tags.includes(filter.tags.$ne)) &&
          !(Array.isArray(filter.source?.$nin) && filter.source.$nin.includes(doc.source));
        const dateOk = matchesOrClause(doc, filter.$or);
        if (statusOk && oldLeadOk && dateOk) {
          doc.status = update.$set.status;
          modifiedCount++;
        }
      }
      return { modifiedCount };
    },
  };

  const result = await expireNewLeadsToNotAttendedForTenant(mockLeadModel, now);
  assert.equal(result.modifiedCount, 2);
  assert.equal(docs[0].status, "Not Attended");
  assert.equal(docs[1].status, "New");
  assert.equal(docs[2].status, "Not Attended");
  assert.equal(docs[3].status, "New");
  assert.equal(docs[4].status, "Follow Up");
  assert.equal(docs[5].status, "New");
});

test("Lead model accepts 'Excel Imports' source", () => {
  const sourceEnum = Lead.schema.path("source").enumValues;
  assert.ok(sourceEnum.includes("Excel Import"));
  assert.ok(sourceEnum.includes("Excel Imports"));

  const doc = new Lead({ phone: "+919876543210", source: "Excel Imports", tags: ["Excel Import", "Q4_Batch"] });
  assert.equal(doc.validateSync(), undefined);
});

test("buildLeadAudienceQuery supports sources, tags, and backward-compatible leadType", () => {
  const q1 = buildLeadAudienceQuery({
    sources: ["Excel Imports", "Meta Ads"],
    tags: ["April_Batch"],
  });
  assert.deepEqual(q1.source, { $in: ["Excel Imports", "Meta Ads"] });
  assert.deepEqual(q1.tags, { $in: ["April_Batch"] });

  const qLegacy = buildLeadAudienceQuery({ leadType: "old_leads_only" });
  assert.ok(Array.isArray(qLegacy.$and));
  assert.ok(qLegacy.$and.some((clause) => Array.isArray(clause.$or)));

  const qDirect = buildLeadAudienceQuery({
    leadType: "new_leads_only",
    sources: ["Meta Ads"],
  });
  assert.deepEqual(qDirect.source, { $in: ["Meta Ads"] });
  assert.ok(Array.isArray(qDirect.$and));

  const qNone = buildLeadAudienceQuery({ leadType: "none" });
  assert.deepEqual(qNone, { _id: { $in: [] } });
});
