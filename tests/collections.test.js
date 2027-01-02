import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calculateBucketFromDate,
  resolveEffectiveAging,
  allocatePaymentToBuckets,
  normalizeAgingBucketKey,
  normalizeCollectionStatus,
  formatCollectionSnapshot,
  sumBucketBalances,
} from "../utils/collections.js";

describe("Collections aging and FIFO allocation rules", () => {
  it("calculates exact aging bucket from overdueSinceDate", () => {
    const asOf = new Date("2027-01-02T00:00:00.000Z");
    assert.equal(calculateBucketFromDate("2026-12-20T00:00:00.000Z", asOf), "0_30");
    assert.equal(calculateBucketFromDate("2026-11-15T00:00:00.000Z", asOf), "31_60");
    assert.equal(calculateBucketFromDate("2026-10-15T00:00:00.000Z", asOf), "61_90");
    assert.equal(calculateBucketFromDate("2026-09-15T00:00:00.000Z", asOf), "91_120");
    assert.equal(calculateBucketFromDate("2026-08-15T00:00:00.000Z", asOf), "121_150");
    assert.equal(calculateBucketFromDate("2026-07-15T00:00:00.000Z", asOf), "151_180");
    assert.equal(calculateBucketFromDate("2026-01-01T00:00:00.000Z", asOf), "over_180");
  });

  it("keeps manual aging bucket distinct without inventing overdueSinceDate", () => {
    const res = resolveEffectiveAging({ manualAgingBucket: "91_120", overdueSinceDate: null });
    assert.equal(res.agingMode, "manual");
    assert.equal(res.agingBucket, "91_120");
    assert.equal(res.isManual, true);
    assert.equal(res.daysOverdue, null);
  });

  it("allocates payment oldest bucket first by default", () => {
    const buckets = {
      "0_30": 3000,
      "31_60": 2000,
      "61_90": 0,
      "91_120": 5000,
      "121_150": 0,
      "151_180": 0,
      over_180: 0,
    };
    const result = allocatePaymentToBuckets(buckets, 6000);
    assert.equal(result.allocation["91_120"], 5000);
    assert.equal(result.allocation["31_60"], 1000);
    assert.equal(result.allocation["0_30"], 0);
    assert.equal(result.bucketBalancesAfter["91_120"], 0);
    assert.equal(result.bucketBalancesAfter["31_60"], 1000);
    assert.equal(result.bucketBalancesAfter["0_30"], 3000);
    assert.equal(result.totalAfter, 4000);
  });

  it("supports custom allocation and rejects invalid totals", () => {
    const buckets = {
      "0_30": 5000,
      "31_60": 5000,
      "61_90": 0,
      "91_120": 0,
      "121_150": 0,
      "151_180": 0,
      over_180: 0,
    };
    const result = allocatePaymentToBuckets(buckets, 2000, { "0_30": 2000 });
    assert.equal(result.bucketBalancesAfter["0_30"], 3000);
    assert.equal(result.bucketBalancesAfter["31_60"], 5000);

    assert.throws(() => {
      allocatePaymentToBuckets(buckets, 2000, { "0_30": 1000 });
    });
  });

  it("keeps total outstanding equal to sum of bucket balances", () => {
    const snap = formatCollectionSnapshot({
      collection: {
        useBucketBalances: true,
        outstandingBalance: 99999, // intentionally stale
        bucketBalances: { "0_30": 4000, "61_90": 6000 },
      },
    });
    assert.equal(snap.outstandingBalance, 10000);
    assert.equal(sumBucketBalances(snap.bucketBalances), 10000);
  });

  it("normalizes bucket labels and collection statuses", () => {
    assert.equal(normalizeAgingBucketKey("0-30 days"), "0_30");
    assert.equal(normalizeAgingBucketKey("91–120"), "91_120");
    assert.equal(normalizeAgingBucketKey("> 180 days"), "over_180");
    assert.equal(normalizeAgingBucketKey("180+"), "over_180");
    assert.equal(normalizeCollectionStatus("Promise to Pay"), "promised");
    assert.equal(normalizeCollectionStatus("Legal Action"), "legal_escalation");
  });
});
