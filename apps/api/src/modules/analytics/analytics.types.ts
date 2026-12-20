import type {
  SerializedMonthlyBudgetsSummary,
  SerializedBudgetUsage,
} from "../budgets/budgets.types.js";

export type AnalyticsGranularity = "day" | "week" | "month";
export type NetWorthHistoryGranularity = "daily" | "monthly";

export interface CategoryBreakdownItem {
  categoryId: string;
  categoryName: string;
  isSystem: boolean;
  isArchived: boolean;
  grossAmountPaise: string;
  refundsAndCreditsPaise: string;
  netAmountPaise: string;
  shareBps: number;
  transactionCount: number;
}

export interface IncomeTrendPoint {
  bucket: string;
  startDate: string;
  endDate: string;
  totalIncomePaise: string;
  salaryIncomePaise: string;
  otherIncomePaise: string;
}

export interface ExpenseTrendPoint {
  bucket: string;
  startDate: string;
  endDate: string;
  grossExpensePaise: string;
  refundsAndCreditsPaise: string;
  netExpensePaise: string;
}

export interface LargestExpenseItem {
  journalEntryId: string;
  kind: string;
  postedDateIst: string;
  occurredAt: string;
  description: string;
  merchant: string | null;
  categoryId: string | null;
  categoryName: string | null;
  originalAmountPaise: string;
  refundedAmountPaise: string;
  reversedAmountPaise: string;
  netExpensePaise: string;
  isReversed: boolean;
  currency: "INR";
}

export interface IncomeAnalyticsResult {
  period: {
    from: string;
    to: string;
    granularity: AnalyticsGranularity;
  };
  currency: "INR";
  totalIncomePaise: string;
  salaryIncomePaise: string;
  otherIncomePaise: string;
  salaryShareBps: number;
  previousPeriodIncomePaise: string;
  periodDeltaPaise: string;
  periodDeltaBps: number;
  transactionCount: number;
  byCategory: CategoryBreakdownItem[];
  trends: IncomeTrendPoint[];
}

export interface ExpenseAnalyticsResult {
  period: {
    from: string;
    to: string;
    granularity: AnalyticsGranularity;
  };
  currency: "INR";
  totalExpensePaise: string;
  grossExpensePaise: string;
  refundsAndCreditsPaise: string;
  previousPeriodExpensePaise: string;
  periodDeltaPaise: string;
  periodDeltaBps: number;
  transactionCount: number;
  byCategory: CategoryBreakdownItem[];
  topCategories: CategoryBreakdownItem[];
  trends: ExpenseTrendPoint[];
  largestTransactions: LargestExpenseItem[];
}

export interface AccountCashFlowItem {
  bankAccountId: string;
  nickname: string;
  bankName: string;
  accountType: string;
  isArchived: boolean;
  inflowPaise: string;
  outflowPaise: string;
  netFlowPaise: string;
}

export interface CashFlowTrendPoint {
  bucket: string;
  startDate: string;
  endDate: string;
  moneyReceivedPaise: string;
  moneySpentPaise: string;
  netCashFlowPaise: string;
  internalTransfersPaise: string;
}

export interface CashFlowAnalyticsResult {
  period: {
    from: string;
    to: string;
    granularity: AnalyticsGranularity;
  };
  currency: "INR";
  totalMoneyReceivedPaise: string;
  receivedBreakdown: {
    incomeReceiptsPaise: string;
    loanDisbursementsPaise: string;
    bankRefundsPaise: string;
  };
  totalMoneySpentPaise: string;
  spentBreakdown: {
    bankExpensesPaise: string;
    creditCardPaymentsPaise: string;
    bankEmiPaymentsPaise: string;
    bankEmiForeclosuresPaise: string;
  };
  netCashFlowPaise: string;
  internalTransfersPaise: string;
  openingAndAdjustmentsDeltaPaise: string;
  byAccount: AccountCashFlowItem[];
  trends: CashFlowTrendPoint[];
}

export interface HistoricalBudgetMonthSummary {
  monthKey: string;
  overallLimitPaise: string | null;
  totalExpensePaise: string;
  totalBudgetedCategoriesLimitPaise: string;
  totalBudgetedCategoriesSpentPaise: string;
  alertsCount: number;
  exceededCount: number;
}

export interface BudgetAnalyticsResult {
  monthKey: string;
  currency: "INR";
  currentMonth: SerializedMonthlyBudgetsSummary;
  overBudgetCategories: SerializedBudgetUsage[];
  warningCategories: SerializedBudgetUsage[];
  historicalComparison: HistoricalBudgetMonthSummary[];
}

export interface UserConfiguredNetWorthSummary {
  totalAssetsPaise: string;
  totalLiabilitiesPaise: string;
  netWorthPaise: string;
  bankAssetsPaise: string;
  cashAndWalletAssetsPaise: string;
  creditCardSurplusAssetsPaise: string;
  creditCardLiabilitiesPaise: string;
  emiLiabilitiesPaise: string;
  bankOverdraftLiabilitiesPaise: string;
}

export interface ExcludedFromNetWorthSummary {
  excludedPositiveAssetsPaise: string;
  excludedBankOverdraftsPaise: string;
  excludedNetPaise: string;
  excludedAccountsCount: number;
}

export interface FullLedgerPositionSummary {
  totalAssetsPaise: string;
  totalLiabilitiesPaise: string;
  netPositionPaise: string;
  unclassifiedBalancePaise: string;
  ledgerVerified: boolean;
}

export interface CreditUtilizationSummary {
  usedCreditPaise: string;
  totalLimitPaise: string;
  utilizationBps: number;
  utilizationPercent: number;
}

export interface NetWorthAccountBreakdown {
  bankAccountId: string;
  ledgerAccountId: string;
  nickname: string;
  bankName: string;
  accountType: string;
  includeInNetWorth: boolean;
  isArchived: boolean;
  balancePaise: string;
}

export interface NetWorthCardBreakdown {
  creditCardId: string;
  ledgerAccountId: string;
  cardName: string;
  last4: string;
  creditLimitPaise: string;
  isArchived: boolean;
  outstandingPaise: string;
}

export interface NetWorthEmiBreakdown {
  emiPlanId: string;
  principalLedgerAcctId: string;
  title: string;
  sourceType: string;
  status: string;
  creditCardId: string | null;
  remainingPrincipalPaise: string;
}

export interface NetWorthSummaryResult {
  asOfDateIst: string;
  currency: "INR";
  userConfiguredNetWorth: UserConfiguredNetWorthSummary;
  excludedFromNetWorth: ExcludedFromNetWorthSummary;
  fullLedgerPosition: FullLedgerPositionSummary;
  creditUtilization: CreditUtilizationSummary;
  informational: {
    virtualSavingsGoalAllocatedPaise: string;
    archivedNonZeroAccountsCount: number;
  };
  breakdown: {
    accounts: NetWorthAccountBreakdown[];
    creditCards: NetWorthCardBreakdown[];
    emiPlans: NetWorthEmiBreakdown[];
  };
}

export interface DashboardAnalyticsResult {
  monthKey: string;
  previousMonthKey: string;
  currency: "INR";
  income: {
    totalIncomePaise: string;
    salaryIncomePaise: string;
    otherIncomePaise: string;
    previousMonthIncomePaise: string;
    momDeltaPaise: string;
    momDeltaBps: number;
  };
  expenses: {
    totalExpensePaise: string;
    grossExpensePaise: string;
    refundsAndCreditsPaise: string;
    previousMonthExpensePaise: string;
    momDeltaPaise: string;
    momDeltaBps: number;
  };
  savings: {
    netSavingsPaise: string;
    savingsRateBps: number;
    savingsRatePercent: number;
  };
  cashFlow: {
    totalMoneyReceivedPaise: string;
    totalMoneySpentPaise: string;
    netCashFlowPaise: string;
    internalTransfersPaise: string;
  };
  balances: {
    bankAccountsPaise: string;
    cashAndWalletsPaise: string;
    totalLiquidAssetsPaise: string;
    creditCardOutstandingPaise: string;
    creditCardSurplusAssetsPaise: string;
    activeEmiPrincipalPaise: string;
    creditUtilizationBps: number;
    userConfiguredNetWorth: UserConfiguredNetWorthSummary;
    fullLedgerPosition: FullLedgerPositionSummary;
  };
  budgets: {
    overallLimitPaise: string | null;
    overallSpentPaise: string | null;
    alertsCount: number;
    exceededCount: number;
  };
}

export interface NetWorthHistoryPoint {
  snapshotDate: string;
  totalAssetsPaise: string;
  totalLiabilitiesPaise: string;
  netWorthPaise: string;
  excludedNetPaise: string;
  fullLedgerNetPositionPaise: string;
  source: "SNAPSHOT" | "LEDGER_COMPUTED";
  isLedgerStale: boolean;
  isConfigStale: boolean;
  isStale: boolean;
  configPolicy: "PERSISTED_AT_SNAPSHOT_TIME" | "CURRENT_INCLUDE_IN_NET_WORTH";
  snapshotUpdatedAt: string | null;
}

export interface NetWorthHistoryResult {
  granularity: NetWorthHistoryGranularity;
  from: string;
  to: string;
  currency: "INR";
  points: NetWorthHistoryPoint[];
}

export interface SerializedNetWorthSnapshot {
  id: string;
  snapshotDate: string;
  totalAssetsPaise: string;
  totalLiabilitiesPaise: string;
  netWorthPaise: string;
  currency: "INR";
  breakdown: UserConfiguredNetWorthSummary & {
    excludedNetPaise: string;
    fullLedgerNetPositionPaise: string;
  };
  updatedAt: string;
}
