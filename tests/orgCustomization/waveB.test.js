import test from "node:test";
import assert from "node:assert/strict";
import { mergeLeadTimelineEvents } from "../../services/orgCustomization/orgCustomizationService.js";

test("mergeLeadTimelineEvents merges lead, calls, followups, activities, and field history newest-first", () => {
  const timeline = mergeLeadTimelineEvents({
    lead: {
      _id: "lead1",
      source: "Meta Ads",
      service: "Residential",
      createdAt: "2026-12-01T10:00:00Z",
      callHistory: [
        { callEventId: "c1", callType: "outgoing", status: "connected", duration: 125, salespersonName: "Ravi", calledAt: "2026-12-02T12:00:00Z" },
      ],
    },
    activities: [
      { _id: "a1", eventType: "note_added", title: "Customer asked for brochure", occurredAt: "2026-12-04T09:00:00Z" },
    ],
    followups: [
      { _id: "f1", type: "Demo", date: "2026-12-05", time: "11:00", done: false, createdAt: "2026-12-03T11:00:00Z" },
    ],
    fieldHistory: [
      { _id: "h1", internalName: "budget", previousValue: 5000000, newValue: 8000000, createdAt: "2026-12-03T15:00:00Z" },
    ],
  });

  assert.equal(timeline.length, 5);
  assert.equal(timeline[0].eventType, "note_added");
  assert.equal(timeline[1].eventType, "field_updated");
  assert.equal(timeline[4].eventType, "lead_created");

  const callsOnly = mergeLeadTimelineEvents({
    lead: {
      _id: "lead1",
      createdAt: "2026-12-01T10:00:00Z",
      callHistory: [{ callEventId: "c1", calledAt: "2026-12-02T12:00:00Z" }],
    },
    types: ["call_logged"],
  });
  assert.equal(callsOnly.length, 1);
  assert.equal(callsOnly[0].eventType, "call_logged");
});
