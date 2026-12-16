import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveOrgSubscriptionDateRange,
  upsertAdminAddonDates,
} from "../controllers/organizationController.js";
import { isAddonActive, getEffectiveOrganizationSeats } from "../services/addonEntitlementService.js";
import { applyPaidSeatEntitlement } from "../controllers/cashfreeController.js";

test("resolveOrgSubscriptionDateRange uses subscriptionStartDate and subscriptionEndDate for paid orgs", () => {
  const org = {
    isTrial: false,
    subscriptionStartDate: "2026-01-01T00:00:00.000Z",
    subscriptionEndDate: "2026-04-01T23:59:59.999Z",
  };
  const range = resolveOrgSubscriptionDateRange(org);
  assert.ok(range);
  assert.equal(range.startsAt.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(range.expiresAt.toISOString(), "2026-04-01T23:59:59.999Z");
});

test("resolveOrgSubscriptionDateRange falls back to trial dates for trial orgs", () => {
  const org = {
    isTrial: true,
    trialStartDate: "2026-02-01T00:00:00.000Z",
    trialEndsAt: "2026-02-15T23:59:59.999Z",
  };
  const range = resolveOrgSubscriptionDateRange(org);
  assert.ok(range);
  assert.equal(range.startsAt.toISOString(), "2026-02-01T00:00:00.000Z");
  assert.equal(range.expiresAt.toISOString(), "2026-02-15T23:59:59.999Z");
});

test("upsertAdminAddonDates updates existing entitlement and activates addon when window covers now", () => {
  const now = new Date("2026-03-01T12:00:00.000Z");
  const org = {
    addons: { whatsappCampaigns: false },
    addonEntitlements: [
      {
        addonId: "whatsapp_campaigns",
        startsAt: new Date("2026-01-01T00:00:00.000Z"),
        expiresAt: new Date("2026-02-01T00:00:00.000Z"),
        source: "payment",
      },
    ],
  };

  const newStart = new Date("2026-02-15T00:00:00.000Z");
  const newEnd = new Date("2026-05-15T23:59:59.999Z");
  upsertAdminAddonDates(org, "whatsappCampaigns", newStart, newEnd, now);

  assert.equal(org.addonEntitlements.length, 1);
  assert.equal(org.addonEntitlements[0].startsAt.toISOString(), newStart.toISOString());
  assert.equal(org.addonEntitlements[0].expiresAt.toISOString(), newEnd.toISOString());
  assert.equal(org.addonEntitlements[0].source, "admin");
  assert.equal(org.addons.whatsappCampaigns, true);
  assert.equal(isAddonActive(org, "whatsappCampaigns", now), true);
});

test("upsertAdminAddonDates creates entitlement if missing and deactivates addon when window is expired", () => {
  const now = new Date("2026-06-01T12:00:00.000Z");
  const org = {
    addons: { biAnalyst: true },
    addonEntitlements: [],
  };

  const pastStart = new Date("2026-01-01T00:00:00.000Z");
  const pastEnd = new Date("2026-03-01T23:59:59.999Z");
  upsertAdminAddonDates(org, "biAnalyst", pastStart, pastEnd, now);

  assert.equal(org.addonEntitlements.length, 1);
  assert.equal(org.addonEntitlements[0].addonId, "bi_analyst");
  assert.equal(org.addons.biAnalyst, false);
  assert.equal(isAddonActive(org, "biAnalyst", now), false);
});

test("applyPaidSeatEntitlement grants extra seats on newly provisioned organization order", () => {
  const now = new Date("2026-12-16T06:10:00.000Z");
  const org = {
    seats: 5,
    subscriptionEndDate: new Date("2027-03-16T06:09:38.322Z"),
    seatEntitlements: [],
  };
  const order = {
    orderId: "sb_ord_new_org_seat_test",
    purpose: "subscription",
    seatEntitlement: {
      quantity: 1,
      startsAt: new Date("2026-12-16T06:09:38.323Z"),
      expiresAt: new Date("2027-03-16T06:09:38.323Z"),
    },
  };

  applyPaidSeatEntitlement(org, order);

  assert.equal(org.seatEntitlements.length, 1);
  assert.equal(org.seatEntitlements[0].quantity, 1);
  assert.equal(org.seatEntitlements[0].orderId, "sb_ord_new_org_seat_test");
  assert.equal(getEffectiveOrganizationSeats(org, now), 6);
});
