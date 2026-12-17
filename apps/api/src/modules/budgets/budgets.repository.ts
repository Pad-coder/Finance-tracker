import type { Budget, Category, Prisma, PrismaClient } from "@prisma/client";
import { daysInMonth } from "@rupee-ledger/shared";
import type { BudgetExpenseAggregate } from "./budgets.types.js";

export type BudgetWithCategory = Budget & {
  category: Category | null;
};

export interface MonthCalendarRange {
  monthKey: string;
  startDate: Date;
  endDate: Date;
  startIso: string;
  endIso: string;
}

export function getMonthCalendarRange(monthKey: string): MonthCalendarRange {
  const [yStr, mStr] = monthKey.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const lastDay = daysInMonth(year, month);
  const startDate = new Date(Date.UTC(year, month - 1, 1));
  const endDate = new Date(Date.UTC(year, month - 1, lastDay));
  return {
    monthKey,
    startDate,
    endDate,
    startIso: `${monthKey}-01`,
    endIso: `${monthKey}-${String(lastDay).padStart(2, "0")}`,
  };
}

export function previousMonthKey(monthKey: string): string {
  const [yStr, mStr] = monthKey.split("-");
  let year = Number(yStr);
  let month = Number(mStr) - 1;
  if (month === 0) {
    year -= 1;
    month = 12;
  }
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function buildBackwardMonthKeys(monthKey: string, count: number): string[] {
  const keys: string[] = [];
  let cursor = monthKey;
  for (let i = 0; i < count; i++) {
    keys.push(cursor);
    cursor = previousMonthKey(cursor);
  }
  return keys;
}

export class BudgetsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private db(tx?: Prisma.TransactionClient): PrismaClient | Prisma.TransactionClient {
    return tx ?? this.prisma;
  }

  async findById(
    userId: string,
    budgetId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<BudgetWithCategory | null> {
    return this.db(tx).budget.findFirst({
      where: { id: budgetId, userId },
      include: { category: true },
    });
  }

  async lockBudgetForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    budgetId: string,
  ): Promise<Budget | null> {
    const rows = await tx.$queryRaw<Budget[]>`
      SELECT *
      FROM "Budget"
      WHERE id = ${budgetId}::uuid
        AND "userId" = ${userId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async listByMonth(
    userId: string,
    monthKey: string,
    includeArchived: boolean,
    skip: number,
    take: number,
  ): Promise<{ items: BudgetWithCategory[]; total: number }> {
    const where: Prisma.BudgetWhereInput = {
      userId,
      monthKey,
      ...(includeArchived ? {} : { isArchived: false }),
    };

    const [items, total] = await Promise.all([
      this.prisma.budget.findMany({
        where,
        include: { category: true },
        orderBy: [{ categoryId: "asc" }, { createdAt: "asc" }],
        skip,
        take,
      }),
      this.prisma.budget.count({ where }),
    ]);

    return { items, total };
  }

  async listActivePriorChainBudgets(
    userId: string,
    monthKeys: string[],
    tx?: Prisma.TransactionClient,
  ): Promise<BudgetWithCategory[]> {
    if (monthKeys.length === 0) {
      return [];
    }
    return this.db(tx).budget.findMany({
      where: {
        userId,
        isArchived: false,
        monthKey: { in: monthKeys },
      },
      include: { category: true },
      orderBy: { monthKey: "asc" },
    });
  }

  async listExpenseCategories(userId: string, tx?: Prisma.TransactionClient): Promise<Category[]> {
    return this.db(tx).category.findMany({
      where: { userId, kind: "EXPENSE" },
      orderBy: [{ isSystem: "desc" }, { name: "asc" }],
    });
  }

  /**
   * Aggregates ledger EXPENSE consumption grouped by IST month and ledgerAccountId.
   * Uses JournalEntry.postedDateIst and JournalLine (DEBIT - CREDIT).
   */
  async aggregateExpenseByMonths(
    userId: string,
    monthKeys: string[],
    tx?: Prisma.TransactionClient,
  ): Promise<{
    byMonthAndLedger: Map<string, Map<string, BudgetExpenseAggregate>>;
    totalsByMonth: Map<string, BudgetExpenseAggregate>;
  }> {
    const byMonthAndLedger = new Map<string, Map<string, BudgetExpenseAggregate>>();
    const totalsByMonth = new Map<string, BudgetExpenseAggregate>();

    if (monthKeys.length === 0) {
      return { byMonthAndLedger, totalsByMonth };
    }

    const sortedMonths = [...monthKeys].sort();
    const minRange = getMonthCalendarRange(sortedMonths[0]!);
    const maxRange = getMonthCalendarRange(sortedMonths[sortedMonths.length - 1]!);
    const monthSet = new Set(monthKeys);

    const rows = await this.db(tx).$queryRaw<
      Array<{
        monthKey: string;
        ledgerAccountId: string;
        grossExpensesPaise: bigint;
        refundsAndCreditsPaise: bigint;
        netSpentPaise: bigint;
        transactionCount: bigint;
      }>
    >`
      SELECT
        to_char(je."postedDateIst", 'YYYY-MM') AS "monthKey",
        jl."ledgerAccountId",
        COALESCE(SUM(CASE WHEN jl.direction = 'DEBIT' THEN jl."amountPaise" ELSE 0 END), 0)::bigint AS "grossExpensesPaise",
        COALESCE(SUM(CASE WHEN jl.direction = 'CREDIT' THEN jl."amountPaise" ELSE 0 END), 0)::bigint AS "refundsAndCreditsPaise",
        COALESCE(SUM(CASE WHEN jl.direction = 'DEBIT' THEN jl."amountPaise" ELSE -jl."amountPaise" END), 0)::bigint AS "netSpentPaise",
        COUNT(DISTINCT je.id)::bigint AS "transactionCount"
      FROM "JournalLine" jl
      JOIN "JournalEntry" je
        ON je.id = jl."journalEntryId" AND je."userId" = jl."userId"
      JOIN "LedgerAccount" la
        ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
      WHERE jl."userId" = ${userId}::uuid
        AND la.type = 'EXPENSE'
        AND je."postedDateIst" >= ${minRange.startDate}::date
        AND je."postedDateIst" <= ${maxRange.endDate}::date
      GROUP BY to_char(je."postedDateIst", 'YYYY-MM'), jl."ledgerAccountId"
    `;

    for (const r of rows) {
      if (!monthSet.has(r.monthKey)) {
        continue;
      }

      let ledgerMap = byMonthAndLedger.get(r.monthKey);
      if (!ledgerMap) {
        ledgerMap = new Map();
        byMonthAndLedger.set(r.monthKey, ledgerMap);
      }

      ledgerMap.set(r.ledgerAccountId, {
        grossExpensesPaise: r.grossExpensesPaise,
        refundsAndCreditsPaise: r.refundsAndCreditsPaise,
        netSpentPaise: r.netSpentPaise,
        transactionCount: Number(r.transactionCount),
      });

      const prevTotal = totalsByMonth.get(r.monthKey) ?? {
        grossExpensesPaise: 0n,
        refundsAndCreditsPaise: 0n,
        netSpentPaise: 0n,
        transactionCount: 0,
      };
      totalsByMonth.set(r.monthKey, {
        grossExpensesPaise: prevTotal.grossExpensesPaise + r.grossExpensesPaise,
        refundsAndCreditsPaise: prevTotal.refundsAndCreditsPaise + r.refundsAndCreditsPaise,
        netSpentPaise: prevTotal.netSpentPaise + r.netSpentPaise,
        transactionCount: prevTotal.transactionCount + Number(r.transactionCount),
      });
    }

    return { byMonthAndLedger, totalsByMonth };
  }

  /**
   * Counts distinct journal entries touching EXPENSE ledger accounts in a specific month,
   * optionally restricted to one category ledgerAccountId.
   */
  async countMonthExpenseEntries(
    userId: string,
    monthKey: string,
    ledgerAccountId?: string,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const range = getMonthCalendarRange(monthKey);
    const rows = ledgerAccountId
      ? await this.db(tx).$queryRaw<Array<{ cnt: bigint }>>`
          SELECT COUNT(DISTINCT je.id)::bigint AS cnt
          FROM "JournalLine" jl
          JOIN "JournalEntry" je
            ON je.id = jl."journalEntryId" AND je."userId" = jl."userId"
          WHERE jl."userId" = ${userId}::uuid
            AND jl."ledgerAccountId" = ${ledgerAccountId}::uuid
            AND je."postedDateIst" >= ${range.startDate}::date
            AND je."postedDateIst" <= ${range.endDate}::date
        `
      : await this.db(tx).$queryRaw<Array<{ cnt: bigint }>>`
          SELECT COUNT(DISTINCT je.id)::bigint AS cnt
          FROM "JournalLine" jl
          JOIN "JournalEntry" je
            ON je.id = jl."journalEntryId" AND je."userId" = jl."userId"
          JOIN "LedgerAccount" la
            ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
          WHERE jl."userId" = ${userId}::uuid
            AND la.type = 'EXPENSE'
            AND je."postedDateIst" >= ${range.startDate}::date
            AND je."postedDateIst" <= ${range.endDate}::date
        `;
    return Number(rows[0]?.cnt ?? 0n);
  }
}
