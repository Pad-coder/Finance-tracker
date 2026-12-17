export type BudgetAlertState = "OK" | "WARNING" | "EXCEEDED";

export interface BudgetExpenseAggregate {
  grossExpensesPaise: bigint;
  refundsAndCreditsPaise: bigint;
  netSpentPaise: bigint;
  transactionCount: number;
}

export interface SerializedBudgetUsage {
  id: string;
  categoryId: string | null;
  categoryName: string | null;
  monthKey: string;
  limitPaise: string;
  manualCarryoverPaise: string;
  carriedInFromPreviousPaise: string;
  effectiveCarryoverPaise: string;
  effectiveLimitPaise: string;
  grossExpensesPaise: string;
  refundsAndCreditsPaise: string;
  spentPaise: string;
  remainingPaise: string;
  alertAtPercent: number;
  utilizationBps: number;
  utilizationPercent: number;
  alertState: BudgetAlertState;
  isAlertTriggered: boolean;
  rolloverEnabled: boolean;
  isArchived: boolean;
  currency: "INR";
  createdAt: string;
  updatedAt: string;
}

export interface SerializedSingleBudgetSummary extends SerializedBudgetUsage {
  transactionCount: number;
  periodStartIst: string;
  periodEndIst: string;
}

export interface SerializedCategorySpendItem {
  categoryId: string;
  categoryName: string;
  grossExpensesPaise: string;
  refundsAndCreditsPaise: string;
  spentPaise: string;
  budgetId: string | null;
  budgetLimitPaise: string | null;
  alertState: BudgetAlertState | null;
}

export interface SerializedMonthlyBudgetsSummary {
  monthKey: string;
  periodStartIst: string;
  periodEndIst: string;
  currency: "INR";
  overallBudget: SerializedBudgetUsage | null;
  categoryBudgets: SerializedBudgetUsage[];
  totalExpensePaise: string;
  totalGrossExpensePaise: string;
  totalRefundsAndCreditsPaise: string;
  totalBudgetedCategoriesLimitPaise: string;
  totalBudgetedCategoriesSpentPaise: string;
  unbudgetedExpensePaise: string;
  alertsCount: number;
  exceededCount: number;
  categoryBreakdown: SerializedCategorySpendItem[];
}
