import test from "node:test";
import assert from "node:assert/strict";
import { isSeatAccessPaused } from "../services/addonEntitlementService.js";
import { getAssignableSalesReps, getLeadAssigneeError, getIntegrationAssignee } from "../services/seatAssignmentService.js";
import { setMasterModelsMock } from "../services/tenantManager.js";
import { setSalesPersonSeatAccess } from "../controllers/userController.js";

const id = (n) => n.toString(16).padStart(24, "0");
const rep = (n) => ({ _id: id(n), role: "sales person", status: "active" });
const response = () => ({
  statusCode: 200,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

test("manual and effective scheduled pauses exclude representatives from assignment", async () => {
  const org = {
    manualSeatPausedUserIds: [id(1)],
    seatAccessSchedule: { effectiveAt: new Date(0), pausedUserIds: [id(2)] },
  };
  const users = [rep(1), rep(2), rep(3), { ...rep(4), status: "inactive" }];
  const model = {
    find: () => ({ sort: async () => users }),
    findOne: ({ _id }) => ({ select: async () => users.find((user) => user._id === _id) }),
    findById: (_id) => ({ select: async () => users.find((user) => user._id === _id) }),
  };
  assert.equal(isSeatAccessPaused(org, rep(1)), true);
  assert.deepEqual((await getAssignableSalesReps(model, org)).map((user) => user._id), [id(3)]);
  assert.ok(await getLeadAssigneeError(model, org, id(1)));
  assert.equal(await getLeadAssigneeError(model, org, id(3)), null);
  assert.equal(await getIntegrationAssignee(model, org, id(2)), "Unassigned");
});

test("manager can pause access and restoring requires an available seat", async () => {
  let org = { _id: id(10), __v: 0, seats: 1, manualSeatPausedUserIds: [] };
  const users = [rep(1), rep(2)];
  const model = {
    findOne: async ({ _id }) => users.find((user) => user._id === _id),
    find: () => ({ select: async () => users }),
  };
  setMasterModelsMock(() => ({ Organization: {
    findById: async () => org,
    findOneAndUpdate: async (_filter, update) => {
      org = { ...org, ...update.$set, __v: org.__v + 1 };
      return org;
    },
  } }));
  try {
    const req = { organization: org, tenantModels: { User: model }, params: { id: id(1) }, body: { paused: true } };
    const paused = response();
    await setSalesPersonSeatAccess(req, paused);
    assert.equal(paused.body.seatAccessPaused, true);
    req.body.paused = false;
    const full = response();
    await setSalesPersonSeatAccess(req, full);
    assert.equal(full.statusCode, 409);
    org.seats = 2;
    const restored = response();
    await setSalesPersonSeatAccess(req, restored);
    assert.equal(restored.body.seatAccessPaused, false);
  } finally {
    setMasterModelsMock(null);
  }
});
