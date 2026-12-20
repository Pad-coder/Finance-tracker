import { createRequire } from "node:module";
import type { SqlBindValue, SqliteExecutor } from "../../src/db/types.js";

interface NodeStatementSync {
  run(...params: Array<string | number | bigint | Uint8Array | null>): {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  };
  get(...params: Array<string | number | bigint | Uint8Array | null>): unknown;
  all(...params: Array<string | number | bigint | Uint8Array | null>): unknown[];
}

interface NodeDatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): NodeStatementSync;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (location: string) => NodeDatabaseSync;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call
const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-unsafe-call
const { DatabaseSync } = require("node:sqlite") as NodeSqliteModule;

/**
 * Real SQLite 3.50+ adapter backed by Node 24's built-in `node:sqlite` module.
 * Executes the exact production SQL migrations, repositories, outbox, and
 * sync engine queries with zero mocks and zero extra dependencies.
 */
export function createNodeSqliteExecutor(dbPath = ":memory:"): {
  executor: SqliteExecutor;
  close: () => void;
} {
  const raw: NodeDatabaseSync = new DatabaseSync(dbPath);
  let txDepth = 0;

  const toNodeParams = (params: SqlBindValue[] = []) =>
    params.map((p) => (typeof p === "bigint" ? p.toString(10) : p));

  const executor: SqliteExecutor = {
    execAsync: (sql: string) => {
      raw.exec(sql);
      return Promise.resolve();
    },

    runAsync: (sql: string, params: SqlBindValue[] = []) => {
      const stmt = raw.prepare(sql);
      const res = stmt.run(...toNodeParams(params));
      return Promise.resolve({
        changes: Number(res.changes),
        lastInsertRowId: Number(res.lastInsertRowid),
      });
    },

    getFirstAsync: <T>(sql: string, params: SqlBindValue[] = []) => {
      const stmt = raw.prepare(sql);
      const row = stmt.get(...toNodeParams(params));
      return Promise.resolve((row as T | undefined) ?? null);
    },

    getAllAsync: <T>(sql: string, params: SqlBindValue[] = []) => {
      const stmt = raw.prepare(sql);
      const rows = stmt.all(...toNodeParams(params));
      return Promise.resolve(rows as T[]);
    },

    withTransactionAsync: async (task: () => Promise<void>) => {
      const isOuter = txDepth === 0;
      const savepoint = `sp_${txDepth}`;
      txDepth += 1;

      if (isOuter) {
        raw.exec("BEGIN IMMEDIATE");
      } else {
        raw.exec(`SAVEPOINT ${savepoint}`);
      }

      try {
        await task();
        if (isOuter) {
          raw.exec("COMMIT");
        } else {
          raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
        }
      } catch (err) {
        if (isOuter) {
          raw.exec("ROLLBACK");
        } else {
          raw.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
        }
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
  };

  return {
    executor,
    close: () => raw.close(),
  };
}
