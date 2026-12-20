import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

interface SyncSlice<T = Record<string, unknown>> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

interface SyncPullBody {
  success: boolean;
  data: {
    serverTime: string;
    snapshotAt: string;
    restoreGenerationId: string;
    txWindowStartDateIst: string;
    limit: number;
    slices: Record<string, SyncSlice>;
  };
}

describe("Phase 4.1: Backend Sync Readiness (/api/v1/sync/pull & Idempotency-Key)", () => {
  let ctx: TestContext;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await cleanTestDatabase(ctx.db);
  });

  afterAll(async () => {
    await ctx.db.disconnect();
  });

  async function setupUser(email: string, openingBalancePaise = "5000000") {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Sync Test User",
      email,
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(catsRes.status).toBe(200);
    const categories = catsRes.body.data as Array<{
      id: string;
      name: string;
      kind: string;
      ledgerAccountId: string;
    }>;
    const salaryCat = categories.find((c) => c.name === "Salary" && c.kind === "INCOME")!;
    const groceriesCat = categories.find((c) => c.name === "Groceries" && c.kind === "EXPENSE")!;

    const accRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC Bank",
        nickname: "Primary Savings",
        openingBalancePaise,
        openingDate: "2026-10-01",
      });
    expect(accRes.status).toBe(201);
    const bank = accRes.body.data as { id: string; ledgerAccountId: string };

    return { auth, salaryCat, groceriesCat, bank };
  }

  it("performs initial full sync, entity filtering, archived entity inclusion, and multi-tenant isolation", async () => {
    const userA = await setupUser("sync-a@example.com", "900000000000001");
    const userB = await setupUser("sync-b@example.com", "2500000");

    // Archive a custom category for User A to verify tombstones/archivals sync
    const customCatRes = await request(ctx.app)
      .post("/api/v1/categories")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ name: "Temporary Sync Cat", kind: "EXPENSE" });
    expect(customCatRes.status).toBe(201);
    const customCatId = (customCatRes.body.data as { id: string }).id;

    const archRes = await request(ctx.app)
      .delete(`/api/v1/categories/${customCatId}`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(archRes.status).toBe(200);

    // Initial full sync (all 10 entities)
    const fullRes = await request(ctx.app)
      .get("/api/v1/sync/pull")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(fullRes.status).toBe(200);
    const body = fullRes.body as SyncPullBody;
    expect(body.success).toBe(true);
    expect(body.data.limit).toBe(200);
    expect(body.data.restoreGenerationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(body.data.txWindowStartDateIst).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Object.keys(body.data.slices).sort()).toEqual([
      "accounts",
      "budgets",
      "categories",
      "creditCards",
      "emis",
      "reminders",
      "savingsGoals",
      "statements",
      "subscriptions",
      "transactions",
    ]);

    // Exact BigInt paise preserved as string
    const accountsSlice = body.data.slices.accounts!;
    expect(accountsSlice.items).toHaveLength(1);
    expect(accountsSlice.items[0]!.cachedBalancePaise).toBe("900000000000001");
    expect(accountsSlice.hasMore).toBe(false);

    // Archived category included in delta sync
    const catItems = body.data.slices.categories!.items as Array<{
      id: string;
      isArchived: boolean;
    }>;
    expect(catItems.some((c) => c.id === customCatId && c.isArchived === true)).toBe(true);

    // Entity filtering
    const filteredRes = await request(ctx.app)
      .get("/api/v1/sync/pull?entities=accounts,transactions")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(filteredRes.status).toBe(200);
    const filteredBody = filteredRes.body as SyncPullBody;
    expect(Object.keys(filteredBody.data.slices).sort()).toEqual(["accounts", "transactions"]);

    // Reject injecting userId in query params (strict schema)
    const userIdInjectRes = await request(ctx.app)
      .get(`/api/v1/sync/pull?userId=${userB.auth.user.id}`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(userIdInjectRes.status).toBe(400);

    // Multi-tenant isolation: User B only sees User B's account
    const userBSync = await request(ctx.app)
      .get("/api/v1/sync/pull?entities=accounts")
      .set("Authorization", `Bearer ${userB.auth.accessToken}`);
    expect(userBSync.status).toBe(200);
    const bAccounts = (userBSync.body as SyncPullBody).data.slices.accounts!.items;
    expect(bAccounts).toHaveLength(1);
    expect(bAccounts[0]!.id).toBe(userB.bank.id);
    expect(bAccounts[0]!.cachedBalancePaise).toBe("2500000");
  });

  it("handles incremental sync, identical timestamps tie-breaking, snapshot consistency, and >200 record pagination", async () => {
    const f = await setupUser("sync-pages@example.com", "50000000");

    // Seed 215 EXPENSE entries via direct DB transaction (balanced double-entry)
    // Make the first 5 entries share the EXACT SAME createdAt timestamp to test deterministic tie-breaking!
    const totalCount = 215;
    const sharedTs = new Date("2026-11-01T10:00:00.000Z");
    const todayIstIso = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const entries = Array.from({ length: totalCount }, (_, i) => ({
      id: randomUUID(),
      userId: f.auth.user.id,
      kind: "EXPENSE" as const,
      occurredAt: sharedTs,
      postedDateIst: new Date(`${todayIstIso}T00:00:00.000Z`),
      description: `Seeded Sync Tx #${i + 1}`,
      createdAt: i < 5 ? sharedTs : new Date(sharedTs.getTime() + i * 1000),
    }));
    const lines = entries.flatMap((e) => [
      {
        id: randomUUID(),
        userId: f.auth.user.id,
        journalEntryId: e.id,
        ledgerAccountId: f.groceriesCat.ledgerAccountId,
        direction: "DEBIT" as const,
        amountPaise: 1000n,
      },
      {
        id: randomUUID(),
        userId: f.auth.user.id,
        journalEntryId: e.id,
        ledgerAccountId: f.bank.ledgerAccountId,
        direction: "CREDIT" as const,
        amountPaise: 1000n,
      },
    ]);

    await ctx.db.prisma.$transaction(async (tx) => {
      await tx.journalEntry.createMany({ data: entries });
      await tx.journalLine.createMany({ data: lines });
    });

    // Page 1 (default limit = 200) -> 200 rows + hasMore = true (includes 1 opening balance + 215 seeded = 216 total)
    const page1Res = await request(ctx.app)
      .get("/api/v1/sync/pull?entities=transactions")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(page1Res.status).toBe(200);
    const p1 = (page1Res.body as SyncPullBody).data;
    const tx1 = p1.slices.transactions!;
    expect(tx1.items).toHaveLength(200);
    expect(tx1.hasMore).toBe(true);
    expect(tx1.nextCursor).toBeTruthy();

    // Insert a NEW record & modify an account AFTER snapshotAt (simulating concurrent write during pagination!)
    await new Promise((r) => setTimeout(r, 15));
    const postSnapTx = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bank.id,
        categoryId: f.groceriesCat.id,
        amountPaise: "5000",
        description: "After Snapshot Spend",
      });
    expect(postSnapTx.status).toBe(201);
    const postSnapTxId = (postSnapTx.body.data as { id: string }).id;

    // Page 2 using EXACT snapshotAt from page 1 -> remaining 16 rows, EXCLUDING postSnapTx!
    const cursorsJson = encodeURIComponent(JSON.stringify({ transactions: tx1.nextCursor }));
    const snapshotEnc = encodeURIComponent(p1.snapshotAt);
    const page2Res = await request(ctx.app)
      .get(
        `/api/v1/sync/pull?entities=transactions&cursors=${cursorsJson}&snapshotAt=${snapshotEnc}`,
      )
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(page2Res.status).toBe(200);
    const p2 = (page2Res.body as SyncPullBody).data;
    const tx2 = p2.slices.transactions!;
    expect(tx2.items).toHaveLength(16);
    expect(tx2.hasMore).toBe(false);

    const allPagedIds = new Set([
      ...tx1.items.map((x) => String(x.id)),
      ...tx2.items.map((x) => String(x.id)),
    ]);
    expect(allPagedIds.size).toBe(216);
    expect(allPagedIds.has(postSnapTxId)).toBe(false);

    // Next incremental sync (new snapshot) MUST pick up postSnapTx!
    const nextCursors = encodeURIComponent(JSON.stringify({ transactions: tx2.nextCursor }));
    const page3Res = await request(ctx.app)
      .get(`/api/v1/sync/pull?entities=transactions&cursors=${nextCursors}`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(page3Res.status).toBe(200);
    const tx3 = (page3Res.body as SyncPullBody).data.slices.transactions!;
    expect(tx3.items).toHaveLength(1);
    expect(tx3.items[0]!.id).toBe(postSnapTxId);
    expect(tx3.hasMore).toBe(false);

    // Verify 5 identical-timestamp entries were ALL returned cleanly with zero skips
    const seededIds = new Set(entries.slice(0, 5).map((e) => e.id));
    for (const id of seededIds) {
      expect(allPagedIds.has(id)).toBe(true);
    }

    // Verify concurrent account modification during pagination is picked up on subsequent sync
    const accSnapRes = await request(ctx.app)
      .get("/api/v1/sync/pull?entities=accounts")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    const accSnap = (accSnapRes.body as SyncPullBody).data;
    await new Promise((r) => setTimeout(r, 15));
    await request(ctx.app)
      .patch(`/api/v1/accounts/${f.bank.id}`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ nickname: "Renamed During Pagination" });

    const sameSnapAcc = await request(ctx.app)
      .get(
        `/api/v1/sync/pull?entities=accounts&snapshotAt=${encodeURIComponent(accSnap.snapshotAt)}`,
      )
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect((sameSnapAcc.body as SyncPullBody).data.slices.accounts!.items).toHaveLength(0);

    const freshAcc = await request(ctx.app)
      .get("/api/v1/sync/pull?entities=accounts")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect((freshAcc.body as SyncPullBody).data.slices.accounts!.items[0]!.nickname).toBe(
      "Renamed During Pagination",
    );
  });

  it("rejects invalid cursors, cross-entity cursors, expired snapshots, limit > 500, and restore-generation mismatches", async () => {
    const f = await setupUser("sync-guards@example.com");

    // Initial pull to get valid cursor & generationId
    const initRes = await request(ctx.app)
      .get("/api/v1/sync/pull?entities=accounts")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(initRes.status).toBe(200);
    const initData = (initRes.body as SyncPullBody).data;
    const accCursor = initData.slices.accounts!.nextCursor!;

    // Max limit > 500 rejected
    const badLimit = await request(ctx.app)
      .get("/api/v1/sync/pull?limit=501")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(badLimit.status).toBe(400);

    // Malformed cursor rejected
    const badCursor = await request(ctx.app)
      .get(
        `/api/v1/sync/pull?entities=accounts&cursors=${encodeURIComponent(JSON.stringify({ accounts: "not-base64-json" }))}`,
      )
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(badCursor.status).toBe(400);
    expect(badCursor.body.error.code).toBe("INVALID_SYNC_CURSOR");

    // Cross-entity cursor reuse rejected (accounts cursor passed for transactions)
    const crossEntity = await request(ctx.app)
      .get(
        `/api/v1/sync/pull?entities=transactions&cursors=${encodeURIComponent(JSON.stringify({ transactions: accCursor }))}`,
      )
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(crossEntity.status).toBe(400);
    expect(crossEntity.body.error.code).toBe("INVALID_SYNC_CURSOR");

    // Expired snapshotAt (> 30 min ago) rejected
    const expiredSnap = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    const expRes = await request(ctx.app)
      .get(`/api/v1/sync/pull?snapshotAt=${encodeURIComponent(expiredSnap)}`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(expRes.status).toBe(400);
    expect(expRes.body.error.code).toBe("SYNC_CURSOR_EXPIRED");

    // Restore-generation mismatch via query param -> 409
    const fakeGenId = randomUUID();
    const genMismatch = await request(ctx.app)
      .get(`/api/v1/sync/pull?generationId=${fakeGenId}`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(genMismatch.status).toBe(409);
    expect(genMismatch.body.error.code).toBe("SYNC_GENERATION_MISMATCH");

    // Restore-generation mismatch via cursor token after rotating SyncMetadata
    const newGenId = randomUUID();
    const oldGenId = initData.restoreGenerationId;
    await ctx.db.pool.query(`UPDATE "SyncMetadata" SET "generationId" = $1::uuid WHERE id = 1`, [
      newGenId,
    ]);
    try {
      const staleCursorRes = await request(ctx.app)
        .get(
          `/api/v1/sync/pull?entities=accounts&cursors=${encodeURIComponent(JSON.stringify({ accounts: accCursor }))}`,
        )
        .set("Authorization", `Bearer ${f.auth.accessToken}`);
      expect(staleCursorRes.status).toBe(409);
      expect(staleCursorRes.body.error.code).toBe("SYNC_GENERATION_MISMATCH");
    } finally {
      await ctx.db.pool.query(`UPDATE "SyncMetadata" SET "generationId" = $1::uuid WHERE id = 1`, [
        oldGenId,
      ]);
    }
  });

  it("enforces Idempotency-Key replay, conflict detection, concurrent dedup, and backward compatibility across write endpoints", async () => {
    const f = await setupUser("sync-idem@example.com", "10000000");

    // 1. Categories create (concurrent duplicates + conflict + backward compat)
    const catKey = `cat-${randomUUID()}`;
    const [c1, c2] = await Promise.all([
      request(ctx.app)
        .post("/api/v1/categories")
        .set("Authorization", `Bearer ${f.auth.accessToken}`)
        .set("Idempotency-Key", catKey)
        .send({ name: "Coffee", kind: "EXPENSE" }),
      request(ctx.app)
        .post("/api/v1/categories")
        .set("Authorization", `Bearer ${f.auth.accessToken}`)
        .set("Idempotency-Key", catKey)
        .send({ name: "Coffee", kind: "EXPENSE" }),
    ]);
    expect([c1.status, c2.status].sort()).toEqual([200, 201]);
    expect((c1.body.data as { id: string }).id).toBe((c2.body.data as { id: string }).id);
    const catConflict = await request(ctx.app)
      .post("/api/v1/categories")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", catKey)
      .send({ name: "Tea", kind: "EXPENSE" });
    expect(catConflict.status).toBe(409);
    expect(catConflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");

    // 2. Savings goal create + allocation idempotency + touches updatedAt for sync
    const goalKey = `goal-${randomUUID()}`;
    const g1 = await request(ctx.app)
      .post("/api/v1/savings-goals")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", goalKey)
      .send({ name: "Laptop", targetAmountPaise: "8000000", linkedAccountId: f.bank.id });
    const g2 = await request(ctx.app)
      .post("/api/v1/savings-goals")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", goalKey)
      .send({ name: "Laptop", targetAmountPaise: "8000000", linkedAccountId: f.bank.id });
    expect(g1.status).toBe(201);
    expect(g2.status).toBe(200);
    const goalId = (g1.body.data as { id: string }).id;

    const allocKey = `alloc-${randomUUID()}`;
    const a1 = await request(ctx.app)
      .post(`/api/v1/savings-goals/${goalId}/allocations`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", allocKey)
      .send({ direction: "ALLOCATE", amountPaise: "100000" });
    const a2 = await request(ctx.app)
      .post(`/api/v1/savings-goals/${goalId}/allocations`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", allocKey)
      .send({ direction: "ALLOCATE", amountPaise: "100000" });
    expect(a1.status).toBe(201);
    expect(a2.status).toBe(200);
    expect((a2.body.data as { allocatedAmountPaise: string }).allocatedAmountPaise).toBe("100000");

    // 3. Subscriptions create idempotency
    const subKey = `sub-${randomUUID()}`;
    const s1 = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", subKey)
      .send({
        name: "Music Streaming",
        amountPaise: "19900",
        cadence: "MONTHLY",
        nextDueDate: "2027-01-01",
        categoryId: f.groceriesCat.id,
        bankAccountId: f.bank.id,
      });
    const s2 = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", subKey)
      .send({
        name: "Music Streaming",
        amountPaise: "19900",
        cadence: "MONTHLY",
        nextDueDate: "2027-01-01",
        categoryId: f.groceriesCat.id,
        bankAccountId: f.bank.id,
      });
    expect(s1.status).toBe(201);
    expect(s2.status).toBe(200);
    expect((s1.body.data as { id: string }).id).toBe((s2.body.data as { id: string }).id);

    // 4. Reminders create idempotency
    const remKey = `rem-${randomUUID()}`;
    const r1 = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", remKey)
      .send({
        type: "CUSTOM",
        title: "Check tax filing",
        dueDate: "2027-03-15",
      });
    const r2 = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", remKey)
      .send({
        type: "CUSTOM",
        title: "Check tax filing",
        dueDate: "2027-03-15",
      });
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(200);
    expect((r1.body.data as { id: string }).id).toBe((r2.body.data as { id: string }).id);

    // 5. Backward compatibility: write without Idempotency-Key still returns 201
    const noKeyCat = await request(ctx.app)
      .post("/api/v1/categories")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ name: "Snacks", kind: "EXPENSE" });
    expect(noKeyCat.status).toBe(201);
  });
});
