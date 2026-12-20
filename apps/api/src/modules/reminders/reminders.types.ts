import type { ReminderStatus, ReminderType } from "@prisma/client";
import type { LocalNotificationScheduleItem } from "./notification-dispatcher.js";

export type ReminderRelatedEntityType = "CreditCardStatement" | "EmiInstallment" | "Subscription";

export type NotificationTriggerKind = "OVERDUE_IMMEDIATE" | "DUE_IMMEDIATE" | "SCHEDULED_FUTURE";

export interface NotificationCancellationItem {
  reminderId: string;
  notificationId: string;
  status: "CANCELLED" | "COMPLETED" | "DISMISSED";
  type: ReminderType;
  relatedEntityType: ReminderRelatedEntityType | null;
  relatedId: string | null;
  cursor: string;
}

export interface CancellationReconciliationMetadata {
  deviceSessionId: string;
  limit: number;
  returnedCount: number;
  totalUnacknowledgedCount: number;
  hasMore: boolean;
  nextCursor: string | null;
  acknowledgedCursor: string | null;
  acknowledgedAt: string | null;
  cancellationsAcknowledged: boolean;
}

export interface CancellationPageResult {
  cancelNotificationIds: string[];
  cancellationItems: NotificationCancellationItem[];
  cancellationReconciliation: CancellationReconciliationMetadata;
}

export interface CancellationAckResult {
  deviceSessionId: string;
  acknowledgedCursor: string;
  acknowledgedAt: string;
  advanced: boolean;
  remainingUnacknowledgedCount: number;
}

export interface SerializedReminder {
  id: string;
  type: ReminderType;
  title: string;
  body: string | null;
  relatedEntityType: ReminderRelatedEntityType | null;
  relatedId: string | null;
  dueDate: string;
  remindAt: string;
  dedupKey: string | null;
  status: ReminderStatus;
  isOverdue: boolean;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReminderSyncSummary {
  asOfDateIst: string;
  windowEndDateIst: string;
  createdCount: number;
  autoCompletedCount: number;
  staleCancelledCount: number;
  deliveredRemotely: false;
  localNotificationScheduleCount: number;
  localNotificationSchedules: LocalNotificationScheduleItem[];
  activeReminderIds: string[];
  cancelNotificationIds: string[];
  cancellationItems: NotificationCancellationItem[];
  cancellationReconciliation: CancellationReconciliationMetadata;
}
