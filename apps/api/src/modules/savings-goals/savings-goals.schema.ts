import { positivePaiseStringSchema } from "@rupee-ledger/shared";
import { z } from "zod";

export const createSavingsGoalSchema = z.object({
  name: z.string().trim().min(1, "Goal name is required.").max(120),
  targetAmountPaise: positivePaiseStringSchema,
  targetDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "targetDate must be YYYY-MM-DD.")
    .optional(),
  description: z.string().trim().max(255).optional(),
  linkedAccountId: z.string().uuid("linkedAccountId must be a valid UUID.").optional(),
});

export const updateSavingsGoalSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  targetAmountPaise: positivePaiseStringSchema.optional(),
  targetDate: z
    .union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "targetDate must be YYYY-MM-DD."), z.null()])
    .optional(),
  description: z.union([z.string().trim().max(255), z.null()]).optional(),
  linkedAccountId: z.union([z.string().uuid(), z.null()]).optional(),
});

export const createAllocationSchema = z.object({
  direction: z.enum(["ALLOCATE", "RELEASE"]),
  amountPaise: positivePaiseStringSchema,
  bankAccountId: z.string().uuid("bankAccountId must be a valid UUID.").optional(),
  note: z.string().trim().max(255).optional(),
});

export const listSavingsGoalsQuerySchema = z.object({
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type CreateSavingsGoalInput = z.infer<typeof createSavingsGoalSchema>;
export type UpdateSavingsGoalInput = z.infer<typeof updateSavingsGoalSchema>;
export type CreateAllocationInput = z.infer<typeof createAllocationSchema>;
export type ListSavingsGoalsQuery = z.infer<typeof listSavingsGoalsQuerySchema>;
