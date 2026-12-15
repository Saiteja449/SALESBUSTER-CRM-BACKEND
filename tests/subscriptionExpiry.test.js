import test from "node:test";
import assert from "node:assert/strict";
import { getSubscriptionExpiry } from "../utils/subscriptionExpiry.js";

const now = Date.parse("2026-12-15T12:00:00Z");
const past = "2026-12-14T12:00:00Z";
const future = "2026-12-16T12:00:00Z";

test("paid and trial expiry are reported for the mobile access summary", () => {
  assert.equal(getSubscriptionExpiry({ subscriptionEndDate: past }, now).code, "SUBSCRIPTION_EXPIRED");
  assert.equal(getSubscriptionExpiry({
    isTrial: true, trialEndsAt: past, subscriptionEndDate: future,
  }, now).code, "TRIAL_EXPIRED");
});

test("renewed and guest accounts are not expired", () => {
  assert.equal(getSubscriptionExpiry({ subscriptionEndDate: future }, now), null);
  assert.equal(getSubscriptionExpiry({ accountType: "guest", subscriptionEndDate: past }, now), null);
});
