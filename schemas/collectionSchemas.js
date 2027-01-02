import { z } from "zod";
import {
  AGING_BUCKET_KEYS,
  COLLECTION_STATUS_KEYS,
  COLLECTION_CHANNEL_KEYS,
  COLLECTION_OUTCOME_KEYS,
} from "../utils/collections.js";

const bucketBalancesSchema = z
  .object({
    "0_30": z.coerce.number().min(0).optional().default(0),
    "31_60": z.coerce.number().min(0).optional().default(0),
    "61_90": z.coerce.number().min(0).optional().default(0),
    "91_120": z.coerce.number().min(0).optional().default(0),
    "121_150": z.coerce.number().min(0).optional().default(0),
    "151_180": z.coerce.number().min(0).optional().default(0),
    over_180: z.coerce.number().min(0).optional().default(0),
  })
  .partial();

export const updateCollectionDetailsSchema = z.object({
  params: z.object({
    leadId: z.string().min(1, "Lead ID is required."),
  }),
  body: z
    .object({
      outstandingBalance: z.coerce.number().min(0).optional(),
      adjustmentReason: z.string().trim().optional(),
      useBucketBalances: z.boolean().optional(),
      bucketBalances: bucketBalancesSchema.optional(),
      overdueSinceDate: z.string().trim().nullable().optional(),
      manualAgingBucket: z
        .enum([...AGING_BUCKET_KEYS, ""])
        .nullable()
        .optional(),
      status: z.enum(COLLECTION_STATUS_KEYS).optional(),
      legalStatus: z.string().trim().optional(),
      latestNote: z.string().trim().optional(),
      promisedPaymentDate: z.string().trim().nullable().optional(),
      promisedPaymentAmount: z.coerce.number().min(0).nullable().optional(),
      nextFollowUpDate: z.string().trim().nullable().optional(),
    })
    .passthrough(),
});

export const recordPaymentSchema = z.object({
  params: z.object({
    leadId: z.string().min(1, "Lead ID is required."),
  }),
  body: z.object({
    amount: z.coerce
      .number({ required_error: "Payment amount is required." })
      .positive("Payment amount must be greater than zero."),
    paymentDate: z.string().trim().optional(),
    paymentMethod: z.string().trim().optional().default(""),
    referenceId: z.string().trim().optional().default(""),
    note: z.string().trim().optional().default(""),
    bucketAllocation: bucketBalancesSchema.nullable().optional(),
    allowOverpaymentConfirmed: z.boolean().optional().default(false),
    nextFollowUpDate: z.string().trim().nullable().optional(),
    promisedPaymentDate: z.string().trim().nullable().optional(),
    promisedPaymentAmount: z.coerce.number().min(0).nullable().optional(),
  }),
});

export const recordAdjustmentSchema = z.object({
  params: z.object({
    leadId: z.string().min(1, "Lead ID is required."),
  }),
  body: z.object({
    delta: z.coerce.number().optional(),
    newBalance: z.coerce.number().min(0).optional(),
    bucketDeltas: z
      .object({
        "0_30": z.coerce.number().optional(),
        "31_60": z.coerce.number().optional(),
        "61_90": z.coerce.number().optional(),
        "91_120": z.coerce.number().optional(),
        "121_150": z.coerce.number().optional(),
        "151_180": z.coerce.number().optional(),
        over_180: z.coerce.number().optional(),
      })
      .optional(),
    reason: z
      .string({ required_error: "Adjustment reason is required." })
      .trim()
      .min(3, "Please provide a clear reason (at least 3 characters) for the balance adjustment."),
    note: z.string().trim().optional().default(""),
  }),
});

export const createCollectionFollowupSchema = z.object({
  params: z.object({
    leadId: z.string().min(1, "Lead ID is required."),
  }),
  body: z.object({
    date: z
      .string({ required_error: "Follow-up date is required." })
      .trim()
      .min(1, "Follow-up date is required."),
    time: z.string().trim().optional().default("10:00 AM"),
    channel: z.enum(COLLECTION_CHANNEL_KEYS).optional().default("call"),
    outcome: z.enum([...COLLECTION_OUTCOME_KEYS, ""]).optional().default(""),
    note: z.string().trim().optional().default(""),
    promisedPaymentDate: z.string().trim().nullable().optional(),
    promisedPaymentAmount: z.coerce.number().min(0).nullable().optional(),
    done: z.boolean().optional().default(false),
    priority: z.enum(["Low", "Medium", "High"]).optional().default("Medium"),
    assignedToId: z.string().trim().optional(),
  }),
});

export const updateCollectionFollowupSchema = z.object({
  params: z.object({
    followupId: z.string().min(1, "Follow-up ID is required."),
  }),
  body: z.object({
    done: z.boolean().optional(),
    channel: z.enum(COLLECTION_CHANNEL_KEYS).optional(),
    outcome: z.enum([...COLLECTION_OUTCOME_KEYS, ""]).optional(),
    note: z.string().trim().optional(),
    date: z.string().trim().optional(),
    time: z.string().trim().optional(),
    promisedPaymentDate: z.string().trim().nullable().optional(),
    promisedPaymentAmount: z.coerce.number().min(0).nullable().optional(),
  }),
});
