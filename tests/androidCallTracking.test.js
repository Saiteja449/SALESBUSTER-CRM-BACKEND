import assert from "node:assert/strict";
import test from "node:test";
import mongoose from "mongoose";
import { createCallLead, recordAndroidCall } from "../services/callEventService.js";

const organizationId = new mongoose.Types.ObjectId();
const salespersonId = new mongoose.Types.ObjectId();
const prefix = "android:853aac2b-efa0-4680-bd9e-2da3668c2534:";
const calledAt = Date.parse("2026-12-10T10:00:00Z");

function createModels() {
  const calls = new Map();
  const daily = new Map();
  const apply = (row, updates) => {
    Object.assign(row, updates.$set);
    for (const [key, value] of Object.entries(updates.$inc || {})) {
      row[key] = (row[key] || 0) + value;
    }
    for (const [key, value] of Object.entries(updates.$max || {})) {
      row[key] = Math.max(row[key] || 0, value);
    }
  };
  const dailyKey = ({ salespersonId, date }) => `${salespersonId}:${date}`;
  const LeadModel = { findOne: async () => null };
  const CallRecordModel = {
    async findOne({ callEventId }) {
      return calls.get(callEventId);
    },
    async findOneAndUpdate(filter, update, options) {
      let call = calls.get(filter.callEventId);
      if (!call && options.upsert) {
        call = { callEventId: filter.callEventId, ...update.$setOnInsert };
        calls.set(filter.callEventId, call);
      }
      if (!call || (filter.recordingId === null && call.recordingId != null)) return null;
      apply(call, update);
      return { ...call };
    },
  };
  const AnalyticsModel = {
    async updateOne(filter) {
      const key = dailyKey(filter);
      if (!daily.has(key)) daily.set(key, { ids: new Set() });
    },
    async findOne(filter) {
      return daily.get(dailyKey(filter));
    },
    async findOneAndUpdate(filter, update) {
      const row = daily.get(dailyKey(filter));
      const id = update.$addToSet.appliedCallEventIds;
      if (row.ids.has(filter.appliedCallEventIds.$ne)) return null;
      row.ids.add(id);
      apply(row, update);
      return row;
    },
  };
  return { calls, daily, LeadModel, CallRecordModel, AnalyticsModel };
}

const writeCall = (models, options = {}) => recordAndroidCall({
  ...models, organizationId, salespersonId, salespersonName: "Alex",
  callEventId: prefix + "42", customerPhone: "9876543210", callType: "outgoing",
  callStatus: "connected", duration: 30, calledAt, ...options,
});

for (const uploadFirst of [false, true]) {
  test(`one call and one recording when ${uploadFirst ? "the recording" : "the log"} arrives first`, async () => {
    const models = createModels();
    const recordingObj = { _id: new mongoose.Types.ObjectId(), url: "/first.m4a", name: "call.m4a" };
    const recordingRetry = { ...recordingObj, _id: new mongoose.Types.ObjectId(), url: "/retry.m4a" };
    if (uploadFirst) await writeCall(models, { recordingObj, calledAt: String(calledAt) });
    else await writeCall(models);
    await Promise.all([
      writeCall(models, { recordingObj }),
      writeCall(models, { recordingObj: recordingRetry }),
      writeCall(models),
    ]);
    assert.equal(models.calls.size, 1);
    assert.equal([...models.calls.values()][0].recordingUrl, recordingObj.url);
    const [day] = models.daily.values();
    assert.equal(day.totalCalls, 1);
    assert.equal(day.talkTime, 30);
  });
}

test("rapid redials stay separate and same-name salespeople have separate totals", async () => {
  const models = createModels();
  const otherRep = new mongoose.Types.ObjectId();
  await Promise.all([
    writeCall(models),
    writeCall(models, { callEventId: prefix + "43", calledAt: calledAt + 1000 }),
    writeCall(models, { callEventId: prefix + "44", salespersonId: otherRep, calledAt: calledAt + 2000 }),
  ]);
  await assert.rejects(writeCall(models, { salespersonId: otherRep }), { status: 409 });
  assert.equal(models.calls.size, 3);
  assert.deepEqual([...models.daily.values()].map(day => day.totalCalls).sort(), [1, 2]);
});

test("concurrent call-derived lead creation returns a single lead", async () => {
  const leads = new Map();
  const LeadModel = {
    async create(lead) {
      if (leads.has(lead.callLeadKey)) {
        throw Object.assign(new Error("Duplicate key"), { code: 11000, keyPattern: { callLeadKey: 1 } });
      }
      leads.set(lead.callLeadKey, lead);
      return lead;
    },
    async findOne({ callLeadKey }) { return leads.get(callLeadKey); },
  };
  const [first, retry] = await Promise.all([
    createCallLead(LeadModel, { phone: "+91 9876543210" }, organizationId),
    createCallLead(LeadModel, { phone: "9876543210" }, organizationId),
  ]);
  assert.equal(first.lead, retry.lead);
  assert.equal(first.created, true);
  assert.equal(retry.created, false);
});

test("a retry after the daily update commits does not add talk time again", async () => {
  const models = createModels();
  const apply = models.AnalyticsModel.findOneAndUpdate;
  models.AnalyticsModel.findOneAndUpdate = async (...args) => {
    await apply(...args);
    throw new Error("Connection dropped after write");
  };

  await assert.rejects(writeCall(models), /Connection dropped/);
  models.AnalyticsModel.findOneAndUpdate = apply;
  await writeCall(models);

  assert.equal(models.calls.size, 1);
  const [day] = models.daily.values();
  assert.equal(day.totalCalls, 1);
  assert.equal(day.talkTime, 30);
});
