import { SQLITE_MIGRATIONS, type SqliteMigration } from "./schema/v1";
import type { SqliteExecutor } from "./types";

/**
 * Configures WAL mode + foreign keys and runs versioned migrations transactionally.
 * If any migration fails, its transaction rolls back so the schema is never left partial.
 */
export async function runSqliteMigrations(
  db: SqliteExecutor,
  migrations: readonly SqliteMigration[] = SQLITE_MIGRATIONS,
): Promise<{ appliedVersions: number[]; currentVersion: number }> {
  await db.execAsync("PRAGMA journal_mode = WAL;");
  await db.execAsync("PRAGMA foreign_keys = ON;");

  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const existingRows = await db.getAllAsync<{ version: number }>(
    "SELECT version FROM schema_migrations ORDER BY version ASC",
  );
  const appliedSet = new Set(existingRows.map((r) => r.version));

  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  const appliedVersions: number[] = [];

  for (const migration of sorted) {
    if (appliedSet.has(migration.version)) {
      continue;
    }

    await db.withTransactionAsync(async () => {
      for (const stmt of migration.statements) {
        await db.execAsync(stmt);
      }
      await db.runAsync(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
        [migration.version, migration.name, new Date().toISOString()],
      );
    });

    appliedVersions.push(migration.version);
  }

  const latest = await db.getFirstAsync<{ maxVersion: number | null }>(
    "SELECT MAX(version) AS maxVersion FROM schema_migrations",
  );

  return {
    appliedVersions,
    currentVersion: latest?.maxVersion ?? 0,
  };
}
