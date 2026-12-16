import WAAccount from "../models/WhatsAppAccount.js";
import { getMasterModels } from "./tenantManager.js";
import { isAddonActive, isOrganizationSubscriptionActive } from "./addonEntitlementService.js";
import { findActiveWhatsAppAccount } from "../utils/whatsappAccountLookup.js";

const findConnectedInstagram = async (Model, organizationId) => {
  if (!Model || typeof Model.findOne !== "function") return null;
  const query = Model.findOne({ organizationId, status: "connected" });
  if (query && typeof query.lean === "function") {
    return query.lean();
  }
  return query;
};

/**
 * Inspects whether an organization currently has WhatsApp or Instagram connected
 * across tenant and master databases.
 */
export const getOrganizationChannelConnectionStatus = async (
  org,
  tenantModels = null,
  deps = {}
) => {
  if (!org?._id) {
    return {
      whatsappConnected: false,
      instagramConnected: false,
      activeChannel: null,
    };
  }

  const masterModels =
    typeof deps.getMasterModels === "function"
      ? deps.getMasterModels()
      : getMasterModels();

  const findWa = deps.findActiveWhatsAppAccount || findActiveWhatsAppAccount;
  const waAccount = await findWa(
    [
      tenantModels?.WAAccount,
      masterModels?.WAAccount,
      deps.defaultWAAccount || WAAccount,
    ],
    org._id
  );

  const hasCloudConfig = Boolean(
    org?.whatsappCloudSettings?.isConfigured &&
      org?.whatsappCloudSettings?.phoneNumberId
  );
  const whatsappConnected = Boolean(waAccount || hasCloudConfig);

  let igAccount = await findConnectedInstagram(
    tenantModels?.InstagramAccount,
    org._id
  );
  if (!igAccount) {
    igAccount = await findConnectedInstagram(
      masterModels?.InstagramAccount,
      org._id
    );
  }
  const instagramConnected = Boolean(igAccount);

  return {
    whatsappConnected,
    instagramConnected,
    activeChannel: whatsappConnected
      ? "whatsapp"
      : instagramConnected
        ? "instagram"
        : null,
  };
};

// Preserve the saved connection and its history while controlling which channel
// can operate in the current billing period.
export const getScheduledChannel = (org, now = new Date()) => {
  const schedule = org?.channelAccessSchedule;
  if (!schedule?.effectiveAt) return null;
  return new Date(schedule.effectiveAt) <= now ? schedule.allowedChannel || null : schedule.previousChannel || null;
};

export const getChannelAccessPolicy = async (org, tenantModels, deps = {}) => {
  const connections = await getOrganizationChannelConnectionStatus(org, tenantModels, deps);
  const checkAddon = deps.isAddonActive || isAddonActive;
  const extra = Boolean(checkAddon(org, "extraAppConnections"));
  const scheduled = getScheduledChannel(org);
  const scheduledConnected = scheduled === "whatsapp" ? connections.whatsappConnected :
    scheduled === "instagram" ? connections.instagramConnected : false;
  const allowedChannel = extra ? null : scheduledConnected ? scheduled :
    connections.whatsappConnected && connections.instagramConnected ? "whatsapp" : null;
  return { ...connections, hasExtraAppConnections: extra, allowedChannel };
};

export const canUseChannel = async (org, tenantModels, channel) => {
  if (!org) return false;
  if (isAddonActive(org, "extraAppConnections")) return true;
  const scheduledChannel = getScheduledChannel(org);
  if (scheduledChannel === channel) return true;
  const policy = await getChannelAccessPolicy(org, tenantModels);
  return !policy.allowedChannel || policy.allowedChannel === channel;
};

export const requireChannelAccess = (channel) => async (req, res, next) => {
  try {
    if (await canUseChannel(req.organization, req.tenantModels, channel)) return next();
    return res.status(403).json({ success: false, code: "CHANNEL_PAUSED", message: "This channel is paused. Purchase Extra App Connections to restore access." });
  } catch (error) { return next(error); }
};

export const getRenewalChannels = async (req, res, next) => {
  try {
    if (!req.organization) return res.status(404).json({ message: "Organization not found." });
    res.set("Cache-Control", "no-store");
    return res.json(await getChannelAccessPolicy(req.organization, req.tenantModels));
  } catch (error) { return next(error); }
};

/**
 * Enforces the 1-app-connection-per-subscription rule (either WhatsApp or Instagram)
 * for both active paid plans and active free trials.
 */
export const assertCanConnectChannel = async (
  org,
  tenantModels,
  targetChannel,
  deps = {}
) => {
  if (!org) {
    return {
      allowed: false,
      status: 404,
      code: "ORG_NOT_FOUND",
      message: "Organization not found.",
    };
  }

  const checkSub =
    deps.isOrganizationSubscriptionActive || isOrganizationSubscriptionActive;
  if (!checkSub(org)) {
    return {
      allowed: false,
      status: 403,
      code: "SUBSCRIPTION_REQUIRED",
      message:
        "An active CRM subscription or trial is required to connect WhatsApp or Instagram.",
    };
  }

  const status = await getOrganizationChannelConnectionStatus(
    org,
    tenantModels,
    deps
  );

  const checkAddon = deps.isAddonActive || isAddonActive;
  const hasExtraAppConnections = Boolean(checkAddon(org, "extraAppConnections"));
  if (hasExtraAppConnections) {
    return {
      allowed: true,
      hasExtraAppConnections: true,
      ...status,
    };
  }

  if (targetChannel === "whatsapp" && status.instagramConnected) {
    return {
      allowed: false,
      status: 409,
      code: "CHANNEL_LIMIT_REACHED",
      activeChannel: "instagram",
      message:
        "Your plan includes 1 app connection. Instagram is currently connected — disconnect Instagram first or purchase the Extra App Connections add-on.",
    };
  }

  if (targetChannel === "instagram" && status.whatsappConnected) {
    return {
      allowed: false,
      status: 409,
      code: "CHANNEL_LIMIT_REACHED",
      activeChannel: "whatsapp",
      message:
        "Your plan includes 1 app connection. WhatsApp is currently connected — disconnect WhatsApp first or purchase the Extra App Connections add-on.",
    };
  }

  return {
    allowed: true,
    hasExtraAppConnections: false,
    ...status,
  };
};
