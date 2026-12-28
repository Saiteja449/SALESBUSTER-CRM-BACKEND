import { getMasterModels } from "./tenantManager.js";

const ADDON_KEYS = {
  whatsappCampaigns: "whatsapp_campaigns",
  biAnalyst: "bi_analyst",
  targetIntelligence: "target_intelligence",
  instagramAutomation: "instagram_automation",
  marketingRoi: "marketing_roi",
  extraAppConnections: "extra_app_connections",
  salesCoach: "sales_coach",
};

const ADDON_CATALOG_CACHE_TTL_MS = 60 * 1000;
let includedInBasicCache = null;
let includedInBasicCacheExpiresAt = 0;

export const invalidateAddonCatalogCache = () => {
  includedInBasicCache = null;
  includedInBasicCacheExpiresAt = 0;
};

/**
 * Returns snake_case addon IDs whose SystemSettings.addonCatalog entry has
 * `isAddon === false` (i.e. included in Basic / base plan for all orgs).
 */
export const getIncludedInBasicAddonIds = async () => {
  const nowMs = Date.now();
  if (includedInBasicCache && nowMs < includedInBasicCacheExpiresAt) {
    return [...includedInBasicCache];
  }
  try {
    const { SystemSettings } = getMasterModels();
    if (
      !SystemSettings ||
      typeof SystemSettings.findOne !== "function" ||
      (SystemSettings.db && SystemSettings.db.readyState !== 1)
    ) {
      return [];
    }
    const settings = await SystemSettings.findOne().lean().catch(() => null);
    const ids = Array.isArray(settings?.addonCatalog)
      ? settings.addonCatalog
          .filter((item) => item && item.isActive !== false && item.isAddon === false)
          .map((item) => String(item.id || "").trim())
          .filter(Boolean)
      : [];
    includedInBasicCache = new Set(ids);
    includedInBasicCacheExpiresAt = nowMs + ADDON_CATALOG_CACHE_TTL_MS;
    return ids;
  } catch {
    return [];
  }
};

/**
 * Checks whether a feature/add-on is enabled for an organization, honoring
 * global Basic-plan inclusion (`isAddon === false`) first, then per-org
 * entitlements and legacy flags.
 */
export const isFeatureEnabledForOrg = async (org, addonKey, now = new Date()) => {
  const addonId = ADDON_KEYS[addonKey] || addonKey;
  const includedIds = await getIncludedInBasicAddonIds();
  if (includedIds.includes(addonId) || includedIds.includes(addonKey)) {
    return true;
  }
  return isAddonActive(org, addonKey, now);
};

/** Latest entitlement that has started; future renewals do not replace current access early. */
export const getCurrentAddonEntitlement = (org, addonId, now = new Date()) => {
  const entitlements = Array.isArray(org?.addonEntitlements)
    ? org.addonEntitlements
    : [];
  let current = null;
  let currentStart = -Infinity;
  for (const entitlement of entitlements) {
    if (entitlement?.addonId !== addonId) continue;
    const startsAt = entitlement.startsAt
      ? new Date(entitlement.startsAt).getTime()
      : -Infinity;
    if (Number.isNaN(startsAt) || startsAt > now.getTime()) continue;
    if (startsAt >= currentStart) {
      current = entitlement;
      currentStart = startsAt;
    }
  }
  return current;
};

/** Legacy boolean grants remain active unless a started dated entitlement supersedes them. */
export const isAddonActive = (org, addonKey, now = new Date()) => {
  const addonId = ADDON_KEYS[addonKey] || addonKey;
  const entitlement = getCurrentAddonEntitlement(org, addonId, now);
  const hasDatedEntitlements = Array.isArray(org?.addonEntitlements) &&
    org.addonEntitlements.some((item) => item?.addonId === addonId);
  if (hasDatedEntitlements) {
    return Boolean(
      entitlement?.expiresAt && new Date(entitlement.expiresAt) > now
    );
  }
  return Boolean(org?.addons?.[addonKey] ||
    (addonKey === "whatsappCampaigns" && org?.hasWhatsAppCampaignsAddon) ||
    (addonKey === "instagramAutomation" && org?.hasInstagramAddon));
};

/**
 * Returns true only when the organization is active and its subscription
 * (trialEndsAt for trials, subscriptionEndDate for paid plans) has not expired.
 */
export const isOrganizationSubscriptionActive = (org, now = new Date()) => {
  if (!org) return false;
  const status = String(org.status || "").toLowerCase();
  if (status !== "active" || org.isExpired) return false;

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const expiryRaw = org.isTrial
    ? org.trialEndsAt ?? org.subscriptionEndDate
    : org.subscriptionEndDate;
  if (!expiryRaw) return false;

  const expiryMs = new Date(expiryRaw).getTime();
  return !Number.isNaN(expiryMs) && expiryMs > nowMs;
};

/**
 * Returns total usable sales-rep seats: base plan seats plus any active
 * (non-expired) extra-seat entitlements.
 */
export const getEffectiveOrganizationSeats = (org, now = new Date()) => {
  if (!org) return 1;
  const baseSeats = Math.max(1, Number(org.seats) || 1);
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const entitlements = Array.isArray(org.seatEntitlements)
    ? org.seatEntitlements
    : [];

  const activeExtraSeats = entitlements.reduce((sum, item) => {
    const qty = Number(item?.quantity) || 0;
    if (qty <= 0 || !item?.expiresAt) return sum;
    const startsMs = item.startsAt ? new Date(item.startsAt).getTime() : 0;
    const expiresMs = new Date(item.expiresAt).getTime();
    if (Number.isNaN(expiresMs) || expiresMs <= nowMs) return sum;
    if (item.startsAt && (Number.isNaN(startsMs) || startsMs > nowMs)) {
      return sum;
    }
    return sum + qty;
  }, 0);

  return baseSeats + activeExtraSeats;
};

/** Returns true when a sales rep was not kept on the paid seat plan. */
export const isSeatAccessPaused = (org, user, now = new Date()) => {
  if (!org || !user || user.role !== "sales person") return false;
  const userId = String(user._id || user.id || user);
  if ((org.manualSeatPausedUserIds || []).some((id) => String(id) === userId)) return true;
  const schedule = org.seatAccessSchedule;
  if (!schedule?.effectiveAt || new Date(schedule.effectiveAt) > now) return false;
  const pausedIds = Array.isArray(schedule.pausedUserIds)
    ? schedule.pausedUserIds.map(String)
    : [];
  return pausedIds.includes(userId);
};

export default isAddonActive;
