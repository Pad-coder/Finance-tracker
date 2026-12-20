import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Phase 5.2: Backend Imports Module (SMS Batch, CSV Preview/Commit, 3-Layer Dedup & Isolation)", () => {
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

  async function setupUser(email: string, last4 = "4521", openingBalancePaise = "5000000") {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Import Test User",
      email,
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const categories = catsRes.body.data as Array<{
      id: string;
      name: string;
      kind: string;
    }>;
    const groceriesCat = categories.find((c) => c.name === "Groceries" && c.kind === "EXPENSE")!;
    const salaryCat = categories.find((c) => c.name === "Salary" && c.kind === "INCOME")!;

    const accRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC Bank",
        nickname: "HDFC Primary",
        last4,
        openingBalancePaise,
        openingDate: "2026-10-01",
      });
    expect(accRes.status).toBe(201);
    const bank = accRes.body.data as { id: string; ledgerAccountId: string };

    return { auth, groceriesCat, salaryCat, bank };
  }

  it("ingests SMS batch, rejects rawSmsBody/malicious payloads, enforces 3-layer deduplication, and isolates users", async () => {
    const userA = await setupUser("imp-a@example.com", "4521");
    const userB = await setupUser("imp-b@example.com", "9999");

    // Record an existing manual expense (₹1,250.75) with UTR for Layer-1 and another without UTR for Layer-3 fuzzy
    const exactTxRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        accountId: userA.bank.id,
        categoryId: userA.groceriesCat.id,
        amountPaise: "125075",
        description: "Existing Swiggy",
        referenceNumber: "432198765432",
        occurredAt: "2026-12-19T10:00:00.000Z",
      });
    expect(exactTxRes.status).toBe(201);

    const fuzzyTxRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        accountId: userA.bank.id,
        categoryId: userA.groceriesCat.id,
        amountPaise: "49900",
        description: "Manual Cafe Entry",
        occurredAt: "2026-12-19T12:00:00.000Z",
      });
    expect(fuzzyTxRes.status).toBe(201);
    const fuzzyTxId = (fuzzyTxRes.body.data as { id: string }).id;

    // 1. Reject rawSmsBody explicitly (strict schema)
    const rawRejected = await request(ctx.app)
      .post("/api/v1/imports/sms/batch")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        candidates: [
          {
            sourceType: "ANDROID_SMS",
            detectedKind: "EXPENSE",
            amountPaise: "10000",
            occurredAt: "2026-12-20T10:00:00.000Z",
            confidenceScore: 90,
            rawSmsBody: "Rs 100 debited secret OTP 123456",
          },
        ],
      });
    expect(rawRejected.status).toBe(400);
    expect(rawRejected.body.error.code).toBe("VALIDATION_ERROR");

    // 2. Reject injected userId
    const userIdRejected = await request(ctx.app)
      .post("/api/v1/imports/sms/batch")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        userId: userB.auth.user.id,
        candidates: [
          {
            sourceType: "ANDROID_SMS",
            detectedKind: "EXPENSE",
            amountPaise: "10000",
            occurredAt: "2026-12-20T10:00:00.000Z",
            confidenceScore: 90,
          },
        ],
      });
    expect(userIdRejected.status).toBe(400);

    // 3. Valid batch hitting Layer 1 (exact UTR), Layer 3 (±48h fuzzy), and clean pending + low-conf NEEDS_REVIEW
    const batchRes = await request(ctx.app)
      .post("/api/v1/imports/sms/batch")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .set("Idempotency-Key", "sms-batch-1")
      .send({
        deviceId: "pixel-8",
        candidates: [
          {
            sourceType: "ANDROID_SMS",
            senderId: "AD-HDFCBK",
            detectedKind: "EXPENSE",
            amountPaise: "125075",
            accountLast4: "4521",
            merchant: "SWIGGY",
            referenceNumber: "432198765432",
            occurredAt: "2026-12-19T10:05:00.000Z",
            confidenceScore: 95,
          },
          {
            sourceType: "ANDROID_SMS",
            senderId: "AD-HDFCBK",
            detectedKind: "EXPENSE",
            amountPaise: "49900",
            accountLast4: "4521",
            merchant: "CAFE",
            occurredAt: "2026-12-20T09:00:00.000Z",
            confidenceScore: 80,
          },
          {
            sourceType: "ANDROID_SMS",
            senderId: "AD-HDFCBK",
            detectedKind: "EXPENSE",
            amountPaise: "89900",
            accountLast4: "4521",
            merchant: "ZOMATO",
            referenceNumber: "UNIQUEUTR9991",
            occurredAt: "2026-12-20T11:00:00.000Z",
            confidenceScore: 90,
          },
          {
            sourceType: "SHARE_TEXT",
            detectedKind: "EXPENSE",
            amountPaise: "15000",
            occurredAt: "2026-12-20T12:00:00.000Z",
            confidenceScore: 55,
          },
        ],
      });
    expect(batchRes.status).toBe(201);
    const created = batchRes.body.data.candidates as Array<{
      id: string;
      status: string;
      amountPaise: string;
      matchedBankAccountId: string | null;
      suspectedDuplicateOfId: string | null;
    }>;
    expect(created).toHaveLength(4);
    expect(created[0]!.status).toBe("DUPLICATE_EXACT");
    expect(created[1]!.status).toBe("POSSIBLE_DUPLICATE");
    expect(created[1]!.suspectedDuplicateOfId).toBe(fuzzyTxId);
    expect(created[2]!.status).toBe("PENDING");
    expect(created[2]!.matchedBankAccountId).toBe(userA.bank.id);
    expect(created[3]!.status).toBe("NEEDS_REVIEW");

    // Layer-2 dedupHash retry with NEW batch skips duplicates cleanly
    const retryDupBatch = await request(ctx.app)
      .post("/api/v1/imports/sms/batch")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        candidates: [
          {
            sourceType: "ANDROID_SMS",
            senderId: "AD-HDFCBK",
            detectedKind: "EXPENSE",
            amountPaise: "89900",
            accountLast4: "4521",
            merchant: "ZOMATO",
            referenceNumber: "UNIQUEUTR9991",
            occurredAt: "2026-12-20T11:00:00.000Z",
            confidenceScore: 90,
          },
        ],
      });
    expect(retryDupBatch.status).toBe(201);
    expect(retryDupBatch.body.data.batch.duplicateCount).toBe(1);
    expect(retryDupBatch.body.data.candidates).toHaveLength(0);

    // Cross-user isolation: User B gets 404 on User A's batch & candidates
    const batchId = (batchRes.body.data.batch as { id: string }).id;
    const crossBatch = await request(ctx.app)
      .get(`/api/v1/imports/batches/${batchId}`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`);
    expect(crossBatch.status).toBe(404);

    const crossConfirm = await request(ctx.app)
      .post(`/api/v1/imports/candidates/${created[2]!.id}/confirm`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`)
      .send({ categoryId: userB.groceriesCat.id });
    expect(crossConfirm.status).toBe(404);
  });

  it("handles CSV preview/commit, formula-injection sanitization, 2MB cap, concurrent confirmation, idempotent replay, link & reject", async () => {
    const f = await setupUser("imp-csv@example.com", "5566");

    const csvText = [
      "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.",
      '20/12/26,"=SUM(A1) Coffee",CSVREF1001,250.50,',
      '21/12/26,"Freelance Payout",CSVREF1002,,15000.00',
      '22/12/26,"Bad row missing cols"',
    ].join("\n");

    const preview = await request(ctx.app)
      .post("/api/v1/imports/csv/preview")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        csvContent: csvText,
        sourceType: "CSV_BANK",
        bankPreset: "HDFC_BANK",
        targetBankAccountId: f.bank.id,
      });
    expect(preview.status).toBe(200);
    expect(preview.body.data.readyCount).toBe(2);
    expect(preview.body.data.invalidCount).toBe(1);
    expect(preview.body.data.rows[0].description).toBe("'=SUM(A1) Coffee");
    expect(preview.body.data.rows[0].formulaSanitized).toBe(true);

    // >2 MB CSV rejected with 413
    const oversized =
      "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.\n" + "a".repeat(2_200_000);
    const overRes = await request(ctx.app)
      .post("/api/v1/imports/csv/preview")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        csvContent: oversized,
        bankPreset: "HDFC_BANK",
        targetBankAccountId: f.bank.id,
      });
    expect(overRes.status).toBe(413);

    // Commit CSV
    const commit = await request(ctx.app)
      .post("/api/v1/imports/csv/commit")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        csvContent: csvText,
        fileName: "hdfc_dec.csv",
        sourceType: "CSV_BANK",
        bankPreset: "HDFC_BANK",
        targetBankAccountId: f.bank.id,
      });
    expect(commit.status).toBe(201);
    const cands = commit.body.data.candidates as Array<{ id: string; detectedKind: string }>;
    expect(cands).toHaveLength(2);
    const expenseCandId = cands[0]!.id;
    const incomeCandId = cands[1]!.id;

    // Concurrent confirmation of same candidate -> strictly ONE JournalEntry created!
    const [conf1, conf2] = await Promise.all([
      request(ctx.app)
        .post(`/api/v1/imports/candidates/${expenseCandId}/confirm`)
        .set("Authorization", `Bearer ${f.auth.accessToken}`)
        .send({ categoryId: f.groceriesCat.id }),
      request(ctx.app)
        .post(`/api/v1/imports/candidates/${expenseCandId}/confirm`)
        .set("Authorization", `Bearer ${f.auth.accessToken}`)
        .send({ categoryId: f.groceriesCat.id }),
    ]);
    expect([conf1.status, conf2.status].sort()).toEqual([201, 409]);

    const txCount = await ctx.db.prisma.journalEntry.count({
      where: { userId: f.auth.user.id, kind: "EXPENSE" },
    });
    expect(txCount).toBe(1);

    // Idempotent confirmation replay with explicit Idempotency-Key -> 201 then 200 replayed
    const idemKey = `confirm-${randomUUID()}`;
    const inc1 = await request(ctx.app)
      .post(`/api/v1/imports/candidates/${incomeCandId}/confirm`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", idemKey)
      .send({ categoryId: f.salaryCat.id });
    const inc2 = await request(ctx.app)
      .post(`/api/v1/imports/candidates/${incomeCandId}/confirm`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .set("Idempotency-Key", idemKey)
      .send({ categoryId: f.salaryCat.id });
    expect(inc1.status).toBe(201);
    expect(inc2.status).toBe(200);
    expect(inc2.body.meta.replayed).toBe(true);

    // Link & Reject lifecycle (no new JournalEntry created)
    const extraBatch = await request(ctx.app)
      .post("/api/v1/imports/sms/batch")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        candidates: [
          {
            sourceType: "ANDROID_SMS",
            detectedKind: "EXPENSE",
            amountPaise: "5500",
            occurredAt: "2026-12-20T10:00:00.000Z",
            confidenceScore: 80,
          },
          {
            sourceType: "ANDROID_SMS",
            detectedKind: "EXPENSE",
            amountPaise: "6600",
            occurredAt: "2026-12-20T10:15:00.000Z",
            confidenceScore: 80,
          },
        ],
      });
    const extraCands = extraBatch.body.data.candidates as Array<{ id: string }>;
    const existingEntryId = (
      (conf1.status === 201 ? conf1.body.data.transaction : conf2.body.data.transaction) as {
        id: string;
      }
    ).id;

    const linkRes = await request(ctx.app)
      .post(`/api/v1/imports/candidates/${extraCands[0]!.id}/link`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ existingEntryId });
    expect(linkRes.status).toBe(200);
    expect(linkRes.body.data.status).toBe("MERGED");

    const rejectRes = await request(ctx.app)
      .post(`/api/v1/imports/candidates/${extraCands[1]!.id}/reject`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ reason: "Personal duplicate" });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.data.status).toBe("REJECTED");
  });

  it("enforces PostgreSQL CHECK constraints, composite tenant FKs, and per-user rate limiting", async () => {
    const userA = await setupUser("imp-db-a@example.com", "1111");
    const userB = await setupUser("imp-db-b@example.com", "2222");

    const batchA = await ctx.db.prisma.importBatch.create({
      data: {
        id: randomUUID(),
        userId: userA.auth.user.id,
        sourceType: "ANDROID_SMS",
        totalRows: 1,
      },
    });

    // Cross-user batch FK rejected by PostgreSQL (23503)
    await expect(
      ctx.db.pool.query(
        `INSERT INTO "ImportCandidate" (
          id, "userId", "batchId", "sourceType", status, "detectedKind",
          "amountPaise", "occurredAt", "confidenceScore", "dedupHash", "updatedAt"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'ANDROID_SMS', 'PENDING', 'EXPENSE', 100, NOW(), 80, $4, NOW())`,
        [randomUUID(), userB.auth.user.id, batchA.id, "a".repeat(64)],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    // Non-positive amount rejected by CHECK constraint (23514)
    await expect(
      ctx.db.pool.query(
        `INSERT INTO "ImportCandidate" (
          id, "userId", "batchId", "sourceType", status, "detectedKind",
          "amountPaise", "occurredAt", "confidenceScore", "dedupHash", "updatedAt"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'ANDROID_SMS', 'PENDING', 'EXPENSE', 0, NOW(), 80, $4, NOW())`,
        [randomUUID(), userA.auth.user.id, batchA.id, "b".repeat(64)],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // POSTED without postedEntryId rejected by CHECK constraint (23514)
    await expect(
      ctx.db.pool.query(
        `INSERT INTO "ImportCandidate" (
          id, "userId", "batchId", "sourceType", status, "detectedKind",
          "amountPaise", "occurredAt", "confidenceScore", "dedupHash", "updatedAt"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'ANDROID_SMS', 'POSTED', 'EXPENSE', 100, NOW(), 80, $4, NOW())`,
        [randomUUID(), userA.auth.user.id, batchA.id, "c".repeat(64)],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // Per-user rate limiter check (max 2 requests/min in isolated test app)
    const testDbUrl =
      process.env.TEST_DATABASE_URL ??
      "postgresql://rupee:rupee_dev_password@localhost:5432/rupee_ledger_test?schema=public";
    const limitedApp = createApp({
      prisma: ctx.db.prisma,
      pool: ctx.db.pool,
      env: loadEnv({
        NODE_ENV: "test",
        DATABASE_URL: testDbUrl,
        JWT_ACCESS_SECRET: "test-secret-key-at-least-32-characters-long-2026",
      }),
      importsRateLimitMax: 2,
    });

    const r1 = await request(limitedApp)
      .get("/api/v1/imports/batches")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    const r2 = await request(limitedApp)
      .get("/api/v1/imports/batches")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    const r3 = await request(limitedApp)
      .get("/api/v1/imports/batches")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
  });
});
