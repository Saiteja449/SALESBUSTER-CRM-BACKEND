import {
  checkWabaPaymentStatus,
  META_BILLING_SETTINGS_URL,
  META_WABA_SETTINGS_URL,
} from "./whatsappCloudService.js";
import { decryptApiKey } from "../utils/encryption.js";
import { getMasterModels } from "./tenantManager.js";
import { getIO } from "../socket/socket.js";

const PAYMENT_STATUS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

const buildResponse = ({
  status = "unknown",
  errorCode = null,
  errorMessage = "",
  checkedAt = null,
} = {}) => ({
  paymentStatus: status,
  hasPaymentMethod: status === "active" ? true : status === "missing" ? false : null,
  paymentErrorCode: errorCode,
  paymentErrorMessage: errorMessage,
  paymentCheckedAt: checkedAt,
  metaBillingUrl: META_BILLING_SETTINGS_URL,
  metaWabaSettingsUrl: META_WABA_SETTINGS_URL,
});

/**
 * Returns the cached Meta WABA payment status for an organization, refreshing
 * via Graph API health_status when stale or when forceRefresh is true.
 * Fails open on transient Meta API errors so temporary outages do not block users.
 */
export const getMetaPaymentStatus = async (
  org,
  { forceRefresh = false, checkFn = checkWabaPaymentStatus, OrganizationModel = null } = {}
) => {
  const cloud = org?.whatsappCloudSettings;
  if (!cloud?.isConfigured || !cloud.phoneNumberId || !cloud.accessTokenEncrypted) {
    return buildResponse({ status: "unknown" });
  }

  const cachedStatus = cloud.paymentStatus || "unknown";
  const checkedAt = cloud.paymentCheckedAt ? new Date(cloud.paymentCheckedAt) : null;
  const isCacheFresh =
    checkedAt &&
    !Number.isNaN(checkedAt.getTime()) &&
    Date.now() - checkedAt.getTime() < PAYMENT_STATUS_CACHE_TTL_MS;

  if (!forceRefresh && isCacheFresh && cachedStatus !== "unknown") {
    return buildResponse({
      status: cachedStatus,
      errorCode: cloud.paymentErrorCode || null,
      errorMessage: cloud.paymentErrorMessage || "",
      checkedAt,
    });
  }

  let accessToken = "";
  try {
    accessToken = decryptApiKey(cloud.accessTokenEncrypted);
  } catch (err) {
    console.warn("[WhatsAppPaymentGuard] Could not decrypt access token:", err.message);
    return buildResponse({
      status: cachedStatus,
      errorCode: cloud.paymentErrorCode || null,
      errorMessage: cloud.paymentErrorMessage || "",
      checkedAt,
    });
  }

  try {
    const result = await checkFn({
      phoneNumberId: cloud.phoneNumberId,
      accessToken,
    });

    const orgId = org._id;
    const Org = OrganizationModel || getMasterModels()?.Organization;
    if (Org && orgId) {
      await Org.findByIdAndUpdate(orgId, {
        $set: {
          "whatsappCloudSettings.paymentStatus": result.status,
          "whatsappCloudSettings.paymentErrorCode": result.errorCode,
          "whatsappCloudSettings.paymentErrorMessage": result.errorMessage,
          "whatsappCloudSettings.paymentCheckedAt": result.checkedAt,
        },
      });
    }

    return buildResponse({
      status: result.status,
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
      checkedAt: result.checkedAt,
    });
  } catch (err) {
    console.warn(
      "[WhatsAppPaymentGuard] health_status check failed (failing open):",
      err.message
    );
    return buildResponse({
      status: cachedStatus,
      errorCode: cloud.paymentErrorCode || null,
      errorMessage: cloud.paymentErrorMessage || "",
      checkedAt,
    });
  }
};

/**
 * Immediately marks an organization's Meta WABA payment status as missing
 * (e.g., when Meta returns error 131042) and notifies connected admins.
 */
export const markMetaPaymentMissing = async (
  organizationId,
  {
    errorCode = 131042,
    errorMessage = "Enable payment method in Meta Business Manager.",
    OrganizationModel = null,
    ioInstance = null,
  } = {}
) => {
  if (!organizationId) return;
  const now = new Date();
  try {
    const Org = OrganizationModel || getMasterModels()?.Organization;
    if (Org) {
      await Org.findByIdAndUpdate(organizationId, {
        $set: {
          "whatsappCloudSettings.paymentStatus": "missing",
          "whatsappCloudSettings.paymentErrorCode": Number(errorCode) || 131042,
          "whatsappCloudSettings.paymentErrorMessage": String(errorMessage || ""),
          "whatsappCloudSettings.paymentCheckedAt": now,
        },
      });
    }

    const io = ioInstance || getIO();
    if (io) {
      io.to(`org_${String(organizationId)}_admins`).emit(
        "whatsapp_payment_status_updated",
        {
          paymentStatus: "missing",
          hasPaymentMethod: false,
          paymentErrorCode: Number(errorCode) || 131042,
          paymentErrorMessage: String(errorMessage || ""),
          paymentCheckedAt: now,
          metaBillingUrl: META_BILLING_SETTINGS_URL,
          metaWabaSettingsUrl: META_WABA_SETTINGS_URL,
        }
      );
    }
  } catch (err) {
    console.warn(
      "[WhatsAppPaymentGuard] Failed to mark payment status missing:",
      err.message
    );
  }
};

/**
 * Returns whether an action requiring a Meta WABA payment method is allowed.
 * Only blocks when status is definitively "missing" (fails open on "unknown").
 */
export const assertMetaPaymentReady = async (org, options = {}) => {
  const statusInfo = await getMetaPaymentStatus(org, options);
  if (statusInfo.paymentStatus === "missing") {
    return {
      allowed: false,
      status: "missing",
      code: "META_PAYMENT_REQUIRED",
      message:
        "Enable payment in Meta Business Manager before enabling automations or running/scheduling campaigns.",
      billingUrl: statusInfo.metaBillingUrl,
      wabaSettingsUrl: statusInfo.metaWabaSettingsUrl,
      errorCode: statusInfo.paymentErrorCode,
      errorMessage: statusInfo.paymentErrorMessage,
    };
  }
  return {
    allowed: true,
    status: statusInfo.paymentStatus,
    code: null,
    message: "",
    billingUrl: statusInfo.metaBillingUrl,
    wabaSettingsUrl: statusInfo.metaWabaSettingsUrl,
  };
};
