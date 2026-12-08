import test from "node:test";
import assert from "node:assert/strict";
import { Types } from "mongoose";
import { applyPaidAddonItems, buildAddonOrderItems } from "../controllers/cashfreeController.js";
import {
  CALL_RECORDING_ADDON, canRecordCalls, recordingSeats, validateRecordingPurchase,
} from "../services/callRecordingSeats.js";

const ids = Array.from({ length: 5 }, () => new Types.ObjectId().toString());
const users = ids.map((_id) => ({ _id, role: "sales person" }));
const startsAt = new Date("2026-01-01T00:00:00Z");
const expiresAt = new Date("2099-01-01T00:00:00Z");
const grant = (userIds) => ({
  addonId: CALL_RECORDING_ADDON, startsAt, expiresAt, quantity: userIds.length, userIds,
});
const request = (user, organization) => ({
  user, organization,
  tenantModels: { User: { find: () => ({
    select: () => ({ sort: () => ({ lean: async () => users }) }),
  }) } },
});

test("three selected salespeople create three billed seats at the catalog rate", () => {
  const [item] = buildAddonOrderItems({
    addonIds: [CALL_RECORDING_ADDON], term: "quarterly", durationMonths: 3,
    catalog: [{ id: CALL_RECORDING_ADDON, title: "Call Recording", price: 299 }],
    recordingUserIds: ids.slice(0, 3), now: startsAt,
    cycle: { startsAt, expiresAt: new Date("2026-04-01T00:00:00Z") },
  });
  assert.equal(item.quantity, 3);
  assert.equal(item.baseAmount, 299 * 3 * 3);
  assert.deepEqual(item.userIds, ids.slice(0, 3));
});

test("repeated payment fulfillment applies a recording purchase only once", () => {
  const organization = {};
  const order = {
    orderId: "recording-seats-order",
    addonItems: [grant(ids.slice(0, 3))],
  };
  applyPaidAddonItems(organization, order);
  applyPaidAddonItems(organization, order);
  assert.equal(recordingSeats(organization, users).capacity, 3);
  assert.deepEqual(recordingSeats(organization, users).assignedUserIds, ids.slice(0, 3));
});

test("only the three assigned reps can record and unpaid selections grant no access", async () => {
  const organization = { addonEntitlements: [grant(ids.slice(0, 3))] };
  assert.deepEqual(await Promise.all(users.map((user) => canRecordCalls(request(user, organization)))),
    [true, true, true, false, false]);
  assert.equal(await canRecordCalls(request(users[0], { callRecordingUserIds: ids.slice(0, 3) })), false);
});

test("reassigned seats respect paid capacity, active roster and expiry", () => {
  const organization = {
    addonEntitlements: [grant([ids[0], ids[1], ids[2]])],
    callRecordingUserIds: [ids[0], ids[3], ids[4], ids[2]],
    callRecordingAssignmentExpiresAt: expiresAt,
  };
  assert.deepEqual(recordingSeats(organization, users).assignedUserIds, [ids[0], ids[3], ids[4]]);
  assert.deepEqual(recordingSeats(organization, users.slice(1)).assignedUserIds, [ids[3], ids[4], ids[2]]);
  assert.equal(recordingSeats(organization, users, expiresAt).capacity, 0);
});

test("only managers can select distinct active unpaid reps", async () => {
  const org = { addonEntitlements: [grant([ids[0]])] };
  const managerRequest = request({ role: "sales manager" }, org);
  assert.deepEqual(await validateRecordingPurchase(managerRequest, ids.slice(1, 4)), ids.slice(1, 4));
  await assert.rejects(validateRecordingPurchase(managerRequest, [ids[0]]), /distinct active salespeople/);
  await assert.rejects(validateRecordingPurchase(managerRequest, [ids[1], ids[1]]), /distinct active salespeople/);
  await assert.rejects(validateRecordingPurchase(managerRequest, [new Types.ObjectId().toString()]), /distinct active salespeople/);
  await assert.rejects(validateRecordingPurchase(request(users[1], org), [ids[1]]), /manager or owner/);
});
