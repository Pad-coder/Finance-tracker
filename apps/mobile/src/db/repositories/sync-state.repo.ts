import type { SqliteExecutor } from "../types";

export const SYNC_ENTITY_NAMES = [
  "accounts",
  "creditCards",
  "statements",
  "categories",
  "savingsGoals",
  "transactions",
  "budgets",
  "emis",
  "subscriptions",
  "reminders",
] as const;

export type SyncEntityName = (typeof SYNC_ENTITY_NAMES)[number];

export interface SyncMetadataRecord {
  userId: string;
  restoreGenerationId: string | null;
  activeSnapshotAt: string | null;
  txWindowStartDateIst: string | null;
  lastSyncedAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  updatedAt: string;
}

export class SyncStateRepository {
  constructor(private readonly db: SqliteExecutor) {}

  async getMetadata(userId: string): Promise<SyncMetadataRecord | null> {
    const row = await this.db.getFirstAsync<{
      user_id: string;
      restore_generation_id: string | null;
      active_snapshot_at: string | null;
      tx_window_start_date_ist: string | null;
      last_synced_at: string | null;
      last_error_code: string | null;
      last_error_message: string | null;
      updated_at: string;
    }>("SELECT * FROM sync_metadata WHERE user_id = ?", [userId]);

    if (!row) return null;
    return {
      userId: row.user_id,
      restoreGenerationId: row.restore_generation_id,
      activeSnapshotAt: row.active_snapshot_at,
      txWindowStartDateIst: row.tx_window_start_date_ist,
      lastSyncedAt: row.last_synced_at,
      lastErrorCode: row.last_error_code,
      lastErrorMessage: row.last_error_message,
      updatedAt: row.updated_at,
    };
  }

  async upsertMetadata(
    userId: string,
    patch: {
      restoreGenerationId?: string | null;
      activeSnapshotAt?: string | null;
      txWindowStartDateIst?: string | null;
      lastSyncedAt?: string | null;
      lastErrorCode?: string | null;
      lastErrorMessage?: string | null;
    },
  ): Promise<void> {
    const existing = await this.getMetadata(userId);
    const now = new Date().toISOString();

    await this.db.runAsync(
      `INSERT INTO sync_metadata (
        user_id, restore_generation_id, active_snapshot_at, tx_window_start_date_ist,
        last_synced_at, last_error_code, last_error_message, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        restore_generation_id = excluded.restore_generation_id,
        active_snapshot_at = excluded.active_snapshot_at,
        tx_window_start_date_ist = excluded.tx_window_start_date_ist,
        last_synced_at = excluded.last_synced_at,
        last_error_code = excluded.last_error_code,
        last_error_message = excluded.last_error_message,
        updated_at = excluded.updated_at`,
      [
        userId,
        patch.restoreGenerationId !== undefined
          ? patch.restoreGenerationId
          : (existing?.restoreGenerationId ?? null),
        patch.activeSnapshotAt !== undefined
          ? patch.activeSnapshotAt
          : (existing?.activeSnapshotAt ?? null),
        patch.txWindowStartDateIst !== undefined
          ? patch.txWindowStartDateIst
          : (existing?.txWindowStartDateIst ?? null),
        patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : (existing?.lastSyncedAt ?? null),
        patch.lastErrorCode !== undefined ? patch.lastErrorCode : (existing?.lastErrorCode ?? null),
        patch.lastErrorMessage !== undefined
          ? patch.lastErrorMessage
          : (existing?.lastErrorMessage ?? null),
        now,
      ],
    );
  }

  async getCursor(userId: string, entityType: SyncEntityName): Promise<string | null> {
    const row = await this.db.getFirstAsync<{ cursor_token: string | null }>(
      "SELECT cursor_token FROM sync_entity_state WHERE user_id = ? AND entity_type = ?",
      [userId, entityType],
    );
    return row?.cursor_token ?? null;
  }

  async getAllCursors(userId: string): Promise<Partial<Record<SyncEntityName, string | null>>> {
    const rows = await this.db.getAllAsync<{ entity_type: string; cursor_token: string | null }>(
      "SELECT entity_type, cursor_token FROM sync_entity_state WHERE user_id = ?",
      [userId],
    );
    const out: Partial<Record<SyncEntityName, string | null>> = {};
    for (const r of rows) {
      out[r.entity_type as SyncEntityName] = r.cursor_token;
    }
    return out;
  }

  async setCursor(
    userId: string,
    entityType: SyncEntityName,
    cursorToken: string | null,
    syncedAt: string,
  ): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO sync_entity_state (user_id, entity_type, cursor_token, last_synced_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, entity_type) DO UPDATE SET
         cursor_token = excluded.cursor_token,
         last_synced_at = excluded.last_synced_at`,
      [userId, entityType, cursorToken, syncedAt],
    );
  }

  async clearCursors(userId: string): Promise<void> {
    await this.db.runAsync("DELETE FROM sync_entity_state WHERE user_id = ?", [userId]);
  }

  async getReminderAckCursor(userId: string): Promise<string | null> {
    const row = await this.db.getFirstAsync<{ acknowledged_cursor: string | null }>(
      "SELECT acknowledged_cursor FROM reminder_device_state WHERE user_id = ?",
      [userId],
    );
    return row?.acknowledged_cursor ?? null;
  }

  async setReminderAckCursor(
    userId: string,
    cursor: string,
    acknowledgedAt: string,
  ): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO reminder_device_state (user_id, acknowledged_cursor, acknowledged_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         acknowledged_cursor = excluded.acknowledged_cursor,
         acknowledged_at = excluded.acknowledged_at,
         updated_at = excluded.updated_at`,
      [userId, cursor, acknowledgedAt, new Date().toISOString()],
    );
  }
}
