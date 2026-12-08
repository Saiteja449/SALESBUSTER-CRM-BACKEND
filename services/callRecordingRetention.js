import fs from "node:fs/promises";
import path from "node:path";
import { getMasterModels, getTenantModels } from "./tenantManager.js";

export const CALL_AUDIO_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const CALL_AUDIO_UPLOAD_URL = "/uploads/call-recordings/";
const UPLOAD_ROOT = path.resolve("uploads");
export const CALL_AUDIO_DIRECTORY = path.join(UPLOAD_ROOT, "call-recordings");
const SWEEP_INTERVAL_MS = 15 * 60 * 1000;

// Accept the dedicated folder and existing, flat call audio URLs only.
export function resolveCallAudioPath(url) {
  if (!url) return null;
  const match = /^(?:https?:\/\/[^/?#]+)?\/uploads\/(call-recordings\/)?([^/?#]+)(?:[?#].*)?$/i.exec(url);
  if (!match) return null;
  let filename;
  try { filename = decodeURIComponent(match[2]); } catch { return null; }
  if (!/^[a-z0-9_.-]+\.(mp3|wav|m4a|ogg|webm|aac|flac|mp4|opus|amr|awb)$/i.test(filename)) return null;
  return path.join(match[1] ? CALL_AUDIO_DIRECTORY : UPLOAD_ROOT, filename);
}

async function removeAudio(filePath) {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export async function purgeExpiredLeadAudio({ Lead, CallRecord }, now = new Date()) {
  const cutoff = new Date(now.getTime() - CALL_AUDIO_RETENTION_MS);
  const cursor = Lead.find({
    recordings: { $elemMatch: { uploadedAt: { $lte: cutoff }, url: { $type: "string", $ne: "" } } },
  }).select("_id recordings._id recordings.url recordings.uploadedAt").lean().cursor();
  for await (const lead of cursor) {
    for (const recording of lead.recordings || []) {
      if (!recording.uploadedAt || new Date(recording.uploadedAt) > cutoff) continue;
      const filePath = resolveCallAudioPath(recording.url);
      if (!filePath) continue;

      try {
        await removeAudio(filePath);
        // Keep recording IDs and text fields so old call history still opens its transcript.
        const reference = { recordingUrl: recording.url };
        await CallRecord.updateMany(reference, { $set: { recordingUrl: null } }, { timestamps: false });
        await Lead.updateMany({ "callHistory.recordingUrl": recording.url }, {
          $set: { "callHistory.$[call].recordingUrl": null },
        }, { arrayFilters: [{ "call.recordingUrl": recording.url }], timestamps: false });
        await Lead.updateOne({ _id: lead._id }, {
          $set: {
            "recordings.$[rec].url": null,
            "recordings.$[rec].audioDeletedAt": now,
          },
        }, {
          arrayFilters: [{ "rec._id": recording._id, "rec.url": recording.url }],
          timestamps: false,
        });
      } catch (error) {
        console.error("[CallRecordingRetention] Recording cleanup will retry:", error.code || error.name);
      }
    }
  }
}

async function purgeOrphanedUploads(now) {
  let directory;
  try {
    directory = await fs.opendir(CALL_AUDIO_DIRECTORY);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for await (const entry of directory) {
    if (!entry.isFile()) continue;
    try {
      const filePath = path.join(CALL_AUDIO_DIRECTORY, entry.name);
      const info = await fs.stat(filePath);
      if (info.mtimeMs <= now.getTime() - CALL_AUDIO_RETENTION_MS) await removeAudio(filePath);
    } catch (error) {
      if (error.code !== "ENOENT") console.error("[CallRecordingRetention] Upload cleanup will retry:", error.code || error.name);
    }
  }
}

let interval;
let sweepInProgress = false;

async function sweep() {
  if (sweepInProgress) return;
  sweepInProgress = true;
  try {
    const now = new Date();
    const { Organization } = getMasterModels();
    const tenantNames = await Organization.distinct("tenantDbName", { tenantDbName: { $type: "string", $ne: "" } });
    const names = new Set([undefined, ...tenantNames]);
    for (const tenantName of names) {
      try {
        await purgeExpiredLeadAudio(getTenantModels(tenantName), now);
      } catch (error) {
        console.error("[CallRecordingRetention] Tenant sweep will retry:", error.code || error.name);
      }
    }
    await purgeOrphanedUploads(now);
  } catch (error) {
    console.error("[CallRecordingRetention] Sweep will retry:", error.code || error.name);
  } finally {
    sweepInProgress = false;
  }
}

export function startCallRecordingRetention() {
  if (interval) return;
  interval = setInterval(sweep, SWEEP_INTERVAL_MS);
  interval.unref();
  void sweep();
}

export function stopCallRecordingRetention() {
  clearInterval(interval);
  interval = undefined;
}
