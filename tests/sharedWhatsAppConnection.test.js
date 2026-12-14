import test from "node:test";
import assert from "node:assert/strict";
import { findActiveWhatsAppAccount } from "../utils/whatsappAccountLookup.js";

test("company account lookup excludes rep-owned lines and falls through DB scopes", async () => {
  const queries = [];
  const model = (value) => ({ findOne(query) { queries.push(query); return { sort() { return { lean: async () => value }; } }; } });
  const company = { phoneNumberId: "company-number", userId: null, organizationId: "org-1" };
  const account = await findActiveWhatsAppAccount([model(null), model(company)], "org-1");
  assert.equal(account, company);
  assert.equal(queries.length, 2);
  for (const query of queries) {
    assert.equal(query.organizationId, "org-1");
    assert.equal(query.userId, null);
    assert.deepEqual(query.status.$in, ["connected", "syncing"]);
  }
});

test("company account lookup returns null when no company line is available", async () => {
  const disconnected = { findOne() { return { sort() { return { lean: async () => null }; } }; } };
  assert.equal(await findActiveWhatsAppAccount([null, disconnected, disconnected], "org-1"), null);
});
