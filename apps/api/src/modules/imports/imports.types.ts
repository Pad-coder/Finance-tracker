import type {
  ImportBatchStatus,
  ImportCandidateStatus,
  ImportSourceType,
  TransactionKind,
} from "@prisma/client";

export interface SerializedImportBatch {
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

export interface SerializedImportCandidate {
  id: string;
  batchId: string;
  sourceType: ImportSourceType;
  status: ImportCandidateStatus;
  detectedKind: TransactionKind;
  amountPaise: string;
  accountLast4: string | null;
  matchedBankAccountId: string | null;
  toBankAccountId: string | null;
  matchedCreditCardId: string | null;
  suggestedCategoryId: string | null;
  originalTransactionId: string | null;
  senderId: string | null;
  merchant: string | null;
  referenceNumber: string | null;
  occurredAt: string;
  confidenceScore: number;
  dedupHash: string;
  suspectedDuplicateOfId: string | null;
  postedEntryId: string | null;
  editedKind: TransactionKind | null;
  editedAmountPaise: string | null;
  editedOccurredAt: string | null;
  editedDescription: string | null;
  editedMerchant: string | null;
  editedNotes: string | null;
  userCorrected: boolean;
  editedAt: string | null;
  rawError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CsvPreviewRowResult {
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

export interface CsvPreviewResult {
  sourceType: "CSV_BANK" | "CSV_CREDIT_CARD";
  bankPreset: string | null;
  totalRows: number;
  readyCount: number;
  duplicateExactCount: number;
  possibleDuplicateCount: number;
  invalidCount: number;
  rows: CsvPreviewRowResult[];
  errors: Array<{ rowIndex: number; code: string; message: string }>;
}
