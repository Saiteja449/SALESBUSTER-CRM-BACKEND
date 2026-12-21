import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { getConversionAnalytics } from "../analytics/crmAnalyticsService.js";

/**
 * Creates Conversion Analytics tool bound to authenticated tenant context
 */
export const createConversionAnalyticsTool = ({ tenantModels, organization }) => {
  return tool(
    async ({
      period = "all_time",
      startDate,
      endDate,
      salespersonNameOrId,
      page, limit,
      dateBasis = "created_date",
    }) => {
      try {
        const result = await getConversionAnalytics({
          tenantModels,
          pagination: { page, limit },
          filters: { period, startDate, endDate, salespersonNameOrId, dateBasis, timezone: organization?.timezone || "Asia/Kolkata" },
        });
        return JSON.stringify(result);
      } catch (err) {
        return JSON.stringify({ error: `Conversion analytics query failed: ${err.message}` });
      }
    },
    {
      name: "get_conversion_analytics",
      description:
        "Reports cohort conversion rates by lead creation date, won revenue, pipeline and paginated salesperson breakdowns. Use conversion_date for wins in a period, created_date for conversion rates. Never expose internal IDs.",
      schema: z.object({
        period: z.string().default("all_time").describe("Period identifier: 'all_time', 'this_month', 'last_month', 'this_week', 'today', 'custom'"),
        startDate: z.string().optional().describe("Start date in YYYY-MM-DD format"),
        endDate: z.string().optional().describe("End date in YYYY-MM-DD format"),
        salespersonNameOrId: z.string().optional().describe("Filter down to a specific salesperson"),
        page: z.number().int().positive().optional(),
        limit: z.number().int().positive().max(100).optional(),
        dateBasis: z.enum(["created_date", "conversion_date"]).default("created_date").describe("Use conversion_date to attribute wins by the recorded conversion timestamp."),
      }),
    }
  );
};

