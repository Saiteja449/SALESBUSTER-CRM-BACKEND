import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveAnalyticsDateRange as range, resolveChatRange } from "../ai/assistant/analytics/dateRangeResolver.js";
import { searchCallRecords, getMissedCallAnalytics } from "../ai/assistant/analytics/callAnalyticsService.js";
import { getRecordingAnalytics } from "../ai/assistant/analytics/recordingAnalyticsService.js";
import { getFollowupAnalytics } from "../ai/assistant/analytics/followupAnalyticsService.js";
import { getConversionAnalytics } from "../ai/assistant/analytics/conversionAnalyticsService.js";
import { createAdvancedLeadSearchTool } from "../ai/assistant/tools/leadSearchTool.js";
import { formatPaginatedResponse } from "../ai/assistant/analytics/analyticsQueryValidator.js";
import { executeToolCall } from "../ai/assistant/toolRunner.js";
import { truncatePayload } from "../ai/assistant/securityUtils.js";

test("organization calendar supports years, rolling periods, and validated dashboard ranges", () => {
  const today = range({}).startStr;
  assert.equal(range({ period: "this year" }).startStr, today.slice(0, 4) + "-01-01");
  assert.equal(range({ period: "last_90_days" }).startStr, new Date(Date.parse(today) - 89 * 86400000).toISOString().slice(0, 10));
  assert.equal(resolveChatRange({ id: "7d" }).startStr, range({ period: "last_7_days" }).startStr);
  assert.equal(resolveChatRange({ id: "month" }).startStr, today.slice(0, 7) + "-01");
  const custom = resolveChatRange({ id: "custom", startDate: "2026-03-08" }, "America/New_York");
  assert.equal(+custom.end - custom.start + 1, 23 * 3600000);
  assert.throws(() => range({ period: "unknown" }), RangeError);
  assert.throws(() => range({ startDate: "2026-02-30" }), RangeError);
  assert.throws(() => resolveChatRange({ id: "custom", startDate: "2026-01-03", endDate: "2026-01-01" }), RangeError);
});

function model(rows) {
  return { find() {
    return {
      select() { return this; }, sort() { return this; },
      limit(n) { this.cap = n; return this; },
      lean() {
        const result = rows.slice(0, this.cap);
        result.cursor = async function* () { yield* result; };
        return result;
      },
    };
  }};
}

test("embedded call matching after 500 older leads works in both call tools", async () => {
  const leads = Array.from({ length: 501 }, (_, i) => ({
    _id: String(i), name: "Customer " + i, callHistory: [{
      status: "missed", callType: "missed", calledAt: i === 500 ? new Date() : new Date(0),
    }],
  }));
  for (const search of [searchCallRecords, getMissedCallAnalytics]) {
    const result = await search({ tenantModels: { Lead: model(leads) }, filters: { period: "today" } });
    assert.equal(result.totalCount, 1);
    assert.equal(result.coverage, "complete");
  }
});

test("call totals and last page cover more than 1000 events", async () => {
  const calls = Array.from({ length: 1003 }, (_, i) => ({
    _id: String(i), calledAt: new Date(), callType: "missed", callStatus: "missed",
  }));
  for (const search of [searchCallRecords, getMissedCallAnalytics]) {
    const result = await search({ tenantModels: { CallRecord: model(calls) }, pagination: { page: 101, limit: 10 } });
    assert.equal(result.totalCount, 1003);
    assert.equal(result.records.length, 3);
  }
});

test("shortened pages resume at the next undelivered record, including on later pages", () => {
  const rows = Array.from({ length: 70 }, (_, id) => ({ id, text: "a".repeat(600) }));
  let page = 1, limit = 25;
  const seen = [];
  for (let i = 0; i < 70; i++) {
    const records = rows.slice((page - 1) * limit, page * limit);
    const data = formatPaginatedResponse({ records, page, limit, totalCount: rows.length });
    const payload = truncatePayload(data, i === 0 ? 12000 : 8000);
    assert.ok(payload.length <= 12000);
    const result = JSON.parse(payload);
    if (result.isTruncated) assert.equal(result.leads, undefined);
    seen.push(...result.records.map(r => r.id));
    if (!result.hasMore) break;
    page = result.page + 1;
    limit = result.limit;
  }
  assert.deepEqual(seen, rows.map(r => r.id));
});

test("last activity reaches the database without introducing a creation filter", async () => {
  let query;
  const Lead = { ...model([]), countDocuments(match) { query = match; return 0; } };
  const tool = createAdvancedLeadSearchTool({ tenantModels: { Lead } });
  const result = JSON.parse(await tool.invoke({ lastActivityPeriod: "today" }));
  assert.equal(result.success, true);
  assert.ok(query.lastActivity.$gte instanceof Date);
  assert.equal(query.createdAt, undefined);
});

test("unavailable models and error envelopes are not successful lookups", async () => {
  for (const search of [getRecordingAnalytics, getFollowupAnalytics]) {
    assert.equal((await search({ tenantModels: {} })).coverage, "unavailable");
  }
  for (const data of [{ success: false }, { error: "Query failed" }, { coverage: "unavailable" }]) {
    const run = await executeToolCall({ toolCall: { name: "lookup" }, toolsByName: { lookup: () => data } });
    assert.equal(run.ok, false);
    assert.equal(JSON.parse(run.output).ok, false);
  }
});

test("missing recordings exclude available lead audio and include results beyond 100", async () => {
  const Lead = model([{ recordings: [{ recordingUrl: "audio" }] }]);
  const CallRecord = model(Array.from({ length: 103 }, () => ({ calledAt: new Date(), duration: 60 })));
  const result = await getRecordingAnalytics({ tenantModels: { Lead, CallRecord }, filters: { missingRecordingsOnly: true } });
  assert.equal(result.totalCount, 103);
  assert.ok(result.records.every(row => row.analysisStatus === "unrecorded"));
});

test("cohort rates use all created leads and rep revenue uses converted revenue", async () => {
  const Lead = { aggregate: async () => [{
    totals: [{ totalLeads: 4, convertedLeads: 1, convertedRevenue: 500, totalDealValue: 800 }],
    bySalesperson: [{ _id: "Salesperson", totalLeads: 4, convertedLeads: 1, convertedRevenue: 500 }],
  }] };
  const result = await getConversionAnalytics({ tenantModels: { Lead }, filters: { period: "this_month" } });
  assert.equal(result.summary.conversionRatePercent, "25.0%");
  assert.equal(result.records[0].revenueINR, "₹500");
});
