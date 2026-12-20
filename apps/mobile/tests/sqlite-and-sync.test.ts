import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));

import { createAuthenticatedClient } from "../src/api/auth-interceptor.js";
import { ApiClientError, createHttpClient } from "../src/api/client.js";
import { createTokenStorage, type SecureKeyValueAdapter } from "../src/auth/token-storage.js";
import { runSqliteMigrations } from "../src/db/migrations.js";
import { LocalEntitiesRepository } from "../src/db/repositories/entities.repo.js";
import { OutboxRepository } from "../src/db/repositories/outbox.repo.js";
import { SyncStateRepository } from "../src/db/repositories/sync-state.repo.js";
import { SQLITE_MIGRATIONS } from "../src/db/schema/v1.js";
import { bigIntToPaiseText, paiseTextToBigInt } from "../src/db/types.js";
import { getUnsyncedOutboxSummary, wipeUserLocalData } from "../src/db/wipe.js";
import { classifySyncError, computeBackoffDelayMs } from "../src/sync/conflict.js";
import { createSyncEngine, type CancellationEventItem } from "../src/sync/engine.js";
import { createOutboxService } from "../src/sync/outbox.js";
import { createNodeSqliteExecutor } from "./helpers/node-sqlite-adapter.js";

function toUrlString(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function createMemorySecureStore(): SecureKeyValueAdapter {
  const map = new Map<string, string>();
  return {
    getItemAsync: (k) => Promise.resolve(map.get(k) ?? null),
    setItemAsync: (k, v) => {
      map.set(k, v);
      return Promise.resolve();
    },
    deleteItemAsync: (k) => {
      map.delete(k);
      return Promise.resolve();
    },
  };
}

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SESSION_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const GEN_1 = "11111111-1111-4111-8111-111111111111";
const GEN_2 = "22222222-2222-4222-8222-222222222222";

describe("Phase 4.3: SQLite Foundation, Migrations, Tenant Isolation & BigInt Precision", () => {
  const cleanupDirs: string[] = [];

  afterEach(() => {
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enables WAL mode, foreign keys, runs migrations idempotently, and rolls back failed migrations", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rupee-ledger-sqlite-"));
    cleanupDirs.push(dir);
    const dbPath = join(dir, "test.db");
    const { executor, close } = createNodeSqliteExecutor(dbPath);

    try {
      const first = await runSqliteMigrations(executor);
      expect(first.appliedVersions).toEqual([1, 2, 3]);
      expect(first.currentVersion).toBe(3);

      const modeRow = await executor.getFirstAsync<{ journal_mode: string }>(
        "PRAGMA journal_mode;",
      );
      expect(modeRow?.journal_mode.toLowerCase()).toBe("wal");
      const fkRow = await executor.getFirstAsync<{ foreign_keys: number }>("PRAGMA foreign_keys;");
      expect(fkRow?.foreign_keys).toBe(1);

      // Idempotent re-run applies nothing
      const second = await runSqliteMigrations(executor);
      expect(second.appliedVersions).toEqual([]);
      expect(second.currentVersion).toBe(3);

      // Failed v99 migration MUST roll back cleanly with zero partial tables
      await expect(
        runSqliteMigrations(executor, [
          ...SQLITE_MIGRATIONS,
          {
            version: 99,
            name: "broken_migration",
            statements: [
              "CREATE TABLE partial_should_rollback (id TEXT PRIMARY KEY)",
              "INVALID SQL STATEMENT THAT FAILS",
            ],
          },
        ]),
      ).rejects.toThrow();

      const partialTable = await executor.getFirstAsync<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'partial_should_rollback'",
      );
      expect(partialTable).toBeNull();
      const versionAfterFail = await executor.getFirstAsync<{ maxVersion: number }>(
        "SELECT MAX(version) AS maxVersion FROM schema_migrations",
      );
      expect(versionAfterFail?.maxVersion).toBe(3);
    } finally {
      close();
    }
  });

  it("enforces tenant isolation and preserves exact large BigInt paise TEXT values", async () => {
    const { executor, close } = createNodeSqliteExecutor(":memory:");
    try {
      await runSqliteMigrations(executor);
      const entities = new LocalEntitiesRepository(executor);

      const sharedId = "12345678-1234-4234-8234-123456789012";
      const hugePaise = "123456789012345678";

      await entities.upsertAccount(USER_A, {
        id: sharedId,
        ledgerAccountId: "la-a",
        accountType: "SAVINGS",
        bankName: "HDFC",
        nickname: "User A Main",
        openingDate: "2026-01-01",
        currency: "INR",
        isDefault: true,
        includeInNetWorth: true,
        isArchived: false,
        cachedBalancePaise: hugePaise,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      await entities.upsertAccount(USER_B, {
        id: sharedId,
        ledgerAccountId: "la-b",
        accountType: "SAVINGS",
        bankName: "ICICI",
        nickname: "User B Main",
        openingDate: "2026-01-01",
        currency: "INR",
        isDefault: true,
        includeInNetWorth: true,
        isArchived: false,
        cachedBalancePaise: "50000",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      const aAccounts = await entities.listAccounts(USER_A);
      const bAccounts = await entities.listAccounts(USER_B);
      expect(aAccounts).toHaveLength(1);
      expect(bAccounts).toHaveLength(1);
      expect(aAccounts[0]!.cached_balance_paise).toBe(hugePaise);
      expect(bigIntToPaiseText(paiseTextToBigInt(aAccounts[0]!.cached_balance_paise) + 1n)).toBe(
        "123456789012345679",
      );
      expect(bAccounts[0]!.nickname).toBe("User B Main");
    } finally {
      close();
    }
  });
});

describe("Phase 4.3: Durable Outbox, Dependencies, ID Remapping, Conflict Classification & Pull Sync", () => {
  it("classifies errors, respects 429 Retry-After, handles stale IN_FLIGHT recovery, parent-child ID remapping, and transitive failure blocking", async () => {
    const { executor, close } = createNodeSqliteExecutor(":memory:");
    try {
      await runSqliteMigrations(executor);
      const outboxRepo = new OutboxRepository(executor);

      // Error classification checks
      expect(
        classifySyncError(
          new ApiClientError({ status: 409, code: "IDEMPOTENCY_IN_PROGRESS", message: "wait" }),
        ).disposition,
      ).toBe("RETRYABLE");
      expect(
        classifySyncError(
          new ApiClientError({ status: 409, code: "IDEMPOTENCY_CONFLICT", message: "mismatch" }),
        ).disposition,
      ).toBe("PERMANENT_CONFLICT");
      expect(
        classifySyncError(
          new ApiClientError({ status: 422, code: "CREDIT_LIMIT_EXCEEDED", message: "limit" }),
        ).category,
      ).toBe("BUSINESS_RULE");
      expect(
        computeBackoffDelayMs(3, { baseDelayMs: 1000, maxDelayMs: 60_000, randomFn: () => 1 }),
      ).toBe(4000);
      expect(computeBackoffDelayMs(1, { retryAfterMs: 12_000 })).toBe(12_000);

      const tokenStorage = createTokenStorage(createMemorySecureStore());
      await tokenStorage.saveTokens({
        accessToken: "valid-token",
        refreshToken: "valid-refresh-123456",
        expiresInSeconds: 900,
        sessionId: SESSION_ID,
      });

      const seenRequests: Array<{
        url: string;
        idemKey: string | null;
        body: Record<string, unknown>;
      }> = [];
      let accountCalls = 0;

      const fetchMock = vi.fn<typeof fetch>((url, init) => {
        const target = toUrlString(url);
        const idemKey = new Headers(init?.headers).get("Idempotency-Key");
        const body =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : ({} as Record<string, unknown>);
        seenRequests.push({ url: target, idemKey, body });

        if (target.endsWith("/api/v1/accounts")) {
          accountCalls += 1;
          if (accountCalls === 1) {
            return Promise.resolve(
              jsonResponse(
                429,
                {
                  success: false,
                  error: { code: "RATE_LIMIT_EXCEEDED", message: "Too fast" },
                },
                { "Retry-After": "10" },
              ),
            );
          }
          return Promise.resolve(
            jsonResponse(201, {
              success: true,
              data: { id: "server-acc-id-999" },
            }),
          );
        }

        if (target.endsWith("/api/v1/transactions/expense")) {
          return Promise.resolve(
            jsonResponse(201, {
              success: true,
              data: { id: "server-tx-id-888" },
            }),
          );
        }

        if (target.endsWith("/api/v1/budgets")) {
          return Promise.resolve(
            jsonResponse(422, {
              success: false,
              error: { code: "BUDGET_LIMIT_INVALID", message: "Invalid" },
            }),
          );
        }

        return Promise.resolve(
          jsonResponse(404, { success: false, error: { code: "NOT_FOUND", message: "No" } }),
        );
      });

      const http = createHttpClient({ baseUrl: "http://localhost:4000", fetchImpl: fetchMock });
      const authClient = createAuthenticatedClient({
        http,
        tokenStorage,
        onAuthFailure: vi.fn(),
      });

      let nowMs = Date.parse("2026-12-20T10:00:00.000Z");
      const outbox = createOutboxService({
        outboxRepo,
        authClient,
        nowFn: () => new Date(nowMs),
      });

      // Parent account (local temp ID) -> dependent expense using temp ID
      const parent = await outbox.enqueue({
        clientMutationId: "mut-acc-1",
        userId: USER_A,
        mutationType: "account.create",
        entityType: "account",
        httpMethod: "POST",
        endpoint: "/api/v1/accounts",
        localEntityId: "local-acc-temp",
        payload: { bankName: "HDFC", nickname: "Offline Acc", openingBalancePaise: "50000" },
      });
      await outbox.enqueue({
        clientMutationId: "mut-tx-2",
        userId: USER_A,
        mutationType: "transaction.expense",
        entityType: "transaction",
        httpMethod: "POST",
        endpoint: "/api/v1/transactions/expense",
        dependsOnMutationId: parent.client_mutation_id,
        payload: { accountId: "local-acc-temp", amountPaise: "1250", description: "Chai" },
      });

      // Pass 1: Parent hits 429 Retry-After: 10 -> stops FIFO loop, keeps stable key
      const p1 = await outbox.processQueue(USER_A);
      expect(p1.retried).toBe(1);
      expect(p1.stoppedOnRetryable).toBe(true);
      const after429 = await outboxRepo.getById(USER_A, "mut-acc-1");
      expect(after429?.status).toBe("RETRY_WAIT");
      expect(after429?.next_retry_at).toBe("2026-12-20T10:00:10.000Z");

      // Advance clock past Retry-After -> Parent succeeds & dependent remaps local-acc-temp -> server-acc-id-999!
      nowMs += 11_000;
      const p2 = await outbox.processQueue(USER_A);
      expect(p2.acknowledged).toBe(2);
      expect(seenRequests[0]!.idemKey).toBe("mut-acc-1");
      expect(seenRequests[1]!.idemKey).toBe("mut-acc-1"); // SAME idempotency key on retry!
      expect(seenRequests[2]!.idemKey).toBe("mut-tx-2");
      expect(seenRequests[2]!.body.accountId).toBe("server-acc-id-999");

      // Stale IN_FLIGHT recovery check
      await outbox.enqueue({
        clientMutationId: "mut-stale-1",
        userId: USER_A,
        mutationType: "budget.create",
        entityType: "budget",
        httpMethod: "POST",
        endpoint: "/api/v1/budgets",
        payload: { limitPaise: "10000" },
      });
      await outboxRepo.claimNextEligible(
        USER_A,
        "crashed-worker",
        new Date(nowMs).toISOString(),
        new Date(nowMs - 1_000).toISOString(), // already expired lease
      );
      await outbox.enqueue({
        clientMutationId: "mut-child-blocked",
        userId: USER_A,
        mutationType: "transaction.expense",
        entityType: "transaction",
        httpMethod: "POST",
        endpoint: "/api/v1/transactions/expense",
        dependsOnMutationId: "mut-stale-1",
        payload: { amountPaise: "500" },
      });

      const p3 = await outbox.processQueue(USER_A);
      expect(p3.recoveredStale).toBe(1);
      expect(p3.failedPermanent).toBe(1);
      expect(p3.blockedDependents).toBe(1);
      const blockedChild = await outboxRepo.getById(USER_A, "mut-child-blocked");
      expect(blockedChild?.status).toBe("FAILED_PERMANENT");
      expect(blockedChild?.error_category).toBe("DEPENDENCY_FAILED");
    } finally {
      close();
    }
  });

  it("handles full pull, generation mismatch recovery keeping outbox, cursor expiry, reminder ack, auth refresh during sync, and safe logout wipe", async () => {
    const { executor, close } = createNodeSqliteExecutor(":memory:");
    try {
      await runSqliteMigrations(executor);
      const tokenStorage = createTokenStorage(createMemorySecureStore());
      await tokenStorage.saveTokens({
        accessToken: "expired-token",
        refreshToken: "old-refresh-123456",
        expiresInSeconds: 900,
        sessionId: SESSION_ID,
      });

      let pullStage = 0;
      let ackedCursorOnServer: string | null = null;
      const cancelledIds: string[] = [];

      const fetchMock = vi.fn<typeof fetch>((url, init) => {
        const target = toUrlString(url);
        const authHeader = new Headers(init?.headers).get("Authorization");

        if (target.endsWith("/api/v1/auth/refresh")) {
          return Promise.resolve(
            jsonResponse(200, {
              success: true,
              data: {
                accessToken: "fresh-token",
                refreshToken: "rotated-refresh-123456",
                expiresInSeconds: 900,
                sessionId: SESSION_ID,
              },
            }),
          );
        }

        if (authHeader !== "Bearer fresh-token") {
          return Promise.resolve(
            jsonResponse(401, {
              success: false,
              error: { code: "TOKEN_EXPIRED", message: "Expired" },
            }),
          );
        }

        if (target.startsWith("http://localhost:4000/api/v1/sync/pull")) {
          pullStage += 1;
          if (pullStage === 1) {
            // Initial full pull -> GEN_1
            return Promise.resolve(
              jsonResponse(200, {
                success: true,
                data: {
                  serverTime: "2026-12-20T10:00:00.000Z",
                  snapshotAt: "2026-12-20T10:00:00.000Z",
                  restoreGenerationId: GEN_1,
                  txWindowStartDateIst: "2026-06-23",
                  limit: 200,
                  slices: {
                    accounts: {
                      items: [
                        {
                          id: "acc-1",
                          ledgerAccountId: "la-1",
                          accountType: "SAVINGS",
                          bankName: "HDFC",
                          nickname: "Main",
                          openingDate: "2026-01-01",
                          currency: "INR",
                          isDefault: true,
                          includeInNetWorth: true,
                          isArchived: false,
                          cachedBalancePaise: "900000000000001",
                          createdAt: "2026-01-01T00:00:00.000Z",
                          updatedAt: "2026-01-01T00:00:00.000Z",
                        },
                      ],
                      nextCursor: "cur-acc-1",
                      hasMore: false,
                    },
                  },
                },
              }),
            );
          }

          if (pullStage === 2) {
            // Second sync reports restore-generation mismatch!
            return Promise.resolve(
              jsonResponse(409, {
                success: false,
                error: {
                  code: "SYNC_GENERATION_MISMATCH",
                  message: "DB restored",
                  details: { restoreGenerationId: GEN_2 },
                },
              }),
            );
          }

          if (pullStage === 3) {
            // Controlled full resync returns GEN_2
            return Promise.resolve(
              jsonResponse(200, {
                success: true,
                data: {
                  serverTime: "2026-12-20T11:00:00.000Z",
                  snapshotAt: "2026-12-20T11:00:00.000Z",
                  restoreGenerationId: GEN_2,
                  txWindowStartDateIst: "2026-06-23",
                  limit: 200,
                  slices: {
                    accounts: {
                      items: [
                        {
                          id: "acc-1",
                          ledgerAccountId: "la-1",
                          accountType: "SAVINGS",
                          bankName: "HDFC",
                          nickname: "Restored Main",
                          openingDate: "2026-01-01",
                          currency: "INR",
                          isDefault: true,
                          includeInNetWorth: true,
                          isArchived: true,
                          cachedBalancePaise: "700000",
                          createdAt: "2026-01-01T00:00:00.000Z",
                          updatedAt: "2026-12-20T10:50:00.000Z",
                        },
                      ],
                      nextCursor: "cur-acc-2",
                      hasMore: false,
                    },
                  },
                },
              }),
            );
          }
        }

        if (target.startsWith("http://localhost:4000/api/v1/reminders/cancellations?")) {
          return Promise.resolve(
            jsonResponse(200, {
              success: true,
              data: {
                cancelNotificationIds: ackedCursorOnServer ? [] : ["rem-1"],
                cancellationItems: ackedCursorOnServer
                  ? []
                  : [
                      {
                        reminderId: "rem-1",
                        notificationId: "rem-1",
                        status: "CANCELLED",
                        type: "EMI_DUE",
                        relatedEntityType: "EmiInstallment",
                        relatedId: "inst-1",
                        cursor: "rem-cur-1",
                      },
                    ],
                cancellationReconciliation: {
                  hasMore: false,
                  nextCursor: ackedCursorOnServer ? null : "rem-cur-1",
                  acknowledgedCursor: ackedCursorOnServer,
                  cancellationsAcknowledged: Boolean(ackedCursorOnServer),
                },
              },
            }),
          );
        }

        if (target.endsWith("/api/v1/reminders/cancellations/ack")) {
          const bodyText = typeof init?.body === "string" ? init.body : "{}";
          ackedCursorOnServer = (JSON.parse(bodyText) as { cursor: string }).cursor;
          return Promise.resolve(
            jsonResponse(200, {
              success: true,
              data: {
                acknowledgedCursor: ackedCursorOnServer,
                acknowledgedAt: "2026-12-20T10:00:05.000Z",
              },
            }),
          );
        }

        return Promise.resolve(
          jsonResponse(404, { success: false, error: { code: "NOT_FOUND", message: "No" } }),
        );
      });

      const http = createHttpClient({ baseUrl: "http://localhost:4000", fetchImpl: fetchMock });
      const authClient = createAuthenticatedClient({
        http,
        tokenStorage,
        onAuthFailure: vi.fn(),
      });

      const engine = createSyncEngine({
        db: executor,
        authClient,
        cancelLocalNotifications: (items: CancellationEventItem[]) => {
          cancelledIds.push(...items.map((i) => i.notificationId));
          return Promise.resolve();
        },
      });

      // First sync triggers auth refresh + full pull + reminder cancel ack!
      const r1 = await engine.sync(USER_A);
      expect(r1.skipped).toBe(false);
      expect(r1.pulledItems).toBe(1);
      expect(r1.cancelledNotificationsAcked).toBe(1);
      expect(cancelledIds).toEqual(["rem-1"]);
      expect(ackedCursorOnServer).toBe("rem-cur-1");

      const stateRepo = new SyncStateRepository(executor);
      expect((await stateRepo.getMetadata(USER_A))?.restoreGenerationId).toBe(GEN_1);

      // Enqueue an offline mutation BEFORE generation mismatch -> MUST survive recovery!
      await engine.outbox.enqueue({
        clientMutationId: "pending-offline-1",
        userId: USER_A,
        mutationType: "transaction.expense",
        entityType: "transaction",
        httpMethod: "POST",
        endpoint: "/api/v1/transactions/expense",
        payload: { accountId: "acc-1", amountPaise: "500" },
      });

      // Second sync: push fails with 404 (not found in mock) -> wait: mark pending directly by skipping push via fresh engine with offline check? No, test generation mismatch directly while keeping pending row!
      await executor.runAsync("UPDATE sync_outbox SET status = 'PENDING' WHERE user_id = ?", [
        USER_A,
      ]);
      // Make push pause via RETRY_WAIT with future timestamp so pull runs and hits SYNC_GENERATION_MISMATCH
      await executor.runAsync(
        "UPDATE sync_outbox SET status = 'RETRY_WAIT', next_retry_at = '2099-01-01T00:00:00.000Z' WHERE user_id = ?",
        [USER_A],
      );

      const r2 = await engine.sync(USER_A);
      expect(r2.resyncedAfterGenerationMismatch).toBe(true);
      expect((await stateRepo.getMetadata(USER_A))?.restoreGenerationId).toBe(GEN_2);

      // Pending outbox mutation MUST still exist after generation-mismatch resync!
      const unsynced = await getUnsyncedOutboxSummary(executor, USER_A);
      expect(unsynced.retryWait).toBe(1);

      // Archived account synced cleanly
      const allAcc = await engine.entitiesRepo.listAccounts(USER_A, true);
      expect(allAcc[0]!.nickname).toBe("Restored Main");
      expect(allAcc[0]!.is_archived).toBe(1);

      // Logout with unsynced mutations: cancel aborts wipe, confirm wipes ONLY USER_A
      await engine.entitiesRepo.upsertAccount(USER_B, {
        id: "b-acc-1",
        ledgerAccountId: "b-la-1",
        accountType: "SAVINGS",
        bankName: "SBI",
        nickname: "User B Safe",
        openingDate: "2026-01-01",
        currency: "INR",
        isDefault: true,
        includeInNetWorth: true,
        isArchived: false,
        cachedBalancePaise: "99900",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      const cancelledWipe = await wipeUserLocalData(executor, USER_A, {
        confirmDiscardUnsynced: () => false,
      });
      expect(cancelledWipe.cancelled).toBe(true);
      expect(cancelledWipe.wiped).toBe(false);
      expect(await engine.entitiesRepo.listAccounts(USER_A, true)).toHaveLength(1);

      const confirmedWipe = await wipeUserLocalData(executor, USER_A, {
        confirmDiscardUnsynced: () => true,
      });
      expect(confirmedWipe.wiped).toBe(true);
      expect(await engine.entitiesRepo.listAccounts(USER_A, true)).toHaveLength(0);
      expect(await engine.entitiesRepo.listAccounts(USER_B, true)).toHaveLength(1);
    } finally {
      close();
    }
  });
});
