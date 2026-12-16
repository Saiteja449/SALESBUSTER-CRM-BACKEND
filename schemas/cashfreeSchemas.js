import { z } from "zod";

/**
 * Zod validation schemas for Cashfree Payment Gateway operations.
 */
export const createCashfreeOrderSchema = z.object({
  body: z.object({
    purpose: z.enum(["subscription", "addon", "extra_reps", "wallet_credits", "service"]).optional().default("addon"),
    planId: z.string().trim().optional().default(""),
    addonType: z.string().trim().optional().default(""),
    addonTerm: z.enum(["quarterly", "yearly"]).optional(),
    addonIds: z.array(z.string().trim()).optional().default([]),
    recordingUserIds: z.array(z.string()).max(500).optional().default([]),
    recordingSeats: z.union([z.number(), z.string()]).optional().default(0),
    renewalSeatUserIds: z.array(z.string().trim().regex(/^[a-f\d]{24}$/i)).max(500).optional().default([]),
    renewalChannel: z.enum(["whatsapp", "instagram"]).nullable().optional(),
    restoreSeatUserIds: z.array(z.string().trim().regex(/^[a-f\d]{24}$/i)).max(500).optional().default([]),
    additionalReps: z.union([z.number(), z.string()]).optional().default(0),
    orderAmount: z.union([z.number(), z.string()]).optional(),
    orderNote: z.string().trim().optional().default(""),
    customerDetails: z
      .object({
        customerId: z.string().trim().optional(),
        customerName: z.string().trim().optional(),
        customerEmail: z.string().email().optional().or(z.literal("")),
        customerPhone: z.string().trim().optional(),
      })
      .optional()
      .default({}),
    returnUrl: z.string().trim().optional().default(""),
  }),
});

export const addonQuoteSchema = z.object({
  body: z.object({
    addonId: z.string().trim().min(1),
    recordingUserIds: z.array(z.string()).max(500).optional().default([]),
  }),
});

export const seatQuoteSchema = z.object({
  body: z.object({
    additionalReps: z.union([z.number(), z.string()]).optional().default(1),
  }),
});

export const queryOrdersSchema = z.object({
  query: z
    .object({
      page: z.string().regex(/^\d+$/).optional().default("1"),
      limit: z.string().regex(/^\d+$/).optional().default("20"),
      status: z.enum(["all", "paid", "active", "pending", "failed", "PAID", "ACTIVE", "PENDING", "FAILED"]).optional(),
      search: z.string().trim().optional(),
      organizationId: z.string().trim().optional(),
    })
    .passthrough(),
});

export default {
  createCashfreeOrderSchema,
  queryOrdersSchema,
  addonQuoteSchema,
  seatQuoteSchema,
};
