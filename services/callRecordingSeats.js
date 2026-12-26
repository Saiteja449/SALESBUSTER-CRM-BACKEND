import mongoose from "mongoose";
import { getMasterModels } from "./tenantManager.js";
import { isSeatAccessPaused } from "./addonEntitlementService.js";

export const CALL_RECORDING_ADDON = "call_recording_analysis";
export async function recordingRoster(req) {
  const users = await req.tenantModels.User.find({
    organizationId: req.organization._id,
    role: "sales person",
    status: { $ne: "inactive" },
  }).select("_id name email role").sort({ name: 1, _id: 1 }).lean();
  return users.filter((user) => !isSeatAccessPaused(req.organization, user));
}

export function recordingSeats(org, roster, now = new Date()) {
  const activeGrants = (org?.addonEntitlements || []).filter((grant) =>
    grant.addonId === CALL_RECORDING_ADDON && new Date(grant.startsAt) <= now && new Date(grant.expiresAt) > now
  );
  const capacity = activeGrants.reduce((sum, grant) => sum + (grant.quantity || 0), 0);
  const eligible = new Set(roster.map((user) => String(user._id)));
  const preferences = [
    ...(new Date(org?.callRecordingAssignmentExpiresAt) > now ? org.callRecordingUserIds || [] : []).map(String),
    ...activeGrants.flatMap((grant) => (grant.userIds || []).map(String)),
  ];
  const assignedUserIds = [...new Set(preferences)].filter((id) => eligible.has(id)).slice(0, capacity);
  const assignmentExpiresAt = activeGrants.reduce(
    (latest, grant) => Math.max(latest, new Date(grant.expiresAt).getTime()),
    0
  );
  return { capacity, assignedUserIds, assignmentExpiresAt };
}

export async function canRecordCalls(req) {
  if (!req.organization || !req.tenantModels?.User || req.user?.role !== "sales person" ||
      req.user.status === "inactive") return false;
  const { assignedUserIds } = recordingSeats(req.organization, await recordingRoster(req));
  return assignedUserIds.includes(String(req.user._id || req.user.id));
}

export async function getRecordingAccess(req, res, next) {
  try {
    res.set("Cache-Control", "no-store");
    res.json({ enabled: await canRecordCalls(req) });
  } catch (error) { next(error); }
}

export function previousRecordingInfo(org, roster, now = new Date()) {
  const grants = (org?.addonEntitlements || []).filter(
    (grant) => grant.addonId === CALL_RECORDING_ADDON && (!grant.startsAt || new Date(grant.startsAt) <= now)
  );
  const eligible = new Set(roster.map((user) => String(user._id)));
  const seen = [
    ...(org?.callRecordingUserIds || []).map(String),
    ...grants.flatMap((grant) => (grant.userIds || []).map(String)),
  ];
  const previousUserIds = [...new Set(seen)].filter((id) => eligible.has(id));
  const lastExpiresAt = Math.max(
    org?.callRecordingAssignmentExpiresAt ? new Date(org.callRecordingAssignmentExpiresAt).getTime() : 0,
    ...grants.map((grant) => (grant.expiresAt ? new Date(grant.expiresAt).getTime() : 0)),
    0
  );
  return { previousUserIds, lastExpiresAt };
}

export async function getRecordingSeats(req, res, next) {
  try {
    if (!req.organization || !req.tenantModels?.User) {
      return res.status(403).json({ message: "An organization account is required to manage recording seats." });
    }
    const users = await recordingRoster(req);
    res.set("Cache-Control", "no-store");
    res.json({
      users,
      ...recordingSeats(req.organization, users),
      ...previousRecordingInfo(req.organization, users),
    });
  } catch (error) { next(error); }
}

export async function setRecordingSeats(req, res, next) {
  try {
    if (!req.organization || !req.tenantModels?.User) {
      return res.status(403).json({ message: "An organization account is required to manage recording seats." });
    }
    const users = await recordingRoster(req);
    const { capacity, assignmentExpiresAt, assignedUserIds } = recordingSeats(req.organization, users);
    const eligible = new Set(users.map((user) => String(user._id)));
    let { userIds } = req.body || {};
    if (req.params.id) {
      const id = String(req.params.id);
      if (typeof req.body?.enabled !== "boolean" || !eligible.has(id)) {
        return res.status(400).json({ message: "Select an active salesperson and a valid recording setting." });
      }
      userIds = req.body.enabled
        ? [...new Set([...assignedUserIds, id])]
        : assignedUserIds.filter((userId) => userId !== id);
    }
    if (!Array.isArray(userIds) || userIds.length > capacity ||
        new Set(userIds).size !== userIds.length || userIds.some((id) => !eligible.has(id))) {
      return res.status(400).json({ message: "No recording seat is available or the selection is invalid. Check your paid seat limit." });
    }
    const { Organization } = getMasterModels();
    const org = await Organization.findOneAndUpdate(
      { _id: req.organization._id, updatedAt: req.organization.updatedAt },
      { $set: {
        callRecordingUserIds: userIds,
        callRecordingAssignmentExpiresAt: assignmentExpiresAt ? new Date(assignmentExpiresAt) : null,
        "addonEntitlements.$[grant].userIds": [],
      } },
      { arrayFilters: [{ "grant.addonId": CALL_RECORDING_ADDON, "grant.startsAt": { $lte: new Date() } }], returnDocument: "after" }
    );
    if (!org) return res.status(409).json({ message: "Seat access changed. Reload the roster and try again." });
    return res.json({ users, ...recordingSeats(org, users) });
  } catch (error) { next(error); }
}

export async function validateRecordingPurchase(req, userIds, { allowAssigned = false } = {}) {
  if (!req.organization || !req.tenantModels?.User ||
      !(req.user?.isOrgOwner || req.user?.role === "sales manager")) {
    throw new Error("Only the organization manager or owner can buy call recording seats.");
  }
  const users = await recordingRoster(req);
  const eligible = new Set(users.map((user) => String(user._id)));
  const { assignedUserIds } = recordingSeats(req.organization, users);
  if (!userIds?.length || new Set(userIds).size !== userIds.length ||
      userIds.some((id) => !mongoose.isValidObjectId(id) || !eligible.has(id) || (!allowAssigned && assignedUserIds.includes(id)))) {
    throw new Error(
      allowAssigned
        ? "Select distinct active salespeople for call recording seats."
        : "Select distinct active salespeople who do not already have a recording seat."
    );
  }
  return userIds;
}
