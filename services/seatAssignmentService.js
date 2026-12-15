import { getMasterModels } from "./tenantManager.js";
import { isSeatAccessPaused } from "./addonEntitlementService.js";

export const getSeatOrganization = async (UserModel, organization = null, tenantDbName = null) => {
  if (organization) return organization;
  const dbName = tenantDbName || UserModel?.db?.name;
  if (!dbName) return null;
  const { Organization } = getMasterModels();
  return Organization.findOne({ tenantDbName: dbName })
    .select("seatAccessSchedule manualSeatPausedUserIds")
    .lean();
};

export const isAssignableSalesRep = (organization, user) =>
  Boolean(user && user.role === "sales person" && user.status !== "inactive" &&
    !isSeatAccessPaused(organization, user));

export const getAssignableSalesReps = async (UserModel, organization = null, tenantDbName = null) => {
  const org = await getSeatOrganization(UserModel, organization, tenantDbName);
  const reps = await UserModel.find({ role: "sales person", status: { $ne: "inactive" } }).sort({ _id: 1 });
  return reps.filter((rep) => isAssignableSalesRep(org, rep));
};

// Return an error for an unavailable or unknown assignee. Existing lead
// ownership is left intact until a manager explicitly changes it.
export const getLeadAssigneeError = async (UserModel, organization, assignedTo) => {
  if (!assignedTo || assignedTo === "Unassigned") return null;
  const value = String(assignedTo).trim();
  const org = await getSeatOrganization(UserModel, organization);
  const rep = await UserModel.findOne(
    /^[a-f\d]{24}$/i.test(value)
      ? { _id: value, role: "sales person" }
      : { name: value, role: "sales person" }
  ).select("_id role status");
  return isAssignableSalesRep(org, rep) ? null : "This sales representative is unavailable for lead assignment.";
};

export const getIntegrationAssignee = async (UserModel, organization, userId) => {
  if (!UserModel || !userId || !/^[a-f\d]{24}$/i.test(String(userId))) return "Unassigned";
  const user = await UserModel.findById(userId).select("_id role status");
  if (!user || user.status === "inactive" || isSeatAccessPaused(organization, user)) return "Unassigned";
  return String(user._id);
};
