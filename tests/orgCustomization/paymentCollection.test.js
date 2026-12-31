import test from "node:test";
import assert from "node:assert/strict";
import { computeFifoBucketDeductions } from "../../services/orgCustomization/paymentCollectionService.js";

test("computeFifoBucketDeductions deducts oldest bucket first (>180 down to 0-30)", () => {
  const fields = {
    ageing_over_180: 400000,
    ageing_150_180: 100000,
    ageing_0_30: 200000,
    on_account: 0,
  };
  const res = computeFifoBucketDeductions(fields, 450000, "fifo");
  assert.equal(res.updatedBuckets.ageing_over_180, 0);
  assert.equal(res.updatedBuckets.ageing_150_180, 50000);
  assert.equal(res.updatedBuckets.ageing_0_30, 200000);
  assert.equal(res.computedBalance, 250000);
  assert.equal(res.excessToOnAccount, 0);
  assert.deepEqual(res.deductions, [
    { bucket: "ageing_over_180", amount: 400000 },
    { bucket: "ageing_150_180", amount: 50000 },
  ]);
});

test("computeFifoBucketDeductions moves overpayment excess into on_account", () => {
  const fields = {
    ageing_0_30: 50000,
    on_account: 0,
  };
  const res = computeFifoBucketDeductions(fields, 80000, "fifo");
  assert.equal(res.updatedBuckets.ageing_0_30, 0);
  assert.equal(res.onAccount, 30000);
  assert.equal(res.excessToOnAccount, 30000);
  assert.equal(res.computedBalance, 0);
});

test("computeFifoBucketDeductions deducts from selected target bucket first", () => {
  const fields = {
    ageing_over_180: 100000,
    ageing_0_30: 100000,
    on_account: 0,
  };
  const res = computeFifoBucketDeductions(fields, 60000, "ageing_0_30");
  assert.equal(res.updatedBuckets.ageing_0_30, 40000);
  assert.equal(res.updatedBuckets.ageing_over_180, 100000);
  assert.equal(res.computedBalance, 140000);
});

test("computeFifoBucketDeductions handles on_account advance cleanly", () => {
  const fields = {
    ageing_0_30: 100000,
    on_account: 10000,
  };
  const res = computeFifoBucketDeductions(fields, 25000, "on_account");
  assert.equal(res.updatedBuckets.ageing_0_30, 100000);
  assert.equal(res.onAccount, 35000);
  assert.equal(res.computedBalance, 65000);
});
