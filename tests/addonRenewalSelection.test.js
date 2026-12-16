import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyPaidAddonItems,
  reconcileAddonEntitlementsOnRenewal,
  isOrganizationAddonActive,
  getActivePlanCycle,
} from "../controllers/cashfreeController.js";

const now = new Date("2026-12-15T00:00:00Z");
const start = new Date("2027-01-01T00:00:00Z");
const end = new Date("2027-04-01T00:00:00Z");
const old = (addonId, startsAt, expiresAt) => ({
  addonId, startsAt, expiresAt, orderId: "old", source: "payment",
});

test("standalone add-ons use the current term after an early CRM renewal", () => {
  const org = {
    status: "active", isTrial: false, subscriptionPlan: "annual",
    subscriptionStartDate: start, subscriptionEndDate: new Date("2028-01-01T00:00:00Z"),
    currentBillingTerm: { startsAt: new Date("2026-10-01T00:00:00Z"), expiresAt: start, term: "quarterly", durationMonths: 3 },
  };
  const current = getActivePlanCycle(org, now, 12);
  assert.equal(current.term, "quarterly");
  assert.equal(current.expiresAt.toISOString(), start.toISOString());
  const next = getActivePlanCycle(org, start, 12);
  assert.equal(next.expiresAt.toISOString(), org.subscriptionEndDate.toISOString());
});

test("renewal preserves current access and removes unselected scheduled coverage", () => {
  const org = {
    addons: { biAnalyst: true, whatsappCampaigns: true },
    addonEntitlements: [
      old("bi_analyst", new Date("2026-10-01"), start),
      old("bi_analyst", start, end),
    ],
  };
  const order = {
    purpose: "subscription", orderId: "new",
    addonItems: [{ addonId: "target_intelligence", startsAt: start, expiresAt: end }],
  };
  reconcileAddonEntitlementsOnRenewal(org, order, start, end, now);
  applyPaidAddonItems(org, order);
  assert.equal(isOrganizationAddonActive(org, "bi_analyst", now), true);
  assert.equal(isOrganizationAddonActive(org, "bi_analyst", start), false);
  assert.equal(isOrganizationAddonActive(org, "whatsapp_campaigns", now), true);
  assert.equal(isOrganizationAddonActive(org, "whatsapp_campaigns", start), false);
  assert.equal(isOrganizationAddonActive(org, "target_intelligence", start), true);
});

test("expired plan renewed without add-ons clears stale boolean grants", () => {
  const org = { addons: { biAnalyst: true }, addonEntitlements: [] };
  reconcileAddonEntitlementsOnRenewal(org, {
    purpose: "subscription", orderId: "new", addonItems: [],
  }, now, end, now);
  assert.equal(isOrganizationAddonActive(org, "bi_analyst", now), false);
  assert.equal(org.addons.biAnalyst, false);
});

test("renewal reconciles recording seats alongside other add-ons and keeps coverage after the term intact", () => {
  const later = new Date("2027-07-01T00:00:00Z");
  const org = {
    addons: {},
    addonEntitlements: [
      old("call_recording_analysis", now, later),
      old("bi_analyst", now, later),
    ],
  };
  reconcileAddonEntitlementsOnRenewal(org, { purpose: "subscription", orderId: "new" }, start, end, now);
  assert.equal(isOrganizationAddonActive(org, "bi_analyst", start), false);
  assert.equal(isOrganizationAddonActive(org, "bi_analyst", end), true);
  assert.equal(isOrganizationAddonActive(org, "call_recording_analysis", start), false);
  assert.equal(isOrganizationAddonActive(org, "call_recording_analysis", end), true);
});
