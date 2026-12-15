import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAddonQuote,
  calculateExtraSeatQuote,
  applyPaidSeatEntitlement,
  reconcileSeatEntitlementsOnRenewal,
  resolveAuthoritativePrice,
} from '../controllers/cashfreeController.js';
import {
  isAddonActive,
  getEffectiveOrganizationSeats,
} from '../services/addonEntitlementService.js';

test('mid-cycle add-on uses remaining days and adds GST once', () => {
  const addon = { id: 'whatsapp_campaigns', price: 1000, isActive: true };
  const item = calculateAddonQuote({ addon, term: 'quarterly', startsAt: new Date('2026-02-15T00:00:00Z'), planStart: new Date('2026-01-01T00:00:00Z'), expiresAt: new Date('2026-04-01T00:00:00Z'), prorate: true });
  assert.equal(item.daysCovered, 45);
  assert.equal(item.totalTermDays, 90);
  assert.equal(item.baseAmount, 1500);
  const price = resolveAuthoritativePrice({ purpose: 'addon', addonType: 'whatsapp_campaigns', addonItems: [item], dynamicAddons: [addon] });
  assert.equal(price.gstAmount, 270);
  assert.equal(price.amount, 1770);
});

test('499/month add-on on 92-day quarterly plan with 65 days remaining prorates to 1057.66 before GST', () => {
  const addon = { id: 'bi_analyst', price: 499, isActive: true };
  const item = calculateAddonQuote({
    addon,
    term: 'quarterly',
    durationMonths: 3,
    planStart: new Date('2026-01-01T00:00:00Z'),
    startsAt: new Date('2026-01-28T10:15:30Z'),
    expiresAt: new Date('2026-04-03T00:00:00Z'),
    prorate: true,
  });
  assert.equal(item.totalTermDays, 92);
  assert.equal(item.daysCovered, 65);
  assert.equal(item.baseAmount, 1057.66);

  const price = resolveAuthoritativePrice({
    purpose: 'addon',
    addonType: 'bi_analyst',
    addonItems: [item],
    dynamicAddons: [addon],
    dynamicGstRate: 18,
  });
  assert.equal(price.baseAmount, 1057.66);
  assert.equal(price.gstAmount, 190.38);
  assert.equal(price.amount, 1248.04);
});

test('proration and remaining-day count are identical across different times on the same calendar date', () => {
  const addon = { id: 'bi_analyst', price: 499, isActive: true };
  const planStart = new Date('2026-01-01T14:20:00Z');
  const expiresAt = new Date('2026-04-03T08:45:00Z');
  const purchaseTimestamps = [
    new Date('2026-01-28T00:00:00.000Z'),
    new Date('2026-01-28T09:15:30.500Z'),
    new Date('2026-01-28T23:59:59.999Z'),
  ];

  for (const startsAt of purchaseTimestamps) {
    const quote = calculateAddonQuote({
      addon,
      term: 'quarterly',
      durationMonths: 3,
      planStart,
      startsAt,
      expiresAt,
      prorate: true,
    });
    assert.equal(quote.totalTermDays, 92);
    assert.equal(quote.daysCovered, 65);
    assert.equal(quote.baseAmount, 1057.66);
  }
});

test('dated access expires while legacy grants stay active', () => {
  const now = new Date('2026-03-01T00:00:00Z');
  const org = { addons: { biAnalyst: true } };
  assert.equal(isAddonActive(org, 'biAnalyst', now), true);
  org.addonEntitlements = [{ addonId: 'bi_analyst', expiresAt: '2026-02-28' }];
  assert.equal(isAddonActive(org, 'biAnalyst', now), false);
  org.addonEntitlements = [{ addonId: 'bi_analyst', startsAt: '2026-04-01', expiresAt: '2026-07-01' }];
  assert.equal(isAddonActive(org, 'biAnalyst', now), false);
});

test('extra seat quote prorates quarterly and yearly rates across remaining subscription days and preserves GST', () => {
  const quarterlyQuote = calculateExtraSeatQuote({
    quantity: 2,
    monthlyRate: 1199,
    term: 'quarterly',
    durationMonths: 3,
    planStart: new Date('2026-01-01T00:00:00Z'),
    startsAt: new Date('2026-02-15T00:00:00Z'),
    expiresAt: new Date('2026-04-01T00:00:00Z'),
    prorate: true,
  });
  assert.equal(quarterlyQuote.totalTermDays, 90);
  assert.equal(quarterlyQuote.daysCovered, 45);
  assert.equal(quarterlyQuote.baseAmount, 3597);
  assert.equal(quarterlyQuote.expiresAt.toISOString(), '2026-04-01T00:00:00.000Z');

  const quarterlyPrice = resolveAuthoritativePrice({
    purpose: 'extra_reps',
    planId: 'quarterly',
    additionalReps: 2,
    dynamicGstRate: 18,
    seatQuote: quarterlyQuote,
  });
  assert.equal(quarterlyPrice.baseAmount, 3597);
  assert.equal(quarterlyPrice.gstAmount, 647.46);
  assert.equal(quarterlyPrice.amount, 4244.46);

  const yearlyQuote = calculateExtraSeatQuote({
    quantity: 1,
    monthlyRate: 899,
    term: 'yearly',
    durationMonths: 12,
    planStart: new Date('2026-01-01T00:00:00Z'),
    startsAt: new Date('2026-07-02T00:00:00Z'),
    expiresAt: new Date('2027-01-01T00:00:00Z'),
    prorate: true,
  });
  assert.equal(yearlyQuote.totalTermDays, 365);
  assert.equal(yearlyQuote.daysCovered, 183);
  assert.equal(yearlyQuote.baseAmount, 5408.78);
});

test('extra seat fulfillment records dated entitlement and expired entitlements stop adding capacity while preserving base seats', () => {
  const org = {
    seats: 5,
    subscriptionEndDate: new Date('2026-04-01T00:00:00Z'),
    seatEntitlements: [],
  };

  const order = {
    orderId: 'sb_ord_test_1',
    purpose: 'extra_reps',
    additionalReps: 3,
    seatEntitlement: {
      quantity: 3,
      startsAt: new Date('2026-02-15T00:00:00Z'),
      expiresAt: new Date('2026-04-01T00:00:00Z'),
    },
  };

  applyPaidSeatEntitlement(org, order);
  // Idempotent on duplicate fulfillment
  applyPaidSeatEntitlement(org, order);

  assert.equal(org.seats, 5);
  assert.equal(org.seatEntitlements.length, 1);
  assert.equal(org.seatEntitlements[0].quantity, 3);
  assert.equal(getEffectiveOrganizationSeats(org, new Date('2026-03-01T00:00:00Z')), 8);

  // After expiry, only base plan seats remain usable
  assert.equal(getEffectiveOrganizationSeats(org, new Date('2026-04-02T00:00:00Z')), 5);
});

test('renewing an expired subscription with fewer seats expires stale prior-term seat entitlements', () => {
  const renewalTime = new Date('2026-12-15T06:04:38.122Z');
  const org = {
    seats: 5,
    subscriptionEndDate: new Date('2026-12-14T06:02:40.313Z'),
    seatEntitlements: [
      {
        quantity: 1,
        startsAt: new Date('2026-12-14T11:29:13.836Z'),
        expiresAt: new Date('2027-03-14T08:57:21.892Z'),
        orderId: 'sb_ord_old_extra_seat',
        source: 'payment',
      },
    ],
  };

  const renewalOrder = {
    orderId: 'sb_ord_renew_5_seats',
    purpose: 'subscription',
    additionalReps: 0,
    seatEntitlement: {
      quantity: 0,
      startsAt: renewalTime,
      expiresAt: new Date('2027-03-15T06:04:38.122Z'),
    },
  };

  reconcileSeatEntitlementsOnRenewal(org, renewalOrder, renewalTime);
  applyPaidSeatEntitlement(org, renewalOrder);

  assert.equal(getEffectiveOrganizationSeats(org, new Date('2026-12-15T06:05:00.000Z')), 5);
});

test('renewing an expired subscription with new extra seats replaces stale entitlements with the new count', () => {
  const renewalTime = new Date('2026-12-15T06:04:38.122Z');
  const newEnd = new Date('2027-03-15T06:04:38.122Z');
  const org = {
    seats: 5,
    seatEntitlements: [
      {
        quantity: 1,
        startsAt: new Date('2026-12-14T11:29:13.836Z'),
        expiresAt: new Date('2027-03-14T08:57:21.892Z'),
        orderId: 'sb_ord_old_extra_seat',
        source: 'payment',
      },
    ],
  };

  const renewalOrder = {
    orderId: 'sb_ord_renew_7_seats',
    purpose: 'subscription',
    additionalReps: 2,
    seatEntitlement: {
      quantity: 2,
      startsAt: renewalTime,
      expiresAt: newEnd,
    },
  };

  reconcileSeatEntitlementsOnRenewal(org, renewalOrder, renewalTime);
  applyPaidSeatEntitlement(org, renewalOrder);

  assert.equal(getEffectiveOrganizationSeats(org, new Date('2026-12-15T06:05:00.000Z')), 7);
});

test('early renewal keeps current-term extra seats until currentEnd and switches to new term seats after', () => {
  const currentEnd = new Date('2027-03-14T08:57:21.892Z');
  const newEnd = new Date('2027-06-14T08:57:21.892Z');
  const org = {
    seats: 5,
    seatEntitlements: [
      {
        quantity: 2,
        startsAt: new Date('2026-12-14T11:29:13.836Z'),
        expiresAt: currentEnd,
        orderId: 'sb_ord_current_extra',
        source: 'payment',
      },
    ],
  };

  const earlyRenewalOrder = {
    orderId: 'sb_ord_early_renew',
    purpose: 'subscription',
    additionalReps: 1,
    seatEntitlement: {
      quantity: 1,
      startsAt: currentEnd,
      expiresAt: newEnd,
    },
  };

  reconcileSeatEntitlementsOnRenewal(org, earlyRenewalOrder, currentEnd);
  applyPaidSeatEntitlement(org, earlyRenewalOrder);

  // During current term: 5 + 2 = 7
  assert.equal(getEffectiveOrganizationSeats(org, new Date('2027-01-15T00:00:00.000Z')), 7);
  // After currentEnd (new term): 5 + 1 = 6
  assert.equal(getEffectiveOrganizationSeats(org, new Date('2027-03-15T00:00:00.000Z')), 6);
});
