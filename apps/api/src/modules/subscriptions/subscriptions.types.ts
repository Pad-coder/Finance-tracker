import type { RecurrenceCadence, SubscriptionStatus } from "@prisma/client";

export interface SerializedSubscriptionPayment {
  id: string;
  subscriptionId: string;
  billingDate: string;
  journalEntryId: string;
  reversedByEntryId: string | null;
  createdAt: string;
}

export interface SerializedSubscriptionSummary {
  id: string;
  name: string;
  amountPaise: string;
  cadence: RecurrenceCadence;
  customDays: number | null;
  anchorDay: number;
  nextDueDate: string;
  categoryId: string;
  categoryName: string;
  bankAccountId: string | null;
  creditCardId: string | null;
  reminderLeadDays: number;
  status: SubscriptionStatus;
  paymentsCount: number;
  lastPaidBillingDate: string | null;
  currency: "INR";
  createdAt: string;
  updatedAt: string;
}

export interface SerializedSubscriptionDetail extends SerializedSubscriptionSummary {
  payments: SerializedSubscriptionPayment[];
}
