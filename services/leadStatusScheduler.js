import cron from "node-cron";
import { getMasterModels, getTenantModels } from "./tenantManager.js";
import { NON_IMPORTED_LEAD_MATCH } from "../utils/leadFilters.js";
import { resolveOrgConfig } from "../utils/orgConfig.js";

const HOUR_MS = 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * HOUR_MS;
let schedulerTask = null;
let isSchedulerRunning = false;

/**
 * Transitions "New" leads (excluding Old Leads) whose enquiry date (joinedAt || createdAt)
 * is older than the configured expiry window (default 24h) into targetStatus (default "Not Attended").
 */
export const expireNewLeadsToNotAttendedForTenant = async (
  LeadModel,
  now = new Date(),
  options = {}
) => {
  if (!LeadModel) return { modifiedCount: 0 };
  const expiryHours = Number(options.expiryHours);
  const timeoutMs =
    Number.isFinite(expiryHours) && expiryHours > 0
      ? expiryHours * HOUR_MS
      : TWENTY_FOUR_HOURS_MS;
  const targetStatus =
    String(options.targetStatus || "").trim() || "Not Attended";
  const cutoff = new Date(now.getTime() - timeoutMs);

  const result = await LeadModel.updateMany(
    {
      status: { $regex: /^new$/i },
      ...NON_IMPORTED_LEAD_MATCH,
      $or: [
        { joinedAt: { $ne: null, $lte: cutoff } },
        { joinedAt: null, createdAt: { $lte: cutoff } },
        { joinedAt: { $exists: false }, createdAt: { $lte: cutoff } },
      ],
    },
    {
      $set: { status: targetStatus },
    }
  );

  return { modifiedCount: result?.modifiedCount || 0 };
};

/**
 * Scans all active tenant organizations and expires "New" leads per org's crm.autoExpiry settings.
 */
export const checkAndExpireNewLeads = async () => {
  if (isSchedulerRunning) return;
  isSchedulerRunning = true;

  try {
    const { Organization } = getMasterModels();
    const organizations = await Organization.find({
      status: { $ne: "suspended" },
    }).lean();

    const now = new Date();
    for (const org of organizations) {
      if (!org.tenantDbName) continue;
      try {
        const orgConfig = resolveOrgConfig(org);
        if (!orgConfig.crm.autoExpiryEnabled) continue;

        const { Lead } = getTenantModels(org.tenantDbName);
        const { modifiedCount } = await expireNewLeadsToNotAttendedForTenant(Lead, now, {
          expiryHours: orgConfig.crm.autoExpiryHours,
          targetStatus: orgConfig.crm.autoExpiryTargetStatus,
        });
        if (modifiedCount > 0) {
          console.log(
            `[LeadStatusScheduler] Moved ${modifiedCount} expired New lead(s) to "${orgConfig.crm.autoExpiryTargetStatus}" (>${orgConfig.crm.autoExpiryHours}h) for tenant ${org.tenantDbName}.`
          );
        }
      } catch (tenantErr) {
        console.warn(
          `[LeadStatusScheduler] Error scanning tenant ${org.tenantDbName}:`,
          tenantErr.message
        );
      }
    }
  } catch (err) {
    console.error("[LeadStatusScheduler] Error in checkAndExpireNewLeads:", err);
  } finally {
    isSchedulerRunning = false;
  }
};

/**
 * Starts the lead status expiry scheduler using node-cron (default: every 5 minutes).
 */
export const startLeadStatusScheduler = (cronExpression = "*/5 * * * *") => {
  if (schedulerTask) {
    schedulerTask.stop();
    schedulerTask = null;
  }

  console.log(`[LeadStatusScheduler] Starting lead status scheduler (node-cron: "${cronExpression}")`);

  // Run initial check shortly after boot (10s)
  const initialTimeout = setTimeout(() => {
    checkAndExpireNewLeads().catch((err) =>
      console.error("[LeadStatusScheduler] Error in initial check:", err)
    );
  }, 10000);
  initialTimeout.unref?.();

  schedulerTask = cron.schedule(cronExpression, () => {
    checkAndExpireNewLeads().catch((err) =>
      console.error("[LeadStatusScheduler] Error in cron check:", err)
    );
  });

  return schedulerTask;
};

/**
 * Stops the lead status expiry scheduler.
 */
export const stopLeadStatusScheduler = () => {
  if (schedulerTask) {
    schedulerTask.stop();
    schedulerTask = null;
    console.log("[LeadStatusScheduler] Lead status scheduler stopped.");
  }
};
