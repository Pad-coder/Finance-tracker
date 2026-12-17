export const CURRENCY_INR = "INR" as const;
export const TIMEZONE_IST = "Asia/Kolkata" as const;

export const LEDGER_ACCOUNT_TYPES = ["ASSET", "LIABILITY", "INCOME", "EXPENSE", "EQUITY"] as const;
export type LedgerAccountType = (typeof LEDGER_ACCOUNT_TYPES)[number];

export const BANK_ACCOUNT_TYPES = ["SAVINGS", "SALARY", "CURRENT", "CASH", "WALLET"] as const;
export type BankAccountType = (typeof BANK_ACCOUNT_TYPES)[number];

export const CATEGORY_KINDS = ["INCOME", "EXPENSE", "SYSTEM"] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

export const TRANSACTION_KINDS = [
  "INCOME",
  "EXPENSE",
  "TRANSFER",
  "REFUND",
  "CC_PAYMENT",
  "OPENING_BALANCE",
  "ADJUSTMENT",
  "REVERSAL",
  "EMI_CONVERSION",
  "EMI_INSTALLMENT",
  "EMI_FORECLOSURE",
] as const;
export type TransactionKind = (typeof TRANSACTION_KINDS)[number];

export const CARD_NETWORKS = ["VISA", "MASTERCARD", "RUPAY", "AMEX", "DINERS", "OTHER"] as const;
export type CardNetwork = (typeof CARD_NETWORKS)[number];

export const STATEMENT_STATUSES = ["GENERATED", "PARTIALLY_PAID", "PAID", "OVERDUE"] as const;
export type StatementStatus = (typeof STATEMENT_STATUSES)[number];

export const LINE_DIRECTIONS = ["DEBIT", "CREDIT"] as const;
export type LineDirection = (typeof LINE_DIRECTIONS)[number];

export const ADJUSTMENT_DIRECTIONS = ["INCREASE", "DECREASE"] as const;
export type AdjustmentDirection = (typeof ADJUSTMENT_DIRECTIONS)[number];

export const DEFAULT_EXPENSE_CATEGORIES = [
  "Food",
  "Groceries",
  "Transportation",
  "Shopping",
  "Rent",
  "Bills",
  "Entertainment",
  "Healthcare",
  "Education",
  "Travel",
  "Personal Care",
  "EMI Interest",
  "Bank Charges",
  "Other Expenses",
] as const;

export const DEFAULT_INCOME_CATEGORIES = [
  "Salary",
  "Freelance",
  "Business Income",
  "Interest",
  "Cashback",
  "Other Income",
] as const;

export const SYSTEM_EQUITY_ACCOUNTS = {
  OPENING_BALANCE: "Opening Balance Equity",
  RECONCILIATION_ADJUSTMENT: "Reconciliation Adjustment Equity",
} as const;
