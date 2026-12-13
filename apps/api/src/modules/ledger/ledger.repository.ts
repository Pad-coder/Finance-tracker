import type {
  JournalEntry,
  JournalLine,
  LedgerAccount,
  LedgerAccountType,
  Prisma,
  PrismaClient,
  TransactionKind,
} from "@prisma/client";

export interface LockedLedgerAccount {
  id: string;
  userId: string;
  name: string;
  type: LedgerAccountType;
  isArchived: boolean;
  cachedBalancePaise: bigint;
}

export type JournalEntryWithLines = JournalEntry & {
  lines: Array<
    JournalLine & {
      ledgerAccount: Pick<LedgerAccount, "id" | "name" | "type">;
    }
  >;
  reversedBy: { id: string } | null;
};

export const JOURNAL_ENTRY_INCLUDE = {
  lines: {
    orderBy: { createdAt: "asc" as const },
    include: {
      ledgerAccount: {
        select: { id: true, name: true, type: true },
      },
    },
  },
  reversedBy: {
    select: { id: true },
  },
} satisfies Prisma.JournalEntryInclude;

export class LedgerRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async lockLedgerAccounts(
    tx: Prisma.TransactionClient,
    userId: string,
    sortedAccountIds: string[],
  ): Promise<LockedLedgerAccount[]> {
    return tx.$queryRaw<LockedLedgerAccount[]>`
      SELECT id, "userId", name, type, "isArchived", "cachedBalancePaise"
      FROM "LedgerAccount"
      WHERE "userId" = ${userId}::uuid
        AND id = ANY(${sortedAccountIds}::uuid[])
      ORDER BY id ASC
      FOR UPDATE
    `;
  }

  async findSystemEquityAccount(
    tx: Prisma.TransactionClient,
    userId: string,
    systemCode: "OPENING_BALANCE_EQUITY" | "RECONCILIATION_ADJUSTMENT_EQUITY",
  ): Promise<LedgerAccount | null> {
    return tx.ledgerAccount.findFirst({
      where: {
        userId,
        systemCode,
        type: "EQUITY",
      },
    });
  }

  async lockJournalEntryForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    entryId: string,
  ): Promise<JournalEntry | null> {
    const rows = await tx.$queryRaw<JournalEntry[]>`
      SELECT *
      FROM "JournalEntry"
      WHERE "userId" = ${userId}::uuid
        AND id = ${entryId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async findEntryWithLinesInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    entryId: string,
  ): Promise<JournalEntryWithLines | null> {
    return tx.journalEntry.findFirst({
      where: { id: entryId, userId },
      include: JOURNAL_ENTRY_INCLUDE,
    });
  }

  async findEntryById(userId: string, entryId: string): Promise<JournalEntryWithLines | null> {
    return this.prisma.journalEntry.findFirst({
      where: { id: entryId, userId },
      include: JOURNAL_ENTRY_INCLUDE,
    });
  }

  async listEntries(
    userId: string,
    filters: {
      ledgerAccountId?: string;
      kind?: TransactionKind;
      fromDate?: Date;
      toDate?: Date;
      page: number;
      limit: number;
    },
  ): Promise<{ items: JournalEntryWithLines[]; total: number }> {
    const where: Prisma.JournalEntryWhereInput = {
      userId,
      ...(filters.kind ? { kind: filters.kind } : {}),
      ...(filters.fromDate || filters.toDate
        ? {
            postedDateIst: {
              ...(filters.fromDate ? { gte: filters.fromDate } : {}),
              ...(filters.toDate ? { lte: filters.toDate } : {}),
            },
          }
        : {}),
      ...(filters.ledgerAccountId
        ? {
            lines: {
              some: {
                userId,
                ledgerAccountId: filters.ledgerAccountId,
              },
            },
          }
        : {}),
    };

    const skip = (filters.page - 1) * filters.limit;
    const [items, total] = await Promise.all([
      this.prisma.journalEntry.findMany({
        where,
        include: JOURNAL_ENTRY_INCLUDE,
        orderBy: [{ postedDateIst: "desc" }, { createdAt: "desc" }],
        skip,
        take: filters.limit,
      }),
      this.prisma.journalEntry.count({ where }),
    ]);

    return { items, total };
  }

  async findLedgerAccountById(
    userId: string,
    ledgerAccountId: string,
  ): Promise<LedgerAccount | null> {
    return this.prisma.ledgerAccount.findFirst({
      where: { id: ledgerAccountId, userId },
    });
  }

  async getComputedBalanceForLedgerAccount(
    userId: string,
    ledgerAccountId: string,
  ): Promise<{ totalDebit: bigint; totalCredit: bigint }> {
    const rows = await this.prisma.$queryRaw<Array<{ totalDebit: bigint; totalCredit: bigint }>>`
      SELECT
        COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN "amountPaise" ELSE 0 END), 0)::bigint AS "totalDebit",
        COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN "amountPaise" ELSE 0 END), 0)::bigint AS "totalCredit"
      FROM "JournalLine"
      WHERE "userId" = ${userId}::uuid
        AND "ledgerAccountId" = ${ledgerAccountId}::uuid
    `;
    return rows[0] ?? { totalDebit: 0n, totalCredit: 0n };
  }

  async listLedgerAccountLines(
    userId: string,
    ledgerAccountId: string,
    page: number,
    limit: number,
  ): Promise<{
    items: Array<{
      id: string;
      journalEntryId: string;
      direction: "DEBIT" | "CREDIT";
      amountPaise: bigint;
      createdAt: Date;
      journalEntry: {
        id: string;
        kind: TransactionKind;
        occurredAt: Date;
        postedDateIst: Date;
        description: string;
        merchant: string | null;
        reversesEntryId: string | null;
      };
    }>;
    total: number;
  }> {
    const skip = (page - 1) * limit;
    const where: Prisma.JournalLineWhereInput = { userId, ledgerAccountId };
    const [items, total] = await Promise.all([
      this.prisma.journalLine.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
        select: {
          id: true,
          journalEntryId: true,
          direction: true,
          amountPaise: true,
          createdAt: true,
          journalEntry: {
            select: {
              id: true,
              kind: true,
              occurredAt: true,
              postedDateIst: true,
              description: true,
              merchant: true,
              reversesEntryId: true,
            },
          },
        },
      }),
      this.prisma.journalLine.count({ where }),
    ]);

    return { items, total };
  }
}
