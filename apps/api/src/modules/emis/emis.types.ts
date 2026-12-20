import type { EmiCreationMode, EmiSourceType, EmiStatus, InstallmentStatus } from "@prisma/client";

export interface SerializedEmiInstallment {
  id: string;
  installmentNo: number;
  dueDate: string;
  principalPaise: string;
  interestPaise: string;
  gstPaise: string;
  totalPaise: string;
  paidPrincipalPaise: string;
  paidInterestPaise: string;
  paidGstPaise: string;
  paidTotalPaise: string;
  remainingPrincipalPaise: string;
  remainingInterestPaise: string;
  remainingGstPaise: string;
  remainingPayablePaise: string;
  status: InstallmentStatus;
  journalEntryId: string | null;
  postedAt: string | null;
}

export interface SerializedEmiInstallmentPayment {
  id: string;
  emiPlanId: string;
  emiInstallmentId: string;
  installmentNo: number;
  paymentSequence: number;
  amountPaise: string;
  gstAllocatedPaise: string;
  interestAllocatedPaise: string;
  principalAllocatedPaise: string;
  bankAccountId: string | null;
  creditCardId: string | null;
  journalEntryId: string;
  reversedByEntryId: string | null;
  paidAt: string;
  createdAt: string;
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
  foreclosedInterestPaise: string | null;
  foreclosedGstPaise: string | null;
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
