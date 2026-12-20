import * as SQLite from "expo-sqlite";
import { runSqliteMigrations } from "./migrations";
import type { SqliteExecutor } from "./types";

export const LOCAL_DB_NAME = "rupee_ledger.db";

let dbInstance: SqliteExecutor | null = null;
let initPromise: Promise<SqliteExecutor> | null = null;

function wrapExpoDatabase(raw: SQLite.SQLiteDatabase): SqliteExecutor {
  return {
    execAsync: (sql) => raw.execAsync(sql),
    runAsync: async (sql, params = []) => {
      const res = await raw.runAsync(sql, params as SQLite.SQLiteBindParams);
      return {
        changes: res.changes,
        lastInsertRowId: res.lastInsertRowId,
      };
    },
    getFirstAsync: <T>(sql: string, params: unknown[] = []) =>
      raw.getFirstAsync<T>(sql, params as SQLite.SQLiteBindParams),
    getAllAsync: <T>(sql: string, params: unknown[] = []) =>
      raw.getAllAsync<T>(sql, params as SQLite.SQLiteBindParams),
    withTransactionAsync: (task) => raw.withTransactionAsync(task),
  };
}

/**
 * Concurrency-safe singleton SQLite initializer.
 * Multiple simultaneous callers share the same initialization promise.
 */
export async function getLocalDatabase(): Promise<SqliteExecutor> {
  if (dbInstance) {
    return dbInstance;
  }
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    try {
      const raw = await SQLite.openDatabaseAsync(LOCAL_DB_NAME);
      const executor = wrapExpoDatabase(raw);
      await runSqliteMigrations(executor);
      dbInstance = executor;
      return executor;
    } catch (err) {
      dbInstance = null;
      initPromise = null;
      throw err;
    }
  })();

  return initPromise;
}

export function resetDatabaseSingletonForTests(): void {
  dbInstance = null;
  initPromise = null;
}
