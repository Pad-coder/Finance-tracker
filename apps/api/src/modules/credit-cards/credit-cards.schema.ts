import { nonNegativePaiseStringSchema, positivePaiseStringSchema } from "@rupee-ledger/shared";
import { z } from "zod";

const isoDateTimeSchema = z
  .string()
  .datetime({ offset: true, message: "Must be a valid ISO-8601 timestamp with timezone." });

const cycleDaySchema = z
  .number()
  .int()
  .refine((v) => (v >= 1 && v <= 31) || v === 99, {
    message: "statementCycleDay must be between 1 and 31, or 99 for last day of month.",
  });

export const createCreditCardSchema = z.object({
  issuerBank: z.string().trim().min(1, "Issuer bank is required.").max(100),
  cardName: z.string().trim().min(1, "Card name is required.").max(100),
  displayName: z.string().trim().min(1).max(100).nullable().optional(),
  last4: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "last4 must be exactly 4 digits."),
  network: z.enum(["VISA", "MASTERCARD", "RUPAY", "AMEX", "DINERS", "OTHER"]).default("VISA"),
  colorHex: z
    .string()
    .trim()
    .regex(/^#[0-9A-Fa-f]{6}$/, "colorHex must be a 6-digit hex color.")
    .optional(),
  creditLimitPaise: positivePaiseStringSchema,
  statementCycleDay: cycleDaySchema,
  gracePeriodDays: z.number().int().min(1).max(60).default(20),
  minDuePercentBps: z.number().int().min(0).max(10_000).default(500),
  minDueFloorPaise: nonNegativePaiseStringSchema.default("20000"),
  openingDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "openingDate must be YYYY-MM-DD.")
    .optional(),
  openingBalancePaise: nonNegativePaiseStringSchema.optional(),
});

export const updateCreditCardSchema = z.object({
  issuerBank: z.string().trim().min(1).max(100).optional(),
  cardName: z.string().trim().min(1).max(100).optional(),
  displayName: z.string().trim().min(1).max(100).nullable().optional(),
  last4: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "last4 must be exactly 4 digits.")
    .optional(),
  network: z.enum(["VISA", "MASTERCARD", "RUPAY", "AMEX", "DINERS", "OTHER"]).optional(),
  colorHex: z
    .union([
      z
        .string()
        .trim()
        .regex(/^#[0-9A-Fa-f]{6}$/, "colorHex must be a 6-digit hex color."),
      z.null(),
    ])
    .optional(),
  creditLimitPaise: positivePaiseStringSchema.optional(),
  statementCycleDay: cycleDaySchema.optional(),
  gracePeriodDays: z.number().int().min(1).max(60).optional(),
  minDuePercentBps: z.number().int().min(0).max(10_000).optional(),
  minDueFloorPaise: nonNegativePaiseStringSchema.optional(),
});

export const listCreditCardsQuerySchema = z.object({
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const cardPurchaseSchema = z.object({
  categoryId: z.string().uuid("categoryId must be a valid UUID."),
  amountPaise: positivePaiseStringSchema,
  occurredAt: isoDateTimeSchema.optional(),
  description: z.string().trim().min(1, "Description is required.").max(255),
  merchant: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(),
  referenceNumber: z.string().trim().max(64).optional(),
});

export const cardRefundSchema = z
  .object({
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

export const cardAdjustmentSchema = z.object({
  direction: z.enum(["INCREASE", "DECREASE"]),
  amountPaise: positivePaiseStringSchema,
  reason: z.string().trim().min(3, "Adjustment reason must be at least 3 characters.").max(255),
  occurredAt: isoDateTimeSchema.optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const cardPaymentSchema = z.object({
  bankAccountId: z.string().uuid("bankAccountId must be a valid UUID."),
  amountPaise: positivePaiseStringSchema,
  occurredAt: isoDateTimeSchema.optional(),
  description: z.string().trim().min(1).max(255).optional(),
  notes: z.string().trim().max(1000).optional(),
  referenceNumber: z.string().trim().max(64).optional(),
});

export const generateStatementsSchema = z.object({
  asOfDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "asOfDate must be YYYY-MM-DD.")
    .optional(),
});

export const cardStatementParamsSchema = z.object({
  id: z.string().uuid("Invalid credit card UUID."),
  statementId: z.string().uuid("Invalid statement UUID."),
});

export const listCardTransactionsQuerySchema = z.object({
  kind: z
    .enum([
      "EXPENSE",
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

export type CreateCreditCardInput = z.infer<typeof createCreditCardSchema>;
export type UpdateCreditCardInput = z.infer<typeof updateCreditCardSchema>;
export type ListCreditCardsQuery = z.infer<typeof listCreditCardsQuerySchema>;
export type CardPurchaseInput = z.infer<typeof cardPurchaseSchema>;
export type CardRefundInput = z.infer<typeof cardRefundSchema>;
export type CardAdjustmentInput = z.infer<typeof cardAdjustmentSchema>;
export type CardPaymentInput = z.infer<typeof cardPaymentSchema>;
export type GenerateStatementsInput = z.infer<typeof generateStatementsSchema>;
export type ListCardTransactionsQuery = z.infer<typeof listCardTransactionsQuerySchema>;
