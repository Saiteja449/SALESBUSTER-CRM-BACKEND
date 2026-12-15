import test from "node:test";
import assert from "node:assert/strict";
import { createCashfreeOrderSchema } from "../schemas/cashfreeSchemas.js";
import { validateRequest } from "../middleware/validateRequest.js";

test("order validation preserves renewal and restoration seat IDs", () => {
  const ids = Array.from({ length: 6 }, (_, index) => index.toString(16).padStart(24, "0"));
  const req = {
    body: {
      purpose: "subscription",
      planId: "quarterly_plan",
      additionalReps: 1,
      renewalSeatUserIds: ids,
      restoreSeatUserIds: [],
    },
    query: {},
    params: {},
  };
  let nextCalled = false;
  validateRequest(createCashfreeOrderSchema)(req, {}, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.deepEqual(req.body.renewalSeatUserIds, ids);
  assert.deepEqual(req.body.restoreSeatUserIds, []);
});

test("order validation rejects malformed seat IDs", () => {
  const result = createCashfreeOrderSchema.safeParse({
    body: { purpose: "subscription", renewalSeatUserIds: ["invalid"] },
  });
  assert.equal(result.success, false);
});
