export type SqlBindValue = string | number | bigint | Uint8Array | null;

export interface SqlRunResult {
  changes: number;
  lastInsertRowId: number;
}

/**
 * Minimal async SQLite interface matching expo-sqlite's SQLiteDatabase.
 * Allows running the exact production migrations, repositories, outbox, and
 * sync engine against both expo-sqlite (device) and node:sqlite (tests).
 */
export interface SqliteExecutor {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params?: SqlBindValue[]): Promise<SqlRunResult>;
  getFirstAsync<T>(sql: string, params?: SqlBindValue[]): Promise<T | null>;
  getAllAsync<T>(sql: string, params?: SqlBindValue[]): Promise<T[]>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}

/**
 * Money conversion boundary between SQLite TEXT columns and BigInt math.
 * Never converts paise values to IEEE-754 floating-point Numbers.
 */
export function paiseTextToBigInt(value: string): bigint {
  if (!/^-?\d+$/.test(value)) {
    throw new Error(`Invalid integer paise TEXT value in SQLite: "${value}"`);
  }
  return BigInt(value);
}

export function bigIntToPaiseText(value: bigint): string {
  return value.toString(10);
}
