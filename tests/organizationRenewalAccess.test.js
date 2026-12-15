import test from "node:test";
import assert from "node:assert/strict";
import { checkSubscriptionActive } from "../middleware/tenantMiddleware.js";

test("expired organizations can load their profile for renewal while CRM access remains blocked", () => {
  const organization = { status: "active", subscriptionEndDate: new Date(0), accountType: "crm" };
  const check = (path) => {
    let result = "blocked";
    const response = { status(code) { result = code; return this; }, json() { return this; } };
    checkSubscriptionActive({ method: "GET", path, headers: {}, organization }, response, () => { result = "allowed"; });
    return result;
  };
  assert.equal(check("/api/organizations/my-org?_ts=123"), "allowed");
  assert.equal(check("/api/organization/my-org"), "allowed");
  assert.equal(check("/api/leads"), 403);
});
