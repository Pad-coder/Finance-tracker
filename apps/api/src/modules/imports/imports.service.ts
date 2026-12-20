import { randomUUID } from "node:crypto";
import type {
  CategoryKind,
  DiscoveredCardCandidate,
  ImportBatch,
  ImportCandidate,
  ImportCandidateStatus,
  ImportEventType,
  MerchantCategoryRule,
  Prisma,
  PrismaClient,
  TransactionKind,
} from "@prisma/client";
import {
  analyzeMerchantIdentifier,
  buildDedupCanonicalString,
  CSV_BANK_PRESETS,
  type CsvColumnMapping,
  CsvValidationError,
  mapStorageKindToEditableEvent,
  paiseToString,
  parseCsvTextWithMapping,
  parsePositivePaiseString,
  resolveAccountMovementEvent,
  toIstCalendarDate,
  validateImportCandidateEdit,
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
  ApproveDiscoveredCardInput,
  ConfirmCandidateInput,
  CsvCommitInput,
  CsvPreviewInput,
  EditCandidateInput,
  LinkCandidateInput,
  LinkDiscoveredCardInput,
  ListBatchesQuery,
  ListCandidatesQuery,
  ListCategoryRulesQuery,
  ListDiscoveredCardsQuery,
  PurgePendingCandidatesInput,
  RejectCandidateInput,
  SmsBatchIngestInput,
} from "./imports.schema.js";
import type {
  CsvPreviewResult,
  SerializedDiscoveredCardCandidate,
  SerializedImportBatch,
  SerializedImportCandidate,
  SerializedMerchantCategoryRule,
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

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function serializeCandidate(c: ImportCandidate): SerializedImportCandidate {
  return {
    id: c.id,
    batchId: c.batchId,
    sourceType: c.sourceType,
    status: c.status,
    detectedKind: c.detectedKind,
    detectedEventType: c.detectedEventType,
    editedEventType: c.editedEventType,
    possibleEventTypes: asStringArray(c.possibleEventTypesJson),
    amountPaise: paiseToString(c.amountPaise),
    accountLast4: c.accountLast4,
    sourceAccountLast4: c.sourceAccountLast4,
    destinationAccountLast4: c.destinationAccountLast4,
    ambiguousCardSuffixes: asStringArray(c.ambiguousCardSuffixesJson),
    bankCode: c.bankCode,
    bankName: c.bankName,
    cardProductName: c.cardProductName,
    matchedBankAccountId: c.matchedBankAccountId,
    toBankAccountId: c.toBankAccountId,
    matchedCreditCardId: c.matchedCreditCardId,
    discoveredCardId: c.discoveredCardId,
    suggestedCategoryId: c.suggestedCategoryId,
    suggestedCategoryReason: c.suggestedCategoryReason,
    originalTransactionId: c.originalTransactionId,
    senderId: c.senderId,
    merchant: c.merchant,
    normalizedMerchant: c.normalizedMerchant,
    merchantKind: c.merchantKind,
    isOpaqueMerchant: c.isOpaqueMerchant,
    referenceNumber: c.referenceNumber,
    occurredAt: c.occurredAt.toISOString(),
    confidenceScore: c.confidenceScore,
    reviewReason: c.reviewReason,
    dedupHash: c.dedupHash,
    suspectedDuplicateOfId: c.suspectedDuplicateOfId,
    postedEntryId: c.postedEntryId,
    editedKind: c.editedKind,
    editedAmountPaise: c.editedAmountPaise ? paiseToString(c.editedAmountPaise) : null,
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

function serializeDiscoveredCard(c: DiscoveredCardCandidate): SerializedDiscoveredCardCandidate {
  return {
    id: c.id,
    bankCode: c.bankCode,
    issuerBank: c.issuerBank,
    cardProductName: c.cardProductName,
    last4: c.last4,
    status: c.status,
    matchedCreditCardId: c.matchedCreditCardId,
    sourceCandidateId: c.sourceCandidateId,
    sampleSenderId: c.sampleSenderId,
    detectionCount: c.detectionCount,
    firstSeenAt: c.firstSeenAt.toISOString(),
    lastSeenAt: c.lastSeenAt.toISOString(),
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

function serializeCategoryRule(r: MerchantCategoryRule): SerializedMerchantCategoryRule {
  return {
    id: r.id,
    normalizedMerchant: r.normalizedMerchant,
    categoryKind: r.categoryKind,
    categoryId: r.categoryId,
    originalMerchantExample: r.originalMerchantExample,
    matchCount: r.matchCount,
    isActive: r.isActive,
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function toImportEventType(
  explicitEvent: ImportEventType | undefined,
  detectedKind: string,
  isCard: boolean,
): ImportEventType {
  if (explicitEvent) return explicitEvent;
  switch (detectedKind) {
    case "EXPENSE":
      return isCard ? "CREDIT_CARD_PURCHASE" : "EXPENSE";
    case "INCOME":
      return "INCOME";
    case "TRANSFER":
      return "ACCOUNT_TRANSFER";
    case "CC_PAYMENT":
      return "CREDIT_CARD_REPAYMENT";
    case "REFUND":
      return "REFUND";
    case "REVERSAL":
      return "REVERSAL";
    default:
      return "UNKNOWN";
  }
}

function toStorageTransactionKind(eventType: ImportEventType): TransactionKind | null {
  switch (eventType) {
    case "EXPENSE":
    case "CREDIT_CARD_PURCHASE":
      return "EXPENSE";
    case "INCOME":
      return "INCOME";
    case "ACCOUNT_TRANSFER":
      return "TRANSFER";
    case "CREDIT_CARD_REPAYMENT":
      return "CC_PAYMENT";
    case "REFUND":
      return "REFUND";
    case "REVERSAL":
      return "REVERSAL";
    case "UNKNOWN":
      return null;
  }
}

function toEditableEventType(
  eventType: ImportEventType | null | undefined,
): EditableImportEventType | null {
  switch (eventType) {
    case "EXPENSE":
    case "INCOME":
    case "CREDIT_CARD_PURCHASE":
    case "REFUND":
    case "REVERSAL":
      return eventType;
    case "ACCOUNT_TRANSFER":
      return "TRANSFER";
    case "CREDIT_CARD_REPAYMENT":
      return "CC_PAYMENT";
    default:
      return null;
  }
}

function matchesHint(haystack: string, hint: string | null | undefined): boolean {
  if (!hint) return false;
  const h = haystack
    .toLowerCase()
    .replace(/\bbank\b/g, "")
    .trim();
  const q = hint
    .toLowerCase()
    .replace(/\bbank\b/g, "")
    .trim();
  if (!h || !q) return false;
  return h.includes(q) || q.includes(h);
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
    detectedKind: "EXPENSE" | "INCOME" | "REFUND" | "CC_PAYMENT" | "TRANSFER" | "UNKNOWN";
    referenceNumber?: string | null;
    occurredAt: Date;
    merchant?: string | null;
  }): string {
    const canonical = buildDedupCanonicalString(params);
    return sha256Hex(canonical);
  }

  private pickMatchingBank(
    banks: ReadonlyArray<{
      id: string;
      bankName: string;
      last4: string | null;
      ledgerAccountId: string;
    }>,
    last4: string | null | undefined,
    bankHint?: string | null,
  ) {
    if (!last4) return { match: null, ambiguous: false };
    const candidates = banks.filter((b) => b.last4 === last4);
    if (candidates.length === 0) return { match: null, ambiguous: false };
    if (candidates.length === 1) return { match: candidates[0]!, ambiguous: false };
    if (bankHint) {
      const narrowed = candidates.filter((b) => matchesHint(b.bankName, bankHint));
      if (narrowed.length === 1) return { match: narrowed[0]!, ambiguous: false };
    }
    return { match: null, ambiguous: true };
  }

  private pickMatchingCard(
    cards: ReadonlyArray<{
      id: string;
      issuerBank: string;
      cardName: string;
      displayName: string | null;
      last4: string;
      ledgerAccountId: string;
    }>,
    last4: string | null | undefined,
    bankHint?: string | null,
    cardProductHint?: string | null,
  ) {
    if (!last4) return { match: null, ambiguous: false };
    let candidates = cards.filter((c) => c.last4 === last4);
    if (candidates.length === 0) return { match: null, ambiguous: false };
    if (cardProductHint) {
      const byProduct = candidates.filter(
        (c) =>
          matchesHint(c.cardName, cardProductHint) ||
          matchesHint(c.displayName ?? "", cardProductHint),
      );
      candidates = byProduct;
      if (candidates.length === 0) {
        return { match: null, ambiguous: false };
      }
    }
    if (bankHint) {
      const byBank = candidates.filter((c) => matchesHint(c.issuerBank, bankHint));
      if (byBank.length > 0) candidates = byBank;
    }
    if (candidates.length === 1) return { match: candidates[0]!, ambiguous: false };
    return { match: null, ambiguous: true };
  }

  private async upsertMerchantRuleInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      normalizedMerchant: string | null | undefined;
      categoryId: string;
      categoryKind: CategoryKind;
      originalMerchantExample: string | null;
    },
  ) {
    const key = params.normalizedMerchant?.trim();
    if (!key || key === "UNKNOWN") return;
    if (params.categoryKind !== "EXPENSE" && params.categoryKind !== "INCOME") return;

    const existing = await tx.merchantCategoryRule.findFirst({
      where: {
        userId: params.userId,
        normalizedMerchant: key,
        categoryKind: params.categoryKind,
      },
    });

    const now = new Date();
    if (existing) {
      await tx.merchantCategoryRule.update({
        where: { id: existing.id },
        data: {
          categoryId: params.categoryId,
          originalMerchantExample:
            params.originalMerchantExample ?? existing.originalMerchantExample,
          isActive: true,
          matchCount: { increment: 1 },
          lastUsedAt: now,
        },
      });
    } else {
      await tx.merchantCategoryRule.create({
        data: {
          id: randomUUID(),
          userId: params.userId,
          normalizedMerchant: key,
          categoryKind: params.categoryKind,
          categoryId: params.categoryId,
          originalMerchantExample: params.originalMerchantExample,
          matchCount: 1,
          isActive: true,
          lastUsedAt: now,
        },
      });
    }
  }

  async ingestSmsBatch(
    userId: string,
    input: SmsBatchIngestInput,
    idempotencyKey?: string,
  ): Promise<{
    batch: SerializedImportBatch;
    candidates: SerializedImportCandidate[];
    discoveredCards: SerializedDiscoveredCardCandidate[];
    replayed: boolean;
  }> {
    const res = await this.ledgerService.runIdempotent({
      userId,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/imports/sms/batch",
      requestBody: input,
      execute: async (tx) => {
        const [activeBanks, activeCards, activeCategories] = await Promise.all([
          tx.bankAccount.findMany({
            where: { userId, isArchived: false },
            select: { id: true, bankName: true, last4: true, ledgerAccountId: true },
          }),
          tx.creditCard.findMany({
            where: { userId, isArchived: false },
            select: {
              id: true,
              issuerBank: true,
              cardName: true,
              displayName: true,
              last4: true,
              ledgerAccountId: true,
            },
          }),
          tx.category.findMany({
            where: { userId, isArchived: false },
            select: { id: true, name: true, kind: true },
          }),
        ]);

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
        const stagedDiscoveredCards = new Map<string, DiscoveredCardCandidate>();

        for (const item of input.candidates) {
          const amountPaise = parsePositivePaiseString(item.amountPaise);
          const occurredAt = new Date(item.occurredAt);
          const normalizedRef = item.referenceNumber?.trim().toUpperCase() || null;

          const isCardHint =
            item.isCardInstrument === true ||
            item.eventType === "CREDIT_CARD_PURCHASE" ||
            item.eventType === "CREDIT_CARD_REPAYMENT" ||
            item.detectedKind === "CC_PAYMENT" ||
            Boolean(item.cardProductName);

          const detectedEventType = toImportEventType(
            item.eventType,
            item.detectedKind,
            isCardHint,
          );

          const merchantInfo = analyzeMerchantIdentifier(item.merchant);
          const normalizedMerchant = item.normalizedMerchant ?? merchantInfo.normalizedIdentifier;
          const merchantKind = item.merchantKind ?? merchantInfo.merchantKind;
          const isOpaqueMerchant = item.isOpaqueMerchant ?? merchantInfo.isOpaqueMerchant;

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

          // Layer 2: deterministic dedupHash uniqueness
          const existingHash = await this.repo.findCandidateByDedupHash(tx, userId, dedupHash);
          if (existingHash) {
            duplicateCount += 1;
            continue;
          }

          const bankHint = item.bankName ?? item.bankCode ?? null;
          let matchedBankAccountId: string | null = null;
          let toBankAccountId: string | null = null;
          let matchedCreditCardId: string | null = null;
          let discoveredCardId: string | null = null;
          let primaryLedgerAccountId: string | null = null;
          let resolvedEditedEventType: ImportEventType | null = null;
          let resolvedEditedKind: TransactionKind | null = null;
          let reviewReason: string | null = item.reviewReason ?? null;

          const possibleEvents = item.possibleEventTypes ?? [detectedEventType];
          const srcLast4 =
            item.sourceAccountLast4 ??
            (detectedEventType === "ACCOUNT_TRANSFER" ? (item.accountLast4 ?? null) : null);
          const dstLast4 = item.destinationAccountLast4 ?? null;

          if (
            detectedEventType === "UNKNOWN" &&
            possibleEvents.includes("ACCOUNT_TRANSFER") &&
            srcLast4 &&
            dstLast4
          ) {
            const srcRes = this.pickMatchingBank(activeBanks, srcLast4, bankHint);
            const dstRes = this.pickMatchingBank(activeBanks, dstLast4, bankHint);

            if (srcRes.match) {
              const movement = resolveAccountMovementEvent(
                {
                  eventType: "UNKNOWN",
                  detectedKind: "UNKNOWN",
                  possibleEventTypes: possibleEvents,
                  sourceAccountLast4: srcLast4,
                  suggestedCategoryName: null,
                },
                [srcRes.match.last4!],
              );
              if (movement.eventType === "ACCOUNT_TRANSFER") {
                resolvedEditedEventType = "ACCOUNT_TRANSFER";
                resolvedEditedKind = "TRANSFER";
                matchedBankAccountId = srcRes.match.id;
                toBankAccountId =
                  dstRes.match && dstRes.match.id !== srcRes.match.id ? dstRes.match.id : null;
                primaryLedgerAccountId = srcRes.match.ledgerAccountId;
                reviewReason = null;
              }
            } else {
              // Source account ownership unknown: keep as UNKNOWN review candidate with dest context
              matchedBankAccountId = dstRes.match?.id ?? null;
              primaryLedgerAccountId = dstRes.match?.ledgerAccountId ?? null;
              reviewReason = reviewReason ?? "SOURCE_ACCOUNT_OWNERSHIP_UNKNOWN";
            }
          } else if (detectedEventType === "ACCOUNT_TRANSFER") {
            const srcRes = this.pickMatchingBank(
              activeBanks,
              srcLast4 ?? item.accountLast4,
              bankHint,
            );
            const dstRes = this.pickMatchingBank(activeBanks, dstLast4, bankHint);
            matchedBankAccountId = srcRes.match?.id ?? null;
            toBankAccountId =
              dstRes.match && dstRes.match.id !== matchedBankAccountId ? dstRes.match.id : null;
            primaryLedgerAccountId = srcRes.match?.ledgerAccountId ?? null;
          } else if (isCardHint) {
            const hasConflictSuffix = (item.ambiguousCardSuffixes?.length ?? 0) > 1;
            const cardSuffix = hasConflictSuffix ? null : (item.accountLast4 ?? null);
            const cardRes = this.pickMatchingCard(
              activeCards,
              cardSuffix,
              bankHint,
              item.cardProductName,
            );

            if (cardRes.match) {
              matchedCreditCardId = cardRes.match.id;
              primaryLedgerAccountId = cardRes.match.ledgerAccountId;
            } else if (cardRes.ambiguous || hasConflictSuffix) {
              reviewReason = reviewReason ?? "AMBIGUOUS_CARD_SUFFIX";
            } else if (cardSuffix) {
              // Unknown card suffix: stage DiscoveredCardCandidate cleanly without auto-creating CreditCard
              const issuerBank = (item.bankName ?? item.bankCode ?? "Unknown Bank").slice(0, 100);
              const productName = item.cardProductName?.trim() || null;
              const productKey = productName ? productName.toUpperCase() : "";
              const existingDisc = await tx.discoveredCardCandidate.findFirst({
                where: {
                  userId,
                  issuerBank,
                  productKey,
                  last4: cardSuffix,
                },
              });
              const now = new Date();
              if (existingDisc) {
                const updatedDisc = await tx.discoveredCardCandidate.update({
                  where: { id: existingDisc.id },
                  data: {
                    detectionCount: { increment: 1 },
                    lastSeenAt: now,
                    ...(existingDisc.status === "APPROVED" && existingDisc.matchedCreditCardId
                      ? {}
                      : { sampleSenderId: item.senderId ?? existingDisc.sampleSenderId }),
                  },
                });
                if (updatedDisc.status === "APPROVED" && updatedDisc.matchedCreditCardId) {
                  matchedCreditCardId = updatedDisc.matchedCreditCardId;
                } else if (updatedDisc.status === "PENDING") {
                  discoveredCardId = updatedDisc.id;
                  stagedDiscoveredCards.set(updatedDisc.id, updatedDisc);
                }
              } else {
                const createdDisc = await tx.discoveredCardCandidate.create({
                  data: {
                    id: randomUUID(),
                    userId,
                    bankCode: item.bankCode ?? null,
                    issuerBank,
                    cardProductName: productName,
                    productKey,
                    last4: cardSuffix,
                    status: "PENDING",
                    sampleSenderId: item.senderId ?? null,
                    detectionCount: 1,
                    firstSeenAt: now,
                    lastSeenAt: now,
                  },
                });
                discoveredCardId = createdDisc.id;
                stagedDiscoveredCards.set(createdDisc.id, createdDisc);
              }
            }
          } else {
            const bankRes = this.pickMatchingBank(activeBanks, item.accountLast4, bankHint);
            matchedBankAccountId = bankRes.match?.id ?? null;
            primaryLedgerAccountId = bankRes.match?.ledgerAccountId ?? null;
          }

          // Category suggestion via learned MerchantCategoryRule -> deterministic keyword match
          const effectiveForCat = resolvedEditedEventType ?? detectedEventType;
          let suggestedCategoryId: string | null = null;
          let suggestedCategoryReason: string | null = null;
          if (
            effectiveForCat === "EXPENSE" ||
            effectiveForCat === "CREDIT_CARD_PURCHASE" ||
            effectiveForCat === "INCOME" ||
            effectiveForCat === "REFUND"
          ) {
            const catKind: CategoryKind = effectiveForCat === "INCOME" ? "INCOME" : "EXPENSE";
            if (normalizedMerchant && normalizedMerchant !== "UNKNOWN") {
              const learned = await this.repo.findActiveCategoryRule(
                tx,
                userId,
                normalizedMerchant,
                catKind,
              );
              if (learned && !learned.category.isArchived) {
                suggestedCategoryId = learned.categoryId;
                suggestedCategoryReason = "Learned from prior user corrections";
              }
            }
            if (!suggestedCategoryId && item.suggestedCategoryName) {
              const nameLower = item.suggestedCategoryName.trim().toLowerCase();
              const catMatch = activeCategories.find(
                (c) => c.kind === catKind && c.name.toLowerCase() === nameLower,
              );
              if (catMatch) {
                suggestedCategoryId = catMatch.id;
                suggestedCategoryReason =
                  item.suggestedCategoryReason ?? `Matched category suggestion ${catMatch.name}`;
              }
            }
          }

          const forceNeedsReview =
            (detectedEventType === "UNKNOWN" && !resolvedEditedEventType) ||
            (item.ambiguousCardSuffixes?.length ?? 0) > 1 ||
            item.needsReview === true ||
            item.confidenceScore < 70;

          let status: ImportCandidateStatus = forceNeedsReview ? "NEEDS_REVIEW" : "PENDING";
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
              ledgerAccountId: primaryLedgerAccountId,
            });
            if (fuzzyEntryId) {
              status = "POSSIBLE_DUPLICATE";
              suspectedDuplicateOfId = fuzzyEntryId;
            }
          }

          const storageKind = toStorageTransactionKind(detectedEventType);
          const created = await tx.importCandidate.create({
            data: {
              id: randomUUID(),
              userId,
              batchId: batch.id,
              sourceType: item.sourceType,
              status,
              detectedKind: storageKind,
              detectedEventType,
              editedKind: resolvedEditedKind,
              editedEventType: resolvedEditedEventType,
              possibleEventTypesJson: possibleEvents,
              amountPaise,
              accountLast4: item.accountLast4 ?? null,
              sourceAccountLast4: srcLast4,
              destinationAccountLast4: dstLast4,
              ambiguousCardSuffixesJson:
                item.ambiguousCardSuffixes && item.ambiguousCardSuffixes.length > 0
                  ? item.ambiguousCardSuffixes
                  : undefined,
              bankCode: item.bankCode ?? null,
              bankName: item.bankName ?? null,
              cardProductName: item.cardProductName ?? null,
              matchedBankAccountId,
              toBankAccountId,
              matchedCreditCardId,
              discoveredCardId,
              suggestedCategoryId,
              suggestedCategoryReason,
              senderId: item.senderId ?? null,
              merchant: item.merchant ?? null,
              normalizedMerchant: normalizedMerchant === "UNKNOWN" ? null : normalizedMerchant,
              merchantKind,
              isOpaqueMerchant,
              referenceNumber: normalizedRef,
              occurredAt,
              confidenceScore: item.confidenceScore,
              reviewReason,
              dedupHash,
              suspectedDuplicateOfId,
            },
          });

          // Link sourceCandidateId cleanly on newly created DiscoveredCardCandidate if empty
          if (discoveredCardId) {
            const disc = stagedDiscoveredCards.get(discoveredCardId);
            if (disc && !disc.sourceCandidateId) {
              const updatedDisc = await tx.discoveredCardCandidate.update({
                where: { id: discoveredCardId },
                data: { sourceCandidateId: created.id },
              });
              stagedDiscoveredCards.set(discoveredCardId, updatedDisc);
            }
          }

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
              discoveredCardsCount: stagedDiscoveredCards.size,
            },
          },
        });

        return {
          statusCode: 201,
          payload: {
            batch: serializeBatch(updatedBatch),
            candidates: createdCandidates.map(serializeCandidate),
            discoveredCards: Array.from(stagedDiscoveredCards.values()).map(
              serializeDiscoveredCard,
            ),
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
        throw new ValidationError(err.message);
      }
      throw err;
    }

    if (parsed.totalDataRows === 0) {
      throw new ValidationError("CSV contains no data rows.");
    }

    const evaluatedRows: CsvPreviewResult["rows"] = [];
    let readyCount = 0;
    let duplicateExactCount = 0;
    let possibleDuplicateCount = 0;

    for (const row of parsed.validRows) {
      const occurredAt = new Date(row.dateIso);
      const detectedKind: "EXPENSE" | "INCOME" = row.direction === "DEBIT" ? "EXPENSE" : "INCOME";
      const dedupHash = this.computeServerDedupHash({
        userId,
        sourceType: input.sourceType,
        amountPaise: row.amountPaise,
        accountLast4: targetLast4,
        detectedKind,
        referenceNumber: row.referenceNumber,
        occurredAt,
        merchant: row.description,
      });

      const existingHash = await this.repo.findCandidateByDedupHash(tx, userId, dedupHash);
      let rowStatus: "READY" | "DUPLICATE_EXACT" | "POSSIBLE_DUPLICATE" = "READY";
      let suspectedDuplicateOfId: string | null = null;

      if (existingHash) {
        rowStatus = "DUPLICATE_EXACT";
      } else if (row.referenceNumber) {
        const refMatch = await this.repo.findExactReferenceMatch(tx, userId, row.referenceNumber);
        if (refMatch.entryId || refMatch.candidateId) {
          rowStatus = "DUPLICATE_EXACT";
          suspectedDuplicateOfId = refMatch.entryId;
        }
      }

      if (rowStatus === "READY") {
        const fuzzyId = await this.repo.findFuzzyDuplicateEntry(tx, {
          userId,
          amountPaise: row.amountPaise,
          occurredAt,
          ledgerAccountId: targetLedgerAccountId,
        });
        if (fuzzyId) {
          rowStatus = "POSSIBLE_DUPLICATE";
          suspectedDuplicateOfId = fuzzyId;
        }
      }

      if (rowStatus === "DUPLICATE_EXACT") duplicateExactCount += 1;
      else if (rowStatus === "POSSIBLE_DUPLICATE") possibleDuplicateCount += 1;
      else readyCount += 1;

      evaluatedRows.push({
        rowIndex: row.rowIndex,
        dateIso: row.dateIso,
        description: row.description,
        referenceNumber: row.referenceNumber,
        amountPaise: paiseToString(row.amountPaise),
        direction: row.direction,
        detectedKind,
        formulaSanitized: row.formulaSanitized,
        status: rowStatus,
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
      rows: evaluatedRows,
      errors: parsed.errors,
      targetLedgerAccountId,
      targetLast4,
    };
  }

  async previewCsv(userId: string, input: CsvPreviewInput): Promise<CsvPreviewResult> {
    const res = await this.prisma.$transaction((tx) => this.evaluateCsvPreview(tx, userId, input));
    return {
      sourceType: res.sourceType,
      bankPreset: res.bankPreset,
      totalRows: res.totalRows,
      readyCount: res.readyCount,
      duplicateExactCount: res.duplicateExactCount,
      possibleDuplicateCount: res.possibleDuplicateCount,
      invalidCount: res.invalidCount,
      rows: res.rows,
      errors: res.errors,
    };
  }

  async commitCsv(userId: string, input: CsvCommitInput, idempotencyKey?: string) {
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

          const dup = await this.repo.findCandidateByDedupHash(tx, userId, row.dedupHash);
          if (dup) {
            duplicateCount += 1;
            continue;
          }

          const detectedEventType: ImportEventType =
            row.detectedKind === "EXPENSE" && input.targetCreditCardId
              ? "CREDIT_CARD_PURCHASE"
              : row.detectedKind;

          const created = await tx.importCandidate.create({
            data: {
              id: randomUUID(),
              userId,
              batchId: batch.id,
              sourceType: input.sourceType,
              status: row.status === "POSSIBLE_DUPLICATE" ? "POSSIBLE_DUPLICATE" : "PENDING",
              detectedKind: row.detectedKind,
              detectedEventType,
              amountPaise: parsePositivePaiseString(row.amountPaise),
              accountLast4: preview.targetLast4,
              matchedBankAccountId: input.targetBankAccountId ?? null,
              matchedCreditCardId: input.targetCreditCardId ?? null,
              merchant: row.description.slice(0, 120),
              referenceNumber: row.referenceNumber,
              occurredAt: new Date(row.dateIso),
              confidenceScore: 90,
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
            action: "CSV_BATCH_COMMITTED",
            entityType: "ImportBatch",
            entityId: updatedBatch.id,
            metadata: {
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
    allowUnclassifiedMetadataOnly = false,
  ) {
    const baseKind = candidate.editedKind ?? candidate.detectedKind;
    const baseEvent = candidate.editedEventType ?? candidate.detectedEventType;

    // If candidate is UNKNOWN and caller still has not chosen an event type
    if (
      baseKind === null &&
      baseEvent === "UNKNOWN" &&
      input.eventType === undefined &&
      input.detectedKind === undefined
    ) {
      if (!allowUnclassifiedMetadataOnly) {
        throw new ValidationError(
          "Transaction type is UNKNOWN. Select an event type (e.g., Expense, Income, Transfer, Card Purchase) before confirming.",
        );
      }

      const amountPaise = input.amountPaise
        ? parsePositivePaiseString(input.amountPaise)
        : (candidate.editedAmountPaise ?? candidate.amountPaise);
      const occurredAt = input.occurredAt
        ? new Date(input.occurredAt)
        : (candidate.editedOccurredAt ?? candidate.occurredAt);
      const description = (
        input.description ??
        candidate.editedDescription ??
        input.merchant ??
        candidate.editedMerchant ??
        candidate.merchant ??
        "Unclassified Import"
      ).trim();

      return {
        isStillUnknown: true as const,
        eventType: null,
        editedEventType: "UNKNOWN" as ImportEventType,
        ledgerKind: null,
        amountPaise,
        occurredAt,
        description,
        merchant:
          input.merchant !== undefined
            ? input.merchant
            : (candidate.editedMerchant ?? candidate.merchant),
        notes: input.notes !== undefined ? input.notes : candidate.editedNotes,
        bankAccountId:
          input.bankAccountId !== undefined ? input.bankAccountId : candidate.matchedBankAccountId,
        toBankAccountId:
          input.toBankAccountId !== undefined ? input.toBankAccountId : candidate.toBankAccountId,
        creditCardId:
          input.creditCardId !== undefined ? input.creditCardId : candidate.matchedCreditCardId,
        categoryId:
          input.categoryId !== undefined ? input.categoryId : candidate.suggestedCategoryId,
        categoryKind: null,
        originalTransactionId:
          input.originalTransactionId !== undefined
            ? input.originalTransactionId
            : candidate.originalTransactionId,
        hasCorrection: true,
      };
    }

    const targetStorageKind = input.detectedKind ?? baseKind ?? "EXPENSE";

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
        : (toEditableEventType(baseEvent) ??
          mapStorageKindToEditableEvent(
            targetStorageKind,
            Boolean(creditCardId && !bankAccountId),
          )));

    if (eventType === "CREDIT_CARD_PURCHASE" && input.bankAccountId === undefined) {
      bankAccountId = null;
    }
    if ((eventType === "EXPENSE" || eventType === "INCOME") && input.creditCardId === undefined) {
      creditCardId = null;
    }
    if (eventType === "TRANSFER" || eventType === "CC_PAYMENT") {
      if (input.categoryId === undefined) {
        categoryId = null;
      }
    }
    if (eventType !== "TRANSFER" && input.toBankAccountId === undefined) {
      toBankAccountId = null;
    }
    if (
      eventType !== "REFUND" &&
      eventType !== "REVERSAL" &&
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
    const mappedEditedEventType = toImportEventType(
      undefined,
      norm.ledgerKind,
      norm.eventType === "CREDIT_CARD_PURCHASE" || Boolean(norm.creditCardId),
    );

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
      isStillUnknown: false as const,
      eventType: norm.eventType,
      editedEventType: mappedEditedEventType,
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
      categoryKind,
      originalTransactionId: norm.originalTransactionId,
      hasCorrection,
    };
  }

  private async verifyCandidateReferencesOwnership(
    tx: Prisma.TransactionClient,
    userId: string,
    refs: {
      bankAccountId: string | null;
      toBankAccountId: string | null;
      creditCardId: string | null;
      originalTransactionId: string | null;
    },
  ) {
    if (refs.bankAccountId) {
      const bank = await tx.bankAccount.findFirst({
        where: { id: refs.bankAccountId, userId },
        select: { id: true, isArchived: true },
      });
      if (!bank) throw new NotFoundError("Bank account not found.");
      if (bank.isArchived) {
        throw new ConflictError("ACCOUNT_ARCHIVED", "Archived bank account cannot be used.");
      }
    }
    if (refs.toBankAccountId) {
      const dst = await tx.bankAccount.findFirst({
        where: { id: refs.toBankAccountId, userId },
        select: { id: true, isArchived: true },
      });
      if (!dst) throw new NotFoundError("Destination bank account not found.");
      if (dst.isArchived) {
        throw new ConflictError("ACCOUNT_ARCHIVED", "Archived destination account cannot be used.");
      }
    }
    if (refs.creditCardId) {
      const card = await tx.creditCard.findFirst({
        where: { id: refs.creditCardId, userId },
        select: { id: true, isArchived: true },
      });
      if (!card) throw new NotFoundError("Credit card not found.");
      if (card.isArchived) {
        throw new ConflictError("ACCOUNT_ARCHIVED", "Archived credit card cannot be used.");
      }
    }
    if (refs.originalTransactionId) {
      const orig = await tx.journalEntry.findFirst({
        where: { id: refs.originalTransactionId, userId },
        select: { id: true },
      });
      if (!orig) throw new NotFoundError("Original transaction not found.");
    }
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

      const resolved = await this.resolveAndValidateCandidateEdit(
        tx,
        userId,
        candidate,
        input,
        true,
      );

      await this.verifyCandidateReferencesOwnership(tx, userId, resolved);

      const now = new Date();
      const updated = await tx.importCandidate.update({
        where: { id: candidate.id },
        data: {
          // Original parser snapshot (detectedKind, detectedEventType, amountPaise, occurredAt, merchant, referenceNumber, dedupHash) remain UNCHANGED
          editedKind: resolved.ledgerKind,
          editedEventType: resolved.editedEventType,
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

      if (
        input.learnCategoryRule !== false &&
        input.categoryId &&
        resolved.categoryId &&
        resolved.categoryKind
      ) {
        const merchantKey =
          candidate.normalizedMerchant ??
          analyzeMerchantIdentifier(resolved.merchant ?? candidate.merchant).normalizedIdentifier;
        await this.upsertMerchantRuleInTx(tx, {
          userId,
          normalizedMerchant: merchantKey,
          categoryId: resolved.categoryId,
          categoryKind: resolved.categoryKind,
          originalMerchantExample: resolved.merchant ?? candidate.merchant,
        });
      }

      await tx.auditLog.create({
        data: {
          userId,
          action: "IMPORT_CANDIDATE_EDITED",
          entityType: "ImportCandidate",
          entityId: updated.id,
          metadata: {
            original: {
              detectedKind: candidate.detectedKind,
              detectedEventType: candidate.detectedEventType,
              amountPaise: paiseToString(candidate.amountPaise),
              occurredAt: candidate.occurredAt.toISOString(),
              merchant: candidate.merchant,
              referenceNumber: candidate.referenceNumber,
            },
            edited: {
              eventType: resolved.editedEventType,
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

        const resolved = await this.resolveAndValidateCandidateEdit(
          tx,
          userId,
          candidate,
          input,
          false,
        );
        if (resolved.isStillUnknown || !resolved.ledgerKind) {
          throw new ValidationError("Classify this UNKNOWN transaction before confirming.");
        }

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
                  editedEventType: resolved.editedEventType,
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

        if (
          input.learnCategoryRule !== false &&
          resolved.categoryId &&
          resolved.categoryKind &&
          (input.categoryId !== undefined || resolved.hasCorrection)
        ) {
          const merchantKey =
            candidate.normalizedMerchant ??
            analyzeMerchantIdentifier(resolved.merchant ?? candidate.merchant).normalizedIdentifier;
          await this.upsertMerchantRuleInTx(tx, {
            userId,
            normalizedMerchant: merchantKey,
            categoryId: resolved.categoryId,
            categoryKind: resolved.categoryKind,
            originalMerchantExample: resolved.merchant ?? candidate.merchant,
          });
        }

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
                detectedEventType: candidate.detectedEventType,
                amountPaise: paiseToString(candidate.amountPaise),
                occurredAt: candidate.occurredAt.toISOString(),
                merchant: candidate.merchant,
                referenceNumber: candidate.referenceNumber,
              },
              ...(updated.userCorrected
                ? {
                    edited: {
                      eventType: resolved.editedEventType,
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

  async purgePendingCandidates(
    userId: string,
    input: PurgePendingCandidatesInput,
  ): Promise<{ deletedCount: number }> {
    return this.prisma.$transaction(async (tx) => {
      const statuses: ImportCandidateStatus[] = input.statuses ?? [
        "PENDING",
        "NEEDS_REVIEW",
        "POSSIBLE_DUPLICATE",
        "DUPLICATE_EXACT",
        "REJECTED",
      ];

      const cutoffDate =
        input.olderThanDays !== undefined
          ? new Date(Date.now() - input.olderThanDays * 24 * 60 * 60 * 1000)
          : undefined;

      const targetWhere: Prisma.ImportCandidateWhereInput = {
        userId,
        status: { in: statuses },
        ...(input.batchId ? { batchId: input.batchId } : {}),
        ...(cutoffDate ? { createdAt: { lte: cutoffDate } } : {}),
      };

      const targets = await tx.importCandidate.findMany({
        where: targetWhere,
        select: { id: true },
      });

      if (targets.length === 0) {
        return { deletedCount: 0 };
      }

      const targetIds = targets.map((t) => t.id);

      // Lock candidates and decouple any DiscoveredCardCandidate.sourceCandidateId safely (ON DELETE RESTRICT)
      await tx.$queryRaw`
        SELECT id FROM "ImportCandidate"
        WHERE "userId" = ${userId}::uuid
          AND id = ANY(${targetIds}::uuid[])
          AND status NOT IN ('POSTED', 'MERGED')
        FOR UPDATE
      `;

      await tx.discoveredCardCandidate.updateMany({
        where: { userId, sourceCandidateId: { in: targetIds } },
        data: { sourceCandidateId: null },
      });

      const deleted = await tx.importCandidate.deleteMany({
        where: {
          userId,
          id: { in: targetIds },
          status: { in: statuses },
        },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "IMPORT_PENDING_PURGED",
          entityType: "ImportCandidate",
          entityId: input.batchId ?? userId,
          metadata: {
            deletedCount: deleted.count,
            statuses,
          },
        },
      });

      return { deletedCount: deleted.count };
    });
  }

  async listDiscoveredCards(userId: string, query: ListDiscoveredCardsQuery) {
    const result = await this.repo.listDiscoveredCards(userId, query);
    return {
      items: result.items.map(serializeDiscoveredCard),
      pagination: { page: query.page, limit: query.limit, total: result.total },
    };
  }

  async approveDiscoveredCard(
    userId: string,
    discoveredCardId: string,
    input: ApproveDiscoveredCardInput,
    idempotencyKey?: string,
  ) {
    if (!this.creditCardsService) {
      throw new ValidationError("CreditCardsService is required to approve discovered cards.");
    }
    const ccService = this.creditCardsService;

    const res = await this.ledgerService.runIdempotent({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/imports/discovered-cards/${discoveredCardId}/approve`,
      requestBody: input,
      execute: async (tx) => {
        const discovered = await this.repo.lockDiscoveredCardForUpdate(
          tx,
          userId,
          discoveredCardId,
        );
        if (!discovered) {
          throw new NotFoundError("Discovered card candidate not found.");
        }
        if (discovered.status !== "PENDING") {
          throw new ConflictError(
            "DISCOVERED_CARD_ALREADY_RESOLVED",
            `Discovered card candidate is already ${discovered.status}.`,
          );
        }

        const issuerBank = input.issuerBank ?? discovered.issuerBank;
        const cardName = input.cardName ?? discovered.cardProductName ?? `${issuerBank} Card`;
        const last4 = input.last4 ?? discovered.last4;

        const created = await ccService.createCardInTx(
          tx,
          userId,
          {
            issuerBank,
            cardName,
            displayName: input.displayName ?? null,
            last4,
            network: input.network,
            colorHex: input.colorHex,
            creditLimitPaise: input.creditLimitPaise,
            statementCycleDay: input.statementCycleDay,
            gracePeriodDays: input.gracePeriodDays,
            minDuePercentBps: input.minDuePercentBps,
            minDueFloorPaise: input.minDueFloorPaise,
            openingDate: input.openingDate,
            openingBalancePaise: input.openingBalancePaise,
          },
          idempotencyKey,
        );

        const updatedDisc = await tx.discoveredCardCandidate.update({
          where: { id: discovered.id },
          data: {
            status: "APPROVED",
            matchedCreditCardId: created.card.id,
          },
        });

        await tx.importCandidate.updateMany({
          where: {
            userId,
            status: { in: ["PENDING", "NEEDS_REVIEW", "POSSIBLE_DUPLICATE"] },
            matchedCreditCardId: null,
            OR: [{ discoveredCardId: discovered.id }, { accountLast4: last4 }],
            detectedEventType: { in: ["CREDIT_CARD_PURCHASE", "CREDIT_CARD_REPAYMENT"] },
          },
          data: {
            matchedCreditCardId: created.card.id,
            discoveredCardId: updatedDisc.id,
          },
        });

        await tx.auditLog.create({
          data: {
            userId,
            action: "DISCOVERED_CARD_APPROVED",
            entityType: "DiscoveredCardCandidate",
            entityId: updatedDisc.id,
            metadata: { creditCardId: created.card.id, last4 },
          },
        });

        return {
          statusCode: 201,
          journalEntryId: created.openingEntryId,
          payload: {
            discoveredCard: serializeDiscoveredCard(updatedDisc),
            creditCard: created.card,
          },
        };
      },
    });

    return { ...res.payload, replayed: res.replayed };
  }

  async linkDiscoveredCard(
    userId: string,
    discoveredCardId: string,
    input: LinkDiscoveredCardInput,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const discovered = await this.repo.lockDiscoveredCardForUpdate(tx, userId, discoveredCardId);
      if (!discovered) {
        throw new NotFoundError("Discovered card candidate not found.");
      }
      if (discovered.status !== "PENDING") {
        throw new ConflictError(
          "DISCOVERED_CARD_ALREADY_RESOLVED",
          `Discovered card candidate is already ${discovered.status}.`,
        );
      }

      const card = await tx.creditCard.findFirst({
        where: { id: input.creditCardId, userId },
        select: { id: true, isArchived: true },
      });
      if (!card) throw new NotFoundError("Credit card not found.");
      if (card.isArchived) {
        throw new ConflictError("ACCOUNT_ARCHIVED", "Archived credit card cannot be linked.");
      }

      const updated = await tx.discoveredCardCandidate.update({
        where: { id: discovered.id },
        data: {
          status: "MERGED",
          matchedCreditCardId: card.id,
        },
      });

      await tx.importCandidate.updateMany({
        where: {
          userId,
          discoveredCardId: discovered.id,
          status: { in: ["PENDING", "NEEDS_REVIEW", "POSSIBLE_DUPLICATE"] },
          matchedCreditCardId: null,
        },
        data: { matchedCreditCardId: card.id },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "DISCOVERED_CARD_LINKED",
          entityType: "DiscoveredCardCandidate",
          entityId: updated.id,
          metadata: { creditCardId: card.id },
        },
      });

      return serializeDiscoveredCard(updated);
    });
  }

  async ignoreDiscoveredCard(userId: string, discoveredCardId: string) {
    return this.prisma.$transaction(async (tx) => {
      const discovered = await this.repo.lockDiscoveredCardForUpdate(tx, userId, discoveredCardId);
      if (!discovered) {
        throw new NotFoundError("Discovered card candidate not found.");
      }
      if (discovered.status === "APPROVED" || discovered.status === "MERGED") {
        throw new ConflictError(
          "DISCOVERED_CARD_ALREADY_RESOLVED",
          `Cannot ignore a discovered card that is already ${discovered.status}.`,
        );
      }

      const updated = await tx.discoveredCardCandidate.update({
        where: { id: discovered.id },
        data: { status: "IGNORED" },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "DISCOVERED_CARD_IGNORED",
          entityType: "DiscoveredCardCandidate",
          entityId: updated.id,
        },
      });

      return serializeDiscoveredCard(updated);
    });
  }

  async listCategoryRules(userId: string, query: ListCategoryRulesQuery) {
    const result = await this.repo.listCategoryRules(userId, query);
    return {
      items: result.items.map(serializeCategoryRule),
      pagination: { page: query.page, limit: query.limit, total: result.total },
    };
  }

  async deleteCategoryRule(userId: string, ruleId: string): Promise<{ deleted: true }> {
    return this.prisma.$transaction(async (tx) => {
      const rule = await tx.merchantCategoryRule.findFirst({
        where: { id: ruleId, userId },
      });
      if (!rule) {
        throw new NotFoundError("Merchant category rule not found.");
      }

      await tx.merchantCategoryRule.delete({
        where: { id: rule.id },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "MERCHANT_RULE_DELETED",
          entityType: "MerchantCategoryRule",
          entityId: rule.id,
          metadata: {
            normalizedMerchant: rule.normalizedMerchant,
            categoryKind: rule.categoryKind,
          },
        },
      });

      return { deleted: true as const };
    });
  }
}
