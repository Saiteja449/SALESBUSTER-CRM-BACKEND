import test from "node:test";
import assert from "node:assert/strict";
import { computeSalesInsights } from "../../services/orgCustomization/orgCustomizationService.js";

test("computeSalesInsights calculates conversion rate, FRT, follow-up discipline, and stage counts", () => {
  const insights = computeSalesInsights({
    todayStr: "2026-12-30",
    leads: [
      {
        status: "Converted",
        stageKey: "won",
        createdAt: "2026-12-29T10:00:00Z",
        callHistory: [{ calledAt: "2026-12-29T10:10:00Z" }], // 10 min FRT
      },
      {
        status: "Follow Up",
        stageKey: "proposal",
        createdAt: "2026-12-29T10:00:00Z",
        callHistory: [{ calledAt: "2026-12-29T10:30:00Z" }], // 30 min FRT
      },
    ],
    followups: [
      { done: true, date: "2026-12-29" },
      { done: false, date: "2026-12-28" }, // overdue
      { done: false, date: "2026-12-31" }, // upcoming
    ],
  });

  assert.equal(insights.totalLeads, 2);
  assert.equal(insights.convertedLeads, 1);
  assert.equal(insights.conversionRate, 50);
  assert.equal(insights.avgFirstResponseMinutes, 20);
  assert.equal(insights.followups.total, 3);
  assert.equal(insights.followups.completed, 1);
  assert.equal(insights.followups.overdue, 1);
  assert.equal(insights.followups.completionRate, 33);
  assert.equal(insights.stageCounts.won, 1);
  assert.equal(insights.stageCounts.proposal, 1);
});
