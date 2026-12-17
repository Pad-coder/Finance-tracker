import { positivePaiseStringSchema } from "@rupee-ledger/shared";
import { z } from "zod";

const isoDateTimeSchema = z
  .string()
  .datetime({ offset: true, message: "Must be a valid ISO-8601 timestamp with timezone." });

export const incomeTransactionSchema = z.object({
  accountId: z.string().uuid("accountId must be a valid UUID."),
  categoryId: z.string().uuid("categoryId must be a valid UUID."),
  amountPaise: positivePaiseStringSchema,
  occurredAt: isoDateTimeSchema.optional(),
  description: z.string().trim().min(1, "Description is required.").max(255),
  merchant: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(),
  referenceNumber: z.string().trim().max(64).optional(),
});

export const expenseTransactionSchema = z.object({
  accountId: z.string().uuid("accountId must be a valid UUID."),
  categoryId: z.string().uuid("categoryId must be a valid UUID."),
  amountPaise: positivePaiseStringSchema,
  occurredAt: isoDateTimeSchema.optional(),
  description: z.string().trim().min(1, "Description is required.").max(255),
  merchant: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(),
  referenceNumber: z.string().trim().max(64).optional(),
});

export const transferTransactionSchema = z
  .object({
    fromAccountId: z.string().uuid("fromAccountId must be a valid UUID."),
    toAccountId: z.string().uuid("toAccountId must be a valid UUID."),
    amountPaise: positivePaiseStringSchema,
    occurredAt: isoDateTimeSchema.optional(),
    description: z
      .string()
      .trim()
      .min(1, "Description is required.")
      .max(255)
      .default("Account Transfer"),
    notes: z.string().trim().max(1000).optional(),
    referenceNumber: z.string().trim().max(64).optional(),
  })
  .refine((data) => data.fromAccountId !== data.toAccountId, {
    message: "Source and destination accounts must be different.",
    path: ["toAccountId"],
  });

export const refundTransactionSchema = z
  .object({
    accountId: z.string().uuid("accountId must be a valid UUID."),
    originalTransactionId: z
      .string()
      .uuid("originalTransactionId must be a valid UUID.")
      .optional(),
    categoryId: z.string().uuid("categoryId must be a valid UUID.").optional(),
    amountPaise: positivePaiseStringSchema,
    occurredAt: isoDateTimeSchema.optional(),
    description: z.string().trim().min(1, "Description is required.").max(255),
    merchant: z.string().trim().max(120).optional(),
    notes: z.string().trim().max(1000).optional(),
    referenceNumber: z.string().trim().max(64).optional(),
  })
  .refine((data) => Boolean(data.originalTransactionId || data.categoryId), {
    message: "Either originalTransactionId or categoryId is required for a refund.",
    path: ["originalTransactionId"],
  });

export const adjustmentTransactionSchema = z.object({
  accountId: z.string().uuid("accountId must be a valid UUID."),
  direction: z.enum(["INCREASE", "DECREASE"]),
  amountPaise: positivePaiseStringSchema,
  reason: z.string().trim().min(3, "Adjustment reason must be at least 3 characters.").max(255),
  occurredAt: isoDateTimeSchema.optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const reverseTransactionSchema = z.object({
  reason: z.string().trim().min(2).max(255).optional(),
});

export const listTransactionsQuerySchema = z.object({
  accountId: z.string().uuid().optional(),
  creditCardId: z.string().uuid().optional(),
  kind: z
    .enum([
      "INCOME",
      "EXPENSE",
      "TRANSFER",
      "REFUND",
      "CC_PAYMENT",
      "OPENING_BALANCE",
      "ADJUSTMENT",
      "REVERSAL",
      "EMI_CONVERSION",
      "EMI_INSTALLMENT",
      "EMI_FORECLOSURE",
    ])
    .optional(),
  fromDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  toDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const listLedgerEntriesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type IncomeTransactionInput = z.infer<typeof incomeTransactionSchema>;
export type ExpenseTransactionInput = z.infer<typeof expenseTransactionSchema>;
export type TransferTransactionInput = z.infer<typeof transferTransactionSchema>;
export type RefundTransactionInput = z.infer<typeof refundTransactionSchema>;
export type AdjustmentTransactionInput = z.infer<typeof adjustmentTransactionSchema>;
export type ReverseTransactionInput = z.infer<typeof reverseTransactionSchema>;
export type ListTransactionsQuery = z.infer<typeof listTransactionsQuerySchema>;
export type ListLedgerEntriesQuery = z.infer<typeof listLedgerEntriesQuerySchema>;
