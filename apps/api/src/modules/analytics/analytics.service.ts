import {
  addCalendarDays,
  daysInMonth,
  formatIstDateString,
  paiseToString,
  parseCalendarDateString,
  parsePaiseString,
  toIstCalendarDate,
} from "@rupee-ledger/shared";
import { LedgerInvariantError, ValidationError } from "../../common/errors/app-error.js";
import { getMonthCalendarRange, previousMonthKey } from "../budgets/budgets.repository.js";
import { BudgetsService } from "../budgets/budgets.service.js";
import { AnalyticsRepository, type SnapshotLedgerEntityState } from "./analytics.repository.js";
import type {
  BudgetsAnalyticsQuery,
  CashFlowAnalyticsQuery,
  CategoriesAnalyticsQuery,
  CreateNetWorthSnapshotInput,
  DashboardQuery,
  ExpenseAnalyticsQuery,
  IncomeAnalyticsQuery,
  NetWorthHistoryQuery,
} from "./analytics.schema.js";
import type {
  AnalyticsGranularity,
  BudgetAnalyticsResult,
  CashFlowAnalyticsResult,
  CategoryBreakdownItem,
  CreditUtilizationSummary,
  DashboardAnalyticsResult,
  ExcludedFromNetWorthSummary,
  ExpenseAnalyticsResult,
  FullLedgerPositionSummary,
  HistoricalBudgetMonthSummary,
  IncomeAnalyticsResult,
  NetWorthHistoryPoint,
  NetWorthHistoryResult,
  NetWorthSummaryResult,
  SerializedNetWorthSnapshot,
  UserConfiguredNetWorthSummary,
} from "./analytics.types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAILY_WEEKLY_DAYS = 731;
const MAX_MONTHLY_DAYS = 3653;
const MAX_HISTORY_DAILY_DAYS = 366;
const MAX_HISTORY_MONTHLY_DAYS = 3653;
const MAX_SNAPSHOT_BATCH_DAYS = 31;
const MAX_DISPLAY_BPS = 1_000_000_000n;

function roundHalfUpDivSigned(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) {
    return 0n;
  }
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = (absNum + absDen / 2n) / absDen;
  if (quotient === 0n) {
    return 0n;
  }
  const negative = numerator < 0n !== denominator < 0n;
  return negative ? -quotient : quotient;
}

function ratioBps(numerator: bigint, denominator: bigint): number {
  if (denominator === 0n) {
    return 0;
  }
  const raw = roundHalfUpDivSigned(numerator * 10_000n, denominator);
  if (raw > MAX_DISPLAY_BPS) {
    return Number(MAX_DISPLAY_BPS);
  }
  if (raw < -MAX_DISPLAY_BPS) {
    return Number(-MAX_DISPLAY_BPS);
  }
  return Number(raw);
}

interface ResolvedPeriodWindow {
  fromDate: Date;
  toDate: Date;
  fromIso: string;
  toIso: string;
  prevFromDate: Date;
  prevToDate: Date;
  granularity: AnalyticsGranularity;
}

interface BucketSlot {
  bucket: string;
  startDate: string;
  endDate: string;
}

interface ComputedPosition {
  userConfigured: UserConfiguredNetWorthSummary;
  excluded: ExcludedFromNetWorthSummary;
  fullLedger: FullLedgerPositionSummary;
  creditUtilization: CreditUtilizationSummary;
  userAssetsPaise: bigint;
  userLiabilitiesPaise: bigint;
  userNetWorthPaise: bigint;
  excludedNetPaise: bigint;
  fullLedgerNetPositionPaise: bigint;
  creditCardOutstandingRawPaise: bigint;
  activeEmiPrincipalPaise: bigint;
  bankBalancesById: Map<string, bigint>;
  cardOutstandingById: Map<string, bigint>;
  emiBalanceById: Map<string, bigint>;
}

export class AnalyticsService {
  constructor(
    private readonly repo: AnalyticsRepository,
    private readonly budgetsService: BudgetsService,
  ) {}

  private currentIstToday(): Date {
    return toIstCalendarDate(new Date());
  }

  private currentIstMonthKey(): string {
    return formatIstDateString(new Date()).slice(0, 7);
  }

  private toIso(d: Date): string {
    return d.toISOString().slice(0, 10);
  }

  private resolvePeriodWindow(filter: {
    month?: string;
    year?: string;
    from?: string;
    to?: string;
    granularity?: AnalyticsGranularity;
  }): ResolvedPeriodWindow {
    let fromDate: Date;
    let toDate: Date;
    let prevFromDate: Date;
    let prevToDate: Date;
    let inferredGranularity: AnalyticsGranularity;

    if (filter.from && filter.to) {
      fromDate = parseCalendarDateString(filter.from);
      toDate = parseCalendarDateString(filter.to);
      if (fromDate.getTime() > toDate.getTime()) {
        throw new ValidationError("from date must be on or before to date.");
      }
      const spanDays = Math.floor((toDate.getTime() - fromDate.getTime()) / DAY_MS) + 1;
      prevToDate = addCalendarDays(fromDate, -1);
      prevFromDate = addCalendarDays(fromDate, -spanDays);
      inferredGranularity = spanDays > 62 ? "month" : "day";
    } else if (filter.year) {
      const y = Number(filter.year);
      fromDate = new Date(Date.UTC(y, 0, 1));
      toDate = new Date(Date.UTC(y, 11, 31));
      prevFromDate = new Date(Date.UTC(y - 1, 0, 1));
      prevToDate = new Date(Date.UTC(y - 1, 11, 31));
      inferredGranularity = "month";
    } else {
      const monthKey = filter.month ?? this.currentIstMonthKey();
      const currRange = getMonthCalendarRange(monthKey);
      const prevRange = getMonthCalendarRange(previousMonthKey(monthKey));
      fromDate = currRange.startDate;
      toDate = currRange.endDate;
      prevFromDate = prevRange.startDate;
      prevToDate = prevRange.endDate;
      inferredGranularity = "day";
    }

    const granularity = filter.granularity ?? inferredGranularity;
    const totalDays = Math.floor((toDate.getTime() - fromDate.getTime()) / DAY_MS) + 1;

    if (granularity === "month") {
      if (totalDays > MAX_MONTHLY_DAYS) {
        throw new ValidationError(
          `Date range for monthly analytics cannot exceed ${MAX_MONTHLY_DAYS} days (120 months).`,
        );
      }
    } else if (totalDays > MAX_DAILY_WEEKLY_DAYS) {
      throw new ValidationError(
        `Date range for ${granularity} analytics cannot exceed ${MAX_DAILY_WEEKLY_DAYS} days.`,
      );
    }

    return {
      fromDate,
      toDate,
      fromIso: this.toIso(fromDate),
      toIso: this.toIso(toDate),
      prevFromDate,
      prevToDate,
      granularity,
    };
  }

  private buildTrendSlots(
    fromDate: Date,
    toDate: Date,
    granularity: AnalyticsGranularity,
  ): BucketSlot[] {
    const slots: BucketSlot[] = [];

    if (granularity === "day") {
      let cursor = fromDate;
      while (cursor.getTime() <= toDate.getTime()) {
        const iso = this.toIso(cursor);
        slots.push({ bucket: iso, startDate: iso, endDate: iso });
        cursor = addCalendarDays(cursor, 1);
      }
      return slots;
    }

    if (granularity === "week") {
      const startDow = (fromDate.getUTCDay() + 6) % 7; // Monday = 0
      let monday = addCalendarDays(fromDate, -startDow);
      while (monday.getTime() <= toDate.getTime()) {
        const sunday = addCalendarDays(monday, 6);
        const startIso = this.toIso(monday);
        slots.push({
          bucket: startIso,
          startDate: startIso,
          endDate: this.toIso(sunday),
        });
        monday = addCalendarDays(monday, 7);
      }
      return slots;
    }

    let year = fromDate.getUTCFullYear();
    let month = fromDate.getUTCMonth() + 1;
    const endYear = toDate.getUTCFullYear();
    const endMonth = toDate.getUTCMonth() + 1;

    while (year < endYear || (year === endYear && month <= endMonth)) {
      const monthKey = `${year}-${String(month).padStart(2, "0")}`;
      const lastDay = daysInMonth(year, month);
      slots.push({
        bucket: monthKey,
        startDate: `${monthKey}-01`,
        endDate: `${monthKey}-${String(lastDay).padStart(2, "0")}`,
      });
      month += 1;
      if (month === 13) {
        month = 1;
        year += 1;
      }
    }
    return slots;
  }

  private serializeCategoryFlows(
    rows: Array<{
      categoryId: string;
      categoryName: string;
      isSystem: boolean;
      isArchived: boolean;
      grossAmountPaise: bigint;
      refundsAndCreditsPaise: bigint;
      netAmountPaise: bigint;
      transactionCount: bigint;
    }>,
    totalNetPaise: bigint,
    includeZero: boolean,
  ): CategoryBreakdownItem[] {
    const items: CategoryBreakdownItem[] = [];
    for (const r of rows) {
      if (!includeZero && r.netAmountPaise === 0n && r.grossAmountPaise === 0n) {
        continue;
      }
      items.push({
        categoryId: r.categoryId,
        categoryName: r.categoryName,
        isSystem: r.isSystem,
        isArchived: r.isArchived,
        grossAmountPaise: paiseToString(r.grossAmountPaise),
        refundsAndCreditsPaise: paiseToString(r.refundsAndCreditsPaise),
        netAmountPaise: paiseToString(r.netAmountPaise),
        shareBps: totalNetPaise > 0n ? ratioBps(r.netAmountPaise, totalNetPaise) : 0,
        transactionCount: Number(r.transactionCount),
      });
    }
    return items;
  }

  private computePositionFromMaps(
    state: SnapshotLedgerEntityState,
    bankBalanceMap: Map<string, bigint>,
    cardOutstandingMap: Map<string, bigint>,
    emiBalanceMap: Map<string, bigint>,
    ledgerVerified: boolean,
  ): ComputedPosition {
    let bankAssetsPaise = 0n;
    let cashAndWalletAssetsPaise = 0n;
    let creditCardSurplusAssetsPaise = 0n;
    let creditCardLiabilitiesPaise = 0n;
    let emiLiabilitiesPaise = 0n;
    let bankOverdraftLiabilitiesPaise = 0n;

    let excludedPositiveAssetsPaise = 0n;
    let excludedBankOverdraftsPaise = 0n;
    let excludedNetPaise = 0n;
    let excludedAccountsCount = 0;

    let creditCardOutstandingRawPaise = 0n;
    let activeEmiPrincipalPaise = 0n;
    let usedCreditPaise = 0n;
    let totalLimitPaise = 0n;

    const activeCardIds = new Set<string>();
    for (const card of state.creditCards) {
      if (!card.isArchived) {
        activeCardIds.add(card.id);
      }
    }

    for (const ba of state.bankAccounts) {
      const bal = bankBalanceMap.get(ba.id) ?? 0n;
      if (ba.includeInNetWorth) {
        if (bal >= 0n) {
          if (ba.accountType === "CASH" || ba.accountType === "WALLET") {
            cashAndWalletAssetsPaise += bal;
          } else {
            bankAssetsPaise += bal;
          }
        } else {
          bankOverdraftLiabilitiesPaise += -bal;
        }
      } else {
        excludedAccountsCount++;
        excludedNetPaise += bal;
        if (bal >= 0n) {
          excludedPositiveAssetsPaise += bal;
        } else {
          excludedBankOverdraftsPaise += -bal;
        }
      }
    }

    for (const card of state.creditCards) {
      const out = cardOutstandingMap.get(card.id) ?? 0n;
      creditCardOutstandingRawPaise += out;
      if (out >= 0n) {
        creditCardLiabilitiesPaise += out;
      } else {
        creditCardSurplusAssetsPaise += -out;
      }

      if (!card.isArchived) {
        totalLimitPaise += card.creditLimitPaise;
        if (out > 0n) {
          usedCreditPaise += out;
        }
      }
    }

    for (const emi of state.emiPlans) {
      const bal = emiBalanceMap.get(emi.id) ?? 0n;
      if (bal > 0n) {
        emiLiabilitiesPaise += bal;
        if (emi.status === "ACTIVE") {
          activeEmiPrincipalPaise += bal;
        }
      }
      if (
        emi.sourceType === "CREDIT_CARD" &&
        emi.status === "ACTIVE" &&
        emi.creditCardId !== null &&
        activeCardIds.has(emi.creditCardId) &&
        bal > 0n
      ) {
        usedCreditPaise += bal;
      }
    }

    const userAssetsPaise =
      bankAssetsPaise + cashAndWalletAssetsPaise + creditCardSurplusAssetsPaise;
    const userLiabilitiesPaise =
      creditCardLiabilitiesPaise + emiLiabilitiesPaise + bankOverdraftLiabilitiesPaise;
    const userNetWorthPaise = userAssetsPaise - userLiabilitiesPaise;

    const fullLedgerAssetsPaise = userAssetsPaise + excludedPositiveAssetsPaise;
    const fullLedgerLiabilitiesPaise = userLiabilitiesPaise + excludedBankOverdraftsPaise;
    const fullLedgerNetPositionPaise = fullLedgerAssetsPaise - fullLedgerLiabilitiesPaise;

    const utilizationBps = totalLimitPaise > 0n ? ratioBps(usedCreditPaise, totalLimitPaise) : 0;

    return {
      userConfigured: {
        totalAssetsPaise: paiseToString(userAssetsPaise),
        totalLiabilitiesPaise: paiseToString(userLiabilitiesPaise),
        netWorthPaise: paiseToString(userNetWorthPaise),
        bankAssetsPaise: paiseToString(bankAssetsPaise),
        cashAndWalletAssetsPaise: paiseToString(cashAndWalletAssetsPaise),
        creditCardSurplusAssetsPaise: paiseToString(creditCardSurplusAssetsPaise),
        creditCardLiabilitiesPaise: paiseToString(creditCardLiabilitiesPaise),
        emiLiabilitiesPaise: paiseToString(emiLiabilitiesPaise),
        bankOverdraftLiabilitiesPaise: paiseToString(bankOverdraftLiabilitiesPaise),
      },
      excluded: {
        excludedPositiveAssetsPaise: paiseToString(excludedPositiveAssetsPaise),
        excludedBankOverdraftsPaise: paiseToString(excludedBankOverdraftsPaise),
        excludedNetPaise: paiseToString(excludedNetPaise),
        excludedAccountsCount,
      },
      fullLedger: {
        totalAssetsPaise: paiseToString(fullLedgerAssetsPaise),
        totalLiabilitiesPaise: paiseToString(fullLedgerLiabilitiesPaise),
        netPositionPaise: paiseToString(fullLedgerNetPositionPaise),
        unclassifiedBalancePaise: paiseToString(state.unclassifiedBalancePaise),
        ledgerVerified,
      },
      creditUtilization: {
        usedCreditPaise: paiseToString(usedCreditPaise),
        totalLimitPaise: paiseToString(totalLimitPaise),
        utilizationBps,
        utilizationPercent: utilizationBps / 100,
      },
      userAssetsPaise,
      userLiabilitiesPaise,
      userNetWorthPaise,
      excludedNetPaise,
      fullLedgerNetPositionPaise,
      creditCardOutstandingRawPaise,
      activeEmiPrincipalPaise,
      bankBalancesById: bankBalanceMap,
      cardOutstandingById: cardOutstandingMap,
      emiBalanceById: emiBalanceMap,
    };
  }

  private computeLivePositionFromState(state: SnapshotLedgerEntityState): {
    position: ComputedPosition;
    archivedNonZeroAccountsCount: number;
  } {
    let ledgerVerified = state.unclassifiedBalancePaise === 0n;
    let archivedNonZeroAccountsCount = 0;

    const bankBalanceMap = new Map<string, bigint>();
    for (const ba of state.bankAccounts) {
      if (ba.cachedBalancePaise !== ba.computedBalancePaise) {
        ledgerVerified = false;
      }
      if (ba.isArchived && ba.computedBalancePaise !== 0n) {
        archivedNonZeroAccountsCount++;
      }
      bankBalanceMap.set(ba.id, ba.computedBalancePaise);
    }

    const cardOutstandingMap = new Map<string, bigint>();
    for (const cc of state.creditCards) {
      if (cc.cachedBalancePaise !== cc.computedBalancePaise) {
        ledgerVerified = false;
      }
      if (cc.isArchived && cc.computedBalancePaise !== 0n) {
        archivedNonZeroAccountsCount++;
      }
      cardOutstandingMap.set(cc.id, cc.computedBalancePaise);
    }

    const emiBalanceMap = new Map<string, bigint>();
    for (const ep of state.emiPlans) {
      if (ep.cachedBalancePaise !== ep.computedBalancePaise) {
        ledgerVerified = false;
      }
      if (ep.status === "ACTIVE" && ep.remainingPrincipalPaise !== ep.computedBalancePaise) {
        ledgerVerified = false;
      }
      emiBalanceMap.set(ep.id, ep.computedBalancePaise);
    }

    return {
      position: this.computePositionFromMaps(
        state,
        bankBalanceMap,
        cardOutstandingMap,
        emiBalanceMap,
        ledgerVerified,
      ),
      archivedNonZeroAccountsCount,
    };
  }

  async getIncomeAnalytics(
    userId: string,
    query: IncomeAnalyticsQuery,
  ): Promise<IncomeAnalyticsResult> {
    const window = this.resolvePeriodWindow(query);
    const [current, prev, rawTrends] = await Promise.all([
      this.repo.aggregateCategoryFlows(userId, "INCOME", window.fromDate, window.toDate),
      this.repo.aggregateCategoryFlows(userId, "INCOME", window.prevFromDate, window.prevToDate),
      this.repo.aggregateIncomeTrends(userId, window.fromDate, window.toDate, window.granularity),
    ]);

    let totalIncomePaise = 0n;
    let salaryIncomePaise = 0n;
    for (const row of current.categories) {
      totalIncomePaise += row.netAmountPaise;
      if (row.isSystem && row.categoryName === "Salary") {
        salaryIncomePaise += row.netAmountPaise;
      }
    }
    const otherIncomePaise = totalIncomePaise - salaryIncomePaise;

    let previousPeriodIncomePaise = 0n;
    for (const row of prev.categories) {
      previousPeriodIncomePaise += row.netAmountPaise;
    }

    const periodDeltaPaise = totalIncomePaise - previousPeriodIncomePaise;
    const trendMap = new Map(rawTrends.map((t) => [t.bucket, t]));
    const slots = this.buildTrendSlots(window.fromDate, window.toDate, window.granularity);

    return {
      period: {
        from: window.fromIso,
        to: window.toIso,
        granularity: window.granularity,
      },
      currency: "INR",
      totalIncomePaise: paiseToString(totalIncomePaise),
      salaryIncomePaise: paiseToString(salaryIncomePaise),
      otherIncomePaise: paiseToString(otherIncomePaise),
      salaryShareBps: totalIncomePaise > 0n ? ratioBps(salaryIncomePaise, totalIncomePaise) : 0,
      previousPeriodIncomePaise: paiseToString(previousPeriodIncomePaise),
      periodDeltaPaise: paiseToString(periodDeltaPaise),
      periodDeltaBps:
        previousPeriodIncomePaise > 0n ? ratioBps(periodDeltaPaise, previousPeriodIncomePaise) : 0,
      transactionCount: current.entryCount,
      byCategory: this.serializeCategoryFlows(current.categories, totalIncomePaise, false),
      trends: slots.map((s) => {
        const row = trendMap.get(s.bucket);
        const total = row?.totalIncomePaise ?? 0n;
        const salary = row?.salaryIncomePaise ?? 0n;
        return {
          bucket: s.bucket,
          startDate: s.startDate,
          endDate: s.endDate,
          totalIncomePaise: paiseToString(total),
          salaryIncomePaise: paiseToString(salary),
          otherIncomePaise: paiseToString(total - salary),
        };
      }),
    };
  }

  async getExpenseAnalytics(
    userId: string,
    query: ExpenseAnalyticsQuery,
  ): Promise<ExpenseAnalyticsResult> {
    const window = this.resolvePeriodWindow(query);
    const [current, prev, rawTrends, largestRaw] = await Promise.all([
      this.repo.aggregateCategoryFlows(userId, "EXPENSE", window.fromDate, window.toDate),
      this.repo.aggregateCategoryFlows(userId, "EXPENSE", window.prevFromDate, window.prevToDate),
      this.repo.aggregateExpenseTrends(userId, window.fromDate, window.toDate, window.granularity),
      this.repo.findLargestExpenseTransactions(userId, window.fromDate, window.toDate, {
        limit: query.largestTransactionsLimit,
        includeReversed: query.includeReversed,
        includeFullyRefunded: query.includeFullyRefunded,
      }),
    ]);

    let totalExpensePaise = 0n;
    let grossExpensePaise = 0n;
    let refundsAndCreditsPaise = 0n;
    for (const row of current.categories) {
      totalExpensePaise += row.netAmountPaise;
      grossExpensePaise += row.grossAmountPaise;
      refundsAndCreditsPaise += row.refundsAndCreditsPaise;
    }

    let previousPeriodExpensePaise = 0n;
    for (const row of prev.categories) {
      previousPeriodExpensePaise += row.netAmountPaise;
    }

    const periodDeltaPaise = totalExpensePaise - previousPeriodExpensePaise;
    const byCategory = this.serializeCategoryFlows(current.categories, totalExpensePaise, false);
    const topCategories = byCategory
      .filter((c) => parsePaiseString(c.netAmountPaise) > 0n)
      .slice(0, query.topCategoriesLimit);

    const trendMap = new Map(rawTrends.map((t) => [t.bucket, t]));
    const slots = this.buildTrendSlots(window.fromDate, window.toDate, window.granularity);

    return {
      period: {
        from: window.fromIso,
        to: window.toIso,
        granularity: window.granularity,
      },
      currency: "INR",
      totalExpensePaise: paiseToString(totalExpensePaise),
      grossExpensePaise: paiseToString(grossExpensePaise),
      refundsAndCreditsPaise: paiseToString(refundsAndCreditsPaise),
      previousPeriodExpensePaise: paiseToString(previousPeriodExpensePaise),
      periodDeltaPaise: paiseToString(periodDeltaPaise),
      periodDeltaBps:
        previousPeriodExpensePaise > 0n
          ? ratioBps(periodDeltaPaise, previousPeriodExpensePaise)
          : 0,
      transactionCount: current.entryCount,
      byCategory,
      topCategories,
      trends: slots.map((s) => {
        const row = trendMap.get(s.bucket);
        return {
          bucket: s.bucket,
          startDate: s.startDate,
          endDate: s.endDate,
          grossExpensePaise: paiseToString(row?.grossExpensePaise ?? 0n),
          refundsAndCreditsPaise: paiseToString(row?.refundsAndCreditsPaise ?? 0n),
          netExpensePaise: paiseToString(row?.netExpensePaise ?? 0n),
        };
      }),
      largestTransactions: largestRaw.map((item) => ({
        journalEntryId: item.journalEntryId,
        kind: item.kind,
        postedDateIst: item.postedDateIst,
        occurredAt: item.occurredAt.toISOString(),
        description: item.description,
        merchant: item.merchant,
        categoryId: item.categoryId,
        categoryName: item.categoryName,
        originalAmountPaise: paiseToString(item.originalAmountPaise),
        refundedAmountPaise: paiseToString(item.refundedAmountPaise),
        reversedAmountPaise: paiseToString(item.reversedAmountPaise),
        netExpensePaise: paiseToString(item.netExpensePaise),
        isReversed: item.isReversed,
        currency: "INR",
      })),
    };
  }

  async getCashFlowAnalytics(
    userId: string,
    query: CashFlowAnalyticsQuery,
  ): Promise<CashFlowAnalyticsResult> {
    const window = this.resolvePeriodWindow(query);
    const [rawBuckets, accountRows] = await Promise.all([
      this.repo.aggregateCashFlowBuckets(
        userId,
        window.fromDate,
        window.toDate,
        window.granularity,
      ),
      this.repo.aggregateAccountCashFlows(userId, window.fromDate, window.toDate),
    ]);

    let incomeReceiptsPaise = 0n;
    let loanDisbursementsPaise = 0n;
    let bankRefundsPaise = 0n;
    let bankExpensesPaise = 0n;
    let creditCardPaymentsPaise = 0n;
    let bankEmiPaymentsPaise = 0n;
    let bankEmiForeclosuresPaise = 0n;
    let internalTransfersPaise = 0n;
    let openingAndAdjustmentsDeltaPaise = 0n;

    const bucketMap = new Map(rawBuckets.map((b) => [b.bucket, b]));
    for (const b of rawBuckets) {
      incomeReceiptsPaise += b.incomeReceiptsPaise;
      loanDisbursementsPaise += b.loanDisbursementsPaise;
      bankRefundsPaise += b.bankRefundsPaise;
      bankExpensesPaise += b.bankExpensesPaise;
      creditCardPaymentsPaise += b.creditCardPaymentsPaise;
      bankEmiPaymentsPaise += b.bankEmiPaymentsPaise;
      bankEmiForeclosuresPaise += b.bankEmiForeclosuresPaise;
      internalTransfersPaise += b.internalTransfersPaise;
      openingAndAdjustmentsDeltaPaise += b.openingAndAdjustmentsDeltaPaise;
    }

    const totalMoneyReceivedPaise = incomeReceiptsPaise + loanDisbursementsPaise + bankRefundsPaise;
    const totalMoneySpentPaise =
      bankExpensesPaise + creditCardPaymentsPaise + bankEmiPaymentsPaise + bankEmiForeclosuresPaise;
    const netCashFlowPaise = totalMoneyReceivedPaise - totalMoneySpentPaise;

    const slots = this.buildTrendSlots(window.fromDate, window.toDate, window.granularity);

    return {
      period: {
        from: window.fromIso,
        to: window.toIso,
        granularity: window.granularity,
      },
      currency: "INR",
      totalMoneyReceivedPaise: paiseToString(totalMoneyReceivedPaise),
      receivedBreakdown: {
        incomeReceiptsPaise: paiseToString(incomeReceiptsPaise),
        loanDisbursementsPaise: paiseToString(loanDisbursementsPaise),
        bankRefundsPaise: paiseToString(bankRefundsPaise),
      },
      totalMoneySpentPaise: paiseToString(totalMoneySpentPaise),
      spentBreakdown: {
        bankExpensesPaise: paiseToString(bankExpensesPaise),
        creditCardPaymentsPaise: paiseToString(creditCardPaymentsPaise),
        bankEmiPaymentsPaise: paiseToString(bankEmiPaymentsPaise),
        bankEmiForeclosuresPaise: paiseToString(bankEmiForeclosuresPaise),
      },
      netCashFlowPaise: paiseToString(netCashFlowPaise),
      internalTransfersPaise: paiseToString(internalTransfersPaise),
      openingAndAdjustmentsDeltaPaise: paiseToString(openingAndAdjustmentsDeltaPaise),
      byAccount: accountRows.map((a) => ({
        bankAccountId: a.bankAccountId,
        nickname: a.nickname,
        bankName: a.bankName,
        accountType: a.accountType,
        isArchived: a.isArchived,
        inflowPaise: paiseToString(a.inflowPaise),
        outflowPaise: paiseToString(a.outflowPaise),
        netFlowPaise: paiseToString(a.inflowPaise - a.outflowPaise),
      })),
      trends: slots.map((s) => {
        const b = bucketMap.get(s.bucket);
        const rec =
          (b?.incomeReceiptsPaise ?? 0n) +
          (b?.loanDisbursementsPaise ?? 0n) +
          (b?.bankRefundsPaise ?? 0n);
        const spent =
          (b?.bankExpensesPaise ?? 0n) +
          (b?.creditCardPaymentsPaise ?? 0n) +
          (b?.bankEmiPaymentsPaise ?? 0n) +
          (b?.bankEmiForeclosuresPaise ?? 0n);
        return {
          bucket: s.bucket,
          startDate: s.startDate,
          endDate: s.endDate,
          moneyReceivedPaise: paiseToString(rec),
          moneySpentPaise: paiseToString(spent),
          netCashFlowPaise: paiseToString(rec - spent),
          internalTransfersPaise: paiseToString(b?.internalTransfersPaise ?? 0n),
        };
      }),
    };
  }

  async getCategoryAnalytics(userId: string, query: CategoriesAnalyticsQuery) {
    const window = this.resolvePeriodWindow(query);
    const { categories } = await this.repo.aggregateCategoryFlows(
      userId,
      query.kind,
      window.fromDate,
      window.toDate,
    );

    let totalNetPaise = 0n;
    for (const c of categories) {
      totalNetPaise += c.netAmountPaise;
    }

    const allItems = this.serializeCategoryFlows(categories, totalNetPaise, query.includeZero);
    const total = allItems.length;
    const skip = (query.page - 1) * query.limit;
    const items = allItems.slice(skip, skip + query.limit);

    return {
      period: {
        from: window.fromIso,
        to: window.toIso,
      },
      kind: query.kind,
      currency: "INR" as const,
      totalNetPaise: paiseToString(totalNetPaise),
      items,
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
      },
    };
  }

  async getBudgetAnalytics(
    userId: string,
    query: BudgetsAnalyticsQuery,
  ): Promise<BudgetAnalyticsResult> {
    const monthKey = query.month ?? this.currentIstMonthKey();
    const monthKeys: string[] = [];
    let cursor = monthKey;
    for (let i = 0; i < query.historyMonths; i++) {
      monthKeys.push(cursor);
      cursor = previousMonthKey(cursor);
    }

    const summaries = await Promise.all(
      monthKeys.map((mk) => this.budgetsService.getMonthlySummary(userId, { month: mk })),
    );

    const currentMonth = summaries[0]!;
    const overBudgetCategories = currentMonth.categoryBudgets.filter(
      (b) => b.alertState === "EXCEEDED",
    );
    const warningCategories = currentMonth.categoryBudgets.filter(
      (b) => b.alertState === "WARNING",
    );

    const historicalComparison: HistoricalBudgetMonthSummary[] = summaries
      .slice()
      .reverse()
      .map((s) => ({
        monthKey: s.monthKey,
        overallLimitPaise: s.overallBudget?.effectiveLimitPaise ?? null,
        totalExpensePaise: s.totalExpensePaise,
        totalBudgetedCategoriesLimitPaise: s.totalBudgetedCategoriesLimitPaise,
        totalBudgetedCategoriesSpentPaise: s.totalBudgetedCategoriesSpentPaise,
        alertsCount: s.alertsCount,
        exceededCount: s.exceededCount,
      }));

    return {
      monthKey,
      currency: "INR",
      currentMonth,
      overBudgetCategories,
      warningCategories,
      historicalComparison,
    };
  }

  async getNetWorthSummary(userId: string): Promise<NetWorthSummaryResult> {
    const todayIst = this.currentIstToday();
    const state = await this.repo.fetchLiveLedgerEntityState(userId);
    const { position, archivedNonZeroAccountsCount } = this.computeLivePositionFromState(state);

    return {
      asOfDateIst: this.toIso(todayIst),
      currency: "INR",
      userConfiguredNetWorth: position.userConfigured,
      excludedFromNetWorth: position.excluded,
      fullLedgerPosition: position.fullLedger,
      creditUtilization: position.creditUtilization,
      informational: {
        virtualSavingsGoalAllocatedPaise: paiseToString(state.virtualSavingsGoalAllocatedPaise),
        archivedNonZeroAccountsCount,
      },
      breakdown: {
        accounts: state.bankAccounts.map((ba) => ({
          bankAccountId: ba.id,
          ledgerAccountId: ba.ledgerAccountId,
          nickname: ba.nickname,
          bankName: ba.bankName,
          accountType: ba.accountType,
          includeInNetWorth: ba.includeInNetWorth,
          isArchived: ba.isArchived,
          balancePaise: paiseToString(ba.computedBalancePaise),
        })),
        creditCards: state.creditCards.map((cc) => ({
          creditCardId: cc.id,
          ledgerAccountId: cc.ledgerAccountId,
          cardName: cc.cardName,
          last4: cc.last4,
          creditLimitPaise: paiseToString(cc.creditLimitPaise),
          isArchived: cc.isArchived,
          outstandingPaise: paiseToString(cc.computedBalancePaise),
        })),
        emiPlans: state.emiPlans.map((ep) => ({
          emiPlanId: ep.id,
          principalLedgerAcctId: ep.principalLedgerAcctId,
          title: ep.title,
          sourceType: ep.sourceType,
          status: ep.status,
          creditCardId: ep.creditCardId,
          remainingPrincipalPaise: paiseToString(ep.computedBalancePaise),
        })),
      },
    };
  }

  async getDashboardAnalytics(
    userId: string,
    query: DashboardQuery,
  ): Promise<DashboardAnalyticsResult> {
    const monthKey = query.month ?? this.currentIstMonthKey();
    const prevMonth = previousMonthKey(monthKey);
    const currRange = getMonthCalendarRange(monthKey);
    const prevRange = getMonthCalendarRange(prevMonth);

    const [incomeData, expenseData, cashFlowData, budgetSummary, netWorthSummary] =
      await Promise.all([
        this.getIncomeAnalytics(userId, { month: monthKey }),
        this.getExpenseAnalytics(userId, {
          month: monthKey,
          topCategoriesLimit: 5,
          largestTransactionsLimit: 5,
          includeReversed: false,
          includeFullyRefunded: false,
        }),
        this.getCashFlowAnalytics(userId, {
          from: currRange.startIso,
          to: currRange.endIso,
          granularity: "month",
        }),
        this.budgetsService.getMonthlySummary(userId, { month: monthKey }),
        this.getNetWorthSummary(userId),
      ]);

    const totalIncome = parsePaiseString(incomeData.totalIncomePaise);
    const totalExpense = parsePaiseString(expenseData.totalExpensePaise);
    const netSavingsPaise = totalIncome - totalExpense;
    const savingsRateBps = totalIncome > 0n ? ratioBps(netSavingsPaise, totalIncome) : 0;

    const bankAssets = parsePaiseString(netWorthSummary.userConfiguredNetWorth.bankAssetsPaise);
    const cashWallet = parsePaiseString(
      netWorthSummary.userConfiguredNetWorth.cashAndWalletAssetsPaise,
    );
    const activeEmiPrincipal = netWorthSummary.breakdown.emiPlans
      .filter((e) => e.status === "ACTIVE")
      .reduce((sum, e) => sum + parsePaiseString(e.remainingPrincipalPaise), 0n);

    void prevRange;

    return {
      monthKey,
      previousMonthKey: prevMonth,
      currency: "INR",
      income: {
        totalIncomePaise: incomeData.totalIncomePaise,
        salaryIncomePaise: incomeData.salaryIncomePaise,
        otherIncomePaise: incomeData.otherIncomePaise,
        previousMonthIncomePaise: incomeData.previousPeriodIncomePaise,
        momDeltaPaise: incomeData.periodDeltaPaise,
        momDeltaBps: incomeData.periodDeltaBps,
      },
      expenses: {
        totalExpensePaise: expenseData.totalExpensePaise,
        grossExpensePaise: expenseData.grossExpensePaise,
        refundsAndCreditsPaise: expenseData.refundsAndCreditsPaise,
        previousMonthExpensePaise: expenseData.previousPeriodExpensePaise,
        momDeltaPaise: expenseData.periodDeltaPaise,
        momDeltaBps: expenseData.periodDeltaBps,
      },
      savings: {
        netSavingsPaise: paiseToString(netSavingsPaise),
        savingsRateBps,
        savingsRatePercent: savingsRateBps / 100,
      },
      cashFlow: {
        totalMoneyReceivedPaise: cashFlowData.totalMoneyReceivedPaise,
        totalMoneySpentPaise: cashFlowData.totalMoneySpentPaise,
        netCashFlowPaise: cashFlowData.netCashFlowPaise,
        internalTransfersPaise: cashFlowData.internalTransfersPaise,
      },
      balances: {
        bankAccountsPaise: netWorthSummary.userConfiguredNetWorth.bankAssetsPaise,
        cashAndWalletsPaise: netWorthSummary.userConfiguredNetWorth.cashAndWalletAssetsPaise,
        totalLiquidAssetsPaise: paiseToString(bankAssets + cashWallet),
        creditCardOutstandingPaise:
          netWorthSummary.userConfiguredNetWorth.creditCardLiabilitiesPaise,
        creditCardSurplusAssetsPaise:
          netWorthSummary.userConfiguredNetWorth.creditCardSurplusAssetsPaise,
        activeEmiPrincipalPaise: paiseToString(activeEmiPrincipal),
        creditUtilizationBps: netWorthSummary.creditUtilization.utilizationBps,
        userConfiguredNetWorth: netWorthSummary.userConfiguredNetWorth,
        fullLedgerPosition: netWorthSummary.fullLedgerPosition,
      },
      budgets: {
        overallLimitPaise: budgetSummary.overallBudget?.effectiveLimitPaise ?? null,
        overallSpentPaise: budgetSummary.overallBudget?.spentPaise ?? null,
        alertsCount: budgetSummary.alertsCount,
        exceededCount: budgetSummary.exceededCount,
      },
    };
  }

  private computeHistoricalPositionsForDates(
    state: SnapshotLedgerEntityState,
    deltas: Array<{
      ledgerAccountId: string;
      postedDateIso: string;
      debitMinusCreditPaise: bigint;
    }>,
    targetDateIsos: string[],
  ): Map<string, ComputedPosition> {
    const result = new Map<string, ComputedPosition>();
    if (targetDateIsos.length === 0) {
      return result;
    }

    const sortedDates = [...targetDateIsos].sort();
    const debitMinusCreditByLedger = new Map<string, bigint>();
    let deltaIdx = 0;

    for (const targetIso of sortedDates) {
      while (deltaIdx < deltas.length && deltas[deltaIdx]!.postedDateIso <= targetIso) {
        const d = deltas[deltaIdx]!;
        debitMinusCreditByLedger.set(
          d.ledgerAccountId,
          (debitMinusCreditByLedger.get(d.ledgerAccountId) ?? 0n) + d.debitMinusCreditPaise,
        );
        deltaIdx++;
      }

      const bankMap = new Map<string, bigint>();
      for (const ba of state.bankAccounts) {
        bankMap.set(ba.id, debitMinusCreditByLedger.get(ba.ledgerAccountId) ?? 0n);
      }

      const cardMap = new Map<string, bigint>();
      for (const cc of state.creditCards) {
        cardMap.set(cc.id, -(debitMinusCreditByLedger.get(cc.ledgerAccountId) ?? 0n));
      }

      const emiMap = new Map<string, bigint>();
      for (const ep of state.emiPlans) {
        emiMap.set(ep.id, -(debitMinusCreditByLedger.get(ep.principalLedgerAcctId) ?? 0n));
      }

      result.set(
        targetIso,
        this.computePositionFromMaps(
          state,
          bankMap,
          cardMap,
          emiMap,
          state.unclassifiedBalancePaise === 0n,
        ),
      );
    }

    return result;
  }

  async getNetWorthHistory(
    userId: string,
    query: NetWorthHistoryQuery,
  ): Promise<NetWorthHistoryResult> {
    const todayIst = this.currentIstToday();
    const todayIso = this.toIso(todayIst);

    let fromDate: Date;
    let toDate: Date;

    if (query.from && query.to) {
      fromDate = parseCalendarDateString(query.from);
      toDate = parseCalendarDateString(query.to);
      if (fromDate.getTime() > toDate.getTime()) {
        throw new ValidationError("from date must be on or before to date.");
      }
      if (query.granularity === "daily" && toDate.getTime() > todayIst.getTime()) {
        throw new ValidationError("Daily net worth history to date cannot be in the future.");
      }
    } else if (query.granularity === "daily") {
      toDate = todayIst;
      fromDate = addCalendarDays(todayIst, -29);
    } else {
      // Last 6 completed calendar months
      const currMonth = this.currentIstMonthKey();
      const currEndDay = daysInMonth(Number(currMonth.slice(0, 4)), Number(currMonth.slice(5, 7)));
      const latestCompletedMonth =
        todayIst.getUTCDate() === currEndDay ? currMonth : previousMonthKey(currMonth);
      let startMonth = latestCompletedMonth;
      for (let i = 0; i < 5; i++) {
        startMonth = previousMonthKey(startMonth);
      }
      fromDate = getMonthCalendarRange(startMonth).startDate;
      toDate = getMonthCalendarRange(latestCompletedMonth).endDate;
    }

    const spanDays = Math.floor((toDate.getTime() - fromDate.getTime()) / DAY_MS) + 1;
    if (query.granularity === "daily" && spanDays > MAX_HISTORY_DAILY_DAYS) {
      throw new ValidationError(
        `Daily net worth history span cannot exceed ${MAX_HISTORY_DAILY_DAYS} days.`,
      );
    }
    if (query.granularity === "monthly" && spanDays > MAX_HISTORY_MONTHLY_DAYS) {
      throw new ValidationError(
        `Monthly net worth history span cannot exceed ${MAX_HISTORY_MONTHLY_DAYS} days (120 months).`,
      );
    }

    // Build exact target IST dates: every daily date, OR only completed month-ends (<= min(toDate, todayIst))
    const targetDates: Date[] = [];
    if (query.granularity === "daily") {
      let c = fromDate;
      while (c.getTime() <= toDate.getTime()) {
        targetDates.push(c);
        c = addCalendarDays(c, 1);
      }
    } else {
      const effectiveUpper = toDate.getTime() <= todayIst.getTime() ? toDate : todayIst;
      let year = fromDate.getUTCFullYear();
      let month = fromDate.getUTCMonth() + 1;
      const maxYear = effectiveUpper.getUTCFullYear();
      const maxMonth = effectiveUpper.getUTCMonth() + 1;

      while (year < maxYear || (year === maxYear && month <= maxMonth)) {
        const lastDay = daysInMonth(year, month);
        const monthEnd = new Date(Date.UTC(year, month - 1, lastDay));
        if (
          monthEnd.getTime() >= fromDate.getTime() &&
          monthEnd.getTime() <= effectiveUpper.getTime()
        ) {
          targetDates.push(monthEnd);
        }
        month += 1;
        if (month === 13) {
          month = 1;
          year += 1;
        }
      }
    }

    if (targetDates.length === 0) {
      return {
        granularity: query.granularity,
        from: this.toIso(fromDate),
        to: this.toIso(toDate),
        currency: "INR",
        points: [],
      };
    }

    const minTarget = targetDates[0]!;
    const maxTarget = targetDates[targetDates.length - 1]!;
    const targetIsos = targetDates.map((d) => this.toIso(d));

    const [
      { snapshots, ledgerWriteCreatedByDate, maxAccountConfigUpdatedAt },
      entityState,
      deltas,
    ] = await Promise.all([
      this.repo.fetchSnapshotsAndStalenessInputs(userId, minTarget, maxTarget),
      query.includeLedgerComputed
        ? this.repo.fetchLiveLedgerEntityState(userId)
        : Promise.resolve(null),
      query.includeLedgerComputed
        ? this.repo.fetchDailyLedgerDeltasUpToDate(userId, maxTarget)
        : Promise.resolve([]),
    ]);

    const snapshotMap = new Map(snapshots.map((s) => [s.snapshotDateIso, s]));
    const computedMap =
      entityState !== null
        ? this.computeHistoricalPositionsForDates(entityState, deltas, targetIsos)
        : new Map<string, ComputedPosition>();

    // Precompute cumulative max(JournalEntry.createdAt) for postedDateIst <= targetIso
    const maxLedgerCreatedByTarget = new Map<string, Date | null>();
    let lwIdx = 0;
    let runningMaxCreated: Date | null = null;
    for (const targetIso of targetIsos) {
      while (
        lwIdx < ledgerWriteCreatedByDate.length &&
        ledgerWriteCreatedByDate[lwIdx]!.postedDateIso <= targetIso
      ) {
        const dt = ledgerWriteCreatedByDate[lwIdx]!.maxCreatedAt;
        if (!runningMaxCreated || dt.getTime() > runningMaxCreated.getTime()) {
          runningMaxCreated = dt;
        }
        lwIdx++;
      }
      maxLedgerCreatedByTarget.set(targetIso, runningMaxCreated);
    }

    const points: NetWorthHistoryPoint[] = [];
    for (const targetIso of targetIsos) {
      const snap = snapshotMap.get(targetIso);
      if (snap) {
        const breakdownObj =
          snap.breakdownJson && typeof snap.breakdownJson === "object"
            ? (snap.breakdownJson as Record<string, unknown>)
            : {};
        const excludedNetPaise =
          typeof breakdownObj.excludedNetPaise === "string" ? breakdownObj.excludedNetPaise : "0";
        const fullLedgerNetPositionPaise =
          typeof breakdownObj.fullLedgerNetPositionPaise === "string"
            ? breakdownObj.fullLedgerNetPositionPaise
            : paiseToString(snap.netWorthPaise + parsePaiseString(excludedNetPaise));

        const maxLedgerCreated = maxLedgerCreatedByTarget.get(targetIso) ?? null;
        const isLedgerStale =
          maxLedgerCreated !== null && maxLedgerCreated.getTime() > snap.updatedAt.getTime();
        const isConfigStale =
          maxAccountConfigUpdatedAt !== null &&
          maxAccountConfigUpdatedAt.getTime() > snap.updatedAt.getTime();

        points.push({
          snapshotDate: snap.snapshotDateIso,
          totalAssetsPaise: paiseToString(snap.totalAssetsPaise),
          totalLiabilitiesPaise: paiseToString(snap.totalLiabilitiesPaise),
          netWorthPaise: paiseToString(snap.netWorthPaise),
          excludedNetPaise,
          fullLedgerNetPositionPaise,
          source: "SNAPSHOT",
          isLedgerStale,
          isConfigStale,
          isStale: isLedgerStale || isConfigStale,
          configPolicy: "PERSISTED_AT_SNAPSHOT_TIME",
          snapshotUpdatedAt: snap.updatedAt.toISOString(),
        });
      } else if (query.includeLedgerComputed) {
        const comp = computedMap.get(targetIso);
        if (comp) {
          points.push({
            snapshotDate: targetIso,
            totalAssetsPaise: comp.userConfigured.totalAssetsPaise,
            totalLiabilitiesPaise: comp.userConfigured.totalLiabilitiesPaise,
            netWorthPaise: comp.userConfigured.netWorthPaise,
            excludedNetPaise: comp.excluded.excludedNetPaise,
            fullLedgerNetPositionPaise: comp.fullLedger.netPositionPaise,
            source: "LEDGER_COMPUTED",
            isLedgerStale: false,
            isConfigStale: false,
            isStale: false,
            configPolicy: "CURRENT_INCLUDE_IN_NET_WORTH",
            snapshotUpdatedAt: null,
          });
        }
      }
    }

    void todayIso;

    return {
      granularity: query.granularity,
      from: this.toIso(fromDate),
      to: this.toIso(toDate),
      currency: "INR",
      points,
    };
  }

  async generateNetWorthSnapshots(
    userId: string,
    input: CreateNetWorthSnapshotInput,
  ): Promise<{ snapshots: SerializedNetWorthSnapshot[] }> {
    const todayIst = this.currentIstToday();
    const todayIso = this.toIso(todayIst);

    const targetDates: Date[] = [];
    if (input.fromDate && input.toDate) {
      const from = parseCalendarDateString(input.fromDate);
      const to = parseCalendarDateString(input.toDate);
      if (from.getTime() > to.getTime()) {
        throw new ValidationError("fromDate must be on or before toDate.");
      }
      if (to.getTime() > todayIst.getTime()) {
        throw new ValidationError("Cannot generate net worth snapshots for future dates.");
      }
      const span = Math.floor((to.getTime() - from.getTime()) / DAY_MS) + 1;
      if (span > MAX_SNAPSHOT_BATCH_DAYS) {
        throw new ValidationError(
          `Snapshot rebuild range cannot exceed ${MAX_SNAPSHOT_BATCH_DAYS} dates per request.`,
        );
      }
      let c = from;
      while (c.getTime() <= to.getTime()) {
        targetDates.push(c);
        c = addCalendarDays(c, 1);
      }
    } else {
      const target = input.snapshotDate ? parseCalendarDateString(input.snapshotDate) : todayIst;
      if (target.getTime() > todayIst.getTime()) {
        throw new ValidationError("Cannot generate net worth snapshot for a future IST date.");
      }
      targetDates.push(target);
    }

    const savedRows = await this.repo.runWithSnapshotSessionLock(userId, async (client) => {
      const state = await this.repo.fetchLiveLedgerEntityState(userId, client);
      const liveCheck = this.computeLivePositionFromState(state);
      if (!liveCheck.position.fullLedger.ledgerVerified) {
        throw new LedgerInvariantError(
          "LEDGER_SNAPSHOT_VERIFICATION_FAILED",
          "Cannot persist snapshot while cached and computed ledger balances diverge.",
        );
      }

      const maxDate = targetDates[targetDates.length - 1]!;
      const needsHistoricalComputation = targetDates.some((d) => this.toIso(d) !== todayIso);
      const historicalPositions = needsHistoricalComputation
        ? this.computeHistoricalPositionsForDates(
            state,
            await this.repo.fetchDailyLedgerDeltasUpToDate(userId, maxDate, client),
            targetDates.map((d) => this.toIso(d)),
          )
        : new Map<string, ComputedPosition>();

      const results: SerializedNetWorthSnapshot[] = [];
      for (const targetDate of targetDates) {
        const targetIso = this.toIso(targetDate);
        const pos =
          targetIso === todayIso ? liveCheck.position : historicalPositions.get(targetIso)!;

        const breakdownJson = {
          ...pos.userConfigured,
          excludedNetPaise: pos.excluded.excludedNetPaise,
          fullLedgerNetPositionPaise: pos.fullLedger.netPositionPaise,
        };

        const row = await this.repo.upsertNetWorthSnapshotOnClient(client, {
          userId,
          snapshotDate: targetDate,
          totalAssetsPaise: pos.userAssetsPaise,
          totalLiabilitiesPaise: pos.userLiabilitiesPaise,
          netWorthPaise: pos.userNetWorthPaise,
          breakdownJson,
        });

        results.push({
          id: row.id,
          snapshotDate: row.snapshotDateIso,
          totalAssetsPaise: paiseToString(row.totalAssetsPaise),
          totalLiabilitiesPaise: paiseToString(row.totalLiabilitiesPaise),
          netWorthPaise: paiseToString(row.netWorthPaise),
          currency: "INR",
          breakdown: breakdownJson,
          updatedAt: row.updatedAt.toISOString(),
        });
      }

      return results;
    });

    return { snapshots: savedRows };
  }
}
