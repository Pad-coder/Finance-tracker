import type { CardNetwork, StatementAllocationKind, StatementStatus } from "@prisma/client";

export interface SerializedCreditCard {
  id: string;
  ledgerAccountId: string;
  issuerBank: string;
  cardName: string;
  displayName: string | null;
  last4: string;
  network: CardNetwork;
  currency: "INR";
  colorHex: string | null;
  creditLimitPaise: string;
  statementCycleDay: number;
  gracePeriodDays: number;
  minDuePercentBps: number;
  minDueFloorPaise: string;
  openingDate: string;
  isArchived: boolean;
  outstandingPaise: string;
  cachedOutstandingPaise: string;
  activeEmiPrincipalPaise: string;
  billedBalancePaise: string;
  unbilledBalancePaise: string;
  availableCreditPaise: string;
  balanceVerified: boolean;
  currentCycleStartDate: string;
  currentCycleEndDate: string;
  currentCycleDueDate: string;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedCreditCardStatement {
  id: string;
  creditCardId: string;
  cycleStartDate: string;
  cycleEndDate: string;
  dueDate: string;
  openingBalancePaise: string;
  debitsPaise: string;
  creditsPaise: string;
  paymentsWithinCyclePaise: string;
  closingBalancePaise: string;
  minimumDuePaise: string;
  paymentsAppliedPaise: string;
  creditsAppliedPaise: string;
  remainingDuePaise: string;
  status: StatementStatus;
  generatedAt: string;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedStatementAllocation {
  id: string;
  statementId: string;
  journalEntryId: string;
  allocationKind: StatementAllocationKind;
  amountPaise: string;
  reversedByEntryId: string | null;
  createdAt: string;
}

export interface SerializedStatementLineItem {
  snapshotId: string;
  journalLineId: string;
  journalEntryId: string;
  kind: string;
  direction: "DEBIT" | "CREDIT";
  amountPaise: string;
  postedDateIst: string;
  occurredAt: string;
  description: string;
  merchant: string | null;
}

export interface SerializedCreditCardStatementDetail extends SerializedCreditCardStatement {
  lines: SerializedStatementLineItem[];
  paymentAllocations: SerializedStatementAllocation[];
  creditAllocations: SerializedStatementAllocation[];
}
