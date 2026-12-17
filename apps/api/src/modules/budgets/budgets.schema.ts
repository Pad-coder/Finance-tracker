import { nonNegativePaiseStringSchema, positivePaiseStringSchema } from "@rupee-ledger/shared";
import { z } from "zod";

export const monthKeySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "monthKey must be in YYYY-MM format (01-12).");

export const createBudgetSchema = z
  .object({
    categoryId: z.string().uuid("categoryId must be a valid UUID.").nullable().optional(),
    monthKey: monthKeySchema,
    limitPaise: positivePaiseStringSchema,
    alertAtPercent: z.number().int().min(1).max(100).default(80),
    rolloverEnabled: z.boolean().default(false),
    carryoverPaise: nonNegativePaiseStringSchema.default("0"),
  })
  .refine((data) => data.rolloverEnabled || BigInt(data.carryoverPaise) === 0n, {
    message: "carryoverPaise cannot be positive when rolloverEnabled is false.",
    path: ["carryoverPaise"],
  });

export const updateBudgetSchema = z
  .object({
    limitPaise: positivePaiseStringSchema.optional(),
    alertAtPercent: z.number().int().min(1).max(100).optional(),
    rolloverEnabled: z.boolean().optional(),
    carryoverPaise: nonNegativePaiseStringSchema.optional(),
  })
  .refine(
    (data) =>
      data.limitPaise !== undefined ||
      data.alertAtPercent !== undefined ||
      data.rolloverEnabled !== undefined ||
      data.carryoverPaise !== undefined,
    { message: "At least one field must be provided for update." },
  );

export const listBudgetsQuerySchema = z.object({
  month: monthKeySchema.optional(),
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const budgetSummaryQuerySchema = z.object({
  month: monthKeySchema.optional(),
});

export type CreateBudgetInput = z.infer<typeof createBudgetSchema>;
export type UpdateBudgetInput = z.infer<typeof updateBudgetSchema>;
export type ListBudgetsQuery = z.infer<typeof listBudgetsQuerySchema>;
export type BudgetSummaryQuery = z.infer<typeof budgetSummaryQuerySchema>;
