import { Prisma, type PrismaClient } from "@prisma/client";
import {
  formatIstDateString,
  paiseToString,
  parseCalendarDateString,
  parsePositivePaiseString,
  toIstCalendarDate,
} from "@rupee-ledger/shared";
import {
  AppError,
  ConflictError,
  IdempotencyConflictError,
  InsufficientBalanceError,
  LedgerInvariantError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error.js";
import { canonicalRequestHash } from "../../common/utils/crypto.js";
import {
  JOURNAL_ENTRY_INCLUDE,
  LedgerRepository,
  type JournalEntryWithLines,
} from "./ledger.repository.js";
import type {
  AdjustmentTransactionInput,
  ExpenseTransactionInput,
  IncomeTransactionInput,
  ListLedgerEntriesQuery,
  ListTransactionsQuery,
  RefundTransactionInput,
  TransferTransactionInput,
} from "./ledger.schema.js";
import {
  computeNaturalDelta,
  isDebitNormalAccount,
  type AccountReconciliationDiscrepancy,
  type PostEntryCommand,
  type PreReversalHandler,
  type ReconciliationReport,
  type ReversalSideEffectHandler,
  type SerializedJournalEntry,
} from "./ledger.types.js";

export function serializeJournalEntry(entry: JournalEntryWithLines): SerializedJournalEntry {
  return {
    id: entry.id,
    kind: entry.kind,
    occurredAt: entry.occurredAt.toISOString(),
    postedDateIst: entry.postedDateIst.toISOString().slice(0, 10),
    description: entry.description,
    merchant: entry.merchant,
    notes: entry.notes,
    referenceNumber: entry.referenceNumber,
    adjustmentReason: entry.adjustmentReason,
    reversesEntryId: entry.reversesEntryId,
    reversedByEntryId: entry.reversedBy?.id ?? null,
    linkedRefundForId: entry.linkedRefundForId,
    createdAt: entry.createdAt.toISOString(),
    lines: entry.lines.map((line) => ({
      id: line.id,
      ledgerAccountId: line.ledgerAccountId,
      ledgerAccountName: line.ledgerAccount.name,
      ledgerAccountType: line.ledgerAccount.type,
      direction: line.direction,
      amountPaise: paiseToString(line.amountPaise),
      currency: "INR",
    })),
  };
}

export class LedgerService {
  private readonly preReversalHandlers: PreReversalHandler[] = [];
  private readonly reversalHandlers: ReversalSideEffectHandler[] = [];

  constructor(
    private readonly prisma: PrismaClient,
    private readonly repo: LedgerRepository,
  ) {}

  registerPreReversalHandler(handler: PreReversalHandler): void {
    this.preReversalHandlers.push(handler);
  }

  registerReversalSideEffectHandler(handler: ReversalSideEffectHandler): void {
    this.reversalHandlers.push(handler);
  }

  /**
   * Centralized double-entry posting engine.
   * Must run inside an active PostgreSQL transaction.
   */
  async postEntryInTx(
    tx: Prisma.TransactionClient,
    command: PostEntryCommand,
  ): Promise<JournalEntryWithLines> {
    if (command.lines.length < 2) {
      throw new LedgerInvariantError(
        "LEDGER_MINIMUM_LINES",
        "Every journal entry must contain at least two journal lines.",
      );
    }

    let debitTotal = 0n;
    let creditTotal = 0n;
    const accountIdSet = new Set<string>();

    for (const line of command.lines) {
      if (line.amountPaise <= 0n) {
        throw new LedgerInvariantError(
          "LEDGER_NON_POSITIVE_AMOUNT",
          "Every journal line amount must be strictly greater than 0 paise.",
        );
      }
      accountIdSet.add(line.ledgerAccountId);
      if (line.direction === "DEBIT") {
        debitTotal += line.amountPaise;
      } else {
        creditTotal += line.amountPaise;
      }
    }

    if (debitTotal !== creditTotal || debitTotal === 0n) {
      throw new LedgerInvariantError(
        "LEDGER_IMBALANCE",
        "Journal entry debits must equal credits.",
      );
    }

    // Deterministic sorted locking prevents deadlocks across concurrent multi-account postings
    const sortedAccountIds = Array.from(accountIdSet).sort();
    const lockedAccounts = await this.repo.lockLedgerAccounts(tx, command.userId, sortedAccountIds);

    if (lockedAccounts.length !== sortedAccountIds.length) {
      throw new NotFoundError("One or more referenced ledger accounts were not found.");
    }

    const accountMap = new Map(lockedAccounts.map((a) => [a.id, a]));

    if (!command.allowArchivedAccounts) {
      for (const acc of lockedAccounts) {
        if (acc.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            `Account "${acc.name}" is archived and cannot accept new transactions.`,
          );
        }
      }
    }

    // Compute per-account net balance delta
    const deltaByAccount = new Map<string, bigint>();
    for (const line of command.lines) {
      const acc = accountMap.get(line.ledgerAccountId);
      if (!acc) {
        throw new NotFoundError("Referenced ledger account not found.");
      }
      const delta = computeNaturalDelta(acc.type, line.direction, line.amountPaise);
      deltaByAccount.set(acc.id, (deltaByAccount.get(acc.id) ?? 0n) + delta);
    }

    // Enforce sufficient funds for negative deltas on ASSET accounts during normal outflows
    if (!command.skipBalanceCheck) {
      for (const acc of lockedAccounts) {
        if (acc.type === "ASSET") {
          const delta = deltaByAccount.get(acc.id) ?? 0n;
          if (delta < 0n && acc.cachedBalancePaise + delta < 0n) {
            throw new InsufficientBalanceError();
          }
        }
      }
    }

    const postedDateIst = toIstCalendarDate(command.occurredAt);

    const entry = await tx.journalEntry.create({
      data: {
        userId: command.userId,
        kind: command.kind,
        occurredAt: command.occurredAt,
        postedDateIst,
        description: command.description,
        merchant: command.merchant ?? null,
        notes: command.notes ?? null,
        referenceNumber: command.referenceNumber ?? null,
        adjustmentReason: command.adjustmentReason ?? null,
        idempotencyKey: command.idempotencyKey ?? null,
        reversesEntryId: command.reversesEntryId ?? null,
        linkedRefundForId: command.linkedRefundForId ?? null,
      },
    });

    await tx.journalLine.createMany({
      data: command.lines.map((line) => ({
        userId: command.userId,
        journalEntryId: entry.id,
        ledgerAccountId: line.ledgerAccountId,
        direction: line.direction,
        amountPaise: line.amountPaise,
      })),
    });

    // Atomically update cached balances inside the same transaction
    for (const accountId of sortedAccountIds) {
      const delta = deltaByAccount.get(accountId) ?? 0n;
      if (delta !== 0n) {
        await tx.ledgerAccount.update({
          where: { id: accountId },
          data: {
            cachedBalancePaise: { increment: delta },
          },
        });
      }
    }

    const hydrated = await this.repo.findEntryWithLinesInTx(tx, command.userId, entry.id);
    if (!hydrated) {
      throw new LedgerInvariantError(
        "LEDGER_HYDRATION_FAILED",
        "Failed to reload posted journal entry.",
      );
    }
    return hydrated;
  }

  async postEntry(command: PostEntryCommand): Promise<JournalEntryWithLines> {
    return this.prisma.$transaction(async (tx) => this.postEntryInTx(tx, command));
  }

  /**
   * Executes an idempotent transaction operation backed by PostgreSQL IdempotencyRecord.
   */
  async runIdempotent<T>(params: {
    userId: string;
    idempotencyKey?: string;
    method: string;
    path: string;
    requestBody: unknown;
    execute: (
      tx: Prisma.TransactionClient,
    ) => Promise<{ statusCode: number; payload: T; journalEntryId?: string }>;
  }): Promise<{ statusCode: number; payload: T; replayed: boolean }> {
    const key = params.idempotencyKey?.trim();
    if (!key) {
      const direct = await this.prisma.$transaction((tx) => params.execute(tx));
      return { statusCode: direct.statusCode, payload: direct.payload, replayed: false };
    }

    if (key.length > 128) {
      throw new ValidationError("Idempotency-Key header cannot exceed 128 characters.");
    }

    const requestHash = canonicalRequestHash(params.method, params.path, params.requestBody);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "IdempotencyRecord" (
          id, "userId", key, method, path, "requestHash", status, "expiresAt"
        )
        VALUES (
          gen_random_uuid(), ${params.userId}::uuid, ${key}, ${params.method},
          ${params.path}, ${requestHash}, 'IN_PROGRESS', ${expiresAt}
        )
        ON CONFLICT ("userId", key) DO NOTHING
        RETURNING id
      `;

      if (inserted.length === 0) {
        const existingRows = await tx.$queryRaw<
          Array<{
            requestHash: string;
            status: string;
            responseStatus: number | null;
            responseBodyJson: unknown;
          }>
        >`
          SELECT "requestHash", status, "responseStatus", "responseBodyJson"
          FROM "IdempotencyRecord"
          WHERE "userId" = ${params.userId}::uuid
            AND key = ${key}
          FOR SHARE
        `;

        const existing = existingRows[0];
        if (!existing) {
          throw new ConflictError(
            "IDEMPOTENCY_RETRY",
            "Concurrent idempotency conflict; please retry.",
          );
        }
        if (existing.requestHash !== requestHash) {
          throw new IdempotencyConflictError();
        }
        if (existing.status !== "COMPLETED" || existing.responseStatus === null) {
          throw new ConflictError(
            "IDEMPOTENCY_IN_PROGRESS",
            "Request with this key is still processing.",
          );
        }

        return {
          statusCode: existing.responseStatus,
          payload: existing.responseBodyJson as T,
          replayed: true,
        };
      }

      const recordId = inserted[0]!.id;
      const result = await params.execute(tx);

      await tx.idempotencyRecord.update({
        where: { id: recordId },
        data: {
          status: "COMPLETED",
          responseStatus: result.statusCode,
          responseBodyJson: result.payload as Prisma.InputJsonValue,
          journalEntryId: result.journalEntryId ?? null,
        },
      });

      return {
        statusCode: result.statusCode,
        payload: result.payload,
        replayed: false,
      };
    });
  }

  async recordOpeningBalanceInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      bankLedgerAccountId: string;
      amountPaise: bigint;
      openingDate: Date;
      accountNickname: string;
      idempotencyKey?: string;
    },
  ): Promise<JournalEntryWithLines> {
    if (params.amountPaise <= 0n) {
      throw new ValidationError("Opening balance must be greater than 0 paise.");
    }

    const existingOpening = await tx.journalEntry.findFirst({
      where: {
        userId: params.userId,
        kind: "OPENING_BALANCE",
        reversedBy: null,
        lines: {
          some: {
            userId: params.userId,
            ledgerAccountId: params.bankLedgerAccountId,
          },
        },
      },
      select: { id: true },
    });

    if (existingOpening) {
      throw new ConflictError(
        "DUPLICATE_OPENING_BALANCE",
        "An opening balance entry already exists for this account.",
      );
    }

    const equityAccount = await this.repo.findSystemEquityAccount(
      tx,
      params.userId,
      "OPENING_BALANCE_EQUITY",
    );
    if (!equityAccount) {
      throw new LedgerInvariantError(
        "MISSING_SYSTEM_ACCOUNT",
        "Opening Balance Equity ledger account is missing for this user.",
      );
    }

    return this.postEntryInTx(tx, {
      userId: params.userId,
      kind: "OPENING_BALANCE",
      occurredAt: params.openingDate,
      description: `Opening balance for ${params.accountNickname}`,
      idempotencyKey: params.idempotencyKey ?? null,
      lines: [
        {
          ledgerAccountId: params.bankLedgerAccountId,
          direction: "DEBIT",
          amountPaise: params.amountPaise,
        },
        {
          ledgerAccountId: equityAccount.id,
          direction: "CREDIT",
          amountPaise: params.amountPaise,
        },
      ],
    });
  }

  async recordCardOpeningBalanceInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      cardLedgerAccountId: string;
      amountPaise: bigint;
      openingDate: Date;
      cardName: string;
      idempotencyKey?: string;
    },
  ): Promise<JournalEntryWithLines> {
    if (params.amountPaise <= 0n) {
      throw new ValidationError("Opening balance must be greater than 0 paise.");
    }

    const existingOpening = await tx.journalEntry.findFirst({
      where: {
        userId: params.userId,
        kind: "OPENING_BALANCE",
        reversedBy: null,
        lines: {
          some: {
            userId: params.userId,
            ledgerAccountId: params.cardLedgerAccountId,
          },
        },
      },
      select: { id: true },
    });

    if (existingOpening) {
      throw new ConflictError(
        "DUPLICATE_OPENING_BALANCE",
        "An opening balance entry already exists for this credit card.",
      );
    }

    const equityAccount = await this.repo.findSystemEquityAccount(
      tx,
      params.userId,
      "OPENING_BALANCE_EQUITY",
    );
    if (!equityAccount) {
      throw new LedgerInvariantError(
        "MISSING_SYSTEM_ACCOUNT",
        "Opening Balance Equity ledger account is missing for this user.",
      );
    }

    return this.postEntryInTx(tx, {
      userId: params.userId,
      kind: "OPENING_BALANCE",
      occurredAt: params.openingDate,
      description: `Opening balance for ${params.cardName}`,
      idempotencyKey: params.idempotencyKey ?? null,
      lines: [
        {
          ledgerAccountId: equityAccount.id,
          direction: "DEBIT",
          amountPaise: params.amountPaise,
        },
        {
          ledgerAccountId: params.cardLedgerAccountId,
          direction: "CREDIT",
          amountPaise: params.amountPaise,
        },
      ],
    });
  }

  async recordIncome(
    userId: string,
    input: IncomeTransactionInput,
    idempotencyKey?: string,
  ): Promise<{ entry: SerializedJournalEntry; replayed: boolean }> {
    const res = await this.runIdempotent<{ entry: SerializedJournalEntry }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/transactions/income",
      requestBody: input,
      execute: async (tx) => {
        const amountPaise = parsePositivePaiseString(input.amountPaise);
        const bankAccount = await tx.bankAccount.findFirst({
          where: { id: input.accountId, userId },
          select: { id: true, ledgerAccountId: true, isArchived: true, nickname: true },
        });
        if (!bankAccount) {
          throw new NotFoundError("Bank account not found.");
        }
        if (bankAccount.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived account cannot accept new transactions.",
          );
        }

        const category = await tx.category.findFirst({
          where: { id: input.categoryId, userId },
          select: { id: true, ledgerAccountId: true, kind: true, isArchived: true, name: true },
        });
        if (!category) {
          throw new NotFoundError("Category not found.");
        }
        if (category.kind !== "INCOME") {
          throw new ValidationError("Income transactions must use an INCOME category.");
        }
        if (category.isArchived) {
          throw new ConflictError(
            "CATEGORY_ARCHIVED",
            "Archived category cannot be used for new transactions.",
          );
        }

        const entry = await this.postEntryInTx(tx, {
          userId,
          kind: "INCOME",
          occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
          description: input.description,
          merchant: input.merchant ?? null,
          notes: input.notes ?? null,
          referenceNumber: input.referenceNumber ?? null,
          idempotencyKey: idempotencyKey ?? null,
          lines: [
            {
              ledgerAccountId: bankAccount.ledgerAccountId,
              direction: "DEBIT",
              amountPaise,
            },
            {
              ledgerAccountId: category.ledgerAccountId,
              direction: "CREDIT",
              amountPaise,
            },
          ],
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

  async recordExpense(
    userId: string,
    input: ExpenseTransactionInput,
    idempotencyKey?: string,
  ): Promise<{ entry: SerializedJournalEntry; replayed: boolean }> {
    const res = await this.runIdempotent<{ entry: SerializedJournalEntry }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/transactions/expense",
      requestBody: input,
      execute: async (tx) => {
        const amountPaise = parsePositivePaiseString(input.amountPaise);
        const bankAccount = await tx.bankAccount.findFirst({
          where: { id: input.accountId, userId },
          select: { id: true, ledgerAccountId: true, isArchived: true },
        });
        if (!bankAccount) {
          throw new NotFoundError("Bank account not found.");
        }
        if (bankAccount.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived account cannot accept new transactions.",
          );
        }

        const category = await tx.category.findFirst({
          where: { id: input.categoryId, userId },
          select: { id: true, ledgerAccountId: true, kind: true, isArchived: true },
        });
        if (!category) {
          throw new NotFoundError("Category not found.");
        }
        if (category.kind !== "EXPENSE") {
          throw new ValidationError("Expense transactions must use an EXPENSE category.");
        }
        if (category.isArchived) {
          throw new ConflictError(
            "CATEGORY_ARCHIVED",
            "Archived category cannot be used for new transactions.",
          );
        }

        const entry = await this.postEntryInTx(tx, {
          userId,
          kind: "EXPENSE",
          occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
          description: input.description,
          merchant: input.merchant ?? null,
          notes: input.notes ?? null,
          referenceNumber: input.referenceNumber ?? null,
          idempotencyKey: idempotencyKey ?? null,
          lines: [
            {
              ledgerAccountId: category.ledgerAccountId,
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

        return {
          statusCode: 201,
          payload: { entry: serializeJournalEntry(entry) },
          journalEntryId: entry.id,
        };
      },
    });

    return { entry: res.payload.entry, replayed: res.replayed };
  }

  async recordTransfer(
    userId: string,
    input: TransferTransactionInput,
    idempotencyKey?: string,
  ): Promise<{ entry: SerializedJournalEntry; replayed: boolean }> {
    const res = await this.runIdempotent<{ entry: SerializedJournalEntry }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/transactions/transfer",
      requestBody: input,
      execute: async (tx) => {
        if (input.fromAccountId === input.toAccountId) {
          throw new ValidationError("Source and destination accounts must be different.");
        }
        const amountPaise = parsePositivePaiseString(input.amountPaise);

        const [fromAccount, toAccount] = await Promise.all([
          tx.bankAccount.findFirst({
            where: { id: input.fromAccountId, userId },
            select: { id: true, ledgerAccountId: true, isArchived: true },
          }),
          tx.bankAccount.findFirst({
            where: { id: input.toAccountId, userId },
            select: { id: true, ledgerAccountId: true, isArchived: true },
          }),
        ]);

        if (!fromAccount || !toAccount) {
          throw new NotFoundError("Source or destination account not found.");
        }
        if (fromAccount.isArchived || toAccount.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived accounts cannot participate in transfers.",
          );
        }

        const entry = await this.postEntryInTx(tx, {
          userId,
          kind: "TRANSFER",
          occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
          description: input.description,
          notes: input.notes ?? null,
          referenceNumber: input.referenceNumber ?? null,
          idempotencyKey: idempotencyKey ?? null,
          lines: [
            {
              ledgerAccountId: toAccount.ledgerAccountId,
              direction: "DEBIT",
              amountPaise,
            },
            {
              ledgerAccountId: fromAccount.ledgerAccountId,
              direction: "CREDIT",
              amountPaise,
            },
          ],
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

  async recordRefund(
    userId: string,
    input: RefundTransactionInput,
    idempotencyKey?: string,
  ): Promise<{ entry: SerializedJournalEntry; replayed: boolean }> {
    const res = await this.runIdempotent<{ entry: SerializedJournalEntry }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/transactions/refund",
      requestBody: input,
      execute: async (tx) => {
        const amountPaise = parsePositivePaiseString(input.amountPaise);

        const bankAccount = await tx.bankAccount.findFirst({
          where: { id: input.accountId, userId },
          select: { id: true, ledgerAccountId: true, isArchived: true },
        });
        if (!bankAccount) {
          throw new NotFoundError("Receiving bank account not found.");
        }
        if (bankAccount.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived account cannot receive new transactions.",
          );
        }

        let expenseLedgerAccountId: string | undefined;
        let linkedRefundForId: string | null = null;

        if (input.originalTransactionId) {
          // Lock original expense entry to serialize concurrent partial refunds
          const original = await this.repo.lockJournalEntryForUpdate(
            tx,
            userId,
            input.originalTransactionId,
          );
          if (!original) {
            throw new NotFoundError("Original expense transaction not found.");
          }
          if (original.kind !== "EXPENSE") {
            throw new ValidationError("Refunds can only be linked to EXPENSE transactions.");
          }

          const originalFull = await this.repo.findEntryWithLinesInTx(tx, userId, original.id);
          if (!originalFull) {
            throw new NotFoundError("Original expense transaction not found.");
          }
          if (originalFull.reversedBy) {
            throw new ConflictError(
              "EXPENSE_ALREADY_REVERSED",
              "Cannot refund an expense transaction that has already been reversed.",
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

          // Lock & sum all existing non-reversed refunds linked to this expense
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

        const entry = await this.postEntryInTx(tx, {
          userId,
          kind: "REFUND",
          occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
          description: input.description,
          merchant: input.merchant ?? null,
          notes: input.notes ?? null,
          referenceNumber: input.referenceNumber ?? null,
          idempotencyKey: idempotencyKey ?? null,
          linkedRefundForId,
          lines: [
            {
              ledgerAccountId: bankAccount.ledgerAccountId,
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

        return {
          statusCode: 201,
          payload: { entry: serializeJournalEntry(entry) },
          journalEntryId: entry.id,
        };
      },
    });

    return { entry: res.payload.entry, replayed: res.replayed };
  }

  async recordAdjustment(
    userId: string,
    input: AdjustmentTransactionInput,
    idempotencyKey?: string,
  ): Promise<{ entry: SerializedJournalEntry; replayed: boolean }> {
    const res = await this.runIdempotent<{ entry: SerializedJournalEntry }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/transactions/adjustment",
      requestBody: input,
      execute: async (tx) => {
        const amountPaise = parsePositivePaiseString(input.amountPaise);

        const bankAccount = await tx.bankAccount.findFirst({
          where: { id: input.accountId, userId },
          select: { id: true, ledgerAccountId: true, isArchived: true, nickname: true },
        });
        if (!bankAccount) {
          throw new NotFoundError("Bank account not found.");
        }
        if (bankAccount.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived account cannot accept adjustments.",
          );
        }

        const equityAccount = await this.repo.findSystemEquityAccount(
          tx,
          userId,
          "RECONCILIATION_ADJUSTMENT_EQUITY",
        );
        if (!equityAccount) {
          throw new LedgerInvariantError(
            "MISSING_SYSTEM_ACCOUNT",
            "Reconciliation Adjustment Equity account is missing.",
          );
        }

        const lines =
          input.direction === "INCREASE"
            ? [
                {
                  ledgerAccountId: bankAccount.ledgerAccountId,
                  direction: "DEBIT" as const,
                  amountPaise,
                },
                {
                  ledgerAccountId: equityAccount.id,
                  direction: "CREDIT" as const,
                  amountPaise,
                },
              ]
            : [
                {
                  ledgerAccountId: equityAccount.id,
                  direction: "DEBIT" as const,
                  amountPaise,
                },
                {
                  ledgerAccountId: bankAccount.ledgerAccountId,
                  direction: "CREDIT" as const,
                  amountPaise,
                },
              ];

        const entry = await this.postEntryInTx(tx, {
          userId,
          kind: "ADJUSTMENT",
          occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
          description: `Balance adjustment (${input.direction}): ${input.reason}`,
          notes: input.notes ?? null,
          adjustmentReason: input.reason,
          idempotencyKey: idempotencyKey ?? null,
          lines,
        });

        await tx.auditLog.create({
          data: {
            userId,
            action: "BALANCE_ADJUSTMENT_POSTED",
            entityType: "JournalEntry",
            entityId: entry.id,
            reason: input.reason,
            metadata: {
              bankAccountId: bankAccount.id,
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

  /**
   * Executes immutable reversal inside an caller-managed Prisma transaction.
   */
  async voidEntryInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      entryId: string;
      reason?: string;
      idempotencyKey?: string;
    },
  ): Promise<JournalEntryWithLines> {
    const { userId, entryId, reason, idempotencyKey } = params;
    const lockedOriginal = await this.repo.lockJournalEntryForUpdate(tx, userId, entryId);
    if (!lockedOriginal) {
      throw new NotFoundError("Transaction not found.");
    }
    if (lockedOriginal.kind === "REVERSAL") {
      throw new ConflictError(
        "CANNOT_REVERSE_REVERSAL",
        "A reversal entry cannot itself be reversed.",
      );
    }

    const existingReversal = await tx.journalEntry.findFirst({
      where: { userId, reversesEntryId: entryId },
      select: { id: true },
    });
    if (existingReversal) {
      throw new ConflictError("ALREADY_REVERSED", "This transaction has already been reversed.");
    }

    // Prevent reversing an expense that still has active unreversed refunds
    if (lockedOriginal.kind === "EXPENSE") {
      const activeRefunds = await tx.$queryRaw<Array<{ cnt: bigint }>>`
        SELECT COUNT(*)::bigint AS cnt
        FROM "JournalEntry" je
        LEFT JOIN "JournalEntry" rev
          ON rev."reversesEntryId" = je.id AND rev."userId" = je."userId"
        WHERE je."userId" = ${userId}::uuid
          AND je."linkedRefundForId" = ${entryId}::uuid
          AND je.kind = 'REFUND'
          AND rev.id IS NULL
      `;
      if ((activeRefunds[0]?.cnt ?? 0n) > 0n) {
        throw new ConflictError(
          "HAS_ACTIVE_REFUNDS",
          "Reverse linked refunds before reversing the original expense.",
        );
      }
    }

    const original = await this.repo.findEntryWithLinesInTx(tx, userId, entryId);
    if (!original) {
      throw new NotFoundError("Transaction not found.");
    }

    // Execute pre-reversal domain locks and guards BEFORE postEntryInTx locks LedgerAccounts
    for (const preHandler of this.preReversalHandlers) {
      await preHandler(tx, {
        userId,
        originalEntryId: original.id,
        originalKind: original.kind,
      });
    }

    const reversalLines = original.lines.map((line) => ({
      ledgerAccountId: line.ledgerAccountId,
      direction: line.direction === "DEBIT" ? ("CREDIT" as const) : ("DEBIT" as const),
      amountPaise: line.amountPaise,
    }));

    const reversalEntry = await this.postEntryInTx(tx, {
      userId,
      kind: "REVERSAL",
      occurredAt: new Date(),
      description: reason
        ? `Reversal (${reason}): ${original.description}`
        : `Reversal of: ${original.description}`,
      merchant: original.merchant,
      notes: original.notes,
      referenceNumber: original.referenceNumber,
      adjustmentReason: reason ?? null,
      reversesEntryId: original.id,
      idempotencyKey: idempotencyKey ?? null,
      allowArchivedAccounts: true,
      skipBalanceCheck: true,
      lines: reversalLines,
    });

    for (const handler of this.reversalHandlers) {
      await handler(tx, {
        userId,
        originalEntryId: original.id,
        originalKind: original.kind,
        reversalEntryId: reversalEntry.id,
      });
    }

    await tx.auditLog.create({
      data: {
        userId,
        action: "TRANSACTION_REVERSED",
        entityType: "JournalEntry",
        entityId: original.id,
        reason: reason ?? "User requested transaction reversal",
        metadata: { reversalEntryId: reversalEntry.id },
      },
    });

    return reversalEntry;
  }

  /**
   * Immutable reversal of a previously posted JournalEntry.
   * Original entry remains untouched and included in ledger sums.
   */
  async voidEntry(
    userId: string,
    entryId: string,
    reason?: string,
    idempotencyKey?: string,
  ): Promise<{ reversalEntry: SerializedJournalEntry; replayed: boolean }> {
    const res = await this.runIdempotent<{ reversalEntry: SerializedJournalEntry }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/transactions/${entryId}/reverse`,
      requestBody: { entryId, reason: reason ?? null },
      execute: async (tx) => {
        const reversalEntry = await this.voidEntryInTx(tx, {
          userId,
          entryId,
          reason,
          idempotencyKey,
        });

        return {
          statusCode: 201,
          payload: { reversalEntry: serializeJournalEntry(reversalEntry) },
          journalEntryId: reversalEntry.id,
        };
      },
    });

    return { reversalEntry: res.payload.reversalEntry, replayed: res.replayed };
  }

  async listTransactions(
    userId: string,
    query: ListTransactionsQuery,
  ): Promise<{
    items: SerializedJournalEntry[];
    pagination: { page: number; limit: number; total: number };
  }> {
    let ledgerAccountId: string | undefined;
    if (query.accountId && query.creditCardId) {
      throw new ValidationError("Specify either accountId or creditCardId, not both.");
    }
    if (query.accountId) {
      const account = await this.prisma.bankAccount.findFirst({
        where: { id: query.accountId, userId },
        select: { ledgerAccountId: true },
      });
      if (!account) {
        throw new NotFoundError("Account not found.");
      }
      ledgerAccountId = account.ledgerAccountId;
    } else if (query.creditCardId) {
      const card = await this.prisma.creditCard.findFirst({
        where: { id: query.creditCardId, userId },
        select: { ledgerAccountId: true },
      });
      if (!card) {
        throw new NotFoundError("Credit card not found.");
      }
      ledgerAccountId = card.ledgerAccountId;
    }

    const fromDate = query.fromDate ? parseCalendarDateString(query.fromDate) : undefined;
    const toDate = query.toDate ? parseCalendarDateString(query.toDate) : undefined;

    const { items, total } = await this.repo.listEntries(userId, {
      ledgerAccountId,
      kind: query.kind,
      fromDate,
      toDate,
      page: query.page,
      limit: query.limit,
    });

    return {
      items: items.map(serializeJournalEntry),
      pagination: { page: query.page, limit: query.limit, total },
    };
  }

  async getTransactionById(userId: string, entryId: string): Promise<SerializedJournalEntry> {
    const entry = await this.repo.findEntryById(userId, entryId);
    if (!entry) {
      throw new NotFoundError("Transaction not found.");
    }
    return serializeJournalEntry(entry);
  }

  async getLedgerAccountBalance(
    userId: string,
    ledgerAccountId: string,
  ): Promise<{
    ledgerAccountId: string;
    name: string;
    type: string;
    cachedBalancePaise: string;
    computedBalancePaise: string;
    isMatched: boolean;
    currency: "INR";
  }> {
    const account = await this.repo.findLedgerAccountById(userId, ledgerAccountId);
    if (!account) {
      throw new NotFoundError("Ledger account not found.");
    }

    const { totalDebit, totalCredit } = await this.repo.getComputedBalanceForLedgerAccount(
      userId,
      ledgerAccountId,
    );
    const computed = isDebitNormalAccount(account.type)
      ? totalDebit - totalCredit
      : totalCredit - totalDebit;

    return {
      ledgerAccountId: account.id,
      name: account.name,
      type: account.type,
      cachedBalancePaise: paiseToString(account.cachedBalancePaise),
      computedBalancePaise: paiseToString(computed),
      isMatched: account.cachedBalancePaise === computed,
      currency: "INR",
    };
  }

  async getLedgerAccountEntries(
    userId: string,
    ledgerAccountId: string,
    query: ListLedgerEntriesQuery,
  ) {
    const account = await this.repo.findLedgerAccountById(userId, ledgerAccountId);
    if (!account) {
      throw new NotFoundError("Ledger account not found.");
    }

    const { items, total } = await this.repo.listLedgerAccountLines(
      userId,
      ledgerAccountId,
      query.page,
      query.limit,
    );

    return {
      ledgerAccountId: account.id,
      name: account.name,
      type: account.type,
      items: items.map((line) => ({
        lineId: line.id,
        journalEntryId: line.journalEntryId,
        kind: line.journalEntry.kind,
        direction: line.direction,
        amountPaise: paiseToString(line.amountPaise),
        currency: "INR" as const,
        occurredAt: line.journalEntry.occurredAt.toISOString(),
        postedDateIst: formatIstDateString(line.journalEntry.occurredAt),
        description: line.journalEntry.description,
        merchant: line.journalEntry.merchant,
        reversesEntryId: line.journalEntry.reversesEntryId,
      })),
      pagination: { page: query.page, limit: query.limit, total },
    };
  }

  /**
   * Independent reconciliation check: computes all account balances from JournalLine
   * and reports any discrepancies vs cachedBalancePaise without silently overwriting.
   */
  async reconcileUserLedger(userId: string): Promise<ReconciliationReport> {
    const accounts = await this.prisma.ledgerAccount.findMany({
      where: { userId },
      orderBy: { id: "asc" },
    });

    const sums = await this.prisma.$queryRaw<
      Array<{ ledgerAccountId: string; totalDebit: bigint; totalCredit: bigint }>
    >`
      SELECT
        "ledgerAccountId",
        COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN "amountPaise" ELSE 0 END), 0)::bigint AS "totalDebit",
        COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN "amountPaise" ELSE 0 END), 0)::bigint AS "totalCredit"
      FROM "JournalLine"
      WHERE "userId" = ${userId}::uuid
      GROUP BY "ledgerAccountId"
    `;

    const sumMap = new Map(sums.map((s) => [s.ledgerAccountId, s]));

    let totalDebits = 0n;
    let totalCredits = 0n;
    const discrepancies: AccountReconciliationDiscrepancy[] = [];

    for (const acc of accounts) {
      const row = sumMap.get(acc.id);
      const debit = row?.totalDebit ?? 0n;
      const credit = row?.totalCredit ?? 0n;
      totalDebits += debit;
      totalCredits += credit;

      const computed = isDebitNormalAccount(acc.type) ? debit - credit : credit - debit;
      if (computed !== acc.cachedBalancePaise) {
        discrepancies.push({
          ledgerAccountId: acc.id,
          name: acc.name,
          type: acc.type,
          cachedBalancePaise: paiseToString(acc.cachedBalancePaise),
          computedBalancePaise: paiseToString(computed),
          differencePaise: paiseToString(acc.cachedBalancePaise - computed),
        });
      }
    }

    const unbalancedRows = await this.prisma.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT COUNT(*)::bigint AS cnt
      FROM (
        SELECT je.id
        FROM "JournalEntry" je
        LEFT JOIN "JournalLine" jl
          ON jl."journalEntryId" = je.id AND jl."userId" = je."userId"
        WHERE je."userId" = ${userId}::uuid
        GROUP BY je.id
        HAVING COUNT(jl.id) < 2
          OR COALESCE(SUM(CASE WHEN jl.direction = 'DEBIT' THEN jl."amountPaise" ELSE 0 END), 0)
             <> COALESCE(SUM(CASE WHEN jl.direction = 'CREDIT' THEN jl."amountPaise" ELSE 0 END), 0)
      ) sub
    `;

    const unbalancedEntriesCount = Number(unbalancedRows[0]?.cnt ?? 0n);
    const isTrialBalanceMatched = totalDebits === totalCredits;
    const isHealthy =
      discrepancies.length === 0 && isTrialBalanceMatched && unbalancedEntriesCount === 0;

    await this.prisma.auditLog.create({
      data: {
        userId,
        action: "LEDGER_RECONCILIATION_RUN",
        entityType: "Ledger",
        metadata: {
          isHealthy,
          checkedAccountsCount: accounts.length,
          discrepanciesCount: discrepancies.length,
          unbalancedEntriesCount,
        },
      },
    });

    return {
      isHealthy,
      checkedAccountsCount: accounts.length,
      totalDebitsPaise: paiseToString(totalDebits),
      totalCreditsPaise: paiseToString(totalCredits),
      isTrialBalanceMatched,
      discrepancies,
      unbalancedEntriesCount,
    };
  }
}

export type { AppError, JOURNAL_ENTRY_INCLUDE };
