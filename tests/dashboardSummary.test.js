import { describe, it } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { getDashboardSummary } from "../controllers/analyticsController.js";

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe("getDashboardSummary role scoping and range metadata", () => {
  it("scopes follow-ups, hides team leaderboard/unassigned leads for sales person", async () => {
    const repId = new mongoose.Types.ObjectId();
    const assignedLeadId = new mongoose.Types.ObjectId();
    const captured = { followupPipeline: null, analyticsQueries: [] };

    const LeadModel = {
      find: () => ({
        select: () => ({
          lean: async () => [{ _id: assignedLeadId }],
        }),
      }),
      aggregate: async (pipeline) => {
        const facet = pipeline.find((s) => s.$facet)?.$facet;
        if (facet?.overall && facet?.byAssignedTo) {
          return [
            {
              overall: [{ total: 4, converted: 1, unassigned: 0, activePipeline: 3 }],
              byStatusAll: [
                { _id: "New", count: 2 },
                { _id: "Follow Up", count: 1 },
                { _id: "Converted", count: 1 },
              ],
              byService: [{ _id: "SEO", count: 4, won: 1 }],
              bySource: [{ _id: "WhatsApp", count: 4 }],
              byAssignedTo: [{ _id: repId.toString(), assigned: 4, won: 1 }],
              newLeadsList: [
                { _id: assignedLeadId, name: "Acme Lead", status: "New", callCount: 0 },
              ],
              unassignedLeadsList: [],
            },
          ];
        }
        return [
          {
            overall: [{ total: 2, converted: 1 }],
            byStatus: [{ _id: "New", count: 1 }, { _id: "Converted", count: 1 }],
            bySource: [{ _id: "WhatsApp", count: 2 }],
          },
        ];
      },
    };

    const FollowupModel = {
      aggregate: async (pipeline) => {
        captured.followupPipeline = pipeline;
        return [
          {
            todayPending: [{ count: 1 }],
            overdue: [{ count: 1 }],
            completedInPeriod: [{ count: 3 }],
            dueFollowups: [
              {
                _id: new mongoose.Types.ObjectId(),
                leadId: assignedLeadId,
                leadName: "Acme Lead",
                date: "2026-12-04",
                done: false,
              },
            ],
            recentActivities: [
              {
                _id: new mongoose.Types.ObjectId(),
                leadId: assignedLeadId,
                leadName: "Acme Lead",
                date: "2026-12-05",
                done: true,
                notes: "Called prospect",
              },
            ],
            byAuthorCompleted: [],
          },
        ];
      },
    };

    const AnalyticsModel = {
      find: (query) => {
        captured.analyticsQueries.push(query);
        return {
          lean: async () => [{ totalCalls: 7, connected: 4, missed: 1, talkTime: 320 }],
        };
      },
    };

    const UserModel = {
      find: () => ({
        select: () => ({
          lean: async () => [
            { _id: repId, name: "Rep One", email: "rep1@test.com" },
            { _id: new mongoose.Types.ObjectId(), name: "Rep Two", email: "rep2@test.com" },
          ],
        }),
      }),
    };

    const req = {
      user: { _id: repId, role: "sales person", name: "Rep One" },
      query: { clientDate: "2026-12-05", range: "7d" },
      tenantModels: { Lead: LeadModel, Followup: FollowupModel, User: UserModel, TelecallerAnalytics: AnalyticsModel },
    };
    const res = createMockRes();

    await getDashboardSummary(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);

    const data = res.body.data;
    assert.equal(data.range, "7d");
    assert.equal(data.periodLabel, "Last 7 Days");
    assert.deepEqual(data.performersList, []);
    assert.deepEqual(data.unassignedLeadsList, []);
    assert.equal(data.unassignedCount, 0);
    assert.deepEqual(data.todayAnalytics, []);
    assert.equal(data.todaysFollowupsCount, 1);
    assert.equal(data.overdueFollowupsCount, 1);
    assert.equal(data.completedFollowupsCount, 3);
    assert.equal(data.callsSummary.totalCalls, 7);
    assert.equal(data.dueFollowups[0].isOverdue, true);

    // Verify FollowupModel.aggregate started with a salesperson-scoped $match stage
    assert.ok(Array.isArray(captured.followupPipeline));
    assert.ok(captured.followupPipeline[0].$match?.$or, "Expected $match.$or scoping on followups");
  });

  it("returns team performers, unassigned leads, and period metrics for sales manager", async () => {
    const repId = new mongoose.Types.ObjectId();
    const unassignedLeadId = new mongoose.Types.ObjectId();

    const LeadModel = {
      aggregate: async (pipeline) => {
        const facet = pipeline.find((s) => s.$facet)?.$facet;
        if (facet?.overall && facet?.byAssignedTo) {
          return [
            {
              overall: [{ total: 10, converted: 3, unassigned: 2, activePipeline: 6 }],
              byStatusAll: [{ _id: "New", count: 4 }, { _id: "Converted", count: 3 }],
              byService: [{ _id: "SEO", count: 10, won: 3 }],
              bySource: [{ _id: "Meta Ads", count: 10 }],
              byAssignedTo: [{ _id: repId.toString(), assigned: 8, won: 3 }],
              newLeadsList: [],
              unassignedLeadsList: [
                { _id: unassignedLeadId, name: "Unassigned Co", source: "Meta Ads", status: "New" },
              ],
            },
          ];
        }
        return [
          {
            overall: [{ total: 5, converted: 2 }],
            byStatus: [{ _id: "New", count: 3 }, { _id: "Converted", count: 2 }],
            bySource: [{ _id: "Meta Ads", count: 5 }],
          },
        ];
      },
    };

    const FollowupModel = {
      aggregate: async () => [
        {
          todayPending: [{ count: 2 }],
          overdue: [{ count: 1 }],
          completedInPeriod: [{ count: 6 }],
          dueFollowups: [],
          recentActivities: [],
          byAuthorCompleted: [{ _id: "Rep One", count: 6 }],
        },
      ],
    };

    const AnalyticsModel = {
      find: () => ({
        lean: async () => [
          { salespersonId: repId, salesperson: "Rep One", totalCalls: 12, connected: 8, missed: 2, talkTime: 500 },
        ],
      }),
    };

    const UserModel = {
      find: () => ({
        select: () => ({
          lean: async () => [{ _id: repId, name: "Rep One", email: "rep1@test.com", phone: "9999999999" }],
        }),
      }),
    };

    const req = {
      user: { _id: new mongoose.Types.ObjectId(), role: "sales manager", name: "Manager" },
      query: { clientDate: "2026-12-05", range: "30d" },
      tenantModels: { Lead: LeadModel, Followup: FollowupModel, User: UserModel, TelecallerAnalytics: AnalyticsModel },
    };
    const res = createMockRes();

    await getDashboardSummary(req, res);

    assert.equal(res.statusCode, 200);
    const data = res.body.data;
    assert.equal(data.range, "30d");
    assert.equal(data.periodLabel, "Last 30 Days");
    assert.equal(data.periodTotalLeads, 5);
    assert.equal(data.periodConvertedCount, 2);
    assert.equal(data.periodConversionRate, 40);
    assert.equal(data.periodNewInquiriesCount, 3);
    assert.deepEqual(data.statusBreakdown, [
      { name: "New", value: 3 },
      { name: "Converted", value: 2 },
    ]);
    assert.equal(data.unassignedCount, 2);
    assert.equal(data.unassignedLeadsList.length, 1);
    assert.equal(data.performersList.length, 1);
    assert.equal(data.performersList[0].assigned, 8);
    assert.equal(data.performersList[0].won, 3);
    assert.equal(data.performersList[0].callsMadePeriod, 12);
    assert.equal(data.performersList[0].completedFollowups, 6);
  });
});
