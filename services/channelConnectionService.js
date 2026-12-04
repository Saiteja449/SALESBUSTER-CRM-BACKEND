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
