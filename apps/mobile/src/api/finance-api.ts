import { authClient } from "../auth/runtime";

export interface DashboardSummaryDto {
  monthKey: string;
  previousMonthKey: string;
  currency: "INR";
  income: {
    totalIncomePaise: string;
    salaryIncomePaise: string;
    otherIncomePaise: string;
    momDeltaPaise: string;
  };
  expenses: {
    totalExpensePaise: string;
    grossExpensePaise: string;
    refundsAndCreditsPaise: string;
    momDeltaPaise: string;
  };
  savings: {
    netSavingsPaise: string;
    savingsRatePercent: number;
  };
  cashFlow: {
    totalMoneyReceivedPaise: string;
    totalMoneySpentPaise: string;
    netCashFlowPaise: string;
  };
  balances: {
    bankAccountsPaise: string;
    cashAndWalletsPaise: string;
    totalLiquidAssetsPaise: string;
    creditCardOutstandingPaise: string;
    activeEmiPrincipalPaise: string;
    creditUtilizationBps: number;
    userConfiguredNetWorth: {
      totalAssetsPaise: string;
      totalLiabilitiesPaise: string;
      netWorthPaise: string;
    };
    fullLedgerPosition: {
      netPositionPaise: string;
      ledgerVerified: boolean;
    };
  };
  budgets: {
    overallLimitPaise: string | null;
    overallSpentPaise: string | null;
    alertsCount: number;
    exceededCount: number;
  };
}

export interface NetWorthHistoryPointDto {
  snapshotDate: string;
  totalAssetsPaise: string;
  totalLiabilitiesPaise: string;
  netWorthPaise: string;
  source: "SNAPSHOT" | "LEDGER_COMPUTED";
  isStale: boolean;
}

export interface NetWorthHistoryDto {
  granularity: "daily" | "monthly";
  from: string;
  to: string;
  currency: "INR";
  points: NetWorthHistoryPointDto[];
}

export interface ReminderDto {
  id: string;
  type: string;
  title: string;
  body: string | null;
  dueDate: string;
  remindAt: string;
  status: string;
  isOverdue: boolean;
}

export interface BudgetSummaryItemDto {
  budgetId: string;
  categoryId: string | null;
  categoryName: string | null;
  effectiveLimitPaise: string;
  spentPaise: string;
  remainingPaise: string;
  utilizationPercent: number;
  isAlertTriggered: boolean;
  isExceeded: boolean;
}

export interface BudgetsMonthlySummaryDto {
  monthKey: string;
  overallBudget: BudgetSummaryItemDto | null;
  categoryBudgets: BudgetSummaryItemDto[];
  alertsCount: number;
  exceededCount: number;
}

export type AccountTypeDto = "SAVINGS" | "SALARY" | "CURRENT" | "CASH" | "WALLET";

export interface CreateAccountPayload {
  accountType: AccountTypeDto;
  bankName: string;
  nickname: string;
  last4?: string;
  openingDate?: string;
  openingBalancePaise?: string;
  isDefault?: boolean;
  includeInNetWorth?: boolean;
}

export interface BankAccountDto {
  id: string;
  ledgerAccountId: string;
  accountType: AccountTypeDto;
  bankName: string;
  nickname: string;
  last4: string | null;
  openingDate: string;
  currency: string;
  isDefault: boolean;
  includeInNetWorth: boolean;
  isArchived: boolean;
  cachedBalancePaise: string;
  createdAt: string;
  updatedAt: string;
}

export type CardNetworkDto = "VISA" | "MASTERCARD" | "RUPAY" | "AMEX" | "DINERS" | "OTHER";

export interface CreditCardDto {
  id: string;
  ledgerAccountId: string;
  issuerBank: string;
  cardName: string;
  displayName: string | null;
  last4: string;
  network: CardNetworkDto;
  creditLimitPaise: string;
  outstandingPaise: string;
  availableCreditPaise: string;
  statementCycleDay: number;
  gracePeriodDays: number;
  minDuePercentBps: number;
  minDueFloorPaise: string;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCreditCardPayload {
  issuerBank: string;
  cardName: string;
  displayName?: string | null;
  last4: string;
  network: CardNetworkDto;
  creditLimitPaise: string;
  statementCycleDay: number;
  gracePeriodDays?: number;
  openingDate?: string;
  openingBalancePaise?: string;
}

export interface UpdateCreditCardPayload {
  issuerBank?: string;
  cardName?: string;
  displayName?: string | null;
  last4?: string;
  network?: CardNetworkDto;
  creditLimitPaise?: string;
  statementCycleDay?: number;
  gracePeriodDays?: number;
}

export const financeApi = {
  listAccounts: () => authClient.get<BankAccountDto[]>("/api/v1/accounts"),

  createAccount: (payload: CreateAccountPayload, idempotencyKey: string) =>
    authClient.post<BankAccountDto>("/api/v1/accounts", payload, {
      headers: { "Idempotency-Key": idempotencyKey },
    }),

  listCreditCards: () => authClient.get<CreditCardDto[]>("/api/v1/credit-cards"),

  createCreditCard: (payload: CreateCreditCardPayload, idempotencyKey: string) =>
    authClient.post<CreditCardDto>("/api/v1/credit-cards", payload, {
      headers: { "Idempotency-Key": idempotencyKey },
    }),

  updateCreditCard: (id: string, payload: UpdateCreditCardPayload) =>
    authClient.patch<CreditCardDto>(`/api/v1/credit-cards/${encodeURIComponent(id)}`, payload),

  archiveCreditCard: (id: string) =>
    authClient.post<CreditCardDto>(`/api/v1/credit-cards/${encodeURIComponent(id)}/archive`),

  getDashboard: (monthKey?: string) =>
    authClient.get<DashboardSummaryDto>(
      monthKey
        ? `/api/v1/analytics/dashboard?month=${encodeURIComponent(monthKey)}`
        : "/api/v1/analytics/dashboard",
    ),

  getNetWorthHistory: (granularity: "daily" | "monthly" = "monthly") =>
    authClient.get<NetWorthHistoryDto>(
      `/api/v1/analytics/net-worth/history?granularity=${granularity}`,
    ),

  getBudgetsSummary: (monthKey: string) =>
    authClient.get<BudgetsMonthlySummaryDto>(
      `/api/v1/budgets/summary?month=${encodeURIComponent(monthKey)}`,
    ),

  listReminders: () => authClient.get<ReminderDto[]>("/api/v1/reminders?limit=50"),

  completeReminder: (id: string) => authClient.post(`/api/v1/reminders/${id}/complete`),

  dismissReminder: (id: string) => authClient.post(`/api/v1/reminders/${id}/dismiss`),

  snoozeReminderDays: (id: string, snoozeDays: number) =>
    authClient.post(`/api/v1/reminders/${id}/snooze`, { snoozeDays }),

  reverseTransaction: (id: string, reason: string) =>
    authClient.post(`/api/v1/transactions/${id}/reverse`, { reason }),

  recordSubscriptionPayment: (id: string, billingDate?: string) =>
    authClient.post(
      `/api/v1/subscriptions/${id}/record-payment`,
      billingDate ? { billingDate } : {},
    ),
};
