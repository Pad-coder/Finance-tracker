import type { EmiCreationMode, EmiSourceType, EmiStatus, InstallmentStatus } from "@prisma/client";

export interface SerializedEmiInstallment {
  id: string;
  installmentNo: number;
  dueDate: string;
  principalPaise: string;
  interestPaise: string;
  gstPaise: string;
  totalPaise: string;
  status: InstallmentStatus;
  journalEntryId: string | null;
  postedAt: string | null;
}

export interface SerializedEmiPlanSummary {
  id: string;
  sourceType: EmiSourceType;
  creationMode: EmiCreationMode;
  principalLedgerAcctId: string;
  creditCardId: string | null;
  bankAccountId: string | null;
  convertedFromEntryId: string | null;
  initialEntryId: string | null;
  foreclosureEntryId: string | null;
  title: string;
  merchant: string | null;
  principalPaise: string;
  remainingPrincipalPaise: string;
  foreclosedPrincipalPaise: string | null;
  annualInterestBps: number;
  gstRateBps: number;
  processingFeePaise: string;
  foreclosureFeePaise: string | null;
  tenureMonths: number;
  startDate: string;
  emiDayOfMonth: number;
  status: EmiStatus;
  foreclosedAt: string | null;
  baseEmiPaise: string;
  scheduledTotalInterestPaise: string;
  scheduledTotalGstPaise: string;
  scheduledTotalPayablePaise: string;
  postedInstallmentsCount: number;
  remainingInstallmentsCount: number;
  currency: "INR";
  createdAt: string;
  updatedAt: string;
}

export interface SerializedEmiPlanDetail extends SerializedEmiPlanSummary {
  installments: SerializedEmiInstallment[];
}
