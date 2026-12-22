import test from "node:test";
import assert from "node:assert/strict";
import { isAddonActive } from "../services/addonEntitlementService.js";
import { requireAddon } from "../middleware/addonMiddleware.js";
import {
  DEFAULT_SALES_PLAYBOOK,
  calculateWeightedScore,
  scoreToRatingLabel,
} from "../services/coaching/defaultPlaybook.js";
import {
  buildCallTranscript,
  buildWhatsAppTranscript,
  buildInstagramTranscript,
} from "../services/coaching/coachingAnalysisService.js";
import { computeTeamCoachingOverview } from "../services/coaching/coachingAnalyticsService.js";
import { getCoachingCapabilities } from "../services/coaching/coachingCapabilitiesService.js";

test("salesCoach add-on entitlement works for legacy flag and dated grants", () => {
  assert.equal(isAddonActive({ addons: { salesCoach: false } }, "salesCoach"), false);
  assert.equal(isAddonActive({ addons: { salesCoach: true } }, "salesCoach"), true);

  const now = new Date("2026-12-22T10:00:00Z");
  const activeDated = {
    addons: { salesCoach: false },
    addonEntitlements: [
      {
        addonId: "sales_coach",
        startsAt: "2026-12-01T00:00:00Z",
        expiresAt: "2027-01-01T00:00:00Z",
      },
    ],
  };
  assert.equal(isAddonActive(activeDated, "salesCoach", now), true);

  const expiredDated = {
    addons: { salesCoach: true },
    addonEntitlements: [
      {
        addonId: "sales_coach",
        startsAt: "2026-10-01T00:00:00Z",
        expiresAt: "2026-11-01T00:00:00Z",
      },
    ],
  };
  assert.equal(isAddonActive(expiredDated, "salesCoach", now), false);
});

test("requireAddon('salesCoach') blocks orgs without add-on with 403", async () => {
  const middleware = requireAddon("salesCoach");
  let statusCode = 200;
  let body = null;
  let nextCalled = false;

  await middleware(
    { user: { role: "sales manager" }, organization: { addons: { salesCoach: false } } },
    {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
    },
    () => {
      nextCalled = true;
    }
  );

  assert.equal(nextCalled, false);
  assert.equal(statusCode, 403);
  assert.equal(body.addonRequired, "salesCoach");
});

test("calculateWeightedScore normalizes weights excluding not_applicable criteria", () => {
  const results = [
    { key: "opening", status: "hit", score: 100 },
    { key: "budget", status: "missed", score: 0 },
    { key: "objection_handling", status: "not_applicable", score: 0 },
  ];
  // opening weight 10, budget weight 15 => total weight 25 => (100*10 + 0*15)/25 = 40
  const score = calculateWeightedScore(results, DEFAULT_SALES_PLAYBOOK.criteria);
  assert.equal(score, 40);
  assert.equal(scoreToRatingLabel(score), "needs_coaching");
  assert.equal(scoreToRatingLabel(88), "excellent");
  assert.equal(scoreToRatingLabel(72), "strong");
  assert.equal(scoreToRatingLabel(55), "developing");
});

test("buildCallTranscript handles valid and missing transcriptions", () => {
  const lead = {
    _id: "lead1",
    name: "Rajesh",
    recordings: [
      { _id: "rec1", transcription: "Sales Rep: Hi Rajesh\nCustomer: Need info", salespersonName: "Ravi" },
      { _id: "rec2", transcription: "Audio could not be transcribed or is silent." },
    ],
  };

  const valid = buildCallTranscript(lead, "rec1");
  assert.equal(valid.ok, true);
  assert.equal(valid.salespersonName, "Ravi");

  const invalid = buildCallTranscript(lead, "rec2");
  assert.equal(invalid.ok, false);
});

test("buildWhatsAppTranscript requires at least one human rep reply", () => {
  const botOnly = buildWhatsAppTranscript({
    lead: { _id: "l1", name: "Anita" },
    messages: [
      { direction: "incoming", text: "Price please?", timestamp: "2026-12-20T10:00:00Z" },
      { direction: "outgoing", text: "Auto reply", aiGenerated: true, source: "ai_agent", timestamp: "2026-12-20T10:01:00Z" },
    ],
  });
  assert.equal(botOnly.ok, false);

  const withHuman = buildWhatsAppTranscript({
    lead: { _id: "l1", name: "Anita" },
    messages: [
      { direction: "incoming", text: "Price please?", timestamp: "2026-12-20T10:00:00Z" },
      { direction: "outgoing", text: "Sure, what is your budget?", senderName: "Priya", timestamp: "2026-12-20T10:05:00Z" },
    ],
  });
  assert.equal(withHuman.ok, true);
  assert.match(withHuman.transcript, /Sales Rep.*Sure, what is your budget\?/);
});

test("buildInstagramTranscript excludes bot/auto_dm turns from human count", () => {
  const autoOnly = buildInstagramTranscript({
    contact: { _id: "ig1", username: "buyer_ig" },
    messages: [
      { direction: "incoming", text: "DM details", timestamp: "2026-12-20T10:00:00Z" },
      { direction: "outgoing", senderType: "auto_dm", text: "Here is our link!", timestamp: "2026-12-20T10:00:05Z" },
    ],
  });
  assert.equal(autoOnly.ok, false);

  const withAgent = buildInstagramTranscript({
    contact: { _id: "ig1", username: "buyer_ig" },
    messages: [
      { direction: "incoming", text: "DM details", timestamp: "2026-12-20T10:00:00Z" },
      { direction: "outgoing", senderType: "auto_dm", text: "Here is our link!", timestamp: "2026-12-20T10:00:05Z" },
      { direction: "outgoing", senderType: "agent", text: "Hi! When are you looking to start?", timestamp: "2026-12-20T10:10:00Z" },
    ],
  });
  assert.equal(withAgent.ok, true);
  assert.match(withAgent.transcript, /Auto DM.*:/);
  assert.match(withAgent.transcript, /Sales Rep.*:/);
});

test("getCoachingCapabilities keeps WhatsApp active without call recording seats", async () => {
  const org = {
    _id: "org1",
    addons: { salesCoach: true, instagramAutomation: false },
    addonEntitlements: [],
  };
  const req = {
    organization: org,
    tenantModels: {
      User: { find: () => ({ select: () => ({ sort: () => ({ lean: async () => [] }) }) }) },
      Lead: { countDocuments: async () => 0 },
    },
  };

  const caps = await getCoachingCapabilities({ org, req });
  assert.equal(caps.salesCoachEnabled, true);
  assert.equal(caps.whatsapp.enabled, true);
  assert.equal(caps.instagram.enabled, false);
  assert.equal(caps.calls.liveRecordingAddonActive, false);
  assert.equal(caps.calls.enabled, false);
});

test("computeTeamCoachingOverview aggregates missed criteria, channels, and seat badges", () => {
  const overview = computeTeamCoachingOverview(
    [
      {
        salespersonId: "rep1",
        salespersonName: "Ravi",
        sourceType: "whatsapp_thread",
        overallScore: 50,
        ratingLabel: "needs_coaching",
        managerFeedback: { status: "unreviewed" },
        analyzedAt: "2026-12-20T12:00:00Z",
        criteriaResults: [
          { key: "budget", label: "Budget Qualification", status: "missed", score: 0 },
          { key: "opening", label: "Opening & Rapport", status: "hit", score: 90 },
        ],
      },
      {
        salespersonId: "rep2",
        salespersonName: "Priya",
        sourceType: "call_recording",
        overallScore: 80,
        ratingLabel: "strong",
        managerFeedback: { status: "good_example" },
        analyzedAt: "2026-12-21T12:00:00Z",
        criteriaResults: [
          { key: "budget", label: "Budget Qualification", status: "missed", score: 20 },
          { key: "opening", label: "Opening & Rapport", status: "hit", score: 95 },
        ],
      },
    ],
    ["rep2"]
  );

  assert.equal(overview.totalReviews, 2);
  assert.equal(overview.averageScore, 65);
  assert.equal(overview.channelBreakdown.whatsapp_thread, 1);
  assert.equal(overview.channelBreakdown.call_recording, 1);
  assert.equal(overview.topMissedSkill.key, "budget");
  assert.equal(overview.topMissedSkill.missedRate, 100);
  const ravi = overview.repMatrix.find((r) => r.salespersonId === "rep1");
  const priya = overview.repMatrix.find((r) => r.salespersonId === "rep2");
  assert.equal(ravi.hasRecordingSeat, false);
  assert.equal(priya.hasRecordingSeat, true);
});
