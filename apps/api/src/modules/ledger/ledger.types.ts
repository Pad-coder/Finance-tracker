import type { LedgerAccountType, LineDirection, Prisma, TransactionKind } from "@prisma/client";

export interface JournalLineInput {
  ledgerAccountId: string;
  direction: LineDirection;
  amountPaise: bigint;
}

export interface PostEntryCommand {
  userId: string;
  kind: TransactionKind;
  occurredAt: Date;
  description: string;
  merchant?: string | null;
  notes?: string | null;
  referenceNumber?: string | null;
  adjustmentReason?: string | null;
  idempotencyKey?: string | null;
  reversesEntryId?: string | null;
  linkedRefundForId?: string | null;
  lines: JournalLineInput[];
  allowArchivedAccounts?: boolean;
  skipBalanceCheck?: boolean;
}

export interface SerializedJournalLine {
  id: string;
  ledgerAccountId: string;
  ledgerAccountName: string;
  ledgerAccountType: LedgerAccountType;
  direction: LineDirection;
  amountPaise: string;
  currency: "INR";
}

export interface SerializedJournalEntry {
  id: string;
  kind: TransactionKind;
  occurredAt: string;
  postedDateIst: string;
  description: string;
  merchant: string | null;
  notes: string | null;
  referenceNumber: string | null;
  adjustmentReason: string | null;
  reversesEntryId: string | null;
  reversedByEntryId: string | null;
  linkedRefundForId: string | null;
  createdAt: string;
  lines: SerializedJournalLine[];
}

export interface AccountReconciliationDiscrepancy {
  ledgerAccountId: string;
  name: string;
  type: LedgerAccountType;
  cachedBalancePaise: string;
  computedBalancePaise: string;
  differencePaise: string;
}

export interface ReconciliationReport {
  isHealthy: boolean;
  checkedAccountsCount: number;
  totalDebitsPaise: string;
  totalCreditsPaise: string;
  isTrialBalanceMatched: boolean;
  discrepancies: AccountReconciliationDiscrepancy[];
  unbalancedEntriesCount: number;
}

export function isDebitNormalAccount(type: LedgerAccountType): boolean {
  return type === "ASSET" || type === "EXPENSE";
}

export function computeNaturalDelta(
  accountType: LedgerAccountType,
  direction: LineDirection,
  amountPaise: bigint,
): bigint {
  const debitNormal = isDebitNormalAccount(accountType);
  if (debitNormal) {
    return direction === "DEBIT" ? amountPaise : -amountPaise;
  }
  return direction === "CREDIT" ? amountPaise : -amountPaise;
}

export type PreReversalHandler = (
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    originalEntryId: string;
    originalKind: TransactionKind;
  },
) => Promise<void>;

export type ReversalSideEffectHandler = (
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    originalEntryId: string;
    originalKind: TransactionKind;
    reversalEntryId: string;
  },
) => Promise<void>;
