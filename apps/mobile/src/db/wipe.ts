import type { SqliteExecutor } from "./types";

export interface UnsyncedOutboxSummary {
  pending: number;
  inFlight: number;
  retryWait: number;
  failedPermanent: number;
  totalUnsynced: number;
}

export interface WipeResult {
  wiped: boolean;
  cancelled: boolean;
  unsyncedSummary: UnsyncedOutboxSummary;
}

const USER_SCOPED_TABLES = [
  "sync_outbox",
  "local_id_mappings",
  "sync_entity_state",
  "sync_metadata",
  "reminder_device_state",
  "cached_accounts",
  "cached_categories",
  "cached_credit_cards",
  "cached_credit_card_statements",
  "cached_savings_goals",
  "cached_transactions",
  "cached_budgets",
  "cached_emi_plans",
  "cached_subscriptions",
  "cached_reminders",
  "cached_import_candidates",
  "cached_discovered_cards",
  "app_sms_preferences",
] as const;

export async function getUnsyncedOutboxSummary(
  db: SqliteExecutor,
  userId: string,
): Promise<UnsyncedOutboxSummary> {
  const rows = await db.getAllAsync<{ status: string; cnt: number }>(
    `SELECT status, COUNT(*) AS cnt
     FROM sync_outbox
     WHERE user_id = ?
       AND status IN ('PENDING', 'IN_FLIGHT', 'RETRY_WAIT', 'FAILED_PERMANENT')
     GROUP BY status`,
    [userId],
  );

  const summary: UnsyncedOutboxSummary = {
    pending: 0,
    inFlight: 0,
    retryWait: 0,
    failedPermanent: 0,
    totalUnsynced: 0,
  };

  for (const row of rows) {
    const count = Number(row.cnt);
    if (row.status === "PENDING") summary.pending = count;
    else if (row.status === "IN_FLIGHT") summary.inFlight = count;
    else if (row.status === "RETRY_WAIT") summary.retryWait = count;
    else if (row.status === "FAILED_PERMANENT") summary.failedPermanent = count;
  }

  summary.totalUnsynced =
    summary.pending + summary.inFlight + summary.retryWait + summary.failedPermanent;

  return summary;
}

/**
 * Safely wipes all local data for a specific user (e.g., local logout or account switch).
 * If unsynced mutations exist, calls `confirmDiscardUnsynced` and aborts if user cancels.
 */
export async function wipeUserLocalData(
  db: SqliteExecutor,
  userId: string,
  options?: {
    confirmDiscardUnsynced?: (summary: UnsyncedOutboxSummary) => Promise<boolean> | boolean;
  },
): Promise<WipeResult> {
  const unsyncedSummary = await getUnsyncedOutboxSummary(db, userId);

  if (unsyncedSummary.totalUnsynced > 0) {
    const confirmed = options?.confirmDiscardUnsynced
      ? await options.confirmDiscardUnsynced(unsyncedSummary)
      : false;
    if (!confirmed) {
      return {
        wiped: false,
        cancelled: true,
        unsyncedSummary,
      };
    }
  }

  await db.withTransactionAsync(async () => {
    for (const table of USER_SCOPED_TABLES) {
      await db.runAsync(`DELETE FROM ${table} WHERE user_id = ?`, [userId]);
    }
  });

  return {
    wiped: true,
    cancelled: false,
    unsyncedSummary,
  };
}

/**
 * Wipes cached financial entities & sync cursors for a user while preserving
 * pending/retrying/failed outbox mutations (used during safe restore-generation recovery).
 */
export async function clearCachedEntitiesKeepOutbox(
  db: SqliteExecutor,
  userId: string,
): Promise<void> {
  const cacheTables = USER_SCOPED_TABLES.filter(
    (t) => t !== "sync_outbox" && t !== "local_id_mappings",
  );
  await db.withTransactionAsync(async () => {
    for (const table of cacheTables) {
      await db.runAsync(`DELETE FROM ${table} WHERE user_id = ?`, [userId]);
    }
  });
}
