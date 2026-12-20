import * as Notifications from "expo-notifications";
import type { CancellationEventItem } from "../sync/engine";

/**
 * Cancels locally scheduled OS notifications matching backend reminder IDs.
 * Called strictly BEFORE acknowledging the ReminderDeviceCursor on the server.
 */
export async function cancelLocalReminderNotifications(
  items: CancellationEventItem[],
): Promise<void> {
  for (const item of items) {
    try {
      await Notifications.cancelScheduledNotificationAsync(item.notificationId);
    } catch {
      // Safe no-op if notification was already dismissed or never scheduled on this device
    }
  }
}

export async function requestLocalNotificationPermission(): Promise<boolean> {
  const settings = await Notifications.getPermissionsAsync();
  if (settings.granted) {
    return true;
  }
  const req = await Notifications.requestPermissionsAsync();
  return req.granted;
}
