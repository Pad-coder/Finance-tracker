import { z } from "zod";

const positivePaiseSchema = z
  .string()
  .regex(/^[1-9][0-9]*$/, "Amount must be positive integer paise.");

const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format.");

export const createSubscriptionSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    amountPaise: positivePaiseSchema,
    cadence: z.enum(["WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY", "CUSTOM_DAYS"]),
    customDays: z.number().int().min(1).max(365).optional(),
    anchorDay: z.number().int().min(1).max(31).optional(),
    nextDueDate: dateStringSchema,
    categoryId: z.string().uuid(),
    bankAccountId: z.string().uuid().optional(),
    creditCardId: z.string().uuid().optional(),
    reminderLeadDays: z.number().int().min(0).max(30).default(3),
  })
  .superRefine((data, ctx) => {
    if (data.bankAccountId && data.creditCardId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["bankAccountId"],
        message: "Provide either bankAccountId or creditCardId, not both.",
      });
    }
    if (data.cadence === "CUSTOM_DAYS" && data.customDays === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customDays"],
        message: "customDays (1..365) is required when cadence is CUSTOM_DAYS.",
      });
    }
    if (data.cadence !== "CUSTOM_DAYS" && data.customDays !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customDays"],
        message: "customDays is only valid when cadence is CUSTOM_DAYS.",
      });
    }
  });

export const updateSubscriptionSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    amountPaise: positivePaiseSchema.optional(),
    cadence: z.enum(["WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY", "CUSTOM_DAYS"]).optional(),
    customDays: z.number().int().min(1).max(365).nullable().optional(),
    anchorDay: z.number().int().min(1).max(31).optional(),
    nextDueDate: dateStringSchema.optional(),
    categoryId: z.string().uuid().optional(),
    bankAccountId: z.string().uuid().nullable().optional(),
    creditCardId: z.string().uuid().nullable().optional(),
    reminderLeadDays: z.number().int().min(0).max(30).optional(),
    status: z.enum(["ACTIVE", "PAUSED", "CANCELLED"]).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.bankAccountId && data.creditCardId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["bankAccountId"],
        message: "Provide either bankAccountId or creditCardId, not both.",
      });
    }
  });

export const listSubscriptionsQuerySchema = z.object({
  status: z.enum(["ACTIVE", "PAUSED", "CANCELLED"]).optional(),
  cadence: z.enum(["WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY", "CUSTOM_DAYS"]).optional(),
  categoryId: z.string().uuid().optional(),
  bankAccountId: z.string().uuid().optional(),
  creditCardId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const recordSubscriptionPaymentSchema = z
  .object({
    billingDate: dateStringSchema.optional(),
    amountPaise: positivePaiseSchema.optional(),
    bankAccountId: z.string().uuid().optional(),
    creditCardId: z.string().uuid().optional(),
    occurredAt: z.string().datetime({ offset: true }).optional(),
    description: z.string().trim().min(1).max(255).optional(),
    notes: z.string().trim().max(1000).optional(),
    referenceNumber: z.string().trim().max(64).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.bankAccountId && data.creditCardId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["bankAccountId"],
        message: "Provide either bankAccountId or creditCardId override, not both.",
      });
    }
  });

export type CreateSubscriptionInput = z.infer<typeof createSubscriptionSchema>;
export type UpdateSubscriptionInput = z.infer<typeof updateSubscriptionSchema>;
export type ListSubscriptionsQuery = z.infer<typeof listSubscriptionsQuerySchema>;
export type RecordSubscriptionPaymentInput = z.infer<typeof recordSubscriptionPaymentSchema>;
