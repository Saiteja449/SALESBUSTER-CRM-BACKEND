import { getMasterModels, getTenantModels } from "./tenantManager.js";
import { NON_IMPORTED_LEAD_MATCH } from "../utils/leadFilters.js";

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
let schedulerInterval = null;
let isSchedulerRunning = false;

/**
 * Transitions "New" leads (excluding Old Leads) whose enquiry date (joinedAt || createdAt)
 * is older than 24 hours into "Not Attended".
 */
export const expireNewLeadsToNotAttendedForTenant = async (LeadModel, now = new Date()) => {
  if (!LeadModel) return { modifiedCount: 0 };
  const cutoff = new Date(now.getTime() - TWENTY_FOUR_HOURS_MS);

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
      $set: { status: "Not Attended" },
    }
  );

  return { modifiedCount: result?.modifiedCount || 0 };
};

/**
 * Scans all active tenant organizations and expires 24h+ "New" leads to "Not Attended".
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
        const { Lead } = getTenantModels(org.tenantDbName);
        const { modifiedCount } = await expireNewLeadsToNotAttendedForTenant(Lead, now);
        if (modifiedCount > 0) {
          console.log(
            `[LeadStatusScheduler] Moved ${modifiedCount} expired New lead(s) to "Not Attended" for tenant ${org.tenantDbName}.`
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
 * Starts the lead status expiry scheduler (default: every 5 minutes).
 */
export const startLeadStatusScheduler = (intervalMs = 5 * 60 * 1000) => {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
  }

  console.log(`[LeadStatusScheduler] Starting lead status scheduler (interval: ${intervalMs}ms)`);

  // Run initial check shortly after boot (10s)
  setTimeout(() => {
    checkAndExpireNewLeads().catch((err) =>
      console.error("[LeadStatusScheduler] Error in initial check:", err)
    );
  }, 10000);

  schedulerInterval = setInterval(() => {
    checkAndExpireNewLeads().catch((err) =>
      console.error("[LeadStatusScheduler] Error in interval check:", err)
    );
  }, intervalMs);

  return schedulerInterval;
};

/**
 * Stops the lead status expiry scheduler.
 */
export const stopLeadStatusScheduler = () => {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
    console.log("[LeadStatusScheduler] Lead status scheduler stopped.");
  }
};
