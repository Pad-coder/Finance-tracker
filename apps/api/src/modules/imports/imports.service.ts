import { randomUUID } from "node:crypto";
import type {
  ImportBatch,
  ImportCandidate,
  ImportCandidateStatus,
  Prisma,
  PrismaClient,
  TransactionKind,
} from "@prisma/client";
import {
  buildDedupCanonicalString,
  CSV_BANK_PRESETS,
  CsvValidationError,
  mapStorageKindToEditableEvent,
  paiseToString,
  parseCsvTextWithMapping,
  parsePositivePaiseString,
  toIstCalendarDate,
  validateImportCandidateEdit,
  type CsvColumnMapping,
  type EditableImportEventType,
} from "@rupee-ledger/shared";
import {
  ConflictError,
  LedgerInvariantError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error.js";
import { sha256Hex } from "../../common/utils/crypto.js";
import { CreditCardsService } from "../credit-cards/credit-cards.service.js";
import { LedgerService, serializeJournalEntry } from "../ledger/ledger.service.js";
import { ImportsRepository } from "./imports.repository.js";
import type {
  ConfirmCandidateInput,
  CsvCommitInput,
  CsvPreviewInput,
  EditCandidateInput,
  LinkCandidateInput,
  ListBatchesQuery,
  ListCandidatesQuery,
  RejectCandidateInput,
  SmsBatchIngestInput,
} from "./imports.schema.js";
import type {
  CsvPreviewResult,
  CsvPreviewRowResult,
  SerializedImportBatch,
  SerializedImportCandidate,
} from "./imports.types.js";

function serializeBatch(b: ImportBatch): SerializedImportBatch {
  return {
    id: b.id,
    sourceType: b.sourceType,
    status: b.status,
    fileName: b.fileName,
    bankPreset: b.bankPreset,
    totalRows: b.totalRows,
    stagedCount: b.stagedCount,
    duplicateCount: b.duplicateCount,
    failedCount: b.failedCount,
    errorSummaryJson: b.errorSummaryJson,
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  };
}

function serializeCandidate(c: ImportCandidate): SerializedImportCandidate {
  return {
    id: c.id,
    batchId: c.batchId,
    sourceType: c.sourceType,
    status: c.status,
    detectedKind: c.detectedKind,
    amountPaise: paiseToString(c.amountPaise),
    accountLast4: c.accountLast4,
    matchedBankAccountId: c.matchedBankAccountId,
    toBankAccountId: c.toBankAccountId,
    matchedCreditCardId: c.matchedCreditCardId,
    suggestedCategoryId: c.suggestedCategoryId,
    originalTransactionId: c.originalTransactionId,
    senderId: c.senderId,
    merchant: c.merchant,
    referenceNumber: c.referenceNumber,
    occurredAt: c.occurredAt.toISOString(),
    confidenceScore: c.confidenceScore,
    dedupHash: c.dedupHash,
    suspectedDuplicateOfId: c.suspectedDuplicateOfId,
    postedEntryId: c.postedEntryId,
    editedKind: c.editedKind,
    editedAmountPaise: c.editedAmountPaise !== null ? paiseToString(c.editedAmountPaise) : null,
    editedOccurredAt: c.editedOccurredAt ? c.editedOccurredAt.toISOString() : null,
    editedDescription: c.editedDescription,
    editedMerchant: c.editedMerchant,
    editedNotes: c.editedNotes,
    userCorrected: c.userCorrected,
    editedAt: c.editedAt ? c.editedAt.toISOString() : null,
    rawError: c.rawError,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export class ImportsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly repo: ImportsRepository,
    private readonly ledgerService: LedgerService,
    private readonly creditCardsService?: CreditCardsService,
  ) {}

  private computeServerDedupHash(params: {
    userId: string;
    sourceType: "ANDROID_SMS" | "SHARE_TEXT" | "CSV_BANK" | "CSV_CREDIT_CARD";
    amountPaise: bigint;
    accountLast4?: string | null;
    detectedKind: "EXPENSE" | "INCOME" | "REFUND" | "CC_PAYMENT" | "TRANSFER";
    referenceNumber?: string | null;
    occurredAt: Date;
    merchant?: string | null;
  }): string {
    const canonical = buildDedupCanonicalString(params);
    return sha256Hex(canonical);
  }

  private async matchInstrumentByLast4(
    tx: Prisma.TransactionClient,
    userId: string,
    last4: string | null | undefined,
  ): Promise<{
    bankAccountId: string | null;
    creditCardId: string | null;
    ledgerAccountId: string | null;
  }> {
    if (!last4) {
      return { bankAccountId: null, creditCardId: null, ledgerAccountId: null };
    }
    const [bank, card] = await Promise.all([
      tx.bankAccount.findFirst({
        where: { userId, last4, isArchived: false },
        select: { id: true, ledgerAccountId: true },
      }),
      tx.creditCard.findFirst({
        where: { userId, last4, isArchived: false },
        select: { id: true, ledgerAccountId: true },
      }),
    ]);

    if (card && !bank) {
      return { bankAccountId: null, creditCardId: card.id, ledgerAccountId: card.ledgerAccountId };
    }
    if (bank) {
      return { bankAccountId: bank.id, creditCardId: null, ledgerAccountId: bank.ledgerAccountId };
    }
    return { bankAccountId: null, creditCardId: null, ledgerAccountId: null };
  }

  async ingestSmsBatch(
    userId: string,
    input: SmsBatchIngestInput,
    idempotencyKey?: string,
  ): Promise<{
    batch: SerializedImportBatch;
    candidates: SerializedImportCandidate[];
    replayed: boolean;
  }> {
    const res = await this.ledgerService.runIdempotent({
      userId,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/imports/sms/batch",
      requestBody: input,
      execute: async (tx) => {
        const batch = await tx.importBatch.create({
          data: {
            id: randomUUID(),
            userId,
            sourceType: input.candidates[0]?.sourceType ?? "ANDROID_SMS",
            status: "COMPLETED",
            totalRows: input.candidates.length,
            idempotencyKey: idempotencyKey ?? null,
          },
        });

        let stagedCount = 0;
        let duplicateCount = 0;
        const createdCandidates: ImportCandidate[] = [];

        for (const item of input.candidates) {
          const amountPaise = parsePositivePaiseString(item.amountPaise);
          const occurredAt = new Date(item.occurredAt);
          const normalizedRef = item.referenceNumber?.trim().toUpperCase() || null;

          const dedupHash =
            item.dedupHash?.toLowerCase() ??
            this.computeServerDedupHash({
              userId,
              sourceType: item.sourceType,
              amountPaise,
              accountLast4: item.accountLast4 ?? null,
              detectedKind: item.detectedKind,
              referenceNumber: normalizedRef,
              occurredAt,
              merchant: item.merchant ?? null,
            });

          const matched = await this.matchInstrumentByLast4(tx, userId, item.accountLast4);

          // Layer 2: deterministic dedupHash uniqueness
          const existingHash = await this.repo.findCandidateByDedupHash(tx, userId, dedupHash);
          if (existingHash) {
            duplicateCount += 1;
            continue;
          }

          let status: ImportCandidateStatus =
            item.confidenceScore < 70 ? "NEEDS_REVIEW" : "PENDING";
          let suspectedDuplicateOfId: string | null = null;

          // Layer 1: exact UTR/reference match
          if (normalizedRef) {
            const refMatch = await this.repo.findExactReferenceMatch(tx, userId, normalizedRef);
            if (refMatch.entryId || refMatch.candidateId) {
              status = "DUPLICATE_EXACT";
              suspectedDuplicateOfId = refMatch.entryId;
              duplicateCount += 1;
            }
          }

          // Layer 3: conservative ±48h fuzzy heuristic (never auto-merged)
          if (status !== "DUPLICATE_EXACT") {
            const fuzzyEntryId = await this.repo.findFuzzyDuplicateEntry(tx, {
              userId,
              amountPaise,
              occurredAt,
              ledgerAccountId: matched.ledgerAccountId,
            });
            if (fuzzyEntryId) {
              status = "POSSIBLE_DUPLICATE";
              suspectedDuplicateOfId = fuzzyEntryId;
            }
          }

          const created = await tx.importCandidate.create({
            data: {
              id: randomUUID(),
              userId,
              batchId: batch.id,
              sourceType: item.sourceType,
              status,
              detectedKind: item.detectedKind,
              amountPaise,
              accountLast4: item.accountLast4 ?? null,
              matchedBankAccountId: matched.bankAccountId,
              matchedCreditCardId: matched.creditCardId,
              senderId: item.senderId ?? null,
              merchant: item.merchant ?? null,
              referenceNumber: normalizedRef,
              occurredAt,
              confidenceScore: item.confidenceScore,
              dedupHash,
              suspectedDuplicateOfId,
            },
          });

          createdCandidates.push(created);
          if (status !== "DUPLICATE_EXACT") {
            stagedCount += 1;
          }
        }

        const updatedBatch = await tx.importBatch.update({
          where: { id: batch.id },
          data: { stagedCount, duplicateCount },
        });

        await tx.auditLog.create({
          data: {
            userId,
            action: "SMS_BATCH_STAGED",
            entityType: "ImportBatch",
            entityId: updatedBatch.id,
            metadata: {
              totalRows: updatedBatch.totalRows,
              stagedCount,
              duplicateCount,
            },
          },
        });

        return {
          statusCode: 201,
          payload: {
            batch: serializeBatch(updatedBatch),
            candidates: createdCandidates.map(serializeCandidate),
          },
        };
      },
    });

    return {
      ...res.payload,
      replayed: res.replayed,
    };
  }

  private resolveCsvMapping(input: CsvPreviewInput): {
    mapping: CsvColumnMapping;
    dateFormat: "DD/MM/YYYY" | "DD-MM-YYYY" | "DD/MM/YY" | "YYYY-MM-DD" | "AUTO";
  } {
    if (input.bankPreset && input.bankPreset !== "CUSTOM") {
      const preset = CSV_BANK_PRESETS[input.bankPreset];
      return {
        mapping: input.columnMapping ?? preset.mapping,
        dateFormat: input.dateFormat ?? preset.dateFormat,
      };
    }
    if (!input.columnMapping) {
      throw new ValidationError("columnMapping is required for CUSTOM CSV imports.");
    }
    return {
      mapping: input.columnMapping,
      dateFormat: input.dateFormat ?? "AUTO",
    };
  }

  private async evaluateCsvPreview(
    tx: Prisma.TransactionClient,
    userId: string,
    input: CsvPreviewInput,
  ): Promise<
    CsvPreviewResult & { targetLedgerAccountId: string | null; targetLast4: string | null }
  > {
    let targetLedgerAccountId: string | null = null;
    let targetLast4: string | null = null;

    if (input.targetBankAccountId) {
      const bank = await tx.bankAccount.findFirst({
        where: { id: input.targetBankAccountId, userId },
        select: { id: true, ledgerAccountId: true, last4: true, isArchived: true },
      });
      if (!bank) {
        throw new NotFoundError("Target bank account not found.");
      }
      if (bank.isArchived) {
        throw new ConflictError(
          "ACCOUNT_ARCHIVED",
          "Archived account cannot be targeted for import.",
        );
      }
      targetLedgerAccountId = bank.ledgerAccountId;
      targetLast4 = bank.last4;
    } else if (input.targetCreditCardId) {
      const card = await tx.creditCard.findFirst({
        where: { id: input.targetCreditCardId, userId },
        select: { id: true, ledgerAccountId: true, last4: true, isArchived: true },
      });
      if (!card) {
        throw new NotFoundError("Target credit card not found.");
      }
      if (card.isArchived) {
        throw new ConflictError(
          "ACCOUNT_ARCHIVED",
          "Archived credit card cannot be targeted for import.",
        );
      }
      targetLedgerAccountId = card.ledgerAccountId;
      targetLast4 = card.last4;
    }

    const { mapping, dateFormat } = this.resolveCsvMapping(input);
    let parsed;
    try {
      parsed = parseCsvTextWithMapping(input.csvContent, mapping, { dateFormat });
    } catch (err) {
      if (err instanceof CsvValidationError) {
        throw new ValidationError(err.message, { code: err.code });
      }
      throw err;
    }

    const rows: CsvPreviewRowResult[] = [];
    let readyCount = 0;
    let duplicateExactCount = 0;
    let possibleDuplicateCount = 0;

    for (const row of parsed.validRows) {
      const detectedKind: "EXPENSE" | "INCOME" = row.direction === "DEBIT" ? "EXPENSE" : "INCOME";
      const occurredAt = new Date(`${row.dateIso}T09:00:00.000Z`);
      const normalizedRef = row.referenceNumber?.trim().toUpperCase() || null;

      const dedupHash = this.computeServerDedupHash({
        userId,
        sourceType: input.sourceType,
        amountPaise: row.amountPaise,
        accountLast4: targetLast4,
        detectedKind,
        referenceNumber: normalizedRef,
        occurredAt,
        merchant: row.description,
      });

      let status: CsvPreviewRowResult["status"] = "READY";
      let suspectedDuplicateOfId: string | null = null;

      const existingHash = await this.repo.findCandidateByDedupHash(tx, userId, dedupHash);
      if (existingHash) {
        status = "DUPLICATE_EXACT";
      } else if (normalizedRef) {
        const refMatch = await this.repo.findExactReferenceMatch(tx, userId, normalizedRef);
        if (refMatch.entryId || refMatch.candidateId) {
          status = "DUPLICATE_EXACT";
          suspectedDuplicateOfId = refMatch.entryId;
        }
      }

      if (status === "READY") {
        const fuzzyId = await this.repo.findFuzzyDuplicateEntry(tx, {
          userId,
          amountPaise: row.amountPaise,
          occurredAt,
          ledgerAccountId: targetLedgerAccountId,
        });
        if (fuzzyId) {
          status = "POSSIBLE_DUPLICATE";
          suspectedDuplicateOfId = fuzzyId;
        }
      }

      if (status === "READY") readyCount += 1;
      else if (status === "DUPLICATE_EXACT") duplicateExactCount += 1;
      else possibleDuplicateCount += 1;

      rows.push({
        rowIndex: row.rowIndex,
        dateIso: row.dateIso,
        description: row.description,
        referenceNumber: normalizedRef,
        amountPaise: paiseToString(row.amountPaise),
        direction: row.direction,
        detectedKind,
        formulaSanitized: row.formulaSanitized,
        status,
        dedupHash,
        suspectedDuplicateOfId,
      });
    }

    return {
      sourceType: input.sourceType,
      bankPreset: input.bankPreset ?? null,
      totalRows: parsed.totalDataRows,
      readyCount,
      duplicateExactCount,
      possibleDuplicateCount,
      invalidCount: parsed.errors.length,
      rows,
      errors: parsed.errors,
      targetLedgerAccountId,
      targetLast4,
    };
  }

  async previewCsv(userId: string, input: CsvPreviewInput): Promise<CsvPreviewResult> {
    const evalResult = await this.prisma.$transaction((tx) =>
      this.evaluateCsvPreview(tx, userId, input),
    );
    const {
      targetLedgerAccountId: _omitLedger,
      targetLast4: _omitLast4,
      ...publicResult
    } = evalResult;
    void _omitLedger;
    void _omitLast4;
    return publicResult;
  }

  async commitCsv(
    userId: string,
    input: CsvCommitInput,
    idempotencyKey?: string,
  ): Promise<{
    batch: SerializedImportBatch;
    candidates: SerializedImportCandidate[];
    replayed: boolean;
  }> {
    const res = await this.ledgerService.runIdempotent({
      userId,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/imports/csv/commit",
      requestBody: input,
      execute: async (tx) => {
        const preview = await this.evaluateCsvPreview(tx, userId, input);
        const batch = await tx.importBatch.create({
          data: {
            id: randomUUID(),
            userId,
            sourceType: input.sourceType,
            status: preview.invalidCount > 0 ? "PARTIAL_FAILED" : "COMPLETED",
            fileName: input.fileName ?? null,
            bankPreset: input.bankPreset ?? null,
            totalRows: preview.totalRows,
            stagedCount: 0,
            duplicateCount: 0,
            failedCount: preview.invalidCount,
            errorSummaryJson: preview.errors.length > 0 ? preview.errors : undefined,
            idempotencyKey: idempotencyKey ?? null,
          },
        });

        let stagedCount = 0;
        let duplicateCount = 0;
        const createdCandidates: ImportCandidate[] = [];

        for (const row of preview.rows) {
          if (row.status === "DUPLICATE_EXACT") {
            duplicateCount += 1;
            continue;
          }

          const existingHash = await this.repo.findCandidateByDedupHash(tx, userId, row.dedupHash);
          if (existingHash) {
            duplicateCount += 1;
            continue;
          }

          const status: ImportCandidateStatus =
            row.status === "POSSIBLE_DUPLICATE" ? "POSSIBLE_DUPLICATE" : "PENDING";

          const created = await tx.importCandidate.create({
            data: {
              id: randomUUID(),
              userId,
              batchId: batch.id,
              sourceType: input.sourceType,
              status,
              detectedKind: row.detectedKind,
              amountPaise: parsePositivePaiseString(row.amountPaise),
              accountLast4: preview.targetLast4,
              matchedBankAccountId: input.targetBankAccountId ?? null,
              matchedCreditCardId: input.targetCreditCardId ?? null,
              merchant: row.description.slice(0, 120),
              referenceNumber: row.referenceNumber,
              occurredAt: new Date(`${row.dateIso}T09:00:00.000Z`),
              confidenceScore: status === "POSSIBLE_DUPLICATE" ? 60 : 85,
              dedupHash: row.dedupHash,
              suspectedDuplicateOfId: row.suspectedDuplicateOfId,
            },
          });

          createdCandidates.push(created);
          stagedCount += 1;
        }

        const updatedBatch = await tx.importBatch.update({
          where: { id: batch.id },
          data: { stagedCount, duplicateCount },
        });

        await tx.auditLog.create({
          data: {
            userId,
            action: "IMPORT_BATCH_COMMITTED",
            entityType: "ImportBatch",
            entityId: updatedBatch.id,
            metadata: {
              sourceType: updatedBatch.sourceType,
              totalRows: updatedBatch.totalRows,
              stagedCount,
              duplicateCount,
              failedCount: updatedBatch.failedCount,
            },
          },
        });

        return {
          statusCode: 201,
          payload: {
            batch: serializeBatch(updatedBatch),
            candidates: createdCandidates.map(serializeCandidate),
          },
        };
      },
    });

    return {
      ...res.payload,
      replayed: res.replayed,
    };
  }

  async listBatches(userId: string, query: ListBatchesQuery) {
    const result = await this.repo.listBatches(userId, query.page, query.limit);
    return {
      items: result.items.map(serializeBatch),
      pagination: { page: query.page, limit: query.limit, total: result.total },
    };
  }

  async getBatchById(userId: string, batchId: string) {
    const batch = await this.repo.findBatchById(userId, batchId);
    if (!batch) {
      throw new NotFoundError("Import batch not found.");
    }
    return {
      ...serializeBatch(batch),
      candidates: batch.candidates.map(serializeCandidate),
    };
  }

  async listCandidates(userId: string, query: ListCandidatesQuery) {
    const result = await this.repo.listCandidates(userId, query);
    return {
      items: result.items.map(serializeCandidate),
      pagination: { page: query.page, limit: query.limit, total: result.total },
    };
  }

  private async resolveAndValidateCandidateEdit(
    tx: Prisma.TransactionClient,
    userId: string,
    candidate: ImportCandidate,
    input: EditCandidateInput,
  ) {
    const baseKind = candidate.editedKind ?? candidate.detectedKind;
    const targetStorageKind = input.detectedKind ?? baseKind;

    let bankAccountId: string | null =
      input.bankAccountId !== undefined ? input.bankAccountId : candidate.matchedBankAccountId;
    let creditCardId: string | null =
      input.creditCardId !== undefined ? input.creditCardId : candidate.matchedCreditCardId;
    let toBankAccountId: string | null =
      input.toBankAccountId !== undefined ? input.toBankAccountId : candidate.toBankAccountId;
    let categoryId: string | null =
      input.categoryId !== undefined ? input.categoryId : candidate.suggestedCategoryId;
    let originalTransactionId: string | null =
      input.originalTransactionId !== undefined
        ? input.originalTransactionId
        : candidate.originalTransactionId;

    // Preserve Phase 5.2 implicit instrument switching when only one ID is passed for non-repayment kinds
    if (input.eventType === undefined && targetStorageKind !== "CC_PAYMENT") {
      if (input.bankAccountId && input.creditCardId === undefined) {
        creditCardId = null;
      } else if (input.creditCardId && input.bankAccountId === undefined) {
        bankAccountId = null;
      }
    }

    const eventType: EditableImportEventType =
      input.eventType ??
      (input.detectedKind === "EXPENSE" && creditCardId && !bankAccountId
        ? "CREDIT_CARD_PURCHASE"
        : mapStorageKindToEditableEvent(
            targetStorageKind,
            Boolean(creditCardId && !bankAccountId),
          ));

    // Automatically clear irrelevant association fields when caller explicitly changes eventType
    if (input.eventType === "CREDIT_CARD_PURCHASE" && input.bankAccountId === undefined) {
      bankAccountId = null;
    }
    if (
      (input.eventType === "EXPENSE" || input.eventType === "INCOME") &&
      input.creditCardId === undefined
    ) {
      creditCardId = null;
    }
    if (input.eventType === "TRANSFER" || input.eventType === "CC_PAYMENT") {
      if (input.categoryId === undefined) {
        categoryId = null;
      }
    }
    if (input.eventType !== "TRANSFER" && input.toBankAccountId === undefined) {
      toBankAccountId = null;
    }
    if (
      input.eventType !== "REFUND" &&
      input.eventType !== "REVERSAL" &&
      input.originalTransactionId === undefined
    ) {
      originalTransactionId = null;
    }

    const effectiveAmountPaiseStr =
      input.amountPaise ?? paiseToString(candidate.editedAmountPaise ?? candidate.amountPaise);
    const effectiveOccurredAt =
      input.occurredAt ?? (candidate.editedOccurredAt ?? candidate.occurredAt).toISOString();
    const effectiveDescription =
      input.description ??
      candidate.editedDescription ??
      input.merchant ??
      candidate.editedMerchant ??
      candidate.merchant ??
      `Imported ${targetStorageKind}`;
    const effectiveMerchant =
      input.merchant !== undefined
        ? input.merchant
        : (candidate.editedMerchant ?? candidate.merchant);
    const effectiveNotes = input.notes !== undefined ? input.notes : candidate.editedNotes;

    let categoryKind: "EXPENSE" | "INCOME" | null = null;
    if (categoryId) {
      const cat = await tx.category.findFirst({
        where: { id: categoryId, userId },
        select: { id: true, kind: true, isArchived: true },
      });
      if (!cat) {
        throw new NotFoundError("Category not found.");
      }
      if (cat.isArchived) {
        throw new ConflictError("CATEGORY_ARCHIVED", "Archived category cannot be used.");
      }
      if (cat.kind !== "EXPENSE" && cat.kind !== "INCOME") {
        throw new ValidationError("Selected category cannot be used for imported transactions.");
      }
      categoryKind = cat.kind;
    }

    const validation = validateImportCandidateEdit({
      eventType,
      amountInput: effectiveAmountPaiseStr,
      amountIsPaise: true,
      description: effectiveDescription,
      merchant: effectiveMerchant,
      occurredAtIso: effectiveOccurredAt,
      bankAccountId,
      toBankAccountId,
      creditCardId,
      categoryId,
      categoryKind,
      originalTransactionId,
      notes: effectiveNotes,
    });

    if (!validation.valid) {
      throw new ValidationError(validation.message, validation.errors);
    }

    const norm = validation.normalized;
    const editedAmountPaise = parsePositivePaiseString(norm.amountPaise);
    const editedOccurredAt = new Date(norm.occurredAtIso);

    const hasCorrection =
      candidate.userCorrected ||
      norm.ledgerKind !== candidate.detectedKind ||
      editedAmountPaise !== candidate.amountPaise ||
      editedOccurredAt.getTime() !== candidate.occurredAt.getTime() ||
      (norm.merchant ?? null) !== (candidate.merchant ?? null) ||
      input.description !== undefined ||
      input.notes !== undefined ||
      input.toBankAccountId !== undefined ||
      input.originalTransactionId !== undefined ||
      input.eventType !== undefined ||
      input.categoryId !== undefined ||
      input.bankAccountId !== undefined ||
      input.creditCardId !== undefined;

    return {
      eventType: norm.eventType,
      ledgerKind: norm.ledgerKind as TransactionKind,
      amountPaise: editedAmountPaise,
      occurredAt: editedOccurredAt,
      description: norm.description,
      merchant: norm.merchant,
      notes: norm.notes,
      bankAccountId: norm.bankAccountId,
      toBankAccountId: norm.toBankAccountId,
      creditCardId: norm.creditCardId,
      categoryId: norm.categoryId,
      originalTransactionId: norm.originalTransactionId,
      hasCorrection,
    };
  }

  async editCandidate(userId: string, candidateId: string, input: EditCandidateInput) {
    return this.prisma.$transaction(async (tx) => {
      const candidate = await this.repo.lockCandidateForUpdate(tx, userId, candidateId);
      if (!candidate) {
        throw new NotFoundError("Import candidate not found.");
      }
      if (
        candidate.status === "POSTED" ||
        candidate.status === "MERGED" ||
        candidate.status === "REJECTED" ||
        candidate.status === "DUPLICATE_EXACT"
      ) {
        throw new ConflictError(
          "CANDIDATE_ALREADY_FINALIZED",
          `Cannot edit an import candidate that is already ${candidate.status}.`,
        );
      }

      const resolved = await this.resolveAndValidateCandidateEdit(tx, userId, candidate, input);

      // Verify ownership of referenced accounts/cards/original entry on edit as well
      if (resolved.bankAccountId) {
        const bank = await tx.bankAccount.findFirst({
          where: { id: resolved.bankAccountId, userId },
          select: { id: true, isArchived: true },
        });
        if (!bank) throw new NotFoundError("Bank account not found.");
        if (bank.isArchived) {
          throw new ConflictError("ACCOUNT_ARCHIVED", "Archived bank account cannot be used.");
        }
      }
      if (resolved.toBankAccountId) {
        const dst = await tx.bankAccount.findFirst({
          where: { id: resolved.toBankAccountId, userId },
          select: { id: true, isArchived: true },
        });
        if (!dst) throw new NotFoundError("Destination bank account not found.");
        if (dst.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived destination account cannot be used.",
          );
        }
      }
      if (resolved.creditCardId) {
        const card = await tx.creditCard.findFirst({
          where: { id: resolved.creditCardId, userId },
          select: { id: true, isArchived: true },
        });
        if (!card) throw new NotFoundError("Credit card not found.");
        if (card.isArchived) {
          throw new ConflictError("ACCOUNT_ARCHIVED", "Archived credit card cannot be used.");
        }
      }
      if (resolved.originalTransactionId) {
        const orig = await tx.journalEntry.findFirst({
          where: { id: resolved.originalTransactionId, userId },
          select: { id: true },
        });
        if (!orig) throw new NotFoundError("Original transaction not found.");
      }

      const now = new Date();
      const updated = await tx.importCandidate.update({
        where: { id: candidate.id },
        data: {
          // Original parser fields (detectedKind, amountPaise, occurredAt, merchant, referenceNumber, dedupHash) remain UNCHANGED
          editedKind: resolved.ledgerKind,
          editedAmountPaise: resolved.amountPaise,
          editedOccurredAt: resolved.occurredAt,
          editedDescription: resolved.description,
          editedMerchant: resolved.merchant,
          editedNotes: resolved.notes,
          matchedBankAccountId: resolved.bankAccountId,
          toBankAccountId: resolved.toBankAccountId,
          matchedCreditCardId: resolved.creditCardId,
          suggestedCategoryId: resolved.categoryId,
          originalTransactionId: resolved.originalTransactionId,
          userCorrected: true,
          editedAt: now,
        },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "IMPORT_CANDIDATE_EDITED",
          entityType: "ImportCandidate",
          entityId: updated.id,
          metadata: {
            original: {
              detectedKind: candidate.detectedKind,
              amountPaise: paiseToString(candidate.amountPaise),
              occurredAt: candidate.occurredAt.toISOString(),
              merchant: candidate.merchant,
              referenceNumber: candidate.referenceNumber,
            },
            edited: {
              eventType: resolved.eventType,
              editedKind: resolved.ledgerKind,
              editedAmountPaise: paiseToString(resolved.amountPaise),
              editedOccurredAt: resolved.occurredAt.toISOString(),
              editedDescription: resolved.description,
              editedMerchant: resolved.merchant,
              bankAccountId: resolved.bankAccountId,
              toBankAccountId: resolved.toBankAccountId,
              creditCardId: resolved.creditCardId,
              categoryId: resolved.categoryId,
              originalTransactionId: resolved.originalTransactionId,
            },
          },
        },
      });

      return serializeCandidate(updated);
    });
  }

  async confirmCandidate(
    userId: string,
    candidateId: string,
    input: ConfirmCandidateInput,
    idempotencyKey?: string,
  ) {
    const res = await this.ledgerService.runIdempotent({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/imports/candidates/${candidateId}/confirm`,
      requestBody: input,
      execute: async (tx) => {
        const candidate = await this.repo.lockCandidateForUpdate(tx, userId, candidateId);
        if (!candidate) {
          throw new NotFoundError("Import candidate not found.");
        }
        if (
          candidate.status === "POSTED" ||
          candidate.status === "MERGED" ||
          candidate.status === "REJECTED" ||
          candidate.status === "DUPLICATE_EXACT"
        ) {
          throw new ConflictError(
            "CANDIDATE_ALREADY_FINALIZED",
            `Import candidate is already ${candidate.status}.`,
          );
        }

        const resolved = await this.resolveAndValidateCandidateEdit(tx, userId, candidate, input);
        const kind = resolved.ledgerKind;
        const entryIdempotencyKey = idempotencyKey ?? `import-cand:${candidate.id}`;
        let entry;

        if (resolved.eventType === "CREDIT_CARD_PURCHASE") {
          if (!resolved.creditCardId || !resolved.categoryId) {
            throw new ValidationError(
              "creditCardId and categoryId are required for card purchase.",
            );
          }
          if (this.creditCardsService) {
            entry = await this.creditCardsService.recordPurchaseInTx(tx, {
              userId,
              creditCardId: resolved.creditCardId,
              categoryId: resolved.categoryId,
              amountPaise: resolved.amountPaise,
              occurredAt: resolved.occurredAt,
              description: resolved.description,
              merchant: resolved.merchant,
              notes: resolved.notes,
              referenceNumber: candidate.referenceNumber ?? null,
              idempotencyKey: entryIdempotencyKey,
            });
          } else {
            const [card, cat] = await Promise.all([
              tx.creditCard.findFirst({
                where: { id: resolved.creditCardId, userId },
                select: { ledgerAccountId: true, isArchived: true },
              }),
              tx.category.findFirst({
                where: { id: resolved.categoryId, userId },
                select: { ledgerAccountId: true },
              }),
            ]);
            if (!card) throw new NotFoundError("Credit card not found.");
            if (card.isArchived)
              throw new ConflictError("ACCOUNT_ARCHIVED", "Credit card archived.");
            if (!cat) throw new NotFoundError("Category not found.");
            entry = await this.ledgerService.postEntryInTx(tx, {
              userId,
              kind: "EXPENSE",
              occurredAt: resolved.occurredAt,
              description: resolved.description,
              merchant: resolved.merchant,
              notes: resolved.notes,
              referenceNumber: candidate.referenceNumber ?? undefined,
              idempotencyKey: entryIdempotencyKey,
              lines: [
                {
                  ledgerAccountId: cat.ledgerAccountId,
                  direction: "DEBIT",
                  amountPaise: resolved.amountPaise,
                },
                {
                  ledgerAccountId: card.ledgerAccountId,
                  direction: "CREDIT",
                  amountPaise: resolved.amountPaise,
                },
              ],
            });
          }
        } else if (kind === "EXPENSE" || kind === "INCOME") {
          if (!resolved.bankAccountId || !resolved.categoryId) {
            throw new ValidationError("bankAccountId and categoryId are required.");
          }
          const [bank, cat] = await Promise.all([
            tx.bankAccount.findFirst({
              where: { id: resolved.bankAccountId, userId },
              select: { id: true, ledgerAccountId: true, isArchived: true },
            }),
            tx.category.findFirst({
              where: { id: resolved.categoryId, userId },
              select: { id: true, ledgerAccountId: true, isArchived: true },
            }),
          ]);
          if (!bank) throw new NotFoundError("Bank account not found.");
          if (bank.isArchived) {
            throw new ConflictError("ACCOUNT_ARCHIVED", "Archived bank account cannot be used.");
          }
          if (!cat) throw new NotFoundError("Category not found.");
          if (cat.isArchived) {
            throw new ConflictError("CATEGORY_ARCHIVED", "Archived category cannot be used.");
          }

          entry = await this.ledgerService.postEntryInTx(tx, {
            userId,
            kind,
            occurredAt: resolved.occurredAt,
            description: resolved.description,
            merchant: resolved.merchant,
            notes: resolved.notes,
            referenceNumber: candidate.referenceNumber ?? undefined,
            idempotencyKey: entryIdempotencyKey,
            lines:
              kind === "INCOME"
                ? [
                    {
                      ledgerAccountId: bank.ledgerAccountId,
                      direction: "DEBIT",
                      amountPaise: resolved.amountPaise,
                    },
                    {
                      ledgerAccountId: cat.ledgerAccountId,
                      direction: "CREDIT",
                      amountPaise: resolved.amountPaise,
                    },
                  ]
                : [
                    {
                      ledgerAccountId: cat.ledgerAccountId,
                      direction: "DEBIT",
                      amountPaise: resolved.amountPaise,
                    },
                    {
                      ledgerAccountId: bank.ledgerAccountId,
                      direction: "CREDIT",
                      amountPaise: resolved.amountPaise,
                    },
                  ],
          });
        } else if (kind === "REFUND") {
          let instrumentLedgerId: string;
          let refundCardId: string | null = null;
          if (resolved.creditCardId) {
            const card = await tx.creditCard.findFirst({
              where: { id: resolved.creditCardId, userId },
              select: { id: true, ledgerAccountId: true, isArchived: true },
            });
            if (!card) throw new NotFoundError("Credit card not found.");
            if (card.isArchived) {
              throw new ConflictError("ACCOUNT_ARCHIVED", "Archived credit card cannot be used.");
            }
            instrumentLedgerId = card.ledgerAccountId;
            refundCardId = card.id;
          } else if (resolved.bankAccountId) {
            const bank = await tx.bankAccount.findFirst({
              where: { id: resolved.bankAccountId, userId },
              select: { id: true, ledgerAccountId: true, isArchived: true },
            });
            if (!bank) throw new NotFoundError("Bank account not found.");
            if (bank.isArchived) {
              throw new ConflictError("ACCOUNT_ARCHIVED", "Archived bank account cannot be used.");
            }
            instrumentLedgerId = bank.ledgerAccountId;
          } else {
            throw new ValidationError("Provide bankAccountId or creditCardId for a refund.");
          }

          let expenseLedgerAccountId: string;
          let linkedRefundForId: string | undefined;

          if (resolved.originalTransactionId) {
            const original = await tx.journalEntry.findFirst({
              where: { id: resolved.originalTransactionId, userId },
              select: { id: true, kind: true },
            });
            if (!original) throw new NotFoundError("Original expense transaction not found.");
            if (original.kind !== "EXPENSE") {
              throw new ValidationError("Refunds can only be linked to an EXPENSE transaction.");
            }
            const expenseLine = await tx.journalLine.findFirst({
              where: {
                userId,
                journalEntryId: original.id,
                direction: "DEBIT",
                ledgerAccount: { type: "EXPENSE" },
              },
              select: { ledgerAccountId: true, amountPaise: true },
            });
            if (!expenseLine) {
              throw new LedgerInvariantError(
                "INVALID_ORIGINAL_EXPENSE",
                "Original expense transaction has no EXPENSE debit line.",
              );
            }
            const refundAgg = await tx.$queryRaw<Array<{ refundedPaise: bigint }>>`
              SELECT COALESCE(SUM(jl."amountPaise"), 0)::bigint AS "refundedPaise"
              FROM "JournalEntry" je
              INNER JOIN "JournalLine" jl
                ON jl."journalEntryId" = je.id AND jl."userId" = je."userId"
              INNER JOIN "LedgerAccount" la
                ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
              LEFT JOIN "JournalEntry" rev
                ON rev."reversesEntryId" = je.id AND rev."userId" = je."userId"
              WHERE je."userId" = ${userId}::uuid
                AND je."linkedRefundForId" = ${original.id}::uuid
                AND je.kind = 'REFUND'
                AND rev.id IS NULL
                AND la.type = 'EXPENSE'
                AND jl.direction = 'CREDIT'
            `;
            const alreadyRefunded = refundAgg[0]?.refundedPaise ?? 0n;
            if (alreadyRefunded + resolved.amountPaise > expenseLine.amountPaise) {
              throw new ConflictError(
                "REFUND_EXCEEDS_ORIGINAL",
                "Cumulative refund amount cannot exceed the original expense amount.",
              );
            }
            expenseLedgerAccountId = expenseLine.ledgerAccountId;
            linkedRefundForId = original.id;
          } else if (resolved.categoryId) {
            const cat = await tx.category.findFirst({
              where: { id: resolved.categoryId, userId },
              select: { ledgerAccountId: true, isArchived: true },
            });
            if (!cat) throw new NotFoundError("Category not found.");
            if (cat.isArchived) {
              throw new ConflictError("CATEGORY_ARCHIVED", "Archived category cannot be used.");
            }
            expenseLedgerAccountId = cat.ledgerAccountId;
          } else {
            throw new ValidationError("Provide categoryId or originalTransactionId for a refund.");
          }

          entry = await this.ledgerService.postEntryInTx(tx, {
            userId,
            kind: "REFUND",
            occurredAt: resolved.occurredAt,
            description: resolved.description,
            merchant: resolved.merchant,
            notes: resolved.notes,
            referenceNumber: candidate.referenceNumber ?? undefined,
            linkedRefundForId,
            idempotencyKey: entryIdempotencyKey,
            lines: [
              {
                ledgerAccountId: instrumentLedgerId,
                direction: "DEBIT",
                amountPaise: resolved.amountPaise,
              },
              {
                ledgerAccountId: expenseLedgerAccountId,
                direction: "CREDIT",
                amountPaise: resolved.amountPaise,
              },
            ],
          });

          if (refundCardId && this.creditCardsService) {
            await this.creditCardsService.allocateSettlementInTx(tx, {
              userId,
              creditCardId: refundCardId,
              journalEntryId: entry.id,
              settlementAmountPaise: resolved.amountPaise,
              settlementKind: "CREDIT",
              maxCycleEndDateInclusive: entry.postedDateIst,
              todayIst: toIstCalendarDate(new Date()),
            });
          }
        } else if (kind === "CC_PAYMENT" || kind === "TRANSFER") {
          if (!resolved.bankAccountId) {
            throw new ValidationError("bankAccountId is required.");
          }
          const srcBank = await tx.bankAccount.findFirst({
            where: { id: resolved.bankAccountId, userId },
            select: { id: true, ledgerAccountId: true, isArchived: true },
          });
          if (!srcBank) throw new NotFoundError("Source bank account not found.");
          if (srcBank.isArchived) {
            throw new ConflictError("ACCOUNT_ARCHIVED", "Archived bank account cannot be used.");
          }

          let destLedgerId: string;
          let targetCardId: string | null = null;
          if (kind === "CC_PAYMENT") {
            targetCardId = resolved.creditCardId;
            if (!targetCardId) {
              throw new ValidationError("creditCardId is required to confirm a CC_PAYMENT.");
            }
            const card = await tx.creditCard.findFirst({
              where: { id: targetCardId, userId },
              select: { id: true, ledgerAccountId: true, isArchived: true },
            });
            if (!card) throw new NotFoundError("Credit card not found.");
            if (card.isArchived) {
              throw new ConflictError("ACCOUNT_ARCHIVED", "Archived credit card cannot be used.");
            }
            destLedgerId = card.ledgerAccountId;
          } else {
            if (!resolved.toBankAccountId || resolved.toBankAccountId === resolved.bankAccountId) {
              throw new ValidationError(
                "A distinct toBankAccountId is required to confirm a TRANSFER.",
              );
            }
            const dstBank = await tx.bankAccount.findFirst({
              where: { id: resolved.toBankAccountId, userId },
              select: { id: true, ledgerAccountId: true, isArchived: true },
            });
            if (!dstBank) throw new NotFoundError("Destination bank account not found.");
            if (dstBank.isArchived) {
              throw new ConflictError("ACCOUNT_ARCHIVED", "Archived destination account.");
            }
            destLedgerId = dstBank.ledgerAccountId;
          }

          entry = await this.ledgerService.postEntryInTx(tx, {
            userId,
            kind,
            occurredAt: resolved.occurredAt,
            description: resolved.description,
            merchant: resolved.merchant,
            notes: resolved.notes,
            referenceNumber: candidate.referenceNumber ?? undefined,
            idempotencyKey: entryIdempotencyKey,
            lines: [
              {
                ledgerAccountId: destLedgerId,
                direction: "DEBIT",
                amountPaise: resolved.amountPaise,
              },
              {
                ledgerAccountId: srcBank.ledgerAccountId,
                direction: "CREDIT",
                amountPaise: resolved.amountPaise,
              },
            ],
          });

          if (kind === "CC_PAYMENT" && targetCardId && this.creditCardsService) {
            await this.creditCardsService.allocateSettlementInTx(tx, {
              userId,
              creditCardId: targetCardId,
              journalEntryId: entry.id,
              settlementAmountPaise: resolved.amountPaise,
              settlementKind: "PAYMENT",
              maxCycleEndDateInclusive: entry.postedDateIst,
              todayIst: toIstCalendarDate(new Date()),
            });
          }
        } else if (kind === "REVERSAL") {
          if (!resolved.originalTransactionId) {
            throw new ValidationError("originalTransactionId is required for REVERSAL.");
          }
          entry = await this.ledgerService.voidEntryInTx(tx, {
            userId,
            entryId: resolved.originalTransactionId,
            reason: resolved.notes ?? resolved.description,
            idempotencyKey: entryIdempotencyKey,
          });
        } else {
          throw new ValidationError(`Unsupported import confirmation kind: ${kind}.`);
        }

        const now = new Date();
        const updated = await tx.importCandidate.update({
          where: { id: candidate.id },
          data: {
            status: "POSTED",
            postedEntryId: entry.id,
            matchedBankAccountId: resolved.bankAccountId,
            toBankAccountId: resolved.toBankAccountId,
            matchedCreditCardId: resolved.creditCardId,
            suggestedCategoryId: resolved.categoryId,
            originalTransactionId: resolved.originalTransactionId,
            ...(resolved.hasCorrection
              ? {
                  editedKind: resolved.ledgerKind,
                  editedAmountPaise: resolved.amountPaise,
                  editedOccurredAt: resolved.occurredAt,
                  editedDescription: resolved.description,
                  editedMerchant: resolved.merchant,
                  editedNotes: resolved.notes,
                  userCorrected: true,
                  editedAt: now,
                }
              : {}),
          },
        });

        await tx.auditLog.create({
          data: {
            userId,
            action: "IMPORT_CANDIDATE_CONFIRMED",
            entityType: "ImportCandidate",
            entityId: updated.id,
            metadata: {
              sourceType: updated.sourceType,
              postedEntryId: entry.id,
              kind: entry.kind,
              userCorrected: updated.userCorrected,
              original: {
                detectedKind: candidate.detectedKind,
                amountPaise: paiseToString(candidate.amountPaise),
                occurredAt: candidate.occurredAt.toISOString(),
                merchant: candidate.merchant,
                referenceNumber: candidate.referenceNumber,
              },
              ...(updated.userCorrected
                ? {
                    edited: {
                      eventType: resolved.eventType,
                      editedKind: resolved.ledgerKind,
                      editedAmountPaise: paiseToString(resolved.amountPaise),
                      editedOccurredAt: resolved.occurredAt.toISOString(),
                      editedDescription: resolved.description,
                      editedMerchant: resolved.merchant,
                    },
                  }
                : {}),
            },
          },
        });

        return {
          statusCode: 201,
          journalEntryId: entry.id,
          payload: {
            candidate: serializeCandidate(updated),
            transaction: serializeJournalEntry(entry),
          },
        };
      },
    });

    return { ...res.payload, replayed: res.replayed };
  }

  async linkCandidate(userId: string, candidateId: string, input: LinkCandidateInput) {
    return this.prisma.$transaction(async (tx) => {
      const candidate = await this.repo.lockCandidateForUpdate(tx, userId, candidateId);
      if (!candidate) {
        throw new NotFoundError("Import candidate not found.");
      }
      if (candidate.status === "POSTED" || candidate.status === "MERGED") {
        throw new ConflictError(
          "CANDIDATE_ALREADY_FINALIZED",
          `Import candidate is already ${candidate.status}.`,
        );
      }

      const existingEntry = await tx.journalEntry.findFirst({
        where: { id: input.existingEntryId, userId },
        select: { id: true },
      });
      if (!existingEntry) {
        throw new NotFoundError("Target journal entry not found.");
      }

      const updated = await tx.importCandidate.update({
        where: { id: candidate.id },
        data: {
          status: "MERGED",
          suspectedDuplicateOfId: existingEntry.id,
        },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "IMPORT_CANDIDATE_LINKED",
          entityType: "ImportCandidate",
          entityId: updated.id,
          metadata: { linkedEntryId: existingEntry.id },
        },
      });

      return serializeCandidate(updated);
    });
  }

  async rejectCandidate(userId: string, candidateId: string, input: RejectCandidateInput) {
    return this.prisma.$transaction(async (tx) => {
      const candidate = await this.repo.lockCandidateForUpdate(tx, userId, candidateId);
      if (!candidate) {
        throw new NotFoundError("Import candidate not found.");
      }
      if (candidate.status === "POSTED" || candidate.status === "MERGED") {
        throw new ConflictError(
          "CANDIDATE_ALREADY_FINALIZED",
          `Cannot reject a candidate that is already ${candidate.status}.`,
        );
      }

      const updated = await tx.importCandidate.update({
        where: { id: candidate.id },
        data: {
          status: "REJECTED",
          rawError: input.reason ?? null,
        },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "IMPORT_CANDIDATE_REJECTED",
          entityType: "ImportCandidate",
          entityId: updated.id,
          reason: input.reason ?? null,
        },
      });

      return serializeCandidate(updated);
    });
  }
}
