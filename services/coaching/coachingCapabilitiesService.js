import { isAddonActive } from "../addonEntitlementService.js";
import { recordingRoster, recordingSeats } from "../callRecordingSeats.js";

/**
 * Computes which coaching channels are active for an organization.
 * AI Sales Coach does NOT require call_recording_analysis or instagramAutomation;
 * it gracefully adapts to whichever channels the org has active.
 */
export async function getCoachingCapabilities({ org, req }) {
  const salesCoachEnabled = isAddonActive(org, "salesCoach");
  const instagramEnabled = isAddonActive(org, "instagramAutomation");

  let seatInfo = {
    capacity: 0,
    assignedUserIds: [],
    assignmentExpiresAt: 0,
  };

  if (org && req?.tenantModels?.User) {
    try {
      const roster = await recordingRoster(req);
      seatInfo = recordingSeats(org, roster);
    } catch {
      seatInfo = { capacity: 0, assignedUserIds: [], assignmentExpiresAt: 0 };
    }
  }

  let hasHistoricalTranscripts = false;
  if (req?.tenantModels?.Lead) {
    try {
      const count = await req.tenantModels.Lead.countDocuments({
        "recordings.transcription": { $type: "string", $ne: "" },
      });
      hasHistoricalTranscripts = count > 0;
    } catch {
      hasHistoricalTranscripts = false;
    }
  }

  return {
    salesCoachEnabled,
    calls: {
      enabled: seatInfo.capacity > 0 || hasHistoricalTranscripts,
      liveRecordingAddonActive: seatInfo.capacity > 0,
      seatCapacity: seatInfo.capacity,
      assignedUserIds: seatInfo.assignedUserIds.map(String),
      hasHistoricalTranscripts,
    },
    whatsapp: {
      enabled: true,
    },
    instagram: {
      enabled: instagramEnabled,
    },
  };
}
