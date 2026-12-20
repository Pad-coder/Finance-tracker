import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type pg from "pg";
import type { AnalyticsGranularity } from "./analytics.types.js";

export function toBigInt(val: bigint | string | number | null | undefined): bigint {
  if (val === null || val === undefined) {
    return 0n;
  }
  if (typeof val === "bigint") {
    return val;
  }
  return BigInt(val);
}

export interface RawCategoryFlowRow {
  categoryId: string;
  categoryName: string;
  isSystem: boolean;
  isArchived: boolean;
  grossAmountPaise: bigint;
  refundsAndCreditsPaise: bigint;
  netAmountPaise: bigint;
  transactionCount: bigint;
}

export interface RawIncomeTrendRow {
  bucket: string;
  totalIncomePaise: bigint;
  salaryIncomePaise: bigint;
}

export interface RawExpenseTrendRow {
  bucket: string;
  grossExpensePaise: bigint;
  refundsAndCreditsPaise: bigint;
  netExpensePaise: bigint;
}

export interface RawLargestExpenseRow {
  journalEntryId: string;
  kind: string;
  postedDateIst: string;
  occurredAt: Date;
  description: string;
  merchant: string | null;
  categoryId: string | null;
  categoryName: string | null;
  originalAmountPaise: bigint;
  refundedAmountPaise: bigint;
  reversedAmountPaise: bigint;
  netExpensePaise: bigint;
  isReversed: boolean;
}

export interface RawCashFlowBucketRow {
  bucket: string;
  incomeReceiptsPaise: bigint;
  loanDisbursementsPaise: bigint;
  bankRefundsPaise: bigint;
  bankExpensesPaise: bigint;
  creditCardPaymentsPaise: bigint;
  bankEmiPaymentsPaise: bigint;
  bankEmiForeclosuresPaise: bigint;
  internalTransfersPaise: bigint;
  openingAndAdjustmentsDeltaPaise: bigint;
}

export interface RawAccountCashFlowRow {
  bankAccountId: string;
  nickname: string;
  bankName: string;
  accountType: string;
  isArchived: boolean;
  inflowPaise: bigint;
  outflowPaise: bigint;
}

export interface SnapshotLedgerEntityState {
  bankAccounts: Array<{
    id: string;
    ledgerAccountId: string;
    nickname: string;
    bankName: string;
    accountType: string;
    includeInNetWorth: boolean;
    isArchived: boolean;
    cachedBalancePaise: bigint;
    computedBalancePaise: bigint;
  }>;
  creditCards: Array<{
    id: string;
    ledgerAccountId: string;
    cardName: string;
    last4: string;
    creditLimitPaise: bigint;
    isArchived: boolean;
    cachedBalancePaise: bigint;
    computedBalancePaise: bigint;
  }>;
  emiPlans: Array<{
    id: string;
    principalLedgerAcctId: string;
    title: string;
    sourceType: string;
    status: string;
    creditCardId: string | null;
    remainingPrincipalPaise: bigint;
    cachedBalancePaise: bigint;
    computedBalancePaise: bigint;
  }>;
  unclassifiedBalancePaise: bigint;
  virtualSavingsGoalAllocatedPaise: bigint;
}

export class AnalyticsRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly pool?: pg.Pool,
  ) {}

  private toIsoDate(d: Date): string {
    return d.toISOString().slice(0, 10);
  }

  private bucketSql(granularity: AnalyticsGranularity): string {
    if (granularity === "day") {
      return `to_char(je."postedDateIst", 'YYYY-MM-DD')`;
    }
    if (granularity === "week") {
      return `to_char(date_trunc('week', je."postedDateIst"::timestamp)::date, 'YYYY-MM-DD')`;
    }
    return `to_char(je."postedDateIst", 'YYYY-MM')`;
  }

  async aggregateCategoryFlows(
    userId: string,
    kind: "INCOME" | "EXPENSE",
    fromDate: Date,
    toDate: Date,
  ): Promise<{
    categories: RawCategoryFlowRow[];
    entryCount: number;
  }> {
    const grossDir = kind === "EXPENSE" ? "DEBIT" : "CREDIT";
    const contraDir = kind === "EXPENSE" ? "CREDIT" : "DEBIT";

    const fromIso = this.toIsoDate(fromDate);
    const toIso = this.toIsoDate(toDate);

    const [categories, countRows] = await Promise.all([
      this.prisma.$queryRaw<RawCategoryFlowRow[]>`
        SELECT
          c.id AS "categoryId",
          c.name AS "categoryName",
          c."isSystem",
          c."isArchived",
          COALESCE(SUM(CASE WHEN je.id IS NOT NULL AND jl.direction::text = ${grossDir} THEN jl."amountPaise" ELSE 0 END), 0)::bigint AS "grossAmountPaise",
          COALESCE(SUM(CASE WHEN je.id IS NOT NULL AND jl.direction::text = ${contraDir} THEN jl."amountPaise" ELSE 0 END), 0)::bigint AS "refundsAndCreditsPaise",
          COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN CASE WHEN jl.direction::text = ${grossDir} THEN jl."amountPaise" ELSE -jl."amountPaise" END ELSE 0 END), 0)::bigint AS "netAmountPaise",
          COUNT(DISTINCT je.id)::bigint AS "transactionCount"
        FROM "Category" c
        LEFT JOIN "JournalLine" jl
          ON jl."ledgerAccountId" = c."ledgerAccountId" AND jl."userId" = c."userId"
        LEFT JOIN "JournalEntry" je
          ON je.id = jl."journalEntryId"
          AND je."userId" = jl."userId"
          AND je."postedDateIst" >= ${fromIso}::date
          AND je."postedDateIst" <= ${toIso}::date
        WHERE c."userId" = ${userId}::uuid
          AND c.kind::text = ${kind}
        GROUP BY c.id, c.name, c."isSystem", c."isArchived"
        ORDER BY "netAmountPaise" DESC, c.name ASC
      `,
      this.prisma.$queryRaw<Array<{ cnt: bigint }>>`
        SELECT COUNT(DISTINCT je.id)::bigint AS cnt
        FROM "JournalLine" jl
        INNER JOIN "JournalEntry" je
          ON je.id = jl."journalEntryId" AND je."userId" = jl."userId"
        INNER JOIN "LedgerAccount" la
          ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
        WHERE jl."userId" = ${userId}::uuid
          AND la.type::text = ${kind}
          AND je."postedDateIst" >= ${fromIso}::date
          AND je."postedDateIst" <= ${toIso}::date
      `,
    ]);

    return {
      categories,
      entryCount: Number(countRows[0]?.cnt ?? 0n),
    };
  }

  async aggregateIncomeTrends(
    userId: string,
    fromDate: Date,
    toDate: Date,
    granularity: AnalyticsGranularity,
  ): Promise<RawIncomeTrendRow[]> {
    const bucketExpr = this.bucketSql(granularity);
    return this.prisma.$queryRawUnsafe<RawIncomeTrendRow[]>(
      `
      SELECT
        ${bucketExpr} AS bucket,
        COALESCE(SUM(CASE WHEN jl.direction = 'CREDIT' THEN jl."amountPaise" ELSE -jl."amountPaise" END), 0)::bigint AS "totalIncomePaise",
        COALESCE(SUM(
          CASE
            WHEN c."isSystem" = true AND c.kind = 'INCOME' AND c.name = 'Salary'
            THEN (CASE WHEN jl.direction = 'CREDIT' THEN jl."amountPaise" ELSE -jl."amountPaise" END)
            ELSE 0
          END
        ), 0)::bigint AS "salaryIncomePaise"
      FROM "JournalLine" jl
      INNER JOIN "JournalEntry" je
        ON je.id = jl."journalEntryId" AND je."userId" = jl."userId"
      INNER JOIN "LedgerAccount" la
        ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
      LEFT JOIN "Category" c
        ON c."ledgerAccountId" = la.id AND c."userId" = la."userId"
      WHERE jl."userId" = $1::uuid
        AND la.type = 'INCOME'
        AND je."postedDateIst" >= $2::date
        AND je."postedDateIst" <= $3::date
      GROUP BY ${bucketExpr}
      ORDER BY bucket ASC
      `,
      userId,
      this.toIsoDate(fromDate),
      this.toIsoDate(toDate),
    );
  }

  async aggregateExpenseTrends(
    userId: string,
    fromDate: Date,
    toDate: Date,
    granularity: AnalyticsGranularity,
  ): Promise<RawExpenseTrendRow[]> {
    const bucketExpr = this.bucketSql(granularity);
    return this.prisma.$queryRawUnsafe<RawExpenseTrendRow[]>(
      `
      SELECT
        ${bucketExpr} AS bucket,
        COALESCE(SUM(CASE WHEN jl.direction = 'DEBIT' THEN jl."amountPaise" ELSE 0 END), 0)::bigint AS "grossExpensePaise",
        COALESCE(SUM(CASE WHEN jl.direction = 'CREDIT' THEN jl."amountPaise" ELSE 0 END), 0)::bigint AS "refundsAndCreditsPaise",
        COALESCE(SUM(CASE WHEN jl.direction = 'DEBIT' THEN jl."amountPaise" ELSE -jl."amountPaise" END), 0)::bigint AS "netExpensePaise"
      FROM "JournalLine" jl
      INNER JOIN "JournalEntry" je
        ON je.id = jl."journalEntryId" AND je."userId" = jl."userId"
      INNER JOIN "LedgerAccount" la
        ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
      WHERE jl."userId" = $1::uuid
        AND la.type = 'EXPENSE'
        AND je."postedDateIst" >= $2::date
        AND je."postedDateIst" <= $3::date
      GROUP BY ${bucketExpr}
      ORDER BY bucket ASC
      `,
      userId,
      this.toIsoDate(fromDate),
      this.toIsoDate(toDate),
    );
  }

  async findLargestExpenseTransactions(
    userId: string,
    fromDate: Date,
    toDate: Date,
    options: {
      limit: number;
      includeReversed: boolean;
      includeFullyRefunded: boolean;
    },
  ): Promise<RawLargestExpenseRow[]> {
    const fromIso = this.toIsoDate(fromDate);
    const toIso = this.toIsoDate(toDate);
    return this.prisma.$queryRaw<RawLargestExpenseRow[]>`
      WITH base_expenses AS (
        SELECT
          je.id AS "journalEntryId",
          je.kind::text AS kind,
          je."postedDateIst",
          je."occurredAt",
          je.description,
          je.merchant,
          SUM(jl."amountPaise")::bigint AS "originalAmountPaise",
          (ARRAY_AGG(c.id ORDER BY jl."amountPaise" DESC, jl.id ASC))[1] AS "categoryId",
          (ARRAY_AGG(c.name ORDER BY jl."amountPaise" DESC, jl.id ASC))[1] AS "categoryName"
        FROM "JournalEntry" je
        INNER JOIN "JournalLine" jl
          ON jl."journalEntryId" = je.id AND jl."userId" = je."userId"
        INNER JOIN "LedgerAccount" la
          ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
        LEFT JOIN "Category" c
          ON c."ledgerAccountId" = la.id AND c."userId" = la."userId"
        WHERE je."userId" = ${userId}::uuid
          AND je."postedDateIst" >= ${fromIso}::date
          AND je."postedDateIst" <= ${toIso}::date
          AND je.kind <> 'REVERSAL'
          AND la.type = 'EXPENSE'
          AND jl.direction = 'DEBIT'
        GROUP BY je.id, je.kind, je."postedDateIst", je."occurredAt", je.description, je.merchant
      ),
      active_refunds AS (
        SELECT
          ref."linkedRefundForId" AS "entryId",
          COALESCE(SUM(jl."amountPaise"), 0)::bigint AS "refundedAmountPaise"
        FROM "JournalEntry" ref
        INNER JOIN "JournalLine" jl
          ON jl."journalEntryId" = ref.id AND jl."userId" = ref."userId"
        INNER JOIN "LedgerAccount" la
          ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
        LEFT JOIN "JournalEntry" ref_rev
          ON ref_rev."reversesEntryId" = ref.id AND ref_rev."userId" = ref."userId"
        WHERE ref."userId" = ${userId}::uuid
          AND ref.kind = 'REFUND'
          AND ref."linkedRefundForId" IS NOT NULL
          AND ref_rev.id IS NULL
          AND la.type = 'EXPENSE'
          AND jl.direction = 'CREDIT'
        GROUP BY ref."linkedRefundForId"
      ),
      reversals AS (
        SELECT
          rev."reversesEntryId" AS "entryId",
          COALESCE(SUM(jl."amountPaise"), 0)::bigint AS "reversedAmountPaise"
        FROM "JournalEntry" rev
        INNER JOIN "JournalLine" jl
          ON jl."journalEntryId" = rev.id AND jl."userId" = rev."userId"
        INNER JOIN "LedgerAccount" la
          ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
        WHERE rev."userId" = ${userId}::uuid
          AND rev.kind = 'REVERSAL'
          AND rev."reversesEntryId" IS NOT NULL
          AND la.type = 'EXPENSE'
          AND jl.direction = 'CREDIT'
        GROUP BY rev."reversesEntryId"
      )
      SELECT
        be."journalEntryId",
        be.kind,
        to_char(be."postedDateIst", 'YYYY-MM-DD') AS "postedDateIst",
        be."occurredAt",
        be.description,
        be.merchant,
        be."categoryId",
        be."categoryName",
        be."originalAmountPaise",
        COALESCE(ar."refundedAmountPaise", 0)::bigint AS "refundedAmountPaise",
        COALESCE(rv."reversedAmountPaise", 0)::bigint AS "reversedAmountPaise",
        (be."originalAmountPaise" - COALESCE(ar."refundedAmountPaise", 0) - COALESCE(rv."reversedAmountPaise", 0))::bigint AS "netExpensePaise",
        (rv."entryId" IS NOT NULL) AS "isReversed"
      FROM base_expenses be
      LEFT JOIN active_refunds ar ON ar."entryId" = be."journalEntryId"
      LEFT JOIN reversals rv ON rv."entryId" = be."journalEntryId"
      WHERE (${options.includeReversed}::boolean OR rv."entryId" IS NULL)
        AND (${options.includeFullyRefunded}::boolean OR (be."originalAmountPaise" - COALESCE(ar."refundedAmountPaise", 0) - COALESCE(rv."reversedAmountPaise", 0)) > 0)
      ORDER BY "netExpensePaise" DESC, be."postedDateIst" DESC, be."journalEntryId" ASC
      LIMIT ${options.limit}
    `;
  }

  async aggregateCashFlowBuckets(
    userId: string,
    fromDate: Date,
    toDate: Date,
    granularity: AnalyticsGranularity,
  ): Promise<RawCashFlowBucketRow[]> {
    const bucketCase =
      granularity === "day"
        ? `to_char(je."postedDateIst", 'YYYY-MM-DD')`
        : granularity === "week"
          ? `to_char(date_trunc('week', je."postedDateIst"::timestamp)::date, 'YYYY-MM-DD')`
          : `to_char(je."postedDateIst", 'YYYY-MM')`;

    if (granularity === "day") {
      return this.queryCashFlowWithBucketSql(
        userId,
        fromDate,
        toDate,
        `to_char(je."postedDateIst", 'YYYY-MM-DD')`,
      );
    }
    if (granularity === "week") {
      return this.queryCashFlowWithBucketSql(
        userId,
        fromDate,
        toDate,
        `to_char(date_trunc('week', je."postedDateIst"::timestamp)::date, 'YYYY-MM-DD')`,
      );
    }
    void bucketCase;
    return this.queryCashFlowWithBucketSql(
      userId,
      fromDate,
      toDate,
      `to_char(je."postedDateIst", 'YYYY-MM')`,
    );
  }

  private async queryCashFlowWithBucketSql(
    userId: string,
    fromDate: Date,
    toDate: Date,
    bucketSql: string,
  ): Promise<RawCashFlowBucketRow[]> {
    // Use Prisma.raw only for constant validated bucket expressions; all values remain parameterized
    const rows = await this.prisma.$queryRawUnsafe<RawCashFlowBucketRow[]>(
      `
      WITH entry_flows AS (
        SELECT
          ${bucketSql} AS bucket,
          je.kind::text AS "rawKind",
          COALESCE(orig.kind, je.kind)::text AS "effectiveKind",
          COALESCE(SUM(
            CASE
              WHEN ba.id IS NOT NULL THEN
                CASE WHEN jl.direction = 'DEBIT' THEN jl."amountPaise" ELSE -jl."amountPaise" END
              ELSE 0
            END
          ), 0)::bigint AS "bankDeltaPaise",
          COALESCE(SUM(CASE WHEN ba.id IS NOT NULL THEN jl."amountPaise" ELSE 0 END), 0)::bigint AS "bankGrossVolumePaise",
          BOOL_OR(la.type = 'LIABILITY') AS "hasLiabilityLine",
          BOOL_OR(ba.id IS NOT NULL) AS "touchesBank"
        FROM "JournalEntry" je
        LEFT JOIN "JournalEntry" orig
          ON orig.id = je."reversesEntryId" AND orig."userId" = je."userId"
        INNER JOIN "JournalLine" jl
          ON jl."journalEntryId" = je.id AND jl."userId" = je."userId"
        INNER JOIN "LedgerAccount" la
          ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
        LEFT JOIN "BankAccount" ba
          ON ba."ledgerAccountId" = la.id AND ba."userId" = la."userId"
        WHERE je."userId" = $1::uuid
          AND je."postedDateIst" >= $2::date
          AND je."postedDateIst" <= $3::date
        GROUP BY je.id, je."postedDateIst", je.kind, orig.kind
      )
      SELECT
        bucket,
        COALESCE(SUM(CASE WHEN "effectiveKind" = 'INCOME' THEN "bankDeltaPaise" ELSE 0 END), 0)::bigint AS "incomeReceiptsPaise",
        COALESCE(SUM(CASE WHEN "effectiveKind" = 'TRANSFER' AND "hasLiabilityLine" THEN "bankDeltaPaise" ELSE 0 END), 0)::bigint AS "loanDisbursementsPaise",
        COALESCE(SUM(CASE WHEN "effectiveKind" = 'REFUND' THEN "bankDeltaPaise" ELSE 0 END), 0)::bigint AS "bankRefundsPaise",
        COALESCE(SUM(CASE WHEN "effectiveKind" = 'EXPENSE' THEN -"bankDeltaPaise" ELSE 0 END), 0)::bigint AS "bankExpensesPaise",
        COALESCE(SUM(CASE WHEN "effectiveKind" = 'CC_PAYMENT' THEN -"bankDeltaPaise" ELSE 0 END), 0)::bigint AS "creditCardPaymentsPaise",
        COALESCE(SUM(CASE WHEN "effectiveKind" = 'EMI_INSTALLMENT' THEN -"bankDeltaPaise" ELSE 0 END), 0)::bigint AS "bankEmiPaymentsPaise",
        COALESCE(SUM(CASE WHEN "effectiveKind" = 'EMI_FORECLOSURE' THEN -"bankDeltaPaise" ELSE 0 END), 0)::bigint AS "bankEmiForeclosuresPaise",
        COALESCE(SUM(
          CASE
            WHEN "effectiveKind" = 'TRANSFER' AND NOT "hasLiabilityLine" AND "touchesBank"
            THEN (CASE WHEN "rawKind" = 'REVERSAL' THEN -("bankGrossVolumePaise" / 2) ELSE ("bankGrossVolumePaise" / 2) END)
            ELSE 0
          END
        ), 0)::bigint AS "internalTransfersPaise",
        COALESCE(SUM(CASE WHEN "effectiveKind" IN ('OPENING_BALANCE', 'ADJUSTMENT') THEN "bankDeltaPaise" ELSE 0 END), 0)::bigint AS "openingAndAdjustmentsDeltaPaise"
      FROM entry_flows
      GROUP BY bucket
      ORDER BY bucket ASC
      `,
      userId,
      this.toIsoDate(fromDate),
      this.toIsoDate(toDate),
    );

    return rows;
  }

  async aggregateAccountCashFlows(
    userId: string,
    fromDate: Date,
    toDate: Date,
  ): Promise<RawAccountCashFlowRow[]> {
    const fromIso = this.toIsoDate(fromDate);
    const toIso = this.toIsoDate(toDate);
    return this.prisma.$queryRaw<RawAccountCashFlowRow[]>`
      SELECT
        ba.id AS "bankAccountId",
        ba.nickname,
        ba."bankName",
        ba."accountType"::text AS "accountType",
        ba."isArchived",
        COALESCE(SUM(
          CASE
            WHEN je.id IS NOT NULL
              AND COALESCE(orig.kind, je.kind) NOT IN ('OPENING_BALANCE', 'ADJUSTMENT')
              AND jl.direction = 'DEBIT'
            THEN jl."amountPaise"
            ELSE 0
          END
        ), 0)::bigint AS "inflowPaise",
        COALESCE(SUM(
          CASE
            WHEN je.id IS NOT NULL
              AND COALESCE(orig.kind, je.kind) NOT IN ('OPENING_BALANCE', 'ADJUSTMENT')
              AND jl.direction = 'CREDIT'
            THEN jl."amountPaise"
            ELSE 0
          END
        ), 0)::bigint AS "outflowPaise"
      FROM "BankAccount" ba
      LEFT JOIN "JournalLine" jl
        ON jl."ledgerAccountId" = ba."ledgerAccountId" AND jl."userId" = ba."userId"
      LEFT JOIN "JournalEntry" je
        ON je.id = jl."journalEntryId"
        AND je."userId" = jl."userId"
        AND je."postedDateIst" >= ${fromIso}::date
        AND je."postedDateIst" <= ${toIso}::date
      LEFT JOIN "JournalEntry" orig
        ON orig.id = je."reversesEntryId" AND orig."userId" = je."userId"
      WHERE ba."userId" = ${userId}::uuid
        AND (ba."isArchived" = false OR je.id IS NOT NULL)
      GROUP BY ba.id, ba.nickname, ba."bankName", ba."accountType", ba."isArchived"
      ORDER BY ba."isArchived" ASC, ba."bankName" ASC, ba.nickname ASC
    `;
  }

  async fetchLiveLedgerEntityState(
    userId: string,
    client?: pg.PoolClient,
  ): Promise<SnapshotLedgerEntityState> {
    const query = async <T extends pg.QueryResultRow>(
      sql: string,
      params: unknown[],
    ): Promise<T[]> => {
      if (client) {
        const res = await client.query<T>(sql, params);
        return res.rows;
      }
      return this.prisma.$queryRawUnsafe<T[]>(sql, ...params);
    };

    const runBank = () =>
      query<{
        id: string;
        ledgerAccountId: string;
        nickname: string;
        bankName: string;
        accountType: string;
        includeInNetWorth: boolean;
        isArchived: boolean;
        cachedBalancePaise: bigint | string;
        computedBalancePaise: bigint | string;
      }>(
        `
        SELECT
          ba.id,
          ba."ledgerAccountId",
          ba.nickname,
          ba."bankName",
          ba."accountType"::text AS "accountType",
          ba."includeInNetWorth",
          ba."isArchived",
          la."cachedBalancePaise"::bigint AS "cachedBalancePaise",
          COALESCE(SUM(CASE WHEN jl.direction = 'DEBIT' THEN jl."amountPaise" ELSE -jl."amountPaise" END), 0)::bigint AS "computedBalancePaise"
        FROM "BankAccount" ba
        INNER JOIN "LedgerAccount" la
          ON la.id = ba."ledgerAccountId" AND la."userId" = ba."userId"
        LEFT JOIN "JournalLine" jl
          ON jl."ledgerAccountId" = la.id AND jl."userId" = la."userId"
        WHERE ba."userId" = $1::uuid
        GROUP BY ba.id, ba."ledgerAccountId", ba.nickname, ba."bankName", ba."accountType", ba."includeInNetWorth", ba."isArchived", la."cachedBalancePaise"
        ORDER BY ba."isArchived" ASC, ba."bankName" ASC, ba.nickname ASC
        `,
        [userId],
      );
    const runCards = () =>
      query<{
        id: string;
        ledgerAccountId: string;
        cardName: string;
        last4: string;
        creditLimitPaise: bigint | string;
        isArchived: boolean;
        cachedBalancePaise: bigint | string;
        computedBalancePaise: bigint | string;
      }>(
        `
        SELECT
          cc.id,
          cc."ledgerAccountId",
          cc."cardName",
          cc.last4,
          cc."creditLimitPaise"::bigint AS "creditLimitPaise",
          cc."isArchived",
          la."cachedBalancePaise"::bigint AS "cachedBalancePaise",
          COALESCE(SUM(CASE WHEN jl.direction = 'CREDIT' THEN jl."amountPaise" ELSE -jl."amountPaise" END), 0)::bigint AS "computedBalancePaise"
        FROM "CreditCard" cc
        INNER JOIN "LedgerAccount" la
          ON la.id = cc."ledgerAccountId" AND la."userId" = cc."userId"
        LEFT JOIN "JournalLine" jl
          ON jl."ledgerAccountId" = la.id AND jl."userId" = la."userId"
        WHERE cc."userId" = $1::uuid
        GROUP BY cc.id, cc."ledgerAccountId", cc."cardName", cc.last4, cc."creditLimitPaise", cc."isArchived", la."cachedBalancePaise"
        ORDER BY cc."isArchived" ASC, cc."cardName" ASC
        `,
        [userId],
      );
    const runEmis = () =>
      query<{
        id: string;
        principalLedgerAcctId: string;
        title: string;
        sourceType: string;
        status: string;
        creditCardId: string | null;
        remainingPrincipalPaise: bigint | string;
        cachedBalancePaise: bigint | string;
        computedBalancePaise: bigint | string;
      }>(
        `
        SELECT
          ep.id,
          ep."principalLedgerAcctId",
          ep.title,
          ep."sourceType"::text AS "sourceType",
          ep.status::text AS status,
          ep."creditCardId",
          ep."remainingPrincipalPaise"::bigint AS "remainingPrincipalPaise",
          la."cachedBalancePaise"::bigint AS "cachedBalancePaise",
          COALESCE(SUM(CASE WHEN jl.direction = 'CREDIT' THEN jl."amountPaise" ELSE -jl."amountPaise" END), 0)::bigint AS "computedBalancePaise"
        FROM "EmiPlan" ep
        INNER JOIN "LedgerAccount" la
          ON la.id = ep."principalLedgerAcctId" AND la."userId" = ep."userId"
        LEFT JOIN "JournalLine" jl
          ON jl."ledgerAccountId" = la.id AND jl."userId" = la."userId"
        WHERE ep."userId" = $1::uuid
        GROUP BY ep.id, ep."principalLedgerAcctId", ep.title, ep."sourceType", ep.status, ep."creditCardId", ep."remainingPrincipalPaise", la."cachedBalancePaise"
        ORDER BY ep."createdAt" ASC, ep.id ASC
        `,
        [userId],
      );
    const runUnclassified = () =>
      query<{ unclassified: bigint | string }>(
        `
        SELECT COALESCE(SUM(ABS(la."cachedBalancePaise")), 0)::bigint AS unclassified
        FROM "LedgerAccount" la
        LEFT JOIN "BankAccount" ba ON ba."ledgerAccountId" = la.id AND ba."userId" = la."userId"
        LEFT JOIN "CreditCard" cc ON cc."ledgerAccountId" = la.id AND cc."userId" = la."userId"
        LEFT JOIN "EmiPlan" ep ON ep."principalLedgerAcctId" = la.id AND ep."userId" = la."userId"
        WHERE la."userId" = $1::uuid
          AND la.type IN ('ASSET', 'LIABILITY')
          AND ba.id IS NULL
          AND cc.id IS NULL
          AND ep.id IS NULL
        `,
        [userId],
      );
    const runSavings = () =>
      query<{ allocated: bigint | string }>(
        `
        SELECT COALESCE(SUM(
          CASE WHEN sga.direction = 'ALLOCATE' THEN sga."amountPaise" ELSE -sga."amountPaise" END
        ), 0)::bigint AS allocated
        FROM "SavingsGoalAllocation" sga
        INNER JOIN "SavingsGoal" sg
          ON sg.id = sga."savingsGoalId" AND sg."userId" = sga."userId"
        WHERE sga."userId" = $1::uuid
          AND sg."isArchived" = false
        `,
        [userId],
      );

    // Note: a single pg.PoolClient cannot run concurrent queries safely without deprecation/serialization warnings
    const [bankRows, cardRows, emiRows, unclassifiedRows, savingsRows] = client
      ? [
          await runBank(),
          await runCards(),
          await runEmis(),
          await runUnclassified(),
          await runSavings(),
        ]
      : await Promise.all([runBank(), runCards(), runEmis(), runUnclassified(), runSavings()]);

    return {
      bankAccounts: bankRows.map((r) => ({
        ...r,
        cachedBalancePaise: toBigInt(r.cachedBalancePaise),
        computedBalancePaise: toBigInt(r.computedBalancePaise),
      })),
      creditCards: cardRows.map((r) => ({
        ...r,
        creditLimitPaise: toBigInt(r.creditLimitPaise),
        cachedBalancePaise: toBigInt(r.cachedBalancePaise),
        computedBalancePaise: toBigInt(r.computedBalancePaise),
      })),
      emiPlans: emiRows.map((r) => ({
        ...r,
        remainingPrincipalPaise: toBigInt(r.remainingPrincipalPaise),
        cachedBalancePaise: toBigInt(r.cachedBalancePaise),
        computedBalancePaise: toBigInt(r.computedBalancePaise),
      })),
      unclassifiedBalancePaise: toBigInt(unclassifiedRows[0]?.unclassified),
      virtualSavingsGoalAllocatedPaise: toBigInt(savingsRows[0]?.allocated),
    };
  }

  async fetchDailyLedgerDeltasUpToDate(
    userId: string,
    maxDate: Date,
    client?: pg.PoolClient,
  ): Promise<
    Array<{
      ledgerAccountId: string;
      postedDateIso: string;
      debitMinusCreditPaise: bigint;
    }>
  > {
    const sql = `
      SELECT
        jl."ledgerAccountId",
        to_char(je."postedDateIst", 'YYYY-MM-DD') AS "postedDateIso",
        COALESCE(SUM(CASE WHEN jl.direction = 'DEBIT' THEN jl."amountPaise" ELSE -jl."amountPaise" END), 0)::bigint AS "debitMinusCreditPaise"
      FROM "JournalLine" jl
      INNER JOIN "JournalEntry" je
        ON je.id = jl."journalEntryId" AND je."userId" = jl."userId"
      INNER JOIN "LedgerAccount" la
        ON la.id = jl."ledgerAccountId" AND la."userId" = jl."userId"
      WHERE jl."userId" = $1::uuid
        AND la.type IN ('ASSET', 'LIABILITY')
        AND je."postedDateIst" <= $2::date
      GROUP BY jl."ledgerAccountId", je."postedDateIst"
      ORDER BY je."postedDateIst" ASC, jl."ledgerAccountId" ASC
    `;

    const maxIso = this.toIsoDate(maxDate);
    const rows = client
      ? (
          await client.query<{
            ledgerAccountId: string;
            postedDateIso: string;
            debitMinusCreditPaise: bigint | string;
          }>(sql, [userId, maxIso])
        ).rows
      : await this.prisma.$queryRawUnsafe<
          Array<{
            ledgerAccountId: string;
            postedDateIso: string;
            debitMinusCreditPaise: bigint | string;
          }>
        >(sql, userId, maxIso);

    return rows.map((r) => ({
      ledgerAccountId: r.ledgerAccountId,
      postedDateIso: r.postedDateIso,
      debitMinusCreditPaise: toBigInt(r.debitMinusCreditPaise),
    }));
  }

  async fetchSnapshotsAndStalenessInputs(
    userId: string,
    fromDate: Date,
    toDate: Date,
  ): Promise<{
    snapshots: Array<{
      id: string;
      snapshotDateIso: string;
      totalAssetsPaise: bigint;
      totalLiabilitiesPaise: bigint;
      netWorthPaise: bigint;
      breakdownJson: unknown;
      updatedAt: Date;
    }>;
    ledgerWriteCreatedByDate: Array<{ postedDateIso: string; maxCreatedAt: Date }>;
    maxAccountConfigUpdatedAt: Date | null;
  }> {
    const fromIso = this.toIsoDate(fromDate);
    const toIso = this.toIsoDate(toDate);
    const [snapshots, ledgerWrites, configRows] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          id: string;
          snapshotDateIso: string;
          totalAssetsPaise: bigint;
          totalLiabilitiesPaise: bigint;
          netWorthPaise: bigint;
          breakdownJson: unknown;
          updatedAt: Date;
        }>
      >`
        SELECT
          id,
          to_char("snapshotDate", 'YYYY-MM-DD') AS "snapshotDateIso",
          "totalAssetsPaise",
          "totalLiabilitiesPaise",
          "netWorthPaise",
          "breakdownJson",
          "updatedAt"
        FROM "NetWorthSnapshot"
        WHERE "userId" = ${userId}::uuid
          AND "snapshotDate" >= ${fromIso}::date
          AND "snapshotDate" <= ${toIso}::date
        ORDER BY "snapshotDate" ASC
      `,
      this.prisma.$queryRaw<Array<{ postedDateIso: string; maxCreatedAt: Date }>>`
        SELECT
          to_char("postedDateIst", 'YYYY-MM-DD') AS "postedDateIso",
          MAX("createdAt") AS "maxCreatedAt"
        FROM "JournalEntry"
        WHERE "userId" = ${userId}::uuid
          AND "postedDateIst" <= ${toIso}::date
        GROUP BY "postedDateIst"
        ORDER BY "postedDateIst" ASC
      `,
      this.prisma.$queryRaw<Array<{ maxUpdatedAt: Date | null }>>`
        SELECT NULLIF(GREATEST(
          COALESCE((SELECT MAX("updatedAt") FROM "BankAccount" WHERE "userId" = ${userId}::uuid), '1970-01-01T00:00:00Z'::timestamptz),
          COALESCE((SELECT MAX("updatedAt") FROM "CreditCard" WHERE "userId" = ${userId}::uuid), '1970-01-01T00:00:00Z'::timestamptz),
          COALESCE((SELECT MAX("updatedAt") FROM "EmiPlan" WHERE "userId" = ${userId}::uuid), '1970-01-01T00:00:00Z'::timestamptz)
        ), '1970-01-01T00:00:00Z'::timestamptz) AS "maxUpdatedAt"
      `,
    ]);

    return {
      snapshots,
      ledgerWriteCreatedByDate: ledgerWrites,
      maxAccountConfigUpdatedAt: configRows[0]?.maxUpdatedAt ?? null,
    };
  }

  /**
   * Executes snapshot calculation & upsert under the approved session-level advisory lock
   * acquired BEFORE starting the REPEATABLE READ transaction, with guaranteed cleanup.
   */
  async runWithSnapshotSessionLock<T>(
    userId: string,
    execute: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    if (!this.pool) {
      throw new Error("PostgreSQL connection pool is required for session-level snapshot locking.");
    }

    const client = await this.pool.connect();
    try {
      await client.query(`SELECT pg_advisory_lock(hashtext('net_worth_snapshot:' || $1))`, [
        userId,
      ]);

      let attempt = 0;
      while (true) {
        attempt++;
        try {
          await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
          const result = await execute(client);
          await client.query("COMMIT");
          return result;
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          const pgCode = (err as { code?: string })?.code;
          if (pgCode === "40001" && attempt < 3) {
            await new Promise((resolve) => setTimeout(resolve, 10 * attempt));
            continue;
          }
          throw err;
        }
      }
    } finally {
      await client
        .query(`SELECT pg_advisory_unlock(hashtext('net_worth_snapshot:' || $1))`, [userId])
        .catch(() => undefined);
      client.release();
    }
  }

  async upsertNetWorthSnapshotOnClient(
    client: pg.PoolClient,
    params: {
      userId: string;
      snapshotDate: Date;
      totalAssetsPaise: bigint;
      totalLiabilitiesPaise: bigint;
      netWorthPaise: bigint;
      breakdownJson: Record<string, unknown>;
    },
  ): Promise<{
    id: string;
    snapshotDateIso: string;
    totalAssetsPaise: bigint;
    totalLiabilitiesPaise: bigint;
    netWorthPaise: bigint;
    breakdownJson: unknown;
    updatedAt: Date;
  }> {
    const id = randomUUID();
    const res = await client.query<{
      id: string;
      snapshotDateIso: string;
      totalAssetsPaise: bigint | string;
      totalLiabilitiesPaise: bigint | string;
      netWorthPaise: bigint | string;
      breakdownJson: unknown;
      updatedAt: Date;
    }>(
      `
      INSERT INTO "NetWorthSnapshot" (
        id,
        "userId",
        "snapshotDate",
        "totalAssetsPaise",
        "totalLiabilitiesPaise",
        "netWorthPaise",
        "breakdownJson",
        "createdAt",
        "updatedAt"
      )
      VALUES (
        $1::uuid,
        $2::uuid,
        $3::date,
        $4::bigint,
        $5::bigint,
        $6::bigint,
        $7::jsonb,
        NOW(),
        NOW()
      )
      ON CONFLICT ("userId", "snapshotDate") DO UPDATE SET
        "totalAssetsPaise" = EXCLUDED."totalAssetsPaise",
        "totalLiabilitiesPaise" = EXCLUDED."totalLiabilitiesPaise",
        "netWorthPaise" = EXCLUDED."netWorthPaise",
        "breakdownJson" = EXCLUDED."breakdownJson",
        "updatedAt" = NOW()
      RETURNING
        id,
        to_char("snapshotDate", 'YYYY-MM-DD') AS "snapshotDateIso",
        "totalAssetsPaise"::bigint AS "totalAssetsPaise",
        "totalLiabilitiesPaise"::bigint AS "totalLiabilitiesPaise",
        "netWorthPaise"::bigint AS "netWorthPaise",
        "breakdownJson",
        "updatedAt"
      `,
      [
        id,
        params.userId,
        this.toIsoDate(params.snapshotDate),
        params.totalAssetsPaise.toString(),
        params.totalLiabilitiesPaise.toString(),
        params.netWorthPaise.toString(),
        JSON.stringify(params.breakdownJson),
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error("Failed to upsert NetWorthSnapshot.");
    }

    return {
      ...row,
      totalAssetsPaise: toBigInt(row.totalAssetsPaise),
      totalLiabilitiesPaise: toBigInt(row.totalLiabilitiesPaise),
      netWorthPaise: toBigInt(row.netWorthPaise),
    };
  }
}
