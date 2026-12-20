import type { Reminder, ReminderType } from "@prisma/client";
import type { NotificationTriggerKind, ReminderRelatedEntityType } from "./reminders.types.js";

export interface LocalNotificationScheduleItem {
  reminderId: string;
  notificationId: string;
  channelId: "rupee_ledger_reminders";
  type: ReminderType;
  relatedEntityType: ReminderRelatedEntityType | null;
  relatedId: string | null;
  title: string;
  body: string | null;
  dueDateIst: string;
  remindAtUtc: string;
  isOverdue: boolean;
  triggerKind: NotificationTriggerKind;
  triggerTimestampMs: number;
  scheduledTriggerTimestampMs: number | null;
}

export interface NotificationDispatchContext {
  todayIst: Date;
  referenceInstant: Date;
}

export interface NotificationDispatchSummary {
  channel: "ANDROID_LOCAL_SCHEDULING";
  preparedCount: number;
  deliveredRemotely: false;
  schedules: LocalNotificationScheduleItem[];
}

export interface ReminderNotificationDispatcher {
  prepareLocalSchedules(
    reminders: Reminder[],
    context: NotificationDispatchContext,
  ): Promise<NotificationDispatchSummary>;
}

/**
 * Zero-cost notification abstraction: converts persisted Reminder rows into local
 * Android/Expo scheduling payloads without making external paid push calls or
 * falsely marking reminders as remotely delivered.
 */
export class NoopLocalNotificationDispatcher implements ReminderNotificationDispatcher {
  prepareLocalSchedules(
    reminders: Reminder[],
    context: NotificationDispatchContext,
  ): Promise<NotificationDispatchSummary> {
    const schedules: LocalNotificationScheduleItem[] = reminders.map((r) => {
      const isOverdue = r.dueDate.getTime() < context.todayIst.getTime();
      const triggerKind: NotificationTriggerKind = isOverdue
        ? "OVERDUE_IMMEDIATE"
        : r.remindAt.getTime() <= context.referenceInstant.getTime()
          ? "DUE_IMMEDIATE"
          : "SCHEDULED_FUTURE";
      const remindMs = r.remindAt.getTime();

      return {
        reminderId: r.id,
        notificationId: r.id,
        channelId: "rupee_ledger_reminders",
        type: r.type,
        relatedEntityType: r.relatedEntityType as ReminderRelatedEntityType | null,
        relatedId: r.relatedId,
        title: r.title,
        body: r.body,
        dueDateIst: r.dueDate.toISOString().slice(0, 10),
        remindAtUtc: r.remindAt.toISOString(),
        isOverdue,
        triggerKind,
        triggerTimestampMs: remindMs,
        scheduledTriggerTimestampMs: triggerKind === "SCHEDULED_FUTURE" ? remindMs : null,
      };
    });

    return Promise.resolve({
      channel: "ANDROID_LOCAL_SCHEDULING",
      preparedCount: schedules.length,
      deliveredRemotely: false,
      schedules,
    });
  }
}
