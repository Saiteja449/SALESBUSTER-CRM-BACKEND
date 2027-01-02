import cron from "node-cron";
import { getMasterModels, getTenantModels } from "./tenantManager.js";
import { isAddonActive } from "./addonEntitlementService.js";
import { generateFiveDayInsightForRep } from "./salesCoachService.js";
import { resolveOrgConfig } from "../utils/orgConfig.js";

const CRON_EXPRESSION = "0 * * * *"; // Every hour on the hour
const DAY_MS = 24 * 60 * 60 * 1000;

let schedulerTask = null;
let isRunning = false;

/**
 * Checks all active organizations and active sales reps.
 * If >= 5 days have passed since a rep's last 5-day insight AND they have no
 * uncompleted pinned insight, automatically generates a new 5-day insight
 * and linked coaching assignment.
 */
export const runSalesCoachInsightCycle = async (io = null) => {
  if (isRunning) {
    console.log("[SalesCoachScheduler] Previous cycle still running; skipping tick.");
    return { skipped: true };
  }
  if (!process.env.GEMINI_CHAT_MODEL || !process.env.GEMINI_API_KEY) {
    console.warn("[SalesCoachScheduler] Missing GEMINI_CHAT_MODEL or GEMINI_API_KEY; skipping cycle.");
    return { skipped: true, reason: "missing_env" };
  }

  isRunning = true;
  let generatedCount = 0;
  const now = new Date();

  try {
    const { Organization } = getMasterModels();
    const orgs = await Organization.find({ status: "active" }).lean();

    for (const org of orgs) {
      if (!org?.tenantDbName) continue;
      if (!isAddonActive(org, "salesCoach")) continue;
      const orgConfig = resolveOrgConfig(org);
      if (!orgConfig.salesCoach.autoInsightEnabled) continue;
      const cadenceMs = orgConfig.salesCoach.insightCadenceDays * DAY_MS;

      let tenantModels;
      try {
        tenantModels = getTenantModels(org.tenantDbName);
      } catch (e) {
        continue;
      }

      const { User, SalesCoachInsight } = tenantModels;
      if (!User || !SalesCoachInsight) continue;

      const reps = await User.find({ role: "sales person", status: "active" })
        .select("_id name email role")
        .lean();

      for (const rep of reps) {
        try {
          // Never overwrite an uncompleted insight
          const openInsight = await SalesCoachInsight.findOne({
            userId: rep._id,
            status: { $ne: "completed" },
          })
            .select("_id")
            .lean();
          if (openInsight) continue;

          // Respect 5-day cadence from last completed/created insight
          const latest = await SalesCoachInsight.findOne({ userId: rep._id })
            .sort({ createdAt: -1 })
            .select("createdAt")
            .lean();

          if (latest?.createdAt) {
            const elapsed = now.getTime() - new Date(latest.createdAt).getTime();
            if (elapsed < cadenceMs) continue;
          }

          const res = await generateFiveDayInsightForRep({
            tenantModels,
            organization: org,
            user: rep,
            io,
            now,
          });
          if (!res.skipped) generatedCount++;
        } catch (repErr) {
          console.warn(
            `[SalesCoachScheduler] Failed insight for rep ${rep._id} in org ${org._id}:`,
            repErr.message
          );
        }
      }
    }

    console.log(`[SalesCoachScheduler] Cycle complete. Generated ${generatedCount} new 5-day insight(s).`);
    return { skipped: false, generatedCount };
  } catch (err) {
    console.error("[SalesCoachScheduler] Cycle error:", err.message);
    return { skipped: false, error: err.message };
  } finally {
    isRunning = false;
  }
};

export const startSalesCoachInsightScheduler = (io = null) => {
  if (schedulerTask) return schedulerTask;
  console.log(`[SalesCoachScheduler] Starting 5-day automatic coaching insight scheduler (node-cron: "${CRON_EXPRESSION}").`);

  // Initial check delayed slightly so DB/socket finish warming up
  const initialTimeout = setTimeout(() => {
    runSalesCoachInsightCycle(io).catch(() => {});
  }, 60 * 1000);
  initialTimeout.unref?.();

  schedulerTask = cron.schedule(CRON_EXPRESSION, () => {
    runSalesCoachInsightCycle(io).catch(() => {});
  });
  return schedulerTask;
};

export const stopSalesCoachInsightScheduler = () => {
  if (schedulerTask) {
    schedulerTask.stop();
    schedulerTask = null;
    console.log("[SalesCoachScheduler] Stopped 5-day coaching insight scheduler.");
  }
};
