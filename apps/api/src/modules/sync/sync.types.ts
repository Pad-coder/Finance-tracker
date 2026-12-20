export const SYNC_ENTITIES = [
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

export type SyncEntity = (typeof SYNC_ENTITIES)[number];

export interface DecodedSyncCursor {
  v: 1;
  e: SyncEntity;
  t: string;
  i: string;
  s: string;
  g: string;
}

export interface SyncSliceResult<T = Record<string, unknown>> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface SyncPullResponse {
  serverTime: string;
  snapshotAt: string;
  restoreGenerationId: string;
  txWindowStartDateIst: string;
  limit: number;
  slices: Partial<Record<SyncEntity, SyncSliceResult>>;
}
