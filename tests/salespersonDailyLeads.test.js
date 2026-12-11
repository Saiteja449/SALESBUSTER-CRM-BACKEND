import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  getSalespersonDailyLeadCalls,
  getAnalyticsBySalesperson,
} from "../controllers/analyticsController.js";

const createMockRes = () => ({
  statusCode: 200,
  payload: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(data) {
    this.payload = data;
    return this;
  },
});

test("1. Rejects missing or invalid date query param", async () => {
  const req = {
    params: { salesperson: "Madhu" },
    query: { date: "10-12-2026" },
    user: { role: "sales manager" },
  };
  const res = createMockRes();
  await getSalespersonDailyLeadCalls(req, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.payload.success, false);
});

test("2. Enforces sales person role restriction for other reps", async () => {
  const repId = new mongoose.Types.ObjectId().toString();
  const otherId = new mongoose.Types.ObjectId().toString();
  const req = {
    params: { salesperson: otherId },
    query: { date: "2026-12-10" },
    user: { _id: repId, name: "Madhu", role: "sales person" },
  };
  const res = createMockRes();
  await getSalespersonDailyLeadCalls(req, res);
  assert.equal(res.statusCode, 403);
});

test("3. Aggregates per-lead calls & deduplicated recordings for the requested IST date", async () => {
  const repId = new mongoose.Types.ObjectId();
  const leadAId = new mongoose.Types.ObjectId();
  const leadBId = new mongoose.Types.ObjectId();
  const rec1Id = new mongoose.Types.ObjectId();
  const recRetryId = new mongoose.Types.ObjectId();

  const mockLeads = [
    {
      _id: leadAId,
      name: "Shubham",
      phone: "7799249999",
      status: "Not Interested",
      callHistory: [
        // Dec 10 IST (05:37 UTC = 11:07 IST)
        {
          _id: new mongoose.Types.ObjectId(),
          salespersonId: repId,
          salespersonName: "Madhu",
          callType: "missed",
          status: "missed",
          duration: 0,
          calledAt: new Date("2026-12-10T05:37:47.285Z"),
        },
        // Dec 10 IST (06:11 UTC = 11:41 IST) with mismatched retry recordingId/url
        {
          _id: new mongoose.Types.ObjectId(),
          salespersonId: repId,
          salespersonName: "Madhu",
          callType: "outgoing",
          status: "connected",
          duration: 30,
          calledAt: new Date("2026-12-10T06:11:16.929Z"),
          recordingId: recRetryId,
          recordingName: "7799249999__20261210114011.mp3",
          recordingUrl: "https://api.salesbuster.ai/uploads/1796883181842-7799249999__20261210114011.mp3",
        },
        // Dec 9 IST (should be excluded)
        {
          _id: new mongoose.Types.ObjectId(),
          salespersonId: repId,
          salespersonName: "Madhu",
          callType: "outgoing",
          status: "connected",
          duration: 45,
          calledAt: new Date("2026-12-09T10:00:00.000Z"),
        },
      ],
      recordings: [
        {
          _id: rec1Id,
          name: "7799249999__20261210114011.mp3",
          url: "https://api.salesbuster.ai/uploads/1796883076914-7799249999__20261210114011.mp3",
          duration: 30,
          salespersonId: repId,
          salespersonName: "Madhu",
          uploadedAt: new Date("2026-12-10T06:11:16.926Z"),
        },
      ],
    },
    {
      _id: leadBId,
      name: "Other Rep Lead",
      phone: "9999988888",
      status: "New",
      callHistory: [
        {
          _id: new mongoose.Types.ObjectId(),
          salespersonId: new mongoose.Types.ObjectId(),
          salespersonName: "Neha",
          callType: "outgoing",
          status: "connected",
          duration: 20,
          calledAt: new Date("2026-12-10T07:00:00.000Z"),
        },
      ],
      recordings: [],
    },
  ];

  const req = {
    params: { salesperson: repId.toString() },
    query: { date: "2026-12-10" },
    user: { role: "sales manager" },
    tenantModels: {
      User: {
        findById: () => ({
          select: () => ({
            lean: async () => ({ _id: repId, name: "Madhu" }),
          }),
        }),
      },
      Lead: {
        find: () => ({
          select: () => ({
            lean: async () => mockLeads,
          }),
        }),
      },
      CallRecord: {
        find: () => ({
          lean: async () => [],
        }),
      },
    },
  };

  const res = createMockRes();
  await getSalespersonDailyLeadCalls(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.success, true);
  assert.equal(res.payload.totalLeads, 1);
  assert.equal(res.payload.totalCalls, 2);
  assert.equal(res.payload.totalRecordings, 1);

  const shubham = res.payload.data[0];
  assert.equal(shubham.leadName, "Shubham");
  assert.equal(shubham.callsCount, 2);
  assert.equal(shubham.connectedCount, 1);
  assert.equal(shubham.missedCount, 1);
  assert.equal(shubham.recordings.length, 1);
  assert.equal(shubham.recordings[0]._id, String(rec1Id));
});

test("4. Ignores anonymous Unknown CallRecords with no leadId and no valid phone", async () => {
  const repId = new mongoose.Types.ObjectId();
  const req = {
    params: { salesperson: repId.toString() },
    query: { date: "2026-12-10" },
    user: { role: "sales manager" },
    tenantModels: {
      User: {
        findById: () => ({
          select: () => ({
            lean: async () => ({ _id: repId, name: "Madhu" }),
          }),
        }),
      },
      Lead: {
        find: () => ({
          select: () => ({
            lean: async () => [],
          }),
        }),
      },
      CallRecord: {
        find: () => ({
          lean: async () => [
            {
              _id: new mongoose.Types.ObjectId(),
              leadId: null,
              salespersonId: repId,
              salespersonName: "Madhu",
              customerName: "",
              customerPhone: "Unknown",
              customerPhoneNormalized: "",
              callType: "outgoing",
              callStatus: "connected",
              duration: 43,
              calledAt: new Date("2026-12-10T06:13:19.474Z"),
            },
          ],
        }),
      },
    },
  };

  const res = createMockRes();
  await getSalespersonDailyLeadCalls(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.totalLeads, 0);
  assert.equal(res.payload.totalCalls, 0);
});

test("5. getAnalyticsBySalesperson matches daily-leads and excludes anonymous Unknown CallRecords", async () => {
  const repId = new mongoose.Types.ObjectId();
  const leadId = new mongoose.Types.ObjectId();
  const todayIST = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const todayCallTime = new Date(`${todayIST}T10:30:00.000+05:30`);

  const req = {
    params: { salesperson: repId.toString() },
    query: {},
    user: { role: "sales manager" },
    tenantModels: {
      User: {
        findById: () => ({
          select: () => ({
            lean: async () => ({ _id: repId, name: "Madhu" }),
          }),
        }),
      },
      Lead: {
        find: () => ({
          select: () => ({
            lean: async () => [
              {
                _id: leadId,
                name: "Shubham",
                phone: "7799249999",
                status: "Follow Up",
                callHistory: [
                  {
                    _id: new mongoose.Types.ObjectId(),
                    salespersonId: repId,
                    salespersonName: "Madhu",
                    callType: "outgoing",
                    status: "connected",
                    duration: 45,
                    calledAt: todayCallTime,
                  },
                ],
                recordings: [],
              },
            ],
          }),
        }),
      },
      CallRecord: {
        find: () => ({
          lean: async () => [
            // Anonymous Unknown CallRecord (must be excluded)
            {
              _id: new mongoose.Types.ObjectId(),
              leadId: null,
              salespersonId: repId,
              salespersonName: "Madhu",
              customerPhone: "Unknown",
              customerPhoneNormalized: "",
              callType: "outgoing",
              callStatus: "connected",
              duration: 99,
              calledAt: todayCallTime,
            },
            // Valid non-CRM phone CallRecord (must be included)
            {
              _id: new mongoose.Types.ObjectId(),
              leadId: null,
              salespersonId: repId,
              salespersonName: "Madhu",
              customerPhone: "9876543210",
              customerPhoneNormalized: "9876543210",
              callType: "outgoing",
              callStatus: "not-connected",
              duration: 0,
              calledAt: todayCallTime,
            },
          ],
        }),
      },
    },
  };

  const res = createMockRes();
  await getAnalyticsBySalesperson(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.success, true);
  assert.equal(res.payload.data.length, 1);
  assert.equal(res.payload.data[0].date, todayIST);
  assert.equal(res.payload.data[0].totalCalls, 2);
  assert.equal(res.payload.data[0].connected, 1);
  assert.equal(res.payload.data[0].notConnected, 1);
  assert.equal(res.payload.data[0].talkTime, 45);
});
