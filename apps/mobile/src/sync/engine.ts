import type { AuthenticatedClient } from "../api/auth-interceptor";
import { ApiClientError } from "../api/client";
import { LocalEntitiesRepository } from "../db/repositories/entities.repo";
import { OutboxRepository } from "../db/repositories/outbox.repo";
import {
  SYNC_ENTITY_NAMES,
  SyncStateRepository,
  type SyncEntityName,
} from "../db/repositories/sync-state.repo";
import type { SqliteExecutor } from "../db/types";
import { clearCachedEntitiesKeepOutbox } from "../db/wipe";
import { createOutboxService, type OutboxProcessSummary } from "./outbox";

export interface SyncPullSlice {
  items: Record<string, unknown>[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface SyncPullPayload {
  serverTime: string;
  snapshotAt: string;
  restoreGenerationId: string;
  txWindowStartDateIst: string;
  limit: number;
  slices: Partial<Record<SyncEntityName, SyncPullSlice>>;
}

export interface CancellationEventItem {
  reminderId: string;
  notificationId: string;
  status: "CANCELLED" | "COMPLETED" | "DISMISSED";
  type: string;
  relatedEntityType: string | null;
  relatedId: string | null;
  cursor: string;
}

export interface CancellationEventsPayload {
  cancelNotificationIds: string[];
  cancellationItems: CancellationEventItem[];
  cancellationReconciliation: {
    hasMore: boolean;
    nextCursor: string | null;
    acknowledgedCursor: string | null;
    cancellationsAcknowledged: boolean;
  };
}

export interface SyncEngineResult {
  skipped: boolean;
  reason?: "ALREADY_RUNNING" | "OFFLINE" | "UNAUTHENTICATED";
  push?: OutboxProcessSummary;
  pulledPages: number;
  pulledItems: number;
  resyncedAfterGenerationMismatch: boolean;
  cancelledNotificationsAcked: number;
}

export interface SyncEngineOptions {
  db: SqliteExecutor;
  authClient: AuthenticatedClient;
  isOnline?: () => Promise<boolean> | boolean;
  isAuthenticated?: () => boolean;
  cancelLocalNotifications?: (items: CancellationEventItem[]) => Promise<void>;
  pageLimit?: number;
  nowFn?: () => Date;
}

export function createSyncEngine(options: SyncEngineOptions) {
  const {
    db,
    authClient,
    isOnline = () => true,
    isAuthenticated = () => true,
    cancelLocalNotifications,
    pageLimit = 200,
    nowFn = () => new Date(),
  } = options;

  const syncStateRepo = new SyncStateRepository(db);
  const entitiesRepo = new LocalEntitiesRepository(db);
  const outboxRepo = new OutboxRepository(db);
  const outboxService = createOutboxService({ outboxRepo, authClient, nowFn });

  let runningPromise: Promise<SyncEngineResult> | null = null;

  async function applyPageAtomically(
    userId: string,
    payload: SyncPullPayload,
    updateGeneration: boolean,
  ): Promise<number> {
    let itemsCount = 0;

    await db.withTransactionAsync(async () => {
      for (const [entityKey, slice] of Object.entries(payload.slices)) {
        if (!slice) continue;
        const entityType = entityKey as SyncEntityName;
        await entitiesRepo.upsertEntitySlice(userId, entityType, slice.items);
        await syncStateRepo.setCursor(userId, entityType, slice.nextCursor, payload.serverTime);
        itemsCount += slice.items.length;
      }

      await syncStateRepo.upsertMetadata(userId, {
        ...(updateGeneration ? { restoreGenerationId: payload.restoreGenerationId } : {}),
        activeSnapshotAt: payload.snapshotAt,
        txWindowStartDateIst: payload.txWindowStartDateIst,
        lastErrorCode: null,
        lastErrorMessage: null,
      });
    });

    return itemsCount;
  }

  async function runPullLoop(
    userId: string,
    forceFullResync: boolean,
  ): Promise<{ pages: number; items: number; resynced: boolean }> {
    let pages = 0;
    let items = 0;
    let resynced = forceFullResync;
    let generationMismatchRetried = forceFullResync;

    if (forceFullResync) {
      await clearCachedEntitiesKeepOutbox(db, userId);
    }

    let meta = await syncStateRepo.getMetadata(userId);
    let storedGenerationId = forceFullResync ? null : (meta?.restoreGenerationId ?? null);
    let activeSnapshotAt: string | null = null;
    let pendingEntities: SyncEntityName[] = [...SYNC_ENTITY_NAMES];
    let pendingCursors: Partial<Record<SyncEntityName, string | null>> = forceFullResync
      ? {}
      : await syncStateRepo.getAllCursors(userId);

    while (pendingEntities.length > 0) {
      const params = new URLSearchParams();
      params.set("limit", String(pageLimit));
      params.set("entities", pendingEntities.join(","));

      const cursorsForQuery: Partial<Record<SyncEntityName, string | null>> = {};
      for (const e of pendingEntities) {
        if (pendingCursors[e]) {
          cursorsForQuery[e] = pendingCursors[e];
        }
      }
      if (Object.keys(cursorsForQuery).length > 0) {
        params.set("cursors", JSON.stringify(cursorsForQuery));
      }
      if (activeSnapshotAt) {
        params.set("snapshotAt", activeSnapshotAt);
      }
      if (storedGenerationId) {
        params.set("generationId", storedGenerationId);
      }

      try {
        const payload = await authClient.get<SyncPullPayload>(
          `/api/v1/sync/pull?${params.toString()}`,
        );

        activeSnapshotAt = payload.snapshotAt;

        const nextPending: SyncEntityName[] = [];
        for (const e of pendingEntities) {
          const slice = payload.slices[e];
          if (slice) {
            pendingCursors[e] = slice.nextCursor;
            if (slice.hasMore) {
              nextPending.push(e);
            }
          }
        }

        // Only persist the new generation ID once full resync reconciliation completes
        const willFinishAll = nextPending.length === 0;
        const pageCount = await applyPageAtomically(userId, payload, willFinishAll);
        pages += 1;
        items += pageCount;
        pendingEntities = nextPending;
      } catch (err) {
        if (err instanceof ApiClientError && err.code === "SYNC_GENERATION_MISMATCH") {
          if (generationMismatchRetried) {
            throw err;
          }
          generationMismatchRetried = true;
          resynced = true;
          // Stop incremental, invalidate cursors, preserve pending outbox, and run controlled full resync
          await clearCachedEntitiesKeepOutbox(db, userId);
          storedGenerationId = null;
          activeSnapshotAt = null;
          pendingCursors = {};
          pendingEntities = [...SYNC_ENTITY_NAMES];
          continue;
        }

        if (err instanceof ApiClientError && err.code === "SYNC_CURSOR_EXPIRED") {
          // Restart snapshot cleanly from currently persisted cursors without losing committed pages
          activeSnapshotAt = null;
          meta = await syncStateRepo.getMetadata(userId);
          storedGenerationId = meta?.restoreGenerationId ?? null;
          pendingCursors = await syncStateRepo.getAllCursors(userId);
          continue;
        }

        await syncStateRepo.upsertMetadata(userId, {
          lastErrorCode: err instanceof ApiClientError ? err.code : "SYNC_PULL_FAILED",
          lastErrorMessage: err instanceof Error ? err.message : "Pull synchronization failed.",
        });
        throw err;
      }
    }

    await syncStateRepo.upsertMetadata(userId, {
      activeSnapshotAt: null,
      lastSyncedAt: nowFn().toISOString(),
    });

    return { pages, items, resynced };
  }

  async function reconcileReminderCancellations(userId: string): Promise<number> {
    let ackedTotal = 0;
    let cursor = await syncStateRepo.getReminderAckCursor(userId);

    while (true) {
      const qs = new URLSearchParams({ limit: "100" });
      if (cursor) {
        qs.set("cursor", cursor);
      }

      const page = await authClient.get<CancellationEventsPayload>(
        `/api/v1/reminders/cancellations?${qs.toString()}`,
      );

      if (page.cancellationItems.length === 0) {
        break;
      }

      // Cancel local OS notifications BEFORE acknowledging the cursor to the server
      if (cancelLocalNotifications) {
        await cancelLocalNotifications(page.cancellationItems);
      }

      const lastItem = page.cancellationItems[page.cancellationItems.length - 1]!;
      const ackRes = await authClient.post<{
        acknowledgedCursor: string;
        acknowledgedAt: string;
      }>("/api/v1/reminders/cancellations/ack", {
        cursor: lastItem.cursor,
      });

      await syncStateRepo.setReminderAckCursor(
        userId,
        ackRes.acknowledgedCursor,
        ackRes.acknowledgedAt,
      );
      ackedTotal += page.cancellationItems.length;
      cursor = ackRes.acknowledgedCursor;

      if (!page.cancellationReconciliation.hasMore) {
        break;
      }
    }

    return ackedTotal;
  }

  async function sync(userId: string): Promise<SyncEngineResult> {
    if (runningPromise) {
      return {
        skipped: true,
        reason: "ALREADY_RUNNING",
        pulledPages: 0,
        pulledItems: 0,
        resyncedAfterGenerationMismatch: false,
        cancelledNotificationsAcked: 0,
      };
    }

    if (!isAuthenticated()) {
      return {
        skipped: true,
        reason: "UNAUTHENTICATED",
        pulledPages: 0,
        pulledItems: 0,
        resyncedAfterGenerationMismatch: false,
        cancelledNotificationsAcked: 0,
      };
    }

    const online = await isOnline();
    if (!online) {
      return {
        skipped: true,
        reason: "OFFLINE",
        pulledPages: 0,
        pulledItems: 0,
        resyncedAfterGenerationMismatch: false,
        cancelledNotificationsAcked: 0,
      };
    }

    runningPromise = (async (): Promise<SyncEngineResult> => {
      const pushSummary = await outboxService.processQueue(userId);
      if (pushSummary.stoppedOnAuthFailure) {
        return {
          skipped: true,
          reason: "UNAUTHENTICATED",
          push: pushSummary,
          pulledPages: 0,
          pulledItems: 0,
          resyncedAfterGenerationMismatch: false,
          cancelledNotificationsAcked: 0,
        };
      }

      const pullResult = await runPullLoop(userId, false);
      const acked = await reconcileReminderCancellations(userId);

      return {
        skipped: false,
        push: pushSummary,
        pulledPages: pullResult.pages,
        pulledItems: pullResult.items,
        resyncedAfterGenerationMismatch: pullResult.resynced,
        cancelledNotificationsAcked: acked,
      };
    })();

    try {
      return await runningPromise;
    } finally {
      runningPromise = null;
    }
  }

  return {
    sync,
    outbox: outboxService,
    entitiesRepo,
    syncStateRepo,
    outboxRepo,
  };
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;
