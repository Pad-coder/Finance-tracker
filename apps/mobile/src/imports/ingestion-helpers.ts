import {
  CSV_BANK_PRESETS,
  MAX_CSV_BYTES,
  paiseToString,
  parseBankSms,
  parseCsvLine,
  type BankCode,
  type ConfidenceReason,
  type SmsFilterReason,
  type SmsFinancialEventType,
} from "@rupee-ledger/shared";
import { ApiClientError } from "../api/client";
import type { LocalEntitiesRepository } from "../db/repositories/entities.repo";
import type { OutboxService } from "../sync/outbox";
import type {
  ConfirmableTransactionKind,
  CsvColumnMappingPayload,
  CsvPresetId,
  EditCandidatePayload,
  ImportCandidateDto,
  ImportCandidateStatus,
  ImportSourceType,
  SmsCandidateItemPayload,
} from "./imports-api";

export const IMPORT_CANDIDATE_CONFIRMABLE_STATUSES = new Set([
  "PENDING",
  "NEEDS_REVIEW",
  "POSSIBLE_DUPLICATE",
]);

export type PastedSmsReviewOutcome =
  | {
      accepted: true;
      bankCode: BankCode;
      bankName: string;
      amountPaise: string;
      detectedKind: ConfirmableTransactionKind | "UNKNOWN";
      eventType: SmsFinancialEventType;
      cardProductName: string | null;
      merchant: string | null;
      accountLast4: string | null;
      sourceAccountLast4: string | null;
      destinationAccountLast4: string | null;
      referenceNumber: string | null;
      occurredAt: string;
      confidenceScore: number;
      needsReview: boolean;
      reviewReason: string | null;
      warnings: string[];
      confidenceReasons: ConfidenceReason[];
      isCardInstrument: boolean;
      /** Structured, privacy-safe payload ready for POST /api/v1/imports/sms/batch. */
      payload: SmsCandidateItemPayload;
    }
  | {
      accepted: false;
      reason: SmsFilterReason | "INFORMATIONAL_ALERT";
      title: string;
      detail: string;
    };

const FILTER_REASON_TITLES: Record<SmsFilterReason | "INFORMATIONAL_ALERT", string> = {
  EMPTY_MESSAGE: "Empty message",
  NON_DLT_SENDER: "Unrecognized sender",
  OTP_OR_SECURITY: "OTP / security alert ignored",
  PROMOTIONAL: "Promotional message ignored",
  DECLINED_OR_FAILED: "Declined or failed transaction ignored",
  PENDING_TRANSACTION: "Pending authorization ignored",
  NO_AMOUNT_FOUND: "No transaction amount found",
  INVALID_AMOUNT_PRECISION: "Unsupported amount precision",
  AMBIGUOUS_AMOUNT: "Ambiguous amount — review manually",
  AMBIGUOUS_DIRECTION: "Unclear debit/credit direction",
  NON_TRANSACTIONAL: "Not a transaction alert",
  INFORMATIONAL_ALERT: "Statement / EMI reminder ignored",
};

const CONFIRMABLE_KINDS: ReadonlySet<string> = new Set([
  "EXPENSE",
  "INCOME",
  "REFUND",
  "CC_PAYMENT",
  "TRANSFER",
  "UNKNOWN",
]);

/**
 * Parses pasted or shared SMS/alert text locally on-device using @rupee-ledger/shared.
 * Returns only structured fields — never retains or returns the raw SMS body.
 */
export function parsePastedSmsForReview(input: {
  body: string;
  senderId?: string | null;
  occurredAt?: Date;
  sourceType?: "ANDROID_SMS" | "SHARE_TEXT";
  requireDltSender?: boolean;
}): PastedSmsReviewOutcome {
  const occurredAt = input.occurredAt ?? new Date();
  const normalizedSender = input.senderId?.trim() || null;

  const parsed = parseBankSms({
    body: input.body,
    senderId: normalizedSender,
    occurredAt,
    requireDltSender: input.requireDltSender ?? false,
  });

  if (parsed.status === "IGNORED") {
    return {
      accepted: false,
      reason: parsed.reason,
      title: FILTER_REASON_TITLES[parsed.reason],
      detail: parsed.detail,
    };
  }

  const candidate = parsed.candidate;
  if (!CONFIRMABLE_KINDS.has(candidate.detectedKind)) {
    return {
      accepted: false,
      reason: "INFORMATIONAL_ALERT",
      title: FILTER_REASON_TITLES.INFORMATIONAL_ALERT,
      detail: "Informational statement and EMI alerts are not imported as transactions.",
    };
  }

  const detectedKind = candidate.detectedKind as ConfirmableTransactionKind | "UNKNOWN";
  const amountPaise = paiseToString(candidate.amountPaise);
  const warnings: string[] = [];

  if (candidate.eventType === "UNKNOWN" || detectedKind === "UNKNOWN") {
    warnings.push(
      candidate.reviewReason === "SOURCE_ACCOUNT_OWNERSHIP_UNKNOWN"
        ? "Source account ownership is unknown — verify whether this is a transfer or income."
        : "Transaction direction or classification is ambiguous — review & classify before confirming.",
    );
  } else if (candidate.needsReview) {
    warnings.push(
      "Low confidence score — verify amount, merchant, and category before confirming.",
    );
  }
  if (!candidate.referenceNumber) {
    warnings.push(
      "No UTR/reference number detected — duplicate detection will use fuzzy matching.",
    );
  }
  if (!candidate.merchant && candidate.eventType !== "ACCOUNT_TRANSFER") {
    warnings.push(
      "Merchant name could not be extracted — add a clear description when confirming.",
    );
  } else if (candidate.isOpaqueMerchant && candidate.merchant) {
    warnings.push("Opaque VPA handle detected — assign a category or description if helpful.");
  }
  if (!candidate.accountLast4) {
    warnings.push("Account/card last 4 digits not found — select the account manually on confirm.");
  }

  const occurredAtIso = candidate.occurredAt.toISOString();

  const payload: SmsCandidateItemPayload = {
    sourceType: input.sourceType ?? "SHARE_TEXT",
    senderId: candidate.senderId,
    detectedKind,
    eventType: candidate.eventType,
    possibleEventTypes: candidate.possibleEventTypes,
    amountPaise,
    accountLast4: candidate.accountLast4,
    sourceAccountLast4: candidate.sourceAccountLast4,
    destinationAccountLast4: candidate.destinationAccountLast4,
    ambiguousCardSuffixes: candidate.ambiguousCardSuffixes,
    bankCode: candidate.bankCode,
    bankName: candidate.bankName,
    cardProductName: candidate.cardProductName,
    merchant: candidate.merchant,
    normalizedMerchant: candidate.normalizedMerchant,
    merchantKind: candidate.merchantKind,
    isOpaqueMerchant: candidate.isOpaqueMerchant,
    suggestedCategoryName: candidate.suggestedCategoryName,
    suggestedCategoryReason: candidate.suggestedCategoryReason,
    reviewReason: candidate.reviewReason,
    needsReview: candidate.needsReview,
    isCardInstrument: candidate.isCardInstrument,
    referenceNumber: candidate.referenceNumber,
    occurredAt: occurredAtIso,
    confidenceScore: candidate.confidenceScore,
  };

  return {
    accepted: true,
    bankCode: candidate.bankCode,
    bankName: candidate.bankName,
    amountPaise,
    detectedKind,
    eventType: candidate.eventType,
    cardProductName: candidate.cardProductName,
    merchant: candidate.merchant,
    accountLast4: candidate.accountLast4,
    sourceAccountLast4: candidate.sourceAccountLast4,
    destinationAccountLast4: candidate.destinationAccountLast4,
    referenceNumber: candidate.referenceNumber,
    occurredAt: occurredAtIso,
    confidenceScore: candidate.confidenceScore,
    needsReview: candidate.needsReview,
    reviewReason: candidate.reviewReason,
    warnings,
    confidenceReasons: candidate.confidenceReasons,
    isCardInstrument: candidate.isCardInstrument,
    payload,
  };
}

/**
 * Exact UTF-8 byte length calculation without Node Buffer dependency.
 */
export function getUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      i += 1;
      bytes += 4;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export type CsvFileValidationResult =
  | {
      valid: true;
      byteLength: number;
      headers: string[];
      sampleRowCount: number;
    }
  | {
      valid: false;
      code: "EMPTY_FILE" | "FILE_TOO_LARGE" | "MISSING_HEADERS";
      message: string;
    };

export function validateCsvFileForImport(params: {
  sizeBytes?: number | null;
  content: string;
}): CsvFileValidationResult {
  if (typeof params.sizeBytes === "number" && params.sizeBytes > MAX_CSV_BYTES) {
    return {
      valid: false,
      code: "FILE_TOO_LARGE",
      message: "CSV file exceeds the 2 MB limit. Split the statement into smaller date ranges.",
    };
  }

  const trimmed = params.content.replace(/^\uFEFF/, "").trim();
  if (trimmed.length === 0) {
    return {
      valid: false,
      code: "EMPTY_FILE",
      message: "The selected CSV file is empty.",
    };
  }

  const byteLength = getUtf8ByteLength(params.content);
  if (byteLength > MAX_CSV_BYTES) {
    return {
      valid: false,
      code: "FILE_TOO_LARGE",
      message: "CSV file exceeds the 2 MB limit. Split the statement into smaller date ranges.",
    };
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return {
      valid: false,
      code: "EMPTY_FILE",
      message: "The selected CSV file is empty.",
    };
  }

  const headers = parseCsvLine(lines[0]!)
    .map((h) => h.trim())
    .filter(Boolean);
  if (headers.length < 2) {
    return {
      valid: false,
      code: "MISSING_HEADERS",
      message:
        "Could not detect CSV column headers. Verify the file is a comma-separated statement.",
    };
  }

  return {
    valid: true,
    byteLength,
    headers,
    sampleRowCount: Math.max(0, lines.length - 1),
  };
}

export function getPresetMapping(presetId: CsvPresetId): CsvColumnMappingPayload | null {
  if (presetId === "CUSTOM") {
    return null;
  }
  const preset = CSV_BANK_PRESETS[presetId];
  return preset ? { ...preset.mapping } : null;
}

export function getAvailableCsvPresets(): Array<{ id: CsvPresetId; label: string }> {
  return [
    ...Object.values(CSV_BANK_PRESETS).map((p) => ({ id: p.id, label: p.label })),
    { id: "CUSTOM", label: "Custom Column Mapping" },
  ];
}

export interface BulkActionItemFailure {
  id: string;
  code: string;
  message: string;
}

export interface BulkActionSummary {
  total: number;
  succeededIds: string[];
  failed: BulkActionItemFailure[];
}

/**
 * Runs a bulk confirm/reject action one candidate at a time, collecting exact
 * per-item successes and failures so partial failures are never hidden.
 */
export async function runBulkCandidateAction(
  candidateIds: readonly string[],
  executor: (candidateId: string) => Promise<unknown>,
): Promise<BulkActionSummary> {
  const uniqueIds = Array.from(new Set(candidateIds));
  const succeededIds: string[] = [];
  const failed: BulkActionItemFailure[] = [];

  for (const id of uniqueIds) {
    try {
      await executor(id);
      succeededIds.push(id);
    } catch (err) {
      if (err instanceof ApiClientError) {
        failed.push({ id, code: err.code, message: err.message });
      } else if (err instanceof Error) {
        failed.push({ id, code: "ACTION_FAILED", message: err.message });
      } else {
        failed.push({ id, code: "ACTION_FAILED", message: "Operation failed." });
      }
    }
  }

  return {
    total: uniqueIds.length,
    succeededIds,
    failed,
  };
}

export type ConfidenceBand = "HIGH" | "MEDIUM" | "LOW";

export function getConfidenceBand(score: number): ConfidenceBand {
  if (score >= 80) {
    return "HIGH";
  }
  if (score >= 55) {
    return "MEDIUM";
  }
  return "LOW";
}

export type ParsedIncomingShare =
  | { kind: "SMS_TEXT"; text: string; senderId?: string }
  | { kind: "CSV_FILE"; fileUri: string; fileName?: string }
  | { kind: "NONE" };

/**
 * Parses deep-link share payloads routed via `rupeeledger://import?...`.
 * Never logs raw text and never requests READ_SMS / RECEIVE_SMS permissions.
 */
export function parseIncomingShareUri(url: string | null | undefined): ParsedIncomingShare {
  if (!url || typeof url !== "string") {
    return { kind: "NONE" };
  }

  try {
    const parsed = new URL(url);
    const hostOrPath = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
    if (!hostOrPath.includes("import")) {
      return { kind: "NONE" };
    }

    const text = parsed.searchParams.get("text")?.trim();
    if (text) {
      const senderId = parsed.searchParams.get("sender")?.trim() || undefined;
      return { kind: "SMS_TEXT", text, senderId };
    }

    const fileUri = parsed.searchParams.get("uri")?.trim();
    if (
      fileUri &&
      (fileUri.toLowerCase().endsWith(".csv") || parsed.searchParams.get("type") === "csv")
    ) {
      const fileName = parsed.searchParams.get("name")?.trim() || undefined;
      return { kind: "CSV_FILE", fileUri, fileName };
    }

    return { kind: "NONE" };
  } catch {
    return { kind: "NONE" };
  }
}

export function getImportStatusLabel(status: string): string {
  switch (status) {
    case "PENDING":
      return "Pending";
    case "NEEDS_REVIEW":
      return "Needs Review";
    case "POSSIBLE_DUPLICATE":
      return "Possible Duplicate";
    case "DUPLICATE_EXACT":
      return "Exact Duplicate";
    case "POSTED":
      return "Posted";
    case "MERGED":
      return "Merged";
    case "REJECTED":
      return "Rejected";
    default:
      return status;
  }
}

export function buildQueryString(params: Record<string, string | number | undefined>): string {
  const entries = Object.entries(params).filter(([, value]) => value !== undefined && value !== "");
  if (entries.length === 0) {
    return "";
  }
  return `?${entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&")}`;
}

export function getSourceLabel(sourceType: string): string {
  switch (sourceType) {
    case "ANDROID_SMS":
      return "SMS";
    case "SHARE_TEXT":
      return "Pasted / Shared";
    case "CSV_BANK":
      return "Bank CSV";
    case "CSV_CREDIT_CARD":
      return "Card CSV";
    default:
      return sourceType;
  }
}

export function formatPaiseForInput(paiseStr: string): string {
  if (!/^\d+$/.test(paiseStr)) {
    return "0.00";
  }
  const v = BigInt(paiseStr);
  const rupees = v / 100n;
  const paise = v % 100n;
  return `${rupees}.${paise.toString().padStart(2, "0")}`;
}

export function formatIstDateTimeParts(isoStr: string): { dateYmd: string; timeHm: string } {
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) {
    return { dateYmd: "", timeHm: "09:00" };
  }
  // IST is fixed UTC+05:30
  const istMs = dt.getTime() + 330 * 60 * 1000;
  const ist = new Date(istMs);
  return {
    dateYmd: ist.toISOString().slice(0, 10),
    timeHm: ist.toISOString().slice(11, 16),
  };
}

export function getEffectiveCandidateView(c: ImportCandidateDto) {
  const effectiveKind = c.editedKind ?? c.detectedKind ?? "EXPENSE";
  return {
    kind: effectiveKind,
    isUnclassified: (c.editedKind ?? c.detectedKind) === null,
    amountPaise: c.editedAmountPaise ?? c.amountPaise,
    occurredAt: c.editedOccurredAt ?? c.occurredAt,
    description:
      c.editedDescription ??
      c.editedMerchant ??
      c.merchant ??
      `Imported ${c.editedKind ?? c.detectedKind ?? c.detectedEventType ?? "Transaction"}`,
    merchant: c.editedMerchant ?? c.merchant,
    notes: c.editedNotes,
  };
}

function parseJsonArraySafe(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function mapCachedCandidateRowToDto(r: {
  id: string;
  batch_id: string;
  source_type: string;
  status: string;
  detected_kind: string;
  detected_event_type?: string;
  edited_event_type?: string | null;
  possible_event_types_json?: string | null;
  amount_paise: string;
  account_last4: string | null;
  source_account_last4?: string | null;
  destination_account_last4?: string | null;
  ambiguous_card_suffixes_json?: string | null;
  bank_code?: string | null;
  bank_name?: string | null;
  card_product_name?: string | null;
  matched_bank_account_id: string | null;
  to_bank_account_id: string | null;
  matched_credit_card_id: string | null;
  discovered_card_id?: string | null;
  suggested_category_id: string | null;
  suggested_category_reason?: string | null;
  original_transaction_id: string | null;
  sender_id: string | null;
  merchant: string | null;
  normalized_merchant?: string | null;
  merchant_kind?: string | null;
  is_opaque_merchant?: number;
  reference_number: string | null;
  occurred_at: string;
  confidence_score: number;
  review_reason?: string | null;
  dedup_hash: string;
  suspected_duplicate_of_id: string | null;
  posted_entry_id: string | null;
  edited_kind: string | null;
  edited_amount_paise: string | null;
  edited_occurred_at: string | null;
  edited_description: string | null;
  edited_merchant: string | null;
  edited_notes: string | null;
  user_corrected: number;
  edited_at: string | null;
  raw_error: string | null;
  pending_sync_action: string | null;
  created_at: string;
  updated_at: string;
}): ImportCandidateDto {
  return {
    id: r.id,
    batchId: r.batch_id,
    sourceType: r.source_type as ImportSourceType,
    status: r.status as ImportCandidateStatus,
    detectedKind:
      r.detected_kind === "UNKNOWN" || !r.detected_kind
        ? null
        : (r.detected_kind as ConfirmableTransactionKind),
    detectedEventType: r.detected_event_type as ImportCandidateDto["detectedEventType"],
    editedEventType: (r.edited_event_type ?? null) as ImportCandidateDto["editedEventType"],
    possibleEventTypes: parseJsonArraySafe(r.possible_event_types_json),
    amountPaise: r.amount_paise,
    accountLast4: r.account_last4,
    sourceAccountLast4: r.source_account_last4 ?? null,
    destinationAccountLast4: r.destination_account_last4 ?? null,
    ambiguousCardSuffixes: parseJsonArraySafe(r.ambiguous_card_suffixes_json),
    bankCode: r.bank_code ?? null,
    bankName: r.bank_name ?? null,
    cardProductName: r.card_product_name ?? null,
    matchedBankAccountId: r.matched_bank_account_id,
    toBankAccountId: r.to_bank_account_id,
    matchedCreditCardId: r.matched_credit_card_id,
    discoveredCardId: r.discovered_card_id ?? null,
    suggestedCategoryId: r.suggested_category_id,
    suggestedCategoryReason: r.suggested_category_reason ?? null,
    originalTransactionId: r.original_transaction_id,
    senderId: r.sender_id,
    merchant: r.merchant,
    normalizedMerchant: r.normalized_merchant ?? null,
    merchantKind: r.merchant_kind ?? null,
    isOpaqueMerchant: r.is_opaque_merchant === 1,
    referenceNumber: r.reference_number,
    occurredAt: r.occurred_at,
    confidenceScore: r.confidence_score,
    reviewReason: r.review_reason ?? null,
    dedupHash: r.dedup_hash,
    suspectedDuplicateOfId: r.suspected_duplicate_of_id,
    postedEntryId: r.posted_entry_id,
    editedKind: r.edited_kind as ConfirmableTransactionKind | null,
    editedAmountPaise: r.edited_amount_paise,
    editedOccurredAt: r.edited_occurred_at,
    editedDescription: r.edited_description,
    editedMerchant: r.edited_merchant,
    editedNotes: r.edited_notes,
    userCorrected: r.user_corrected === 1,
    editedAt: r.edited_at,
    rawError: r.raw_error,
    pendingSyncAction: r.pending_sync_action,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * Queues an offline import candidate edit/approval/ignore/link into sync_outbox
 * and updates local SQLite state while preserving original parser output & dedupHash.
 */
export async function queueOfflineCandidateAction(params: {
  userId: string;
  candidateId: string;
  action: "CONFIRM" | "EDIT" | "REJECT" | "LINK";
  mutationId: string;
  payload: EditCandidatePayload | { existingEntryId: string } | { reason?: string };
  entitiesRepo: LocalEntitiesRepository;
  outbox: OutboxService;
  nowIso?: string;
}): Promise<void> {
  const nowIso = params.nowIso ?? new Date().toISOString();

  if (params.action === "CONFIRM" || params.action === "EDIT") {
    const p = params.payload as EditCandidatePayload;
    const ledgerKind =
      p.eventType === "CREDIT_CARD_PURCHASE" ? "EXPENSE" : (p.eventType ?? p.detectedKind ?? null);

    await params.outbox.enqueue({
      clientMutationId: params.mutationId,
      userId: params.userId,
      mutationType:
        params.action === "CONFIRM" ? "importCandidate.confirm" : "importCandidate.edit",
      entityType: "importCandidate",
      httpMethod: params.action === "CONFIRM" ? "POST" : "PATCH",
      endpoint:
        params.action === "CONFIRM"
          ? `/api/v1/imports/candidates/${encodeURIComponent(params.candidateId)}/confirm`
          : `/api/v1/imports/candidates/${encodeURIComponent(params.candidateId)}`,
      payload: { ...p },
      localEntityId: params.candidateId,
    });

    await params.entitiesRepo.markImportCandidateOfflineAction(params.userId, params.candidateId, {
      pendingSyncAction: params.action,
      editedKind: ledgerKind,
      editedAmountPaise: p.amountPaise ?? null,
      editedOccurredAt: p.occurredAt ?? null,
      editedDescription: p.description ?? null,
      editedMerchant: p.merchant ?? null,
      editedNotes: p.notes ?? null,
      matchedBankAccountId: p.bankAccountId ?? null,
      toBankAccountId: p.toBankAccountId ?? null,
      matchedCreditCardId: p.creditCardId ?? null,
      suggestedCategoryId: p.categoryId ?? null,
      originalTransactionId: p.originalTransactionId ?? null,
      userCorrected: true,
      editedAt: nowIso,
      nowIso,
    });
    return;
  }

  if (params.action === "REJECT") {
    const p = params.payload as { reason?: string };
    await params.outbox.enqueue({
      clientMutationId: params.mutationId,
      userId: params.userId,
      mutationType: "importCandidate.reject",
      entityType: "importCandidate",
      httpMethod: "POST",
      endpoint: `/api/v1/imports/candidates/${encodeURIComponent(params.candidateId)}/reject`,
      payload: { ...p },
      localEntityId: params.candidateId,
    });
    await params.entitiesRepo.markImportCandidateOfflineAction(params.userId, params.candidateId, {
      pendingSyncAction: "REJECT",
      status: "REJECTED",
      nowIso,
    });
    return;
  }

  const linkPayload = params.payload as { existingEntryId: string };
  await params.outbox.enqueue({
    clientMutationId: params.mutationId,
    userId: params.userId,
    mutationType: "importCandidate.link",
    entityType: "importCandidate",
    httpMethod: "POST",
    endpoint: `/api/v1/imports/candidates/${encodeURIComponent(params.candidateId)}/link`,
    payload: linkPayload,
    localEntityId: params.candidateId,
  });
  await params.entitiesRepo.markImportCandidateOfflineAction(params.userId, params.candidateId, {
    pendingSyncAction: "LINK",
    status: "MERGED",
    suspectedDuplicateOfId: linkPayload.existingEntryId,
    nowIso,
  });
}
