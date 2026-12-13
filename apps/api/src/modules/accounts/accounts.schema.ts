import { nonNegativePaiseStringSchema } from "@rupee-ledger/shared";
import { z } from "zod";

export const createAccountSchema = z.object({
  accountType: z.enum(["SAVINGS", "SALARY", "CURRENT", "CASH", "WALLET"]),
  bankName: z.string().trim().min(1, "Bank or provider name is required.").max(100),
  nickname: z.string().trim().min(1, "Account nickname is required.").max(100),
  last4: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "last4 must be exactly 4 digits.")
    .optional(),
  openingDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "openingDate must be YYYY-MM-DD.")
    .optional(),
  openingBalancePaise: nonNegativePaiseStringSchema.optional(),
  isDefault: z.boolean().optional().default(false),
  includeInNetWorth: z.boolean().optional().default(true),
});

export const updateAccountSchema = z.object({
  accountType: z.enum(["SAVINGS", "SALARY", "CURRENT", "CASH", "WALLET"]).optional(),
  bankName: z.string().trim().min(1).max(100).optional(),
  nickname: z.string().trim().min(1).max(100).optional(),
  last4: z
    .union([
      z
        .string()
        .trim()
        .regex(/^\d{4}$/, "last4 must be exactly 4 digits."),
      z.null(),
    ])
    .optional(),
  isDefault: z.boolean().optional(),
  includeInNetWorth: z.boolean().optional(),
});

export const listAccountsQuerySchema = z.object({
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type CreateAccountInput = z.infer<typeof createAccountSchema>;
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;
export type ListAccountsQuery = z.infer<typeof listAccountsQuerySchema>;
