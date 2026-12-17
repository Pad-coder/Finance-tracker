import type {
  CreditCard,
  CreditCardStatement,
  LineDirection,
  Prisma,
  PrismaClient,
  StatementStatus,
  TransactionKind,
} from "@prisma/client";

export interface UnsnapshottedCardLine {
  journalLineId: string;
  journalEntryId: string;
  kind: TransactionKind;
  direction: LineDirection;
  amountPaise: bigint;
  postedDateIst: Date;
}

export class CreditCardsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async lockCreditCardForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    cardId: string,
  ): Promise<CreditCard | null> {
    const rows = await tx.$queryRaw<CreditCard[]>`
      SELECT *
      FROM "CreditCard"
      WHERE id = ${cardId}::uuid
        AND "userId" = ${userId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async computeLiabilityBalancesMap(
    userId: string,
    ledgerAccountIds: string[],
  ): Promise<Map<string, bigint>> {
    if (ledgerAccountIds.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.$queryRaw<
      Array<{ ledgerAccountId: string; netOutstanding: bigint }>
    >`
      SELECT
        "ledgerAccountId",
        COALESCE(
          SUM(CASE WHEN direction = 'CREDIT' THEN "amountPaise" ELSE -"amountPaise" END),
          0
        )::bigint AS "netOutstanding"
      FROM "JournalLine"
      WHERE "userId" = ${userId}::uuid
        AND "ledgerAccountId" = ANY(${ledgerAccountIds}::uuid[])
      GROUP BY "ledgerAccountId"
    `;
    return new Map(rows.map((r) => [r.ledgerAccountId, r.netOutstanding]));
  }

  async computeActiveEmiPrincipalByCardMap(
    userId: string,
    creditCardIds: string[],
    db: PrismaClient | Prisma.TransactionClient = this.prisma,
  ): Promise<Map<string, bigint>> {
    if (creditCardIds.length === 0) {
      return new Map();
    }
    const rows = await db.$queryRaw<Array<{ creditCardId: string; totalRemaining: bigint }>>`
      SELECT
        "creditCardId",
        COALESCE(SUM("remainingPrincipalPaise"), 0)::bigint AS "totalRemaining"
      FROM "EmiPlan"
      WHERE "userId" = ${userId}::uuid
        AND "creditCardId" = ANY(${creditCardIds}::uuid[])
        AND status = 'ACTIVE'
      GROUP BY "creditCardId"
    `;
    return new Map(rows.map((r) => [r.creditCardId, r.totalRemaining]));
  }

  async getActiveEmiPrincipalForCardInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    creditCardId: string,
  ): Promise<bigint> {
    const rows = await tx.$queryRaw<Array<{ remainingPrincipalPaise: bigint }>>`
      SELECT "remainingPrincipalPaise"
      FROM "EmiPlan"
      WHERE "userId" = ${userId}::uuid
        AND "creditCardId" = ${creditCardId}::uuid
        AND status = 'ACTIVE'
      ORDER BY id ASC
      FOR UPDATE
    `;
    let total = 0n;
    for (const row of rows) {
      total += row.remainingPrincipalPaise;
    }
    return total;
  }

  async syncOverdueStatements(
    db: PrismaClient | Prisma.TransactionClient,
    userId: string,
    creditCardId: string,
    todayIst: Date,
  ): Promise<void> {
    await db.creditCardStatement.updateMany({
      where: {
        userId,
        creditCardId,
        dueDate: { lt: todayIst },
        status: { in: ["GENERATED", "PARTIALLY_PAID"] },
      },
      data: {
        status: "OVERDUE",
      },
    });
  }

  async lockUnpaidStatementsForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    creditCardId: string,
  ): Promise<CreditCardStatement[]> {
    return tx.$queryRaw<CreditCardStatement[]>`
      SELECT *
      FROM "CreditCardStatement"
      WHERE "userId" = ${userId}::uuid
        AND "creditCardId" = ${creditCardId}::uuid
        AND status IN ('GENERATED', 'PARTIALLY_PAID', 'OVERDUE')
      ORDER BY "cycleEndDate" ASC
      FOR UPDATE
    `;
  }

  async lockStatementsByIdsForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    statementIds: string[],
  ): Promise<CreditCardStatement[]> {
    if (statementIds.length === 0) {
      return [];
    }
    const sorted = Array.from(new Set(statementIds)).sort();
    return tx.$queryRaw<CreditCardStatement[]>`
      SELECT *
      FROM "CreditCardStatement"
      WHERE "userId" = ${userId}::uuid
        AND id = ANY(${sorted}::uuid[])
      ORDER BY id ASC
      FOR UPDATE
    `;
  }

  async getCumulativeSnapshottedCardBalance(
    tx: Prisma.TransactionClient,
    userId: string,
    ledgerAccountId: string,
  ): Promise<bigint> {
    const rows = await tx.$queryRaw<Array<{ netBalance: bigint }>>`
      SELECT
        COALESCE(
          SUM(CASE WHEN jl.direction = 'CREDIT' THEN jl."amountPaise" ELSE -jl."amountPaise" END),
          0
        )::bigint AS "netBalance"
      FROM "CreditCardStatementLine" csl
      INNER JOIN "JournalLine" jl
        ON jl.id = csl."journalLineId" AND jl."userId" = csl."userId"
      WHERE csl."userId" = ${userId}::uuid
        AND jl."ledgerAccountId" = ${ledgerAccountId}::uuid
    `;
    return rows[0]?.netBalance ?? 0n;
  }

  async findEarliestUnsnapshottedLineDate(
    tx: Prisma.TransactionClient,
    userId: string,
    ledgerAccountId: string,
  ): Promise<Date | null> {
    const rows = await tx.$queryRaw<Array<{ earliestDate: Date | null }>>`
      SELECT MIN(je."postedDateIst") AS "earliestDate"
      FROM "JournalLine" jl
      INNER JOIN "JournalEntry" je
        ON je.id = jl."journalEntryId" AND je."userId" = jl."userId"
      LEFT JOIN "CreditCardStatementLine" csl
        ON csl."journalLineId" = jl.id AND csl."userId" = jl."userId"
      WHERE jl."userId" = ${userId}::uuid
        AND jl."ledgerAccountId" = ${ledgerAccountId}::uuid
        AND csl.id IS NULL
    `;
    return rows[0]?.earliestDate ?? null;
  }

  async findUnsnapshottedLinesUpToDate(
    tx: Prisma.TransactionClient,
    userId: string,
    ledgerAccountId: string,
    upToCycleEndDate: Date,
  ): Promise<UnsnapshottedCardLine[]> {
    return tx.$queryRaw<UnsnapshottedCardLine[]>`
      SELECT
        jl.id AS "journalLineId",
        jl."journalEntryId",
        je.kind,
        jl.direction,
        jl."amountPaise",
        je."postedDateIst"
      FROM "JournalLine" jl
      INNER JOIN "JournalEntry" je
        ON je.id = jl."journalEntryId" AND je."userId" = jl."userId"
      LEFT JOIN "CreditCardStatementLine" csl
        ON csl."journalLineId" = jl.id AND csl."userId" = jl."userId"
      WHERE jl."userId" = ${userId}::uuid
        AND jl."ledgerAccountId" = ${ledgerAccountId}::uuid
        AND csl.id IS NULL
        AND je."postedDateIst" <= ${upToCycleEndDate}::date
      ORDER BY je."postedDateIst" ASC, jl."createdAt" ASC
    `;
  }

  async recomputeStatementSettlementInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    statement: CreditCardStatement,
    todayIst: Date,
  ): Promise<CreditCardStatement> {
    const [payAgg, creditAgg] = await Promise.all([
      tx.$queryRaw<Array<{ total: bigint }>>`
        SELECT COALESCE(SUM("amountPaise"), 0)::bigint AS total
        FROM "StatementPaymentAllocation"
        WHERE "userId" = ${userId}::uuid
          AND "statementId" = ${statement.id}::uuid
          AND "reversedByEntryId" IS NULL
      `,
      tx.$queryRaw<Array<{ total: bigint }>>`
        SELECT COALESCE(SUM("amountPaise"), 0)::bigint AS total
        FROM "StatementCreditAllocation"
        WHERE "userId" = ${userId}::uuid
          AND "statementId" = ${statement.id}::uuid
          AND "reversedByEntryId" IS NULL
      `,
    ]);

    const paymentsAppliedPaise = payAgg[0]?.total ?? 0n;
    const creditsAppliedPaise = creditAgg[0]?.total ?? 0n;
    const totalSettled = paymentsAppliedPaise + creditsAppliedPaise;

    let nextStatus: StatementStatus;
    let paidAt: Date | null = null;
    if (totalSettled >= statement.closingBalancePaise) {
      nextStatus = "PAID";
      paidAt = statement.paidAt ?? new Date();
    } else if (todayIst > statement.dueDate) {
      nextStatus = "OVERDUE";
    } else if (totalSettled > 0n) {
      nextStatus = "PARTIALLY_PAID";
    } else {
      nextStatus = "GENERATED";
    }

    return tx.creditCardStatement.update({
      where: { id: statement.id },
      data: {
        paymentsAppliedPaise,
        creditsAppliedPaise,
        status: nextStatus,
        paidAt,
      },
    });
  }
}
