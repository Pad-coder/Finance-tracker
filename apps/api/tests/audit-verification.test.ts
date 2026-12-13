import { randomUUID } from "node:crypto";
import { SignJWT } from "jose";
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

describe("Independent Phase 1 Security, Integrity & Precision Audit", () => {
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

  it("rejects tampered, expired, and claim-incomplete JWTs and enforces auth rate limiting", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "JWT Audit User",
      email: "jwtaudit@example.com",
    });

    // 1. Tampered JWT signature
    const parts = auth.accessToken.split(".");
    const tampered = `${parts[0]}.${parts[1]}.invalid_signature_bytes`;
    const tamperedRes = await request(ctx.app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${tampered}`);
    expect(tamperedRes.status).toBe(401);
    expect(tamperedRes.body.error.code).toBe("INVALID_TOKEN");

    // 2. Expired JWT
    const secretKey = new TextEncoder().encode("test-secret-key-at-least-32-characters-long-2026");
    const expiredJwt = await new SignJWT({ sid: auth.sessionId })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(auth.user.id)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(secretKey);
    const expiredRes = await request(ctx.app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${expiredJwt}`);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error.code).toBe("INVALID_TOKEN");

    // 3. Missing sid claim
    const missingSidJwt = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(auth.user.id)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(secretKey);
    const missingSidRes = await request(ctx.app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${missingSidJwt}`);
    expect(missingSidRes.status).toBe(401);
    expect(missingSidRes.body.error.code).toBe("INVALID_TOKEN");

    // 4. Rate limiting on /auth/login
    const strictApp = createApp({
      prisma: ctx.db.prisma,
      env: loadEnv({
        NODE_ENV: "test",
        DATABASE_URL:
          process.env.TEST_DATABASE_URL ??
          "postgresql://rupee:rupee_dev_password@localhost:5432/rupee_ledger_test?schema=public",
        JWT_ACCESS_SECRET: "test-secret-key-at-least-32-characters-long-2026",
      }),
      authRateLimitMax: 2,
    });

    await request(strictApp)
      .post("/api/v1/auth/login")
      .send({ email: "jwtaudit@example.com", password: "Wrong123" });
    await request(strictApp)
      .post("/api/v1/auth/login")
      .send({ email: "jwtaudit@example.com", password: "Wrong123" });
    const limitedRes = await request(strictApp)
      .post("/api/v1/auth/login")
      .send({ email: "jwtaudit@example.com", password: "Wrong123" });
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
  });

  it("enforces DB composite FKs on reversals, refunds, idempotency records, duplicate reversals, and ON DELETE RESTRICT", async () => {
    const userA = await registerTestUser(ctx.app, {
      fullName: "Owner A",
      email: "ownera@example.com",
    });
    const userB = await registerTestUser(ctx.app, {
      fullName: "Owner B",
      email: "ownerb@example.com",
    });

    const accARes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC",
        nickname: "A Main",
        openingBalancePaise: "500000",
      });
    const accAId = accARes.body.data.id as string;
    const ledgerAId = accARes.body.data.ledgerAccountId as string;

    const accBRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${userB.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "SBI",
        nickname: "B Main",
        openingBalancePaise: "500000",
      });
    const accBId = accBRes.body.data.id as string;
    const ledgerBId = accBRes.body.data.ledgerAccountId as string;

    const catsA = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${userA.accessToken}`);
    const foodA = (
      catsA.body.data as Array<{ id: string; ledgerAccountId: string; name: string }>
    ).find((c) => c.name === "Food")!;

    const catsB = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${userB.accessToken}`);
    const foodB = (
      catsB.body.data as Array<{ id: string; ledgerAccountId: string; name: string }>
    ).find((c) => c.name === "Food")!;

    const expBRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${userB.accessToken}`)
      .send({
        accountId: accBId,
        categoryId: foodB.id,
        amountPaise: "25000",
        description: "B Expense",
      });
    const expBId = expBRes.body.data.id as string;

    // 1. Direct SQL cross-user reversal FK rejected (23503)
    const crossRevId = randomUUID();
    await expect(
      ctx.db.pool.query("BEGIN").then(async () => {
        try {
          await ctx.db.pool.query(
            `INSERT INTO "JournalEntry" (id, "userId", kind, "occurredAt", "postedDateIst", description, "reversesEntryId")
             VALUES ($1::uuid, $2::uuid, 'REVERSAL', NOW(), CURRENT_DATE, 'Cross reverse', $3::uuid)`,
            [crossRevId, userA.user.id, expBId],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'DEBIT', 25000)`,
            [randomUUID(), userA.user.id, crossRevId, ledgerAId],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'CREDIT', 25000)`,
            [randomUUID(), userA.user.id, crossRevId, foodA.ledgerAccountId],
          );
          await ctx.db.pool.query("COMMIT");
        } catch (err) {
          await ctx.db.pool.query("ROLLBACK");
          throw err;
        }
      }),
    ).rejects.toMatchObject({ code: "23503" });

    // 2. Direct SQL cross-user refund FK rejected (23503)
    await expect(
      ctx.db.pool.query(
        `INSERT INTO "JournalEntry" (id, "userId", kind, "occurredAt", "postedDateIst", description, "linkedRefundForId")
         VALUES ($1::uuid, $2::uuid, 'REFUND', NOW(), CURRENT_DATE, 'Cross refund', $3::uuid)`,
        [randomUUID(), userA.user.id, expBId],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    // 3. Direct SQL cross-user IdempotencyRecord -> JournalEntry FK rejected (23503)
    await expect(
      ctx.db.pool.query(
        `INSERT INTO "IdempotencyRecord" (id, "userId", key, method, path, "requestHash", status, "journalEntryId", "expiresAt")
         VALUES ($1::uuid, $2::uuid, 'k1', 'POST', '/api/v1/transactions/expense', 'hash', 'COMPLETED', $3::uuid, NOW() + interval '1 day')`,
        [randomUUID(), userA.user.id, expBId],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    // 4. Duplicate reversal at DB level rejected (23505)
    const revOk = await request(ctx.app)
      .post(`/api/v1/transactions/${expBId}/reverse`)
      .set("Authorization", `Bearer ${userB.accessToken}`)
      .send({ reason: "First reverse" });
    expect(revOk.status).toBe(201);

    const dupRevId = randomUUID();
    await expect(
      ctx.db.pool.query("BEGIN").then(async () => {
        try {
          await ctx.db.pool.query(
            `INSERT INTO "JournalEntry" (id, "userId", kind, "occurredAt", "postedDateIst", description, "reversesEntryId")
             VALUES ($1::uuid, $2::uuid, 'REVERSAL', NOW(), CURRENT_DATE, 'Dup reverse', $3::uuid)`,
            [dupRevId, userB.user.id, expBId],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'DEBIT', 25000)`,
            [randomUUID(), userB.user.id, dupRevId, ledgerBId],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'CREDIT', 25000)`,
            [randomUUID(), userB.user.id, dupRevId, foodB.ledgerAccountId],
          );
          await ctx.db.pool.query("COMMIT");
        } catch (err) {
          await ctx.db.pool.query("ROLLBACK");
          throw err;
        }
      }),
    ).rejects.toMatchObject({ code: "23505" });

    // 5. DB protections prevent deleting User, BankAccount, LedgerAccount, Category with history
    // Post an expense on accAId so foodA also has posted JournalLine history
    const expARes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        accountId: accAId,
        categoryId: foodA.id,
        amountPaise: "5000",
        description: "A Expense for history lock",
      });
    expect(expARes.status).toBe(201);

    await expect(
      ctx.db.pool.query(`DELETE FROM "BankAccount" WHERE id = $1::uuid`, [accAId]),
    ).rejects.toMatchObject({ code: "P0001" });
    await expect(
      ctx.db.pool.query(`DELETE FROM "Category" WHERE id = $1::uuid`, [foodA.id]),
    ).rejects.toMatchObject({ code: "P0001" });
    await expect(
      ctx.db.pool.query(`DELETE FROM "LedgerAccount" WHERE id = $1::uuid`, [ledgerAId]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      ctx.db.pool.query(`DELETE FROM "User" WHERE id = $1::uuid`, [userA.user.id]),
    ).rejects.toMatchObject({ code: "23503" });

    // Also verify ON DELETE RESTRICT (23503) when a SavingsGoal references an empty BankAccount,
    // and verify safe API archival (DELETE /accounts/:id) still succeeds without deleting history.
    const linkedAccRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "ICICI",
        nickname: "Goal Linked Acc",
      });
    expect(linkedAccRes.status).toBe(201);
    const linkedAccId = linkedAccRes.body.data.id as string;

    const goalLinkRes = await request(ctx.app)
      .post("/api/v1/savings-goals")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        name: "Linked Emergency",
        targetAmountPaise: "100000",
        linkedAccountId: linkedAccId,
      });
    expect(goalLinkRes.status).toBe(201);

    await expect(
      ctx.db.pool.query(`DELETE FROM "BankAccount" WHERE id = $1::uuid`, [linkedAccId]),
    ).rejects.toMatchObject({ code: "23503" });

    const archiveRes = await request(ctx.app)
      .delete(`/api/v1/accounts/${accAId}`)
      .set("Authorization", `Bearer ${userA.accessToken}`);
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.data.isArchived).toBe(true);
    expect(archiveRes.body.data.balancePaise).toBe("495000");
  });

  it("handles large BigInt paise precision end-to-end and enforces idempotent opening balance creation", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Precision User",
      email: "precision@example.com",
    });

    // Idempotent concurrent account + opening balance creation
    const idemKey = randomUUID();
    const accountPayload = {
      accountType: "SAVINGS",
      bankName: "HDFC",
      nickname: "BigInt Account",
      openingBalancePaise: "100", // ₹1.00
    };
    const [acc1, acc2] = await Promise.all([
      request(ctx.app)
        .post("/api/v1/accounts")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .set("Idempotency-Key", idemKey)
        .send(accountPayload),
      request(ctx.app)
        .post("/api/v1/accounts")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .set("Idempotency-Key", idemKey)
        .send(accountPayload),
    ]);
    expect([acc1.status, acc2.status].sort()).toEqual([200, 201]);
    expect(acc1.body.data.id).toBe(acc2.body.data.id);
    const accId = acc1.body.data.id as string;

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const cats = catsRes.body.data as Array<{ id: string; name: string; kind: string }>;
    const salaryCat = cats.find((c) => c.name === "Salary")!;
    const foodCat = cats.find((c) => c.name === "Food")!;

    // Large BigInt (> Number.MAX_SAFE_INTEGER) income round-trip
    const hugePaise = "9007199254740993123";
    const hugeInc = await request(ctx.app)
      .post("/api/v1/transactions/income")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: accId,
        categoryId: salaryCat.id,
        amountPaise: hugePaise,
        description: "Huge BigInt precision test",
      });
    expect(hugeInc.status).toBe(201);
    expect(hugeInc.body.data.lines[0].amountPaise).toBe(hugePaise);

    // ₹0.01 (1 paise) expense
    const onePaisaExp = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: accId,
        categoryId: foodCat.id,
        amountPaise: "1",
        description: "One paisa precision test",
      });
    expect(onePaisaExp.status).toBe(201);

    // Verify exact BigInt arithmetic: 100 + 9007199254740993123 - 1 = 9007199254740993222
    const accCheck = await request(ctx.app)
      .get(`/api/v1/accounts/${accId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(accCheck.body.data.balancePaise).toBe("9007199254740993222");
    expect(accCheck.body.data.balanceVerified).toBe(true);

    // Reject decimal/zero/negative API inputs
    for (const badAmount of ["12.50", "0", "-100", "abc"]) {
      const badRes = await request(ctx.app)
        .post("/api/v1/transactions/expense")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountId: accId,
          categoryId: foodCat.id,
          amountPaise: badAmount,
          description: "Bad amount",
        });
      expect(badRes.status).toBe(400);
      expect(badRes.body.error.code).toBe("VALIDATION_ERROR");
    }

    // Savings goal huge allocation overflow safety check
    const goalRes = await request(ctx.app)
      .post("/api/v1/savings-goals")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        name: "BigInt Goal",
        targetAmountPaise: "100",
        linkedAccountId: accId,
      });
    const allocRes = await request(ctx.app)
      .post(`/api/v1/savings-goals/${goalRes.body.data.id}/allocations`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        direction: "ALLOCATE",
        amountPaise: hugePaise,
      });
    expect(allocRes.status).toBe(201);
    expect(allocRes.body.data.progressPercent).toBe(100);

    const recon = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recon.body.data.isHealthy).toBe(true);
    expect(recon.body.data.totalDebitsPaise).toBe(recon.body.data.totalCreditsPaise);
  });
});
