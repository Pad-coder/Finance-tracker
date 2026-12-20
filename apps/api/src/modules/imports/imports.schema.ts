import { nonNegativePaiseStringSchema, positivePaiseStringSchema } from "@rupee-ledger/shared";
import { z } from "zod";

const uuidSchema = z.string().uuid();

const csvPresetEnum = z.enum([
  "HDFC_BANK",
  "HDFC_CARD",
  "ICICI_BANK",
  "SBI_BANK",
  "AXIS_BANK",
  "KOTAK_BANK",
  "CUSTOM",
]);

const importEventTypeEnum = z.enum([
  "EXPENSE",
  "INCOME",
  "ACCOUNT_TRANSFER",
  "CREDIT_CARD_PURCHASE",
  "CREDIT_CARD_REPAYMENT",
  "REFUND",
  "REVERSAL",
  "UNKNOWN",
]);

const csvColumnMappingSchema = z
  .object({
    dateColumn: z.string().trim().min(1).max(80),
    descriptionColumn: z.string().trim().min(1).max(80),
    referenceColumn: z.string().trim().min(1).max(80).optional(),
    debitColumn: z.string().trim().min(1).max(80).optional(),
    creditColumn: z.string().trim().min(1).max(80).optional(),
    amountColumn: z.string().trim().min(1).max(80).optional(),
    directionColumn: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

// Explicitly .strict() so unexpected fields like `rawSmsBody`, `smsText`, or `userId` are REJECTED (400)
export const smsCandidateItemSchema = z
  .object({
    sourceType: z.enum(["ANDROID_SMS", "SHARE_TEXT"]).default("ANDROID_SMS"),
    senderId: z.string().trim().min(1).max(32).nullable().optional(),
    detectedKind: z.enum(["EXPENSE", "INCOME", "REFUND", "CC_PAYMENT", "TRANSFER", "UNKNOWN"]),
    eventType: importEventTypeEnum.optional(),
    possibleEventTypes: z.array(importEventTypeEnum).max(8).optional(),
    amountPaise: positivePaiseStringSchema,
    accountLast4: z
      .string()
      .trim()
      .regex(/^\d{4}$/, "accountLast4 must be 4 digits.")
      .nullable()
      .optional(),
    sourceAccountLast4: z
      .string()
      .trim()
      .regex(/^\d{4}$/, "sourceAccountLast4 must be 4 digits.")
      .nullable()
      .optional(),
    destinationAccountLast4: z
      .string()
      .trim()
      .regex(/^\d{4}$/, "destinationAccountLast4 must be 4 digits.")
      .nullable()
      .optional(),
    ambiguousCardSuffixes: z
      .array(
        z
          .string()
          .trim()
          .regex(/^\d{4}$/),
      )
      .max(10)
      .optional(),
    bankCode: z.string().trim().min(1).max(24).nullable().optional(),
    bankName: z.string().trim().min(1).max(100).nullable().optional(),
    cardProductName: z.string().trim().min(1).max(100).nullable().optional(),
    merchant: z.string().trim().min(1).max(120).nullable().optional(),
    normalizedMerchant: z.string().trim().min(1).max(160).nullable().optional(),
    merchantKind: z
      .enum(["NAMED_MERCHANT", "NAMED_VPA", "OPAQUE_VPA", "UNKNOWN"])
      .nullable()
      .optional(),
    isOpaqueMerchant: z.boolean().optional(),
    suggestedCategoryName: z.string().trim().min(1).max(80).nullable().optional(),
    suggestedCategoryReason: z.string().trim().min(1).max(160).nullable().optional(),
    reviewReason: z.string().trim().min(1).max(64).nullable().optional(),
    needsReview: z.boolean().optional(),
    isCardInstrument: z.boolean().optional(),
    referenceNumber: z.string().trim().min(1).max(64).nullable().optional(),
    occurredAt: z.string().datetime({ offset: true }),
    confidenceScore: z.number().int().min(0).max(100),
    dedupHash: z
      .string()
      .trim()
      .regex(/^[a-fA-F0-9]{64}$/, "dedupHash must be a 64-character SHA-256 hex string.")
      .optional(),
  })
  .strict();

export const smsBatchIngestSchema = z
  .object({
    deviceId: z.string().trim().max(120).optional(),
    candidates: z.array(smsCandidateItemSchema).min(1).max(50),
  })
  .strict();

export const csvPreviewSchema = z
  .object({
    csvContent: z.string().min(1, "csvContent is required."),
    sourceType: z.enum(["CSV_BANK", "CSV_CREDIT_CARD"]).default("CSV_BANK"),
    fileName: z.string().trim().max(255).optional(),
    bankPreset: csvPresetEnum.optional(),
    columnMapping: csvColumnMappingSchema.optional(),
    dateFormat: z.enum(["DD/MM/YYYY", "DD-MM-YYYY", "DD/MM/YY", "YYYY-MM-DD", "AUTO"]).optional(),
    targetBankAccountId: uuidSchema.optional(),
    targetCreditCardId: uuidSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.targetBankAccountId && data.targetCreditCardId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetCreditCardId"],
        message: "Provide either targetBankAccountId or targetCreditCardId, not both.",
      });
    }
    if ((!data.bankPreset || data.bankPreset === "CUSTOM") && !data.columnMapping) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["columnMapping"],
        message: "columnMapping is required when bankPreset is omitted or CUSTOM.",
      });
    }
  });

export const csvCommitSchema = csvPreviewSchema;

export const listBatchesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const listCandidatesQuerySchema = z.object({
  batchId: uuidSchema.optional(),
  status: z
    .enum([
      "PENDING",
      "NEEDS_REVIEW",
      "POSSIBLE_DUPLICATE",
      "DUPLICATE_EXACT",
      "POSTED",
      "MERGED",
      "REJECTED",
    ])
    .optional(),
  sourceType: z.enum(["ANDROID_SMS", "SHARE_TEXT", "CSV_BANK", "CSV_CREDIT_CARD"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const editableEventTypeEnum = z.enum([
  "EXPENSE",
  "INCOME",
  "CREDIT_CARD_PURCHASE",
  "TRANSFER",
  "CC_PAYMENT",
  "REFUND",
  "REVERSAL",
]);

const candidateMutationFields = {
  eventType: editableEventTypeEnum.optional(),
  detectedKind: z
    .enum(["EXPENSE", "INCOME", "REFUND", "CC_PAYMENT", "TRANSFER", "REVERSAL"])
    .optional(),
  amountPaise: positivePaiseStringSchema.optional(),
  occurredAt: z.string().datetime({ offset: true }).optional(),
  categoryId: uuidSchema.nullable().optional(),
  bankAccountId: uuidSchema.nullable().optional(),
  creditCardId: uuidSchema.nullable().optional(),
  toBankAccountId: uuidSchema.nullable().optional(),
  originalTransactionId: uuidSchema.nullable().optional(),
  description: z.string().trim().min(1).max(255).optional(),
  merchant: z.string().trim().min(1).max(120).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  learnCategoryRule: z.boolean().optional(),
};

export const editCandidateSchema = z.object(candidateMutationFields).strict();

export const confirmCandidateSchema = z.object(candidateMutationFields).strict();

export const linkCandidateSchema = z
  .object({
    existingEntryId: uuidSchema,
  })
  .strict();

export const rejectCandidateSchema = z
  .object({
    reason: z.string().trim().max(255).optional(),
  })
  .strict();

export const purgePendingCandidatesSchema = z
  .object({
    batchId: uuidSchema.optional(),
    statuses: z
      .array(
        z.enum(["PENDING", "NEEDS_REVIEW", "POSSIBLE_DUPLICATE", "DUPLICATE_EXACT", "REJECTED"]),
      )
      .min(1)
      .max(5)
      .optional(),
    olderThanDays: z.number().int().min(0).max(3650).optional(),
  })
  .strict();

export const listDiscoveredCardsQuerySchema = z.object({
  status: z.enum(["PENDING", "APPROVED", "IGNORED", "MERGED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const approveDiscoveredCardSchema = z
  .object({
    issuerBank: z.string().trim().min(1).max(100).optional(),
    cardName: z.string().trim().min(1).max(100).optional(),
    displayName: z.string().trim().min(1).max(100).nullable().optional(),
    last4: z
      .string()
      .trim()
      .regex(/^\d{4}$/)
      .optional(),
    network: z.enum(["VISA", "MASTERCARD", "RUPAY", "AMEX", "DINERS", "OTHER"]).default("VISA"),
    colorHex: z
      .string()
      .trim()
      .regex(/^#[0-9A-Fa-f]{6}$/)
      .optional(),
    creditLimitPaise: positivePaiseStringSchema,
    statementCycleDay: z
      .number()
      .int()
      .refine((v) => (v >= 1 && v <= 31) || v === 99),
    gracePeriodDays: z.number().int().min(1).max(60).default(20),
    minDuePercentBps: z.number().int().min(0).max(10_000).default(500),
    minDueFloorPaise: nonNegativePaiseStringSchema.default("20000"),
    openingDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    openingBalancePaise: nonNegativePaiseStringSchema.optional(),
  })
  .strict();

export const linkDiscoveredCardSchema = z
  .object({
    creditCardId: uuidSchema,
  })
  .strict();

export const listCategoryRulesQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  categoryKind: z.enum(["INCOME", "EXPENSE"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type SmsBatchIngestInput = z.infer<typeof smsBatchIngestSchema>;
export type CsvPreviewInput = z.infer<typeof csvPreviewSchema>;
export type CsvCommitInput = z.infer<typeof csvCommitSchema>;
export type ListBatchesQuery = z.infer<typeof listBatchesQuerySchema>;
export type ListCandidatesQuery = z.infer<typeof listCandidatesQuerySchema>;
export type EditCandidateInput = z.infer<typeof editCandidateSchema>;
export type ConfirmCandidateInput = z.infer<typeof confirmCandidateSchema>;
export type LinkCandidateInput = z.infer<typeof linkCandidateSchema>;
export type RejectCandidateInput = z.infer<typeof rejectCandidateSchema>;
export type PurgePendingCandidatesInput = z.infer<typeof purgePendingCandidatesSchema>;
export type ListDiscoveredCardsQuery = z.infer<typeof listDiscoveredCardsQuerySchema>;
export type ApproveDiscoveredCardInput = z.infer<typeof approveDiscoveredCardSchema>;
export type LinkDiscoveredCardInput = z.infer<typeof linkDiscoveredCardSchema>;
export type ListCategoryRulesQuery = z.infer<typeof listCategoryRulesQuerySchema>;
