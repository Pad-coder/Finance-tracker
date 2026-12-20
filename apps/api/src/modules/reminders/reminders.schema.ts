import { z } from "zod";

const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format.");

const RELATED_ENTITY_TYPES = ["CreditCardStatement", "EmiInstallment", "Subscription"] as const;

export const createReminderSchema = z
  .object({
    type: z.enum(["CC_BILL_DUE", "EMI_DUE", "SUBSCRIPTION_RENEWAL", "SALARY_CHECKIN", "CUSTOM"]),
    title: z.string().trim().min(1).max(160),
    body: z.string().trim().max(500).optional(),
    relatedEntityType: z.enum(RELATED_ENTITY_TYPES).optional(),
    relatedId: z.string().uuid().optional(),
    dueDate: dateStringSchema,
    remindAt: z.string().datetime({ offset: true }).optional(),
  })
  .superRefine((data, ctx) => {
    const hasType = data.relatedEntityType !== undefined;
    const hasId = data.relatedId !== undefined;
    if (hasType !== hasId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasType ? "relatedId" : "relatedEntityType"],
        message: "relatedEntityType and relatedId must both be provided or both omitted.",
      });
    }
    if (hasType && hasId) {
      if (data.type === "CC_BILL_DUE" && data.relatedEntityType !== "CreditCardStatement") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["relatedEntityType"],
          message: "CC_BILL_DUE reminders linked to an entity must target CreditCardStatement.",
        });
      } else if (data.type === "EMI_DUE" && data.relatedEntityType !== "EmiInstallment") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["relatedEntityType"],
          message: "EMI_DUE reminders linked to an entity must target EmiInstallment.",
        });
      } else if (
        data.type === "SUBSCRIPTION_RENEWAL" &&
        data.relatedEntityType !== "Subscription"
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["relatedEntityType"],
          message: "SUBSCRIPTION_RENEWAL reminders linked to an entity must target Subscription.",
        });
      } else if (data.type === "SALARY_CHECKIN") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["relatedEntityType"],
          message: "SALARY_CHECKIN reminders cannot link to a polymorphic obligation target.",
        });
      }
    }
  });

export const updateReminderSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  body: z.string().trim().max(500).nullable().optional(),
  dueDate: dateStringSchema.optional(),
  remindAt: z.string().datetime({ offset: true }).optional(),
  status: z.enum(["PENDING", "SENT", "DISMISSED", "COMPLETED", "CANCELLED"]).optional(),
});

export const snoozeReminderSchema = z
  .object({
    remindAt: z.string().datetime({ offset: true }).optional(),
    snoozeDays: z.number().int().min(1).max(365).optional(),
    snoozeMinutes: z.number().int().min(5).max(1440).optional(),
  })
  .superRefine((data, ctx) => {
    const count =
      (data.remindAt !== undefined ? 1 : 0) +
      (data.snoozeDays !== undefined ? 1 : 0) +
      (data.snoozeMinutes !== undefined ? 1 : 0);
    if (count !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["remindAt"],
        message: "Provide exactly one of remindAt, snoozeDays, or snoozeMinutes.",
      });
    }
  });

export const listRemindersQuerySchema = z.object({
  status: z.enum(["PENDING", "SENT", "DISMISSED", "COMPLETED", "CANCELLED"]).optional(),
  type: z
    .enum(["CC_BILL_DUE", "EMI_DUE", "SUBSCRIPTION_RENEWAL", "SALARY_CHECKIN", "CUSTOM"])
    .optional(),
  overdue: z
    .preprocess(
      (val) => (val === "true" ? true : val === "false" ? false : val),
      z.boolean().optional(),
    )
    .optional(),
  relatedEntityType: z.enum(RELATED_ENTITY_TYPES).optional(),
  relatedId: z.string().uuid().optional(),
  fromDueDate: dateStringSchema.optional(),
  toDueDate: dateStringSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const syncRemindersSchema = z.object({
  asOfDate: dateStringSchema.optional(),
  windowDays: z.number().int().min(1).max(90).default(30),
  cancellationCursor: z.string().trim().min(1).max(512).optional(),
  cancellationLimit: z.number().int().min(1).max(500).default(100),
});

export const listCancellationEventsQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const ackCancellationEventsSchema = z.object({
  cursor: z.string().trim().min(1).max(512),
});

export type CreateReminderInput = z.infer<typeof createReminderSchema>;
export type UpdateReminderInput = z.infer<typeof updateReminderSchema>;
export type SnoozeReminderInput = z.infer<typeof snoozeReminderSchema>;
export type ListRemindersQuery = z.infer<typeof listRemindersQuerySchema>;
export type SyncRemindersInput = z.infer<typeof syncRemindersSchema>;
export type ListCancellationEventsQuery = z.infer<typeof listCancellationEventsQuerySchema>;
export type AckCancellationEventsInput = z.infer<typeof ackCancellationEventsSchema>;
