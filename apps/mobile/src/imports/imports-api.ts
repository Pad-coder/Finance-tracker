import type {
  EditableImportEventType,
  MerchantKind,
  SmsFinancialEventType,
} from "@rupee-ledger/shared";
import { authClient } from "../auth/runtime";
import type { CardNetworkDto, CreditCardDto } from "../api/finance-api";
import { buildQueryString } from "./ingestion-helpers";

export { buildQueryString };

export type ImportSourceType = "ANDROID_SMS" | "SHARE_TEXT" | "CSV_BANK" | "CSV_CREDIT_CARD";

export type ImportBatchStatus = "RECEIVED" | "PREVIEWED" | "COMPLETED" | "PARTIAL" | "FAILED";

export type ImportCandidateStatus =
  | "PENDING"
  | "NEEDS_REVIEW"
  | "POSSIBLE_DUPLICATE"
  | "DUPLICATE_EXACT"
  | "POSTED"
  | "MERGED"
  | "REJECTED";

export type ConfirmableTransactionKind =
  "EXPENSE" | "INCOME" | "REFUND" | "CC_PAYMENT" | "TRANSFER" | "REVERSAL";

export type CsvPresetId =
  "HDFC_BANK" | "HDFC_CARD" | "ICICI_BANK" | "SBI_BANK" | "AXIS_BANK" | "KOTAK_BANK" | "CUSTOM";

export type CsvDateFormat = "DD/MM/YYYY" | "DD-MM-YYYY" | "DD/MM/YY" | "YYYY-MM-DD" | "AUTO";

export interface CsvColumnMappingPayload {
  dateColumn: string;
  descriptionColumn: string;
  referenceColumn?: string;
  debitColumn?: string;
  creditColumn?: string;
  amountColumn?: string;
  directionColumn?: string;
}

/**
 * Strictly structured SMS candidate payload matching backend `smsCandidateItemSchema` (.strict()).
 * Never includes raw SMS bodies.
 */
export interface SmsCandidateItemPayload {
  sourceType: "ANDROID_SMS" | "SHARE_TEXT";
  senderId?: string | null;
  detectedKind: ConfirmableTransactionKind | "UNKNOWN";
  eventType?: SmsFinancialEventType;
  possibleEventTypes?: SmsFinancialEventType[];
  amountPaise: string;
  accountLast4?: string | null;
  sourceAccountLast4?: string | null;
  destinationAccountLast4?: string | null;
  ambiguousCardSuffixes?: string[];
  bankCode?: string | null;
  bankName?: string | null;
  cardProductName?: string | null;
  merchant?: string | null;
  normalizedMerchant?: string | null;
  merchantKind?: MerchantKind | null;
  isOpaqueMerchant?: boolean;
  suggestedCategoryName?: string | null;
  suggestedCategoryReason?: string | null;
  reviewReason?: string | null;
  needsReview?: boolean;
  isCardInstrument?: boolean;
  referenceNumber?: string | null;
  occurredAt: string;
  confidenceScore: number;
  dedupHash?: string;
}

export interface SmsBatchIngestPayload {
  deviceId?: string;
  candidates: SmsCandidateItemPayload[];
}

export interface CsvImportPayload {
  csvContent: string;
  sourceType: "CSV_BANK" | "CSV_CREDIT_CARD";
  fileName?: string;
  bankPreset?: CsvPresetId;
  columnMapping?: CsvColumnMappingPayload;
  dateFormat?: CsvDateFormat;
  targetBankAccountId?: string;
  targetCreditCardId?: string;
}

export interface ImportBatchDto {
  id: string;
  sourceType: ImportSourceType;
  status: ImportBatchStatus;
  fileName: string | null;
  bankPreset: string | null;
  totalRows: number;
  stagedCount: number;
  duplicateCount: number;
  failedCount: number;
  errorSummaryJson: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface DiscoveredCardDto {
  id: string;
  bankCode: string | null;
  issuerBank: string;
  cardProductName: string | null;
  last4: string;
  status: "PENDING" | "APPROVED" | "IGNORED" | "MERGED";
  matchedCreditCardId: string | null;
  sourceCandidateId: string | null;
  sampleSenderId: string | null;
  detectionCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface MerchantCategoryRuleDto {
  id: string;
  normalizedMerchant: string;
  categoryKind: "INCOME" | "EXPENSE";
  categoryId: string;
  originalMerchantExample: string | null;
  matchCount: number;
  isActive: boolean;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImportCandidateDto {
  id: string;
  batchId: string;
  sourceType: ImportSourceType;
  status: ImportCandidateStatus;
  detectedKind: ConfirmableTransactionKind | null;
  detectedEventType?: SmsFinancialEventType;
  editedEventType?: SmsFinancialEventType | null;
  possibleEventTypes?: string[];
  amountPaise: string;
  accountLast4: string | null;
  sourceAccountLast4?: string | null;
  destinationAccountLast4?: string | null;
  ambiguousCardSuffixes?: string[];
  bankCode?: string | null;
  bankName?: string | null;
  cardProductName?: string | null;
  matchedBankAccountId: string | null;
  toBankAccountId: string | null;
  matchedCreditCardId: string | null;
  discoveredCardId?: string | null;
  suggestedCategoryId: string | null;
  suggestedCategoryReason?: string | null;
  originalTransactionId: string | null;
  senderId: string | null;
  merchant: string | null;
  normalizedMerchant?: string | null;
  merchantKind?: string | null;
  isOpaqueMerchant?: boolean;
  referenceNumber: string | null;
  occurredAt: string;
  confidenceScore: number;
  reviewReason?: string | null;
  dedupHash: string;
  suspectedDuplicateOfId: string | null;
  postedEntryId: string | null;
  editedKind: ConfirmableTransactionKind | null;
  editedAmountPaise: string | null;
  editedOccurredAt: string | null;
  editedDescription: string | null;
  editedMerchant: string | null;
  editedNotes: string | null;
  userCorrected: boolean;
  editedAt: string | null;
  rawError: string | null;
  pendingSyncAction?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CsvPreviewRowDto {
  rowIndex: number;
  dateIso: string;
  description: string;
  referenceNumber: string | null;
  amountPaise: string;
  direction: "DEBIT" | "CREDIT";
  detectedKind: "EXPENSE" | "INCOME";
  formulaSanitized: boolean;
  status: "READY" | "DUPLICATE_EXACT" | "POSSIBLE_DUPLICATE";
  dedupHash: string;
  suspectedDuplicateOfId: string | null;
}

export interface CsvPreviewResultDto {
  sourceType: "CSV_BANK" | "CSV_CREDIT_CARD";
  bankPreset: string | null;
  totalRows: number;
  readyCount: number;
  duplicateExactCount: number;
  possibleDuplicateCount: number;
  invalidCount: number;
  rows: CsvPreviewRowDto[];
  errors: Array<{ rowIndex: number; code: string; message: string }>;
}

export interface EditCandidatePayload {
  eventType?: EditableImportEventType;
  detectedKind?: ConfirmableTransactionKind;
  amountPaise?: string;
  occurredAt?: string;
  categoryId?: string | null;
  bankAccountId?: string | null;
  creditCardId?: string | null;
  toBankAccountId?: string | null;
  originalTransactionId?: string | null;
  description?: string;
  merchant?: string | null;
  notes?: string | null;
  learnCategoryRule?: boolean;
}

export type ConfirmCandidatePayload = EditCandidatePayload;

export interface ListCandidatesFilters {
  batchId?: string;
  status?: ImportCandidateStatus;
  sourceType?: ImportSourceType;
  page?: number;
  limit?: number;
}

export interface BatchIngestResultDto {
  batch: ImportBatchDto;
  candidates: ImportCandidateDto[];
  discoveredCards?: DiscoveredCardDto[];
}

export interface ConfirmCandidateResultDto {
  candidate: ImportCandidateDto;
  transaction: Record<string, unknown>;
}

export interface ApproveDiscoveredCardPayload {
  issuerBank?: string;
  cardName?: string;
  displayName?: string | null;
  last4?: string;
  network?: CardNetworkDto;
  creditLimitPaise: string;
  statementCycleDay: number;
  gracePeriodDays?: number;
  openingBalancePaise?: string;
}

export const importsApi = {
  ingestSmsBatch: (payload: SmsBatchIngestPayload, idempotencyKey: string) =>
    authClient.post<BatchIngestResultDto>("/api/v1/imports/sms/batch", payload, {
      headers: { "Idempotency-Key": idempotencyKey },
    }),

  previewCsv: (payload: CsvImportPayload) =>
    authClient.post<CsvPreviewResultDto>("/api/v1/imports/csv/preview", payload),

  commitCsv: (payload: CsvImportPayload, idempotencyKey: string) =>
    authClient.post<BatchIngestResultDto>("/api/v1/imports/csv/commit", payload, {
      headers: { "Idempotency-Key": idempotencyKey },
    }),

  listBatches: (page = 1, limit = 20) =>
    authClient.get<ImportBatchDto[]>(`/api/v1/imports/batches${buildQueryString({ page, limit })}`),

  getBatchById: (id: string) =>
    authClient.get<{ batch: ImportBatchDto; candidates?: ImportCandidateDto[] }>(
      `/api/v1/imports/batches/${encodeURIComponent(id)}`,
    ),

  listCandidates: (filters: ListCandidatesFilters = {}) =>
    authClient.get<ImportCandidateDto[]>(
      `/api/v1/imports/candidates${buildQueryString({
        batchId: filters.batchId,
        status: filters.status,
        sourceType: filters.sourceType,
        page: filters.page ?? 1,
        limit: filters.limit ?? 50,
      })}`,
    ),

  editCandidate: (id: string, payload: EditCandidatePayload) =>
    authClient.patch<ImportCandidateDto>(
      `/api/v1/imports/candidates/${encodeURIComponent(id)}`,
      payload,
    ),

  confirmCandidate: (id: string, payload: ConfirmCandidatePayload, idempotencyKey: string) =>
    authClient.post<ConfirmCandidateResultDto>(
      `/api/v1/imports/candidates/${encodeURIComponent(id)}/confirm`,
      payload,
      { headers: { "Idempotency-Key": idempotencyKey } },
    ),

  linkCandidate: (id: string, existingEntryId: string) =>
    authClient.post<ImportCandidateDto>(
      `/api/v1/imports/candidates/${encodeURIComponent(id)}/link`,
      { existingEntryId },
    ),

  rejectCandidate: (id: string, reason?: string) =>
    authClient.post<ImportCandidateDto>(
      `/api/v1/imports/candidates/${encodeURIComponent(id)}/reject`,
      reason && reason.trim().length > 0 ? { reason: reason.trim() } : {},
    ),

  purgePending: (payload: { batchId?: string; olderThanDays?: number } = {}) =>
    authClient.request<{ deletedCount: number }>("/api/v1/imports/candidates/pending", {
      method: "DELETE",
      body: payload,
    }),

  listDiscoveredCards: (status?: "PENDING" | "APPROVED" | "IGNORED" | "MERGED") =>
    authClient.get<DiscoveredCardDto[]>(
      `/api/v1/imports/discovered-cards${buildQueryString({ status, page: 1, limit: 50 })}`,
    ),

  approveDiscoveredCard: (
    id: string,
    payload: ApproveDiscoveredCardPayload,
    idempotencyKey: string,
  ) =>
    authClient.post<{ discoveredCard: DiscoveredCardDto; creditCard: CreditCardDto }>(
      `/api/v1/imports/discovered-cards/${encodeURIComponent(id)}/approve`,
      payload,
      { headers: { "Idempotency-Key": idempotencyKey } },
    ),

  linkDiscoveredCard: (id: string, creditCardId: string) =>
    authClient.post<DiscoveredCardDto>(
      `/api/v1/imports/discovered-cards/${encodeURIComponent(id)}/link`,
      { creditCardId },
    ),

  ignoreDiscoveredCard: (id: string) =>
    authClient.post<DiscoveredCardDto>(
      `/api/v1/imports/discovered-cards/${encodeURIComponent(id)}/ignore`,
      {},
    ),

  listCategoryRules: () =>
    authClient.get<MerchantCategoryRuleDto[]>("/api/v1/imports/category-rules"),

  deleteCategoryRule: (id: string) =>
    authClient.request<{ deleted: true }>(
      `/api/v1/imports/category-rules/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
      },
    ),
};
