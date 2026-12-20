import NetInfo from "@react-native-community/netinfo";
import { authClient } from "../auth/runtime";
import { getLocalDatabase } from "../db/client";
import { getUnsyncedOutboxSummary } from "../db/wipe";
import { cancelLocalReminderNotifications } from "../notifications/scheduler";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";
import { createSyncEngine, type SyncEngine } from "../sync/engine";

let cachedEngine: SyncEngine | null = null;
let enginePromise: Promise<SyncEngine> | null = null;
const syncCompletedListeners = new Set<(userId: string) => void>();

export function subscribeSyncCompleted(listener: (userId: string) => void): () => void {
  syncCompletedListeners.add(listener);
  return () => {
    syncCompletedListeners.delete(listener);
  };
}

export async function getSyncEngine(): Promise<SyncEngine> {
  if (cachedEngine) {
    return cachedEngine;
  }
  if (enginePromise) {
    return enginePromise;
  }

  enginePromise = (async () => {
    const db = await getLocalDatabase();
    const engine = createSyncEngine({
      db,
      authClient,
      isAuthenticated: () => useAuthStore.getState().status === "authenticated",
      isOnline: async () => {
        const net = await NetInfo.fetch();
        return Boolean(net.isConnected && net.isInternetReachable !== false);
      },
      cancelLocalNotifications: cancelLocalReminderNotifications,
    });
    cachedEngine = engine;
    return engine;
  })();

  try {
    return await enginePromise;
  } finally {
    enginePromise = null;
  }
}

export async function refreshOutboxBadge(userId: string): Promise<void> {
  const db = await getLocalDatabase();
  const summary = await getUnsyncedOutboxSummary(db, userId);
  useUiStore.getState().setSyncState({
    pendingOutboxCount: summary.pending + summary.inFlight + summary.retryWait,
    failedOutboxCount: summary.failedPermanent,
  });
}

export async function runUserSync(userId: string): Promise<void> {
  const ui = useUiStore.getState();
  if (ui.isSyncing) {
    return;
  }

  ui.setSyncState({ isSyncing: true, syncBannerMessage: null });
  try {
    const engine = await getSyncEngine();
    const res = await engine.sync(userId);
    await refreshOutboxBadge(userId);

    if (res.skipped && res.reason === "OFFLINE") {
      ui.setSyncState({ syncBannerMessage: "Offline — showing cached data" });
    } else {
      ui.setSyncState({
        lastSyncedAt: new Date().toISOString(),
        syncBannerMessage: null,
      });
      for (const listener of syncCompletedListeners) {
        listener(userId);
      }
    }
  } catch {
    await refreshOutboxBadge(userId);
    ui.setSyncState({
      syncBannerMessage: "Sync paused — showing cached data",
    });
  } finally {
    ui.setSyncState({ isSyncing: false });
  }
}
