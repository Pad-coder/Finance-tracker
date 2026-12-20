import { z } from "zod";
import {
  MAX_EMI_ANNUAL_INTEREST_BPS,
  MAX_EMI_GST_RATE_BPS,
  MAX_EMI_TENURE_MONTHS,
} from "@rupee-ledger/shared";

const paiseStringSchema = z
  .string()
  .regex(/^[0-9]+$/, "Amount must be non-negative integer paise.");

const positivePaiseSchema = z
  .string()
  .regex(/^[1-9][0-9]*$/, "Amount must be positive integer paise.");

const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format.");

export const createEmiSchema = z
  .object({
    sourceType: z.enum(["CREDIT_CARD", "BANK_LOAN"]),
    creationMode: z.enum([
      "NEW_PURCHASE",
      "CONVERT_CARD_PURCHASE",
      "NEW_LOAN_DISBURSEMENT",
      "OPENING_EXISTING",
    ]),
    creditCardId: z.string().uuid().optional(),
    bankAccountId: z.string().uuid().optional(),
    categoryId: z.string().uuid().optional(),
    convertedFromEntryId: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(120),
    merchant: z.string().trim().min(1).max(120).optional(),
    principalPaise: positivePaiseSchema,
    annualInterestBps: z.number().int().min(0).max(MAX_EMI_ANNUAL_INTEREST_BPS),
    gstRateBps: z.number().int().min(0).max(MAX_EMI_GST_RATE_BPS).default(1800),
    processingFeePaise: paiseStringSchema.default("0"),
    tenureMonths: z.number().int().min(1).max(MAX_EMI_TENURE_MONTHS),
    startDate: dateStringSchema,
    emiDayOfMonth: z.number().int().min(1).max(28),
    occurredAt: z.string().datetime({ offset: true }).optional(),
  })
  .superRefine((data, ctx) => {
    const mode = data.creationMode;

    if (mode === "NEW_PURCHASE") {
      if (data.sourceType !== "CREDIT_CARD") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sourceType"],
          message: "NEW_PURCHASE requires sourceType CREDIT_CARD.",
        });
      }
      if (!data.creditCardId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["creditCardId"],
          message: "creditCardId is required for NEW_PURCHASE.",
        });
      }
      if (!data.categoryId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["categoryId"],
          message: "categoryId is required for NEW_PURCHASE.",
        });
      }
      if (data.bankAccountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["bankAccountId"],
          message: "bankAccountId is not allowed for NEW_PURCHASE.",
        });
      }
      if (data.convertedFromEntryId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["convertedFromEntryId"],
          message: "convertedFromEntryId is not allowed for NEW_PURCHASE.",
        });
      }
      return;
    }

    if (mode === "CONVERT_CARD_PURCHASE") {
      if (data.sourceType !== "CREDIT_CARD") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sourceType"],
          message: "CONVERT_CARD_PURCHASE requires sourceType CREDIT_CARD.",
        });
      }
      if (!data.creditCardId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["creditCardId"],
          message: "creditCardId is required for CONVERT_CARD_PURCHASE.",
        });
      }
      if (!data.convertedFromEntryId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["convertedFromEntryId"],
          message: "convertedFromEntryId is required for CONVERT_CARD_PURCHASE.",
        });
      }
      if (data.bankAccountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["bankAccountId"],
          message: "bankAccountId is not allowed for CONVERT_CARD_PURCHASE.",
        });
      }
      if (data.categoryId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["categoryId"],
          message: "categoryId is not allowed for CONVERT_CARD_PURCHASE.",
        });
      }
      return;
    }

    if (mode === "NEW_LOAN_DISBURSEMENT") {
      if (data.sourceType !== "BANK_LOAN") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sourceType"],
          message: "NEW_LOAN_DISBURSEMENT requires sourceType BANK_LOAN.",
        });
      }
      if (!data.bankAccountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["bankAccountId"],
          message: "bankAccountId is required for NEW_LOAN_DISBURSEMENT.",
        });
      }
      if (data.creditCardId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["creditCardId"],
          message: "creditCardId is not allowed for NEW_LOAN_DISBURSEMENT.",
        });
      }
      if (data.categoryId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["categoryId"],
          message: "categoryId is not allowed for NEW_LOAN_DISBURSEMENT.",
        });
      }
      if (data.convertedFromEntryId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["convertedFromEntryId"],
          message: "convertedFromEntryId is not allowed for NEW_LOAN_DISBURSEMENT.",
        });
      }
      return;
    }

    // OPENING_EXISTING
    if (data.convertedFromEntryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["convertedFromEntryId"],
        message: "convertedFromEntryId is not allowed for OPENING_EXISTING.",
      });
    }
    if (data.categoryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["categoryId"],
        message: "categoryId is not allowed for OPENING_EXISTING.",
      });
    }
    if (data.sourceType === "CREDIT_CARD") {
      if (!data.creditCardId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["creditCardId"],
          message: "creditCardId is required for OPENING_EXISTING CREDIT_CARD EMI.",
        });
      }
      if (data.bankAccountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["bankAccountId"],
          message: "bankAccountId is not allowed for CREDIT_CARD EMI.",
        });
      }
    } else {
      if (!data.bankAccountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["bankAccountId"],
          message: "bankAccountId is required for OPENING_EXISTING BANK_LOAN EMI.",
        });
      }
      if (data.creditCardId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["creditCardId"],
          message: "creditCardId is not allowed for BANK_LOAN EMI.",
        });
      }
    }
  });

export const listEmisQuerySchema = z.object({
  status: z.enum(["ACTIVE", "COMPLETED", "FORECLOSED", "CANCELLED"]).optional(),
  sourceType: z.enum(["CREDIT_CARD", "BANK_LOAN"]).optional(),
  creditCardId: z.string().uuid().optional(),
  bankAccountId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const emiInstallmentParamsSchema = z.object({
  id: z.string().uuid(),
  installmentNo: z.coerce.number().int().min(1).max(MAX_EMI_TENURE_MONTHS),
});

export const postEmiInstallmentSchema = z.object({
  occurredAt: z.string().datetime({ offset: true }).optional(),
  bankAccountId: z.string().uuid().optional(),
  notes: z.string().trim().max(1000).optional(),
  referenceNumber: z.string().trim().max(64).optional(),
});

export const forecloseEmiSchema = z.object({
  foreclosureFeePaise: paiseStringSchema.default("0"),
  bankAccountId: z.string().uuid().optional(),
  occurredAt: z.string().datetime({ offset: true }).optional(),
  notes: z.string().trim().max(1000).optional(),
  referenceNumber: z.string().trim().max(64).optional(),
});

export const recordInstallmentPaymentSchema = z.object({
  amountPaise: positivePaiseSchema,
  bankAccountId: z.string().uuid().optional(),
  occurredAt: z.string().datetime({ offset: true }).optional(),
  notes: z.string().trim().max(1000).optional(),
  referenceNumber: z.string().trim().max(64).optional(),
});

export const emiPaymentParamsSchema = z.object({
  id: z.string().uuid(),
  paymentId: z.string().uuid(),
});

export const listEmiPaymentsQuerySchema = z.object({
  installmentNo: z.coerce.number().int().min(1).max(MAX_EMI_TENURE_MONTHS).optional(),
  includeReversed: z.preprocess(
    (val) => (val === "false" ? false : val === "true" ? true : val),
    z.boolean().default(true),
  ),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const listInstallmentPaymentsQuerySchema = z.object({
  includeReversed: z.preprocess(
    (val) => (val === "false" ? false : val === "true" ? true : val),
    z.boolean().default(true),
  ),
});

export type CreateEmiInput = z.infer<typeof createEmiSchema>;
export type ListEmisQuery = z.infer<typeof listEmisQuerySchema>;
export type PostEmiInstallmentInput = z.infer<typeof postEmiInstallmentSchema>;
export type ForecloseEmiInput = z.infer<typeof forecloseEmiSchema>;
export type RecordInstallmentPaymentInput = z.infer<typeof recordInstallmentPaymentSchema>;
export type ListEmiPaymentsQuery = z.infer<typeof listEmiPaymentsQuerySchema>;
export type ListInstallmentPaymentsQuery = z.infer<typeof listInstallmentPaymentsQuerySchema>;
