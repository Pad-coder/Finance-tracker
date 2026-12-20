import type { CreditCard, CreditCardStatement, Prisma, PrismaClient } from "@prisma/client";
import {
  computeInitialCycleRange,
  computeMinimumDuePaise,
  computeNextCycleRange,
  formatIstDateString,
  paiseToString,
  parseCalendarDateString,
  parsePaiseString,
  parsePositivePaiseString,
  toIstCalendarDate,
} from "@rupee-ledger/shared";
import {
  ConflictError,
  LedgerInvariantError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error.js";
import type { JournalEntryWithLines } from "../ledger/ledger.repository.js";
import { LedgerService, serializeJournalEntry } from "../ledger/ledger.service.js";
import type { SerializedJournalEntry } from "../ledger/ledger.types.js";
import { CreditCardsRepository } from "./credit-cards.repository.js";
import type {
  CardAdjustmentInput,
  CardPaymentInput,
  CardPurchaseInput,
  CardRefundInput,
  CreateCreditCardInput,
  ListCardTransactionsQuery,
  ListCreditCardsQuery,
  UpdateCreditCardInput,
} from "./credit-cards.schema.js";
import type {
  SerializedCreditCard,
  SerializedCreditCardStatement,
  SerializedCreditCardStatementDetail,
  SerializedStatementAllocation,
} from "./credit-cards.types.js";

const MAX_STATEMENT_CATCHUP_CYCLES = 240;

export class CreditLimitExceededError extends ConflictError {
  constructor(availableCreditPaise: bigint, requestedPaise: bigint) {
    super(
      "CREDIT_LIMIT_EXCEEDED",
      `Transaction of ${paiseToString(requestedPaise)} paise exceeds available credit limit of ${paiseToString(availableCreditPaise)} paise.`,
    );
  }
}

export class CreditCardsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly repo: CreditCardsRepository,
    private readonly ledgerService: LedgerService,
  ) {}

  private serializeStatement(stmt: CreditCardStatement): SerializedCreditCardStatement {
    const settled = stmt.paymentsAppliedPaise + stmt.creditsAppliedPaise;
    const remaining = stmt.closingBalancePaise > settled ? stmt.closingBalancePaise - settled : 0n;

    return {
      id: stmt.id,
      creditCardId: stmt.creditCardId,
      cycleStartDate: stmt.cycleStartDate.toISOString().slice(0, 10),
      cycleEndDate: stmt.cycleEndDate.toISOString().slice(0, 10),
      dueDate: stmt.dueDate.toISOString().slice(0, 10),
      openingBalancePaise: paiseToString(stmt.openingBalancePaise),
      debitsPaise: paiseToString(stmt.debitsPaise),
      creditsPaise: paiseToString(stmt.creditsPaise),
      paymentsWithinCyclePaise: paiseToString(stmt.paymentsWithinCyclePaise),
      closingBalancePaise: paiseToString(stmt.closingBalancePaise),
      minimumDuePaise: paiseToString(stmt.minimumDuePaise),
      paymentsAppliedPaise: paiseToString(stmt.paymentsAppliedPaise),
      creditsAppliedPaise: paiseToString(stmt.creditsAppliedPaise),
      remainingDuePaise: paiseToString(remaining),
      status: stmt.status,
      generatedAt: stmt.generatedAt.toISOString(),
      paidAt: stmt.paidAt ? stmt.paidAt.toISOString() : null,
      createdAt: stmt.createdAt.toISOString(),
      updatedAt: stmt.updatedAt.toISOString(),
    };
  }

  private computeOpenCycleRange(
    card: CreditCard,
    latestStatement: CreditCardStatement | null,
    todayIst: Date,
  ) {
    if (latestStatement) {
      return computeNextCycleRange(
        latestStatement.cycleEndDate,
        card.statementCycleDay,
        card.gracePeriodDays,
      );
    }
    const anchor = card.openingDate < todayIst ? todayIst : card.openingDate;
    return computeInitialCycleRange(anchor, card.statementCycleDay, card.gracePeriodDays);
  }

  private serializeCard(
    card: CreditCard & { ledgerAccount: { cachedBalancePaise: bigint } },
    computedOutstandingPaise: bigint,
    latestStatement: CreditCardStatement | null,
    todayIst: Date,
    activeEmiPrincipalPaise = 0n,
  ): SerializedCreditCard {
    let billedBalancePaise = 0n;
    if (latestStatement) {
      const settled = latestStatement.paymentsAppliedPaise + latestStatement.creditsAppliedPaise;
      billedBalancePaise =
        latestStatement.closingBalancePaise > settled
          ? latestStatement.closingBalancePaise - settled
          : 0n;
    }

    const unbilledBalancePaise = computedOutstandingPaise - billedBalancePaise;
    const rawAvailable = card.creditLimitPaise - computedOutstandingPaise - activeEmiPrincipalPaise;
    const availableCreditPaise = rawAvailable > 0n ? rawAvailable : 0n;
    const currentCycle = this.computeOpenCycleRange(card, latestStatement, todayIst);

    return {
      id: card.id,
      ledgerAccountId: card.ledgerAccountId,
      issuerBank: card.issuerBank,
      cardName: card.cardName,
      displayName: card.displayName,
      last4: card.last4,
      network: card.network,
      currency: "INR",
      colorHex: card.colorHex,
      creditLimitPaise: paiseToString(card.creditLimitPaise),
      statementCycleDay: card.statementCycleDay,
      gracePeriodDays: card.gracePeriodDays,
      minDuePercentBps: card.minDuePercentBps,
      minDueFloorPaise: paiseToString(card.minDueFloorPaise),
      openingDate: card.openingDate.toISOString().slice(0, 10),
      isArchived: card.isArchived,
      outstandingPaise: paiseToString(computedOutstandingPaise),
      cachedOutstandingPaise: paiseToString(card.ledgerAccount.cachedBalancePaise),
      activeEmiPrincipalPaise: paiseToString(activeEmiPrincipalPaise),
      billedBalancePaise: paiseToString(billedBalancePaise),
      unbilledBalancePaise: paiseToString(unbilledBalancePaise),
      availableCreditPaise: paiseToString(availableCreditPaise),
      balanceVerified: computedOutstandingPaise === card.ledgerAccount.cachedBalancePaise,
      currentCycleStartDate: currentCycle.cycleStartDate.toISOString().slice(0, 10),
      currentCycleEndDate: currentCycle.cycleEndDate.toISOString().slice(0, 10),
      currentCycleDueDate: currentCycle.dueDate.toISOString().slice(0, 10),
      createdAt: card.createdAt.toISOString(),
      updatedAt: card.updatedAt.toISOString(),
    };
  }

  async listCards(userId: string, query: ListCreditCardsQuery) {
    const where = {
      userId,
      ...(query.includeArchived ? {} : { isArchived: false }),
    };
    const skip = (query.page - 1) * query.limit;
    const todayIst = toIstCalendarDate(new Date());

    const [cards, total] = await Promise.all([
      this.prisma.creditCard.findMany({
        where,
        include: {
          ledgerAccount: true,
          statements: {
            orderBy: { cycleEndDate: "desc" },
            take: 1,
          },
        },
        orderBy: { createdAt: "asc" },
        skip,
        take: query.limit,
      }),
      this.prisma.creditCard.count({ where }),
    ]);

    const [balanceMap, activeEmiMap] = await Promise.all([
      this.repo.computeLiabilityBalancesMap(
        userId,
        cards.map((c) => c.ledgerAccountId),
      ),
      this.repo.computeActiveEmiPrincipalByCardMap(
        userId,
        cards.map((c) => c.id),
      ),
    ]);

    return {
      items: cards.map((c) =>
        this.serializeCard(
          c,
          balanceMap.get(c.ledgerAccountId) ?? 0n,
          c.statements[0] ?? null,
          todayIst,
          activeEmiMap.get(c.id) ?? 0n,
        ),
      ),
      pagination: { page: query.page, limit: query.limit, total },
    };
  }

  async getCardById(userId: string, cardId: string): Promise<SerializedCreditCard> {
    const todayIst = toIstCalendarDate(new Date());
    const card = await this.prisma.creditCard.findFirst({
      where: { id: cardId, userId },
      include: {
        ledgerAccount: true,
        statements: {
          orderBy: { cycleEndDate: "desc" },
          take: 1,
        },
      },
    });
    if (!card) {
      throw new NotFoundError("Credit card not found.");
    }

    const [balanceMap, activeEmiMap] = await Promise.all([
      this.repo.computeLiabilityBalancesMap(userId, [card.ledgerAccountId]),
      this.repo.computeActiveEmiPrincipalByCardMap(userId, [card.id]),
    ]);
    return this.serializeCard(
      card,
      balanceMap.get(card.ledgerAccountId) ?? 0n,
      card.statements[0] ?? null,
      todayIst,
      activeEmiMap.get(card.id) ?? 0n,
    );
  }

  async createCardInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    input: CreateCreditCardInput,
    idempotencyKey?: string,
  ): Promise<{ card: SerializedCreditCard; openingEntryId?: string }> {
    const creditLimitPaise = parsePositivePaiseString(input.creditLimitPaise);
    const minDueFloorPaise = parsePaiseString(input.minDueFloorPaise);
    const openingBalancePaise = input.openingBalancePaise
      ? parsePaiseString(input.openingBalancePaise)
      : 0n;
    const todayIst = toIstCalendarDate(new Date());
    const openingDate = input.openingDate ? parseCalendarDateString(input.openingDate) : todayIst;

    if (openingBalancePaise > creditLimitPaise) {
      throw new CreditLimitExceededError(creditLimitPaise, openingBalancePaise);
    }

    const ledgerAccount = await tx.ledgerAccount.create({
      data: {
        userId,
        name: `${input.issuerBank} - ${input.cardName} (${input.last4})`,
        type: "LIABILITY",
        isSystem: false,
      },
    });

    const card = await tx.creditCard.create({
      data: {
        userId,
        ledgerAccountId: ledgerAccount.id,
        issuerBank: input.issuerBank,
        cardName: input.cardName,
        displayName: input.displayName ?? null,
        last4: input.last4,
        network: input.network,
        currency: "INR",
        colorHex: input.colorHex ?? null,
        creditLimitPaise,
        statementCycleDay: input.statementCycleDay,
        gracePeriodDays: input.gracePeriodDays,
        minDuePercentBps: input.minDuePercentBps,
        minDueFloorPaise,
        openingDate,
      },
    });

    let openingEntryId: string | undefined;
    if (openingBalancePaise > 0n) {
      const openingEntry = await this.ledgerService.recordCardOpeningBalanceInTx(tx, {
        userId,
        cardLedgerAccountId: ledgerAccount.id,
        amountPaise: openingBalancePaise,
        openingDate,
        cardName: `${input.cardName} (${input.last4})`,
        idempotencyKey,
      });
      openingEntryId = openingEntry.id;
    }

    const refreshedLedger = await tx.ledgerAccount.findFirstOrThrow({
      where: { id: ledgerAccount.id, userId },
    });

    return {
      card: this.serializeCard(
        { ...card, ledgerAccount: refreshedLedger },
        openingBalancePaise,
        null,
        todayIst,
      ),
      openingEntryId,
    };
  }

  async createCard(
    userId: string,
    input: CreateCreditCardInput,
    idempotencyKey?: string,
  ): Promise<{ card: SerializedCreditCard; replayed: boolean }> {
    const creditLimitPaise = parsePositivePaiseString(input.creditLimitPaise);
    const openingBalancePaise = input.openingBalancePaise
      ? parsePaiseString(input.openingBalancePaise)
      : 0n;

    if (openingBalancePaise > creditLimitPaise) {
      throw new CreditLimitExceededError(creditLimitPaise, openingBalancePaise);
    }

    const res = await this.ledgerService.runIdempotent<SerializedCreditCard>({
      userId,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/credit-cards",
      requestBody: input,
      execute: async (tx) => {
        const created = await this.createCardInTx(tx, userId, input, idempotencyKey);
        return {
          statusCode: 201,
          payload: created.card,
          journalEntryId: created.openingEntryId,
        };
      },
    });

    return { card: res.payload, replayed: res.replayed };
  }

  async updateCard(
    userId: string,
    cardId: string,
    input: UpdateCreditCardInput,
  ): Promise<SerializedCreditCard> {
    const todayIst = toIstCalendarDate(new Date());
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.creditCard.findFirst({
        where: { id: cardId, userId },
        include: {
          ledgerAccount: true,
          statements: {
            orderBy: { cycleEndDate: "desc" },
            take: 1,
          },
        },
      });
      if (!existing) {
        throw new NotFoundError("Credit card not found.");
      }

      const nextIssuer = input.issuerBank ?? existing.issuerBank;
      const nextCardName = input.cardName ?? existing.cardName;
      const nextLast4 = input.last4 ?? existing.last4;

      if (
        input.issuerBank !== undefined ||
        input.cardName !== undefined ||
        input.last4 !== undefined
      ) {
        await tx.ledgerAccount.update({
          where: { id: existing.ledgerAccountId },
          data: { name: `${nextIssuer} - ${nextCardName} (${nextLast4})` },
        });
      }

      const saved = await tx.creditCard.update({
        where: { id: existing.id },
        data: {
          ...(input.issuerBank !== undefined ? { issuerBank: input.issuerBank } : {}),
          ...(input.cardName !== undefined ? { cardName: input.cardName } : {}),
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
          ...(input.last4 !== undefined ? { last4: input.last4 } : {}),
          ...(input.network !== undefined ? { network: input.network } : {}),
          ...(input.colorHex !== undefined ? { colorHex: input.colorHex } : {}),
          ...(input.creditLimitPaise !== undefined
            ? { creditLimitPaise: parsePositivePaiseString(input.creditLimitPaise) }
            : {}),
          ...(input.statementCycleDay !== undefined
            ? { statementCycleDay: input.statementCycleDay }
            : {}),
          ...(input.gracePeriodDays !== undefined
            ? { gracePeriodDays: input.gracePeriodDays }
            : {}),
          ...(input.minDuePercentBps !== undefined
            ? { minDuePercentBps: input.minDuePercentBps }
            : {}),
          ...(input.minDueFloorPaise !== undefined
            ? { minDueFloorPaise: parsePaiseString(input.minDueFloorPaise) }
            : {}),
        },
        include: {
          ledgerAccount: true,
          statements: {
            orderBy: { cycleEndDate: "desc" },
            take: 1,
          },
        },
      });

      if (input.statementCycleDay !== undefined || input.creditLimitPaise !== undefined) {
        await tx.auditLog.create({
          data: {
            userId,
            action: "CREDIT_CARD_SETTINGS_UPDATED",
            entityType: "CreditCard",
            entityId: existing.id,
            metadata: {
              previousCycleDay: existing.statementCycleDay,
              newCycleDay: saved.statementCycleDay,
              previousLimitPaise: paiseToString(existing.creditLimitPaise),
              newLimitPaise: paiseToString(saved.creditLimitPaise),
            },
          },
        });
      }

      return saved;
    });

    const [balanceMap, activeEmiMap] = await Promise.all([
      this.repo.computeLiabilityBalancesMap(userId, [updated.ledgerAccountId]),
      this.repo.computeActiveEmiPrincipalByCardMap(userId, [updated.id]),
    ]);
    return this.serializeCard(
      updated,
      balanceMap.get(updated.ledgerAccountId) ?? 0n,
      updated.statements[0] ?? null,
      todayIst,
      activeEmiMap.get(updated.id) ?? 0n,
    );
  }

  async archiveCard(userId: string, cardId: string): Promise<SerializedCreditCard> {
    const todayIst = toIstCalendarDate(new Date());
    const archived = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.creditCard.findFirst({
        where: { id: cardId, userId },
        include: {
          ledgerAccount: true,
          statements: {
            orderBy: { cycleEndDate: "desc" },
            take: 1,
          },
        },
      });
      if (!existing) {
        throw new NotFoundError("Credit card not found.");
      }
      if (existing.isArchived) {
        throw new ConflictError("ALREADY_ARCHIVED", "Credit card is already archived.");
      }

      await tx.ledgerAccount.update({
        where: { id: existing.ledgerAccountId },
        data: { isArchived: true },
      });

      const saved = await tx.creditCard.update({
        where: { id: existing.id },
        data: { isArchived: true },
        include: {
          ledgerAccount: true,
          statements: {
            orderBy: { cycleEndDate: "desc" },
            take: 1,
          },
        },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "CREDIT_CARD_ARCHIVED",
          entityType: "CreditCard",
          entityId: existing.id,
          metadata: { archivedAtIst: formatIstDateString(new Date()) },
        },
      });

      return saved;
    });

    const [balanceMap, activeEmiMap] = await Promise.all([
      this.repo.computeLiabilityBalancesMap(userId, [archived.ledgerAccountId]),
      this.repo.computeActiveEmiPrincipalByCardMap(userId, [archived.id]),
    ]);
    return this.serializeCard(
      archived,
      balanceMap.get(archived.ledgerAccountId) ?? 0n,
      archived.statements[0] ?? null,
      todayIst,
      activeEmiMap.get(archived.id) ?? 0n,
    );
  }

  async recordPurchaseInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      creditCardId: string;
      categoryId: string;
      amountPaise: bigint;
      occurredAt: Date;
      description: string;
      merchant?: string | null;
      notes?: string | null;
      referenceNumber?: string | null;
      idempotencyKey?: string | null;
    },
  ): Promise<JournalEntryWithLines> {
    const card = await this.repo.lockCreditCardForUpdate(tx, params.userId, params.creditCardId);
    if (!card) {
      throw new NotFoundError("Credit card not found.");
    }
    if (card.isArchived) {
      throw new ConflictError(
        "ACCOUNT_ARCHIVED",
        "Archived credit card cannot accept new purchases.",
      );
    }

    const category = await tx.category.findFirst({
      where: { id: params.categoryId, userId: params.userId },
      select: { id: true, ledgerAccountId: true, kind: true, isArchived: true },
    });
    if (!category) {
      throw new NotFoundError("Category not found.");
    }
    if (category.kind !== "EXPENSE") {
      throw new ValidationError("Credit card purchases must use an EXPENSE category.");
    }
    if (category.isArchived) {
      throw new ConflictError(
        "CATEGORY_ARCHIVED",
        "Archived category cannot be used for new transactions.",
      );
    }

    // Lock active card EMI plans before ledger account (respecting CreditCard -> EmiPlan -> LedgerAccount lock order)
    const activeEmiPrincipal = await this.repo.getActiveEmiPrincipalForCardInTx(
      tx,
      params.userId,
      card.id,
    );

    // Lock card ledger account to verify available credit limit safely under concurrency
    const cardLedgerRows = await tx.$queryRaw<Array<{ cachedBalancePaise: bigint }>>`
      SELECT "cachedBalancePaise"
      FROM "LedgerAccount"
      WHERE id = ${card.ledgerAccountId}::uuid
        AND "userId" = ${params.userId}::uuid
      FOR UPDATE
    `;
    const currentOutstanding = cardLedgerRows[0]?.cachedBalancePaise ?? 0n;
    const rawAvailable = card.creditLimitPaise - currentOutstanding - activeEmiPrincipal;
    const availableCredit = rawAvailable > 0n ? rawAvailable : 0n;

    if (currentOutstanding + activeEmiPrincipal + params.amountPaise > card.creditLimitPaise) {
      throw new CreditLimitExceededError(availableCredit, params.amountPaise);
    }

    return this.ledgerService.postEntryInTx(tx, {
      userId: params.userId,
      kind: "EXPENSE",
      occurredAt: params.occurredAt,
      description: params.description,
      merchant: params.merchant ?? null,
      notes: params.notes ?? null,
      referenceNumber: params.referenceNumber ?? null,
      idempotencyKey: params.idempotencyKey ?? null,
      lines: [
        {
          ledgerAccountId: category.ledgerAccountId,
          direction: "DEBIT",
          amountPaise: params.amountPaise,
        },
        {
          ledgerAccountId: card.ledgerAccountId,
          direction: "CREDIT",
          amountPaise: params.amountPaise,
        },
      ],
    });
  }

  async recordPurchase(
    userId: string,
    cardId: string,
    input: CardPurchaseInput,
    idempotencyKey?: string,
  ): Promise<{ entry: SerializedJournalEntry; replayed: boolean }> {
    const res = await this.ledgerService.runIdempotent<{ entry: SerializedJournalEntry }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/credit-cards/${cardId}/purchases`,
      requestBody: input,
      execute: async (tx) => {
        const amountPaise = parsePositivePaiseString(input.amountPaise);
        const entry = await this.recordPurchaseInTx(tx, {
          userId,
          creditCardId: cardId,
          categoryId: input.categoryId,
          amountPaise,
          occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
          description: input.description,
          merchant: input.merchant ?? null,
          notes: input.notes ?? null,
          referenceNumber: input.referenceNumber ?? null,
          idempotencyKey: idempotencyKey ?? null,
        });

        return {
          statusCode: 201,
          payload: { entry: serializeJournalEntry(entry) },
          journalEntryId: entry.id,
        };
      },
    });

    return { entry: res.payload.entry, replayed: res.replayed };
  }

  /**
   * Public wrapper allowing EmiService to allocate a billed credit-card EMI conversion
   * credit entry onto unpaid closed statements within the same database transaction.
   */
  async allocateCreditForEntryInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      creditCardId: string;
      journalEntryId: string;
      amountPaise: bigint;
      maxCycleEndDateInclusive: Date;
    },
  ): Promise<void> {
    await this.allocateSettlementInTx(tx, {
      userId: params.userId,
      creditCardId: params.creditCardId,
      journalEntryId: params.journalEntryId,
      settlementAmountPaise: params.amountPaise,
      settlementKind: "CREDIT",
      maxCycleEndDateInclusive: params.maxCycleEndDateInclusive,
      todayIst: toIstCalendarDate(new Date()),
    });
  }

  /**
   * Allocates a post-cycle settlement (payment or post-statement refund) FIFO across unpaid
   * generated statements, propagating ROLLOVER_SETTLEMENT onto newer statements that already
   * absorbed an earlier statement's unpaid closing balance.
   */
  async allocateSettlementInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      creditCardId: string;
      journalEntryId: string;
      settlementAmountPaise: bigint;
      settlementKind: "PAYMENT" | "CREDIT";
      maxCycleEndDateInclusive: Date;
      todayIst: Date;
    },
  ): Promise<void> {
    await this.repo.syncOverdueStatements(tx, params.userId, params.creditCardId, params.todayIst);
    const unpaid = await this.repo.lockUnpaidStatementsForUpdate(
      tx,
      params.userId,
      params.creditCardId,
    );
    const eligible = unpaid.filter((s) => s.cycleEndDate <= params.maxCycleEndDateInclusive);
    if (eligible.length === 0) {
      return;
    }

    let remainingToAllocate = params.settlementAmountPaise;
    let rolloverPropagated = 0n;

    for (const stmt of eligible) {
      const settledSoFar = stmt.paymentsAppliedPaise + stmt.creditsAppliedPaise;
      let stmtRemaining =
        stmt.closingBalancePaise > settledSoFar ? stmt.closingBalancePaise - settledSoFar : 0n;

      if (stmtRemaining <= 0n) {
        continue;
      }

      if (rolloverPropagated > 0n) {
        const rolloverApply =
          stmtRemaining < rolloverPropagated ? stmtRemaining : rolloverPropagated;
        if (rolloverApply > 0n) {
          if (params.settlementKind === "PAYMENT") {
            await tx.statementPaymentAllocation.create({
              data: {
                userId: params.userId,
                statementId: stmt.id,
                journalEntryId: params.journalEntryId,
                allocationKind: "ROLLOVER_SETTLEMENT",
                amountPaise: rolloverApply,
              },
            });
          } else {
            await tx.statementCreditAllocation.create({
              data: {
                userId: params.userId,
                statementId: stmt.id,
                journalEntryId: params.journalEntryId,
                allocationKind: "ROLLOVER_SETTLEMENT",
                amountPaise: rolloverApply,
              },
            });
          }
          stmtRemaining -= rolloverApply;
        }
      }

      if (remainingToAllocate > 0n && stmtRemaining > 0n) {
        const directApply =
          remainingToAllocate < stmtRemaining ? remainingToAllocate : stmtRemaining;
        if (params.settlementKind === "PAYMENT") {
          await tx.statementPaymentAllocation.create({
            data: {
              userId: params.userId,
              statementId: stmt.id,
              journalEntryId: params.journalEntryId,
              allocationKind: "DIRECT",
              amountPaise: directApply,
            },
          });
        } else {
          await tx.statementCreditAllocation.create({
            data: {
              userId: params.userId,
              statementId: stmt.id,
              journalEntryId: params.journalEntryId,
              allocationKind: "DIRECT",
              amountPaise: directApply,
            },
          });
        }
        remainingToAllocate -= directApply;
        rolloverPropagated += directApply;
      }

      await this.repo.recomputeStatementSettlementInTx(tx, params.userId, stmt, params.todayIst);

      if (remainingToAllocate === 0n && rolloverPropagated === 0n) {
        break;
      }
    }
  }

  async recordCardRefund(
    userId: string,
    cardId: string,
    input: CardRefundInput,
    idempotencyKey?: string,
  ): Promise<{ entry: SerializedJournalEntry; replayed: boolean }> {
    const res = await this.ledgerService.runIdempotent<{ entry: SerializedJournalEntry }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/credit-cards/${cardId}/refunds`,
      requestBody: input,
      execute: async (tx) => {
        const amountPaise = parsePositivePaiseString(input.amountPaise);
        const card = await this.repo.lockCreditCardForUpdate(tx, userId, cardId);
        if (!card) {
          throw new NotFoundError("Credit card not found.");
        }
        if (card.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived credit card cannot accept new transactions.",
          );
        }

        let expenseLedgerAccountId: string | undefined;
        let linkedRefundForId: string | null = null;

        if (input.originalTransactionId) {
          const lockedRows = await tx.$queryRaw<Array<{ id: string; kind: string }>>`
            SELECT id, kind
            FROM "JournalEntry"
            WHERE id = ${input.originalTransactionId}::uuid
              AND "userId" = ${userId}::uuid
            FOR UPDATE
          `;
          const original = lockedRows[0];
          if (!original) {
            throw new NotFoundError("Original expense transaction not found.");
          }
          if (original.kind !== "EXPENSE") {
            throw new ValidationError("Refunds can only be linked to EXPENSE transactions.");
          }

          const originalFull = await tx.journalEntry.findFirst({
            where: { id: original.id, userId },
            include: {
              lines: { include: { ledgerAccount: true } },
              reversedBy: { select: { id: true } },
            },
          });
          if (!originalFull) {
            throw new NotFoundError("Original expense transaction not found.");
          }
          if (originalFull.reversedBy) {
            throw new ConflictError(
              "EXPENSE_ALREADY_REVERSED",
              "Cannot refund an expense transaction that has already been reversed.",
            );
          }

          const activeEmiConversion = await tx.emiPlan.findFirst({
            where: {
              userId,
              convertedFromEntryId: original.id,
              status: { not: "CANCELLED" },
            },
            select: { id: true },
          });
          if (activeEmiConversion) {
            throw new ConflictError(
              "HAS_ACTIVE_EMI_CONVERSION",
              "Cannot refund a credit card purchase while an EMI conversion is active.",
            );
          }

          const cardCreditLine = originalFull.lines.find(
            (l) => l.ledgerAccountId === card.ledgerAccountId && l.direction === "CREDIT",
          );
          if (!cardCreditLine) {
            throw new ValidationError(
              "Original expense transaction does not belong to this credit card.",
            );
          }

          const expenseLine = originalFull.lines.find(
            (l) => l.ledgerAccount.type === "EXPENSE" && l.direction === "DEBIT",
          );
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
          if (alreadyRefunded + amountPaise > expenseLine.amountPaise) {
            throw new ConflictError(
              "REFUND_EXCEEDS_ORIGINAL",
              "Cumulative refund amount cannot exceed the original expense amount.",
            );
          }

          if (input.categoryId) {
            const cat = await tx.category.findFirst({
              where: { id: input.categoryId, userId },
              select: { ledgerAccountId: true, kind: true },
            });
            if (
              !cat ||
              cat.kind !== "EXPENSE" ||
              cat.ledgerAccountId !== expenseLine.ledgerAccountId
            ) {
              throw new ValidationError(
                "Refund category does not match the original expense category.",
              );
            }
          }

          expenseLedgerAccountId = expenseLine.ledgerAccountId;
          linkedRefundForId = original.id;
        } else {
          if (!input.categoryId) {
            throw new ValidationError("Either originalTransactionId or categoryId is required.");
          }
          const category = await tx.category.findFirst({
            where: { id: input.categoryId, userId },
            select: { ledgerAccountId: true, kind: true, isArchived: true },
          });
          if (!category) {
            throw new NotFoundError("Category not found.");
          }
          if (category.kind !== "EXPENSE") {
            throw new ValidationError("Refunds must target an EXPENSE category.");
          }
          if (category.isArchived) {
            throw new ConflictError("CATEGORY_ARCHIVED", "Archived category cannot be used.");
          }
          expenseLedgerAccountId = category.ledgerAccountId;
        }

        const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();
        const entry = await this.ledgerService.postEntryInTx(tx, {
          userId,
          kind: "REFUND",
          occurredAt,
          description: input.description,
          merchant: input.merchant ?? null,
          notes: input.notes ?? null,
          referenceNumber: input.referenceNumber ?? null,
          idempotencyKey: idempotencyKey ?? null,
          linkedRefundForId,
          lines: [
            {
              ledgerAccountId: card.ledgerAccountId,
              direction: "DEBIT",
              amountPaise,
            },
            {
              ledgerAccountId: expenseLedgerAccountId,
              direction: "CREDIT",
              amountPaise,
            },
          ],
        });

        // If this refund occurred after statement generation, offset unpaid closed statements
        await this.allocateSettlementInTx(tx, {
          userId,
          creditCardId: card.id,
          journalEntryId: entry.id,
          settlementAmountPaise: amountPaise,
          settlementKind: "CREDIT",
          maxCycleEndDateInclusive: entry.postedDateIst,
          todayIst: toIstCalendarDate(new Date()),
        });

        return {
          statusCode: 201,
          payload: { entry: serializeJournalEntry(entry) },
          journalEntryId: entry.id,
        };
      },
    });

    return { entry: res.payload.entry, replayed: res.replayed };
  }

  async recordCardAdjustment(
    userId: string,
    cardId: string,
    input: CardAdjustmentInput,
    idempotencyKey?: string,
  ): Promise<{ entry: SerializedJournalEntry; replayed: boolean }> {
    const res = await this.ledgerService.runIdempotent<{ entry: SerializedJournalEntry }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/credit-cards/${cardId}/adjustments`,
      requestBody: input,
      execute: async (tx) => {
        const amountPaise = parsePositivePaiseString(input.amountPaise);
        const card = await this.repo.lockCreditCardForUpdate(tx, userId, cardId);
        if (!card) {
          throw new NotFoundError("Credit card not found.");
        }
        if (card.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived credit card cannot accept adjustments.",
          );
        }

        const equityAccount = await tx.ledgerAccount.findFirst({
          where: {
            userId,
            systemCode: "RECONCILIATION_ADJUSTMENT_EQUITY",
            type: "EQUITY",
          },
        });
        if (!equityAccount) {
          throw new LedgerInvariantError(
            "MISSING_SYSTEM_ACCOUNT",
            "Reconciliation Adjustment Equity account is missing.",
          );
        }

        // For LIABILITY: INCREASE debt = CREDIT Card / DEBIT Equity; DECREASE debt = DEBIT Card / CREDIT Equity
        const lines =
          input.direction === "INCREASE"
            ? [
                {
                  ledgerAccountId: equityAccount.id,
                  direction: "DEBIT" as const,
                  amountPaise,
                },
                {
                  ledgerAccountId: card.ledgerAccountId,
                  direction: "CREDIT" as const,
                  amountPaise,
                },
              ]
            : [
                {
                  ledgerAccountId: card.ledgerAccountId,
                  direction: "DEBIT" as const,
                  amountPaise,
                },
                {
                  ledgerAccountId: equityAccount.id,
                  direction: "CREDIT" as const,
                  amountPaise,
                },
              ];

        const entry = await this.ledgerService.postEntryInTx(tx, {
          userId,
          kind: "ADJUSTMENT",
          occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
          description: `Card balance adjustment (${input.direction}): ${input.reason}`,
          notes: input.notes ?? null,
          adjustmentReason: input.reason,
          idempotencyKey: idempotencyKey ?? null,
          lines,
        });

        await tx.auditLog.create({
          data: {
            userId,
            action: "CREDIT_CARD_ADJUSTMENT_POSTED",
            entityType: "JournalEntry",
            entityId: entry.id,
            reason: input.reason,
            metadata: {
              creditCardId: card.id,
              direction: input.direction,
              amountPaise: paiseToString(amountPaise),
            },
          },
        });

        return {
          statusCode: 201,
          payload: { entry: serializeJournalEntry(entry) },
          journalEntryId: entry.id,
        };
      },
    });

    return { entry: res.payload.entry, replayed: res.replayed };
  }

  async recordPayment(
    userId: string,
    cardId: string,
    input: CardPaymentInput,
    idempotencyKey?: string,
  ): Promise<{ entry: SerializedJournalEntry; replayed: boolean }> {
    const res = await this.ledgerService.runIdempotent<{ entry: SerializedJournalEntry }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/credit-cards/${cardId}/payments`,
      requestBody: input,
      execute: async (tx) => {
        const amountPaise = parsePositivePaiseString(input.amountPaise);
        const card = await this.repo.lockCreditCardForUpdate(tx, userId, cardId);
        if (!card) {
          throw new NotFoundError("Credit card not found.");
        }
        if (card.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived credit card cannot accept bill payments.",
          );
        }

        const bankAccount = await tx.bankAccount.findFirst({
          where: { id: input.bankAccountId, userId },
          select: { id: true, ledgerAccountId: true, isArchived: true, nickname: true },
        });
        if (!bankAccount) {
          throw new NotFoundError("Source bank account not found.");
        }
        if (bankAccount.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived bank account cannot make card payments.",
          );
        }

        const entry = await this.ledgerService.postEntryInTx(tx, {
          userId,
          kind: "CC_PAYMENT",
          occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
          description: input.description ?? `Bill payment for ${card.cardName} (${card.last4})`,
          notes: input.notes ?? null,
          referenceNumber: input.referenceNumber ?? null,
          idempotencyKey: idempotencyKey ?? null,
          lines: [
            {
              ledgerAccountId: card.ledgerAccountId,
              direction: "DEBIT",
              amountPaise,
            },
            {
              ledgerAccountId: bankAccount.ledgerAccountId,
              direction: "CREDIT",
              amountPaise,
            },
          ],
        });

        await this.allocateSettlementInTx(tx, {
          userId,
          creditCardId: card.id,
          journalEntryId: entry.id,
          settlementAmountPaise: amountPaise,
          settlementKind: "PAYMENT",
          maxCycleEndDateInclusive: entry.postedDateIst,
          todayIst: toIstCalendarDate(new Date()),
        });

        return {
          statusCode: 201,
          payload: { entry: serializeJournalEntry(entry) },
          journalEntryId: entry.id,
        };
      },
    });

    return { entry: res.payload.entry, replayed: res.replayed };
  }

  /**
   * Reversal side-effect registered with LedgerService.voidEntry so reversing a
   * CC_PAYMENT or post-cycle REFUND reverts its statement settlement allocations atomically.
   */
  async handleEntryReversalInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      originalEntryId: string;
      reversalEntryId: string;
    },
  ): Promise<void> {
    const [payAllocs, creditAllocs] = await Promise.all([
      tx.statementPaymentAllocation.findMany({
        where: {
          userId: params.userId,
          journalEntryId: params.originalEntryId,
          reversedByEntryId: null,
        },
        select: { id: true, statementId: true },
      }),
      tx.statementCreditAllocation.findMany({
        where: {
          userId: params.userId,
          journalEntryId: params.originalEntryId,
          reversedByEntryId: null,
        },
        select: { id: true, statementId: true },
      }),
    ]);

    if (payAllocs.length === 0 && creditAllocs.length === 0) {
      return;
    }

    if (payAllocs.length > 0) {
      await tx.statementPaymentAllocation.updateMany({
        where: { id: { in: payAllocs.map((a) => a.id) }, userId: params.userId },
        data: { reversedByEntryId: params.reversalEntryId },
      });
    }

    if (creditAllocs.length > 0) {
      await tx.statementCreditAllocation.updateMany({
        where: { id: { in: creditAllocs.map((a) => a.id) }, userId: params.userId },
        data: { reversedByEntryId: params.reversalEntryId },
      });
    }

    const statementIds = [
      ...payAllocs.map((a) => a.statementId),
      ...creditAllocs.map((a) => a.statementId),
    ];
    const lockedStatements = await this.repo.lockStatementsByIdsForUpdate(
      tx,
      params.userId,
      statementIds,
    );
    const todayIst = toIstCalendarDate(new Date());
    for (const stmt of lockedStatements) {
      await this.repo.recomputeStatementSettlementInTx(tx, params.userId, stmt, todayIst);
    }
  }

  async generateStatements(
    userId: string,
    cardId: string,
    asOfDateStr?: string,
  ): Promise<SerializedCreditCardStatement[]> {
    const todayIst = toIstCalendarDate(new Date());
    const asOfDateIst = asOfDateStr ? parseCalendarDateString(asOfDateStr) : todayIst;

    const generated = await this.prisma.$transaction(async (tx) => {
      const card = await this.repo.lockCreditCardForUpdate(tx, userId, cardId);
      if (!card) {
        throw new NotFoundError("Credit card not found.");
      }

      await this.repo.syncOverdueStatements(tx, userId, card.id, todayIst);

      const latestExisting = await tx.creditCardStatement.findFirst({
        where: { userId, creditCardId: card.id },
        orderBy: { cycleEndDate: "desc" },
      });

      let runningOpeningBalance = latestExisting
        ? await this.repo.getCumulativeSnapshottedCardBalance(tx, userId, card.ledgerAccountId)
        : 0n;

      let nextCycle = latestExisting
        ? computeNextCycleRange(
            latestExisting.cycleEndDate,
            card.statementCycleDay,
            card.gracePeriodDays,
          )
        : (() => {
            return null;
          })();

      if (!nextCycle) {
        const earliestLineDate = await this.repo.findEarliestUnsnapshottedLineDate(
          tx,
          userId,
          card.ledgerAccountId,
        );
        const anchor =
          earliestLineDate && earliestLineDate < card.openingDate
            ? earliestLineDate
            : card.openingDate;
        nextCycle = computeInitialCycleRange(anchor, card.statementCycleDay, card.gracePeriodDays);
      }

      const newlyCreated: CreditCardStatement[] = [];
      let iterations = 0;

      while (nextCycle.cycleEndDate <= asOfDateIst) {
        if (iterations >= MAX_STATEMENT_CATCHUP_CYCLES) {
          throw new ValidationError(
            "Exceeded maximum statement generation window (240 cycles). Check card openingDate.",
          );
        }
        iterations++;

        const cycleLines = await this.repo.findUnsnapshottedLinesUpToDate(
          tx,
          userId,
          card.ledgerAccountId,
          nextCycle.cycleEndDate,
        );

        let debitsPaise = 0n;
        let creditsPaise = 0n;
        let paymentsWithinCyclePaise = 0n;

        const postCycleCreditsByEntry = new Map<
          string,
          { kind: "PAYMENT" | "CREDIT"; amountPaise: bigint; postedDateIst: Date }
        >();

        for (const line of cycleLines) {
          if (line.direction === "CREDIT") {
            debitsPaise += line.amountPaise;
          } else if (line.kind === "CC_PAYMENT") {
            paymentsWithinCyclePaise += line.amountPaise;
            const prev = postCycleCreditsByEntry.get(line.journalEntryId);
            postCycleCreditsByEntry.set(line.journalEntryId, {
              kind: "PAYMENT",
              amountPaise: (prev?.amountPaise ?? 0n) + line.amountPaise,
              postedDateIst: line.postedDateIst,
            });
          } else {
            creditsPaise += line.amountPaise;
            if (line.kind === "REFUND" || line.kind === "EMI_CONVERSION") {
              const prev = postCycleCreditsByEntry.get(line.journalEntryId);
              postCycleCreditsByEntry.set(line.journalEntryId, {
                kind: "CREDIT",
                amountPaise: (prev?.amountPaise ?? 0n) + line.amountPaise,
                postedDateIst: line.postedDateIst,
              });
            }
          }
        }

        const rawClosing =
          runningOpeningBalance + debitsPaise - creditsPaise - paymentsWithinCyclePaise;
        const closingBalancePaise = rawClosing > 0n ? rawClosing : 0n;
        const minimumDuePaise = computeMinimumDuePaise(
          closingBalancePaise,
          card.minDuePercentBps,
          card.minDueFloorPaise,
        );

        const initialStatus =
          closingBalancePaise === 0n
            ? "PAID"
            : asOfDateIst > nextCycle.dueDate
              ? "OVERDUE"
              : "GENERATED";

        const createdStmt = await tx.creditCardStatement.create({
          data: {
            userId,
            creditCardId: card.id,
            cycleStartDate: nextCycle.cycleStartDate,
            cycleEndDate: nextCycle.cycleEndDate,
            dueDate: nextCycle.dueDate,
            openingBalancePaise: runningOpeningBalance,
            debitsPaise,
            creditsPaise,
            paymentsWithinCyclePaise,
            closingBalancePaise,
            minimumDuePaise,
            status: initialStatus,
            paidAt: initialStatus === "PAID" ? new Date() : null,
          },
        });

        if (cycleLines.length > 0) {
          await tx.creditCardStatementLine.createMany({
            data: cycleLines.map((line) => ({
              userId,
              statementId: createdStmt.id,
              journalLineId: line.journalLineId,
            })),
          });
        }

        // If retroactively closing multiple cycles, ensure payments/refunds inside this cycle
        // that have not yet been allocated settle any older still-unpaid statements!
        for (const [entryId, info] of postCycleCreditsByEntry.entries()) {
          const alreadyAllocated =
            info.kind === "PAYMENT"
              ? await tx.statementPaymentAllocation.count({
                  where: { userId, journalEntryId: entryId, reversedByEntryId: null },
                })
              : await tx.statementCreditAllocation.count({
                  where: { userId, journalEntryId: entryId, reversedByEntryId: null },
                });

          if (alreadyAllocated === 0) {
            const maxOlderCycle = new Date(nextCycle.cycleStartDate.getTime() - 86_400_000);
            await this.allocateSettlementInTx(tx, {
              userId,
              creditCardId: card.id,
              journalEntryId: entryId,
              settlementAmountPaise: info.amountPaise,
              settlementKind: info.kind,
              maxCycleEndDateInclusive: maxOlderCycle,
              todayIst: asOfDateIst,
            });
          }
        }

        newlyCreated.push(createdStmt);
        runningOpeningBalance = rawClosing;
        nextCycle = computeNextCycleRange(
          nextCycle.cycleEndDate,
          card.statementCycleDay,
          card.gracePeriodDays,
        );
      }

      return newlyCreated;
    });

    return generated.map((s) => this.serializeStatement(s));
  }

  async listStatements(
    userId: string,
    cardId: string,
  ): Promise<{
    statements: SerializedCreditCardStatement[];
    currentOpenCycle: {
      cycleStartDate: string;
      cycleEndDate: string;
      dueDate: string;
      openingBalancePaise: string;
      debitsPaise: string;
      creditsPaise: string;
      paymentsWithinCyclePaise: string;
      currentUnbilledTotalPaise: string;
    };
  }> {
    const card = await this.prisma.creditCard.findFirst({
      where: { id: cardId, userId },
    });
    if (!card) {
      throw new NotFoundError("Credit card not found.");
    }

    const todayIst = toIstCalendarDate(new Date());
    await this.repo.syncOverdueStatements(this.prisma, userId, card.id, todayIst);

    const statements = await this.prisma.creditCardStatement.findMany({
      where: { userId, creditCardId: card.id },
      orderBy: { cycleEndDate: "desc" },
    });

    const latestStatement = statements[0] ?? null;
    const currentCycle = this.computeOpenCycleRange(card, latestStatement, todayIst);

    const openLines = await this.prisma.$queryRaw<
      Array<{
        kind: string;
        direction: "DEBIT" | "CREDIT";
        amountPaise: bigint;
      }>
    >`
      SELECT je.kind, jl.direction, jl."amountPaise"
      FROM "JournalLine" jl
      INNER JOIN "JournalEntry" je
        ON je.id = jl."journalEntryId" AND je."userId" = jl."userId"
      LEFT JOIN "CreditCardStatementLine" csl
        ON csl."journalLineId" = jl.id AND csl."userId" = jl."userId"
      WHERE jl."userId" = ${userId}::uuid
        AND jl."ledgerAccountId" = ${card.ledgerAccountId}::uuid
        AND csl.id IS NULL
    `;

    let openDebits = 0n;
    let openCredits = 0n;
    let openPayments = 0n;
    for (const l of openLines) {
      if (l.direction === "CREDIT") {
        openDebits += l.amountPaise;
      } else if (l.kind === "CC_PAYMENT") {
        openPayments += l.amountPaise;
      } else {
        openCredits += l.amountPaise;
      }
    }

    const openCycleOpening = latestStatement ? latestStatement.closingBalancePaise : 0n;
    const unbilledNet = openDebits - openCredits - openPayments;

    return {
      statements: statements.map((s) => this.serializeStatement(s)),
      currentOpenCycle: {
        cycleStartDate: currentCycle.cycleStartDate.toISOString().slice(0, 10),
        cycleEndDate: currentCycle.cycleEndDate.toISOString().slice(0, 10),
        dueDate: currentCycle.dueDate.toISOString().slice(0, 10),
        openingBalancePaise: paiseToString(openCycleOpening),
        debitsPaise: paiseToString(openDebits),
        creditsPaise: paiseToString(openCredits),
        paymentsWithinCyclePaise: paiseToString(openPayments),
        currentUnbilledTotalPaise: paiseToString(unbilledNet),
      },
    };
  }

  async getStatementById(
    userId: string,
    cardId: string,
    statementId: string,
  ): Promise<SerializedCreditCardStatementDetail> {
    const todayIst = toIstCalendarDate(new Date());
    await this.repo.syncOverdueStatements(this.prisma, userId, cardId, todayIst);

    const statement = await this.prisma.creditCardStatement.findFirst({
      where: { id: statementId, creditCardId: cardId, userId },
      include: {
        statementLines: {
          orderBy: { createdAt: "asc" },
          include: {
            journalLine: {
              include: {
                journalEntry: true,
              },
            },
          },
        },
        paymentAllocations: {
          orderBy: { createdAt: "asc" },
        },
        creditAllocations: {
          orderBy: { createdAt: "asc" },
        },
      },
    });

    if (!statement) {
      throw new NotFoundError("Credit card statement not found.");
    }

    const serializeAlloc = (a: {
      id: string;
      statementId: string;
      journalEntryId: string;
      allocationKind: "DIRECT" | "ROLLOVER_SETTLEMENT";
      amountPaise: bigint;
      reversedByEntryId: string | null;
      createdAt: Date;
    }): SerializedStatementAllocation => ({
      id: a.id,
      statementId: a.statementId,
      journalEntryId: a.journalEntryId,
      allocationKind: a.allocationKind,
      amountPaise: paiseToString(a.amountPaise),
      reversedByEntryId: a.reversedByEntryId,
      createdAt: a.createdAt.toISOString(),
    });

    return {
      ...this.serializeStatement(statement),
      lines: statement.statementLines.map((sl) => ({
        snapshotId: sl.id,
        journalLineId: sl.journalLineId,
        journalEntryId: sl.journalLine.journalEntryId,
        kind: sl.journalLine.journalEntry.kind,
        direction: sl.journalLine.direction,
        amountPaise: paiseToString(sl.journalLine.amountPaise),
        postedDateIst: sl.journalLine.journalEntry.postedDateIst.toISOString().slice(0, 10),
        occurredAt: sl.journalLine.journalEntry.occurredAt.toISOString(),
        description: sl.journalLine.journalEntry.description,
        merchant: sl.journalLine.journalEntry.merchant,
      })),
      paymentAllocations: statement.paymentAllocations.map(serializeAlloc),
      creditAllocations: statement.creditAllocations.map(serializeAlloc),
    };
  }

  async listCardTransactions(userId: string, cardId: string, query: ListCardTransactionsQuery) {
    const card = await this.prisma.creditCard.findFirst({
      where: { id: cardId, userId },
      select: { id: true },
    });
    if (!card) {
      throw new NotFoundError("Credit card not found.");
    }

    return this.ledgerService.listTransactions(userId, {
      creditCardId: cardId,
      kind: query.kind,
      fromDate: query.fromDate,
      toDate: query.toDate,
      page: query.page,
      limit: query.limit,
    });
  }
}
