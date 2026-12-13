import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Concurrency, Deadlock Safety & Idempotency (PostgreSQL Integration)", () => {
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

  it("handles concurrent expenses without lost updates or negative balance breaches", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Concurrent User",
      email: "conc@example.com",
    });

    const accRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC",
        nickname: "Main",
        openingBalancePaise: "50000", // ₹500
      });
    const accId = accRes.body.data.id as string;

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const food = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    // Fire 8 concurrent ₹100 expenses against a ₹500 balance -> 5 must succeed, 3 must fail with 422
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        request(ctx.app)
          .post("/api/v1/transactions/expense")
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .send({
            accountId: accId,
            categoryId: food.id,
            amountPaise: "10000",
            description: `Snack ${idx}`,
          }),
      ),
    );

    const succeeded = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 422);
    expect(succeeded).toHaveLength(5);
    expect(rejected).toHaveLength(3);

    const accAfter = await request(ctx.app)
      .get(`/api/v1/accounts/${accId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(accAfter.body.data.balancePaise).toBe("0");
    expect(accAfter.body.data.balanceVerified).toBe(true);
  });

  it("handles concurrent opposite-direction transfers without deadlocks", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Transfer User",
      email: "xfer@example.com",
    });

    const accARes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC",
        nickname: "Acc A",
        openingBalancePaise: "1000000", // ₹10,000
      });
    const accBRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "SBI",
        nickname: "Acc B",
        openingBalancePaise: "1000000", // ₹10,000
      });

    const accAId = accARes.body.data.id as string;
    const accBId = accBRes.body.data.id as string;

    const ops = [
      ...Array.from({ length: 6 }, (_, i) =>
        request(ctx.app)
          .post("/api/v1/transactions/transfer")
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .send({
            fromAccountId: accAId,
            toAccountId: accBId,
            amountPaise: "10000",
            description: `A->B ${i}`,
          }),
      ),
      ...Array.from({ length: 6 }, (_, i) =>
        request(ctx.app)
          .post("/api/v1/transactions/transfer")
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .send({
            fromAccountId: accBId,
            toAccountId: accAId,
            amountPaise: "10000",
            description: `B->A ${i}`,
          }),
      ),
    ];

    const results = await Promise.all(ops);
    expect(results.every((r) => r.status === 201)).toBe(true);

    const [aAfter, bAfter, recon] = await Promise.all([
      request(ctx.app)
        .get(`/api/v1/accounts/${accAId}`)
        .set("Authorization", `Bearer ${auth.accessToken}`),
      request(ctx.app)
        .get(`/api/v1/accounts/${accBId}`)
        .set("Authorization", `Bearer ${auth.accessToken}`),
      request(ctx.app)
        .post("/api/v1/ledger/reconcile")
        .set("Authorization", `Bearer ${auth.accessToken}`),
    ]);

    expect(aAfter.body.data.balancePaise).toBe("1000000");
    expect(bAfter.body.data.balancePaise).toBe("1000000");
    expect(recon.body.data.isHealthy).toBe(true);
  });

  it("enforces atomic idempotency under concurrent identical retries and rejects conflicting payloads", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Idem User",
      email: "idem@example.com",
    });

    const accRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "ICICI",
        nickname: "Main",
        openingBalancePaise: "500000",
      });
    const accId = accRes.body.data.id as string;

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const food = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    const idemKey = randomUUID();
    const payload = {
      accountId: accId,
      categoryId: food.id,
      amountPaise: "25000",
      description: "Idempotent Dinner",
    };

    // 5 concurrent identical requests with same Idempotency-Key
    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(ctx.app)
          .post("/api/v1/transactions/expense")
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .set("Idempotency-Key", idemKey)
          .send(payload),
      ),
    );

    const okResults = concurrent.filter((r) => r.status === 201 || r.status === 200);
    expect(okResults).toHaveLength(5);
    const entryIds = new Set(okResults.map((r) => r.body.data.id as string));
    expect(entryIds.size).toBe(1);

    // Reusing same Idempotency-Key with different payload -> 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .set("Idempotency-Key", idemKey)
      .send({ ...payload, amountPaise: "30000" });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error.code).toBe("IDEMPOTENCY_CONFLICT");

    const accAfter = await request(ctx.app)
      .get(`/api/v1/accounts/${accId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(accAfter.body.data.balancePaise).toBe("475000"); // ₹5,000 - ₹250 once
  });

  it("serializes concurrent partial refunds and simultaneous reversals safely", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Refund Race User",
      email: "race@example.com",
    });

    const accRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC",
        nickname: "Main",
        openingBalancePaise: "500000",
      });
    const accId = accRes.body.data.id as string;

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const shopping = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Shopping",
    )!;

    // Expense of ₹1,000
    const exp1 = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: accId,
        categoryId: shopping.id,
        amountPaise: "100000",
        description: "Shoes",
      });
    const exp1Id = exp1.body.data.id as string;

    // Two concurrent ₹600 refunds against ₹1,000 expense -> exactly 1 succeeds, 1 fails
    const refundRace = await Promise.all([
      request(ctx.app)
        .post("/api/v1/transactions/refund")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountId: accId,
          originalTransactionId: exp1Id,
          amountPaise: "60000",
          description: "Refund A",
        }),
      request(ctx.app)
        .post("/api/v1/transactions/refund")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountId: accId,
          originalTransactionId: exp1Id,
          amountPaise: "60000",
          description: "Refund B",
        }),
    ]);

    expect(refundRace.filter((r) => r.status === 201)).toHaveLength(1);
    expect(refundRace.filter((r) => r.status === 409)).toHaveLength(1);

    // Separate expense for simultaneous reversal race
    const exp2 = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: accId,
        categoryId: shopping.id,
        amountPaise: "20000",
        description: "Socks",
      });
    const exp2Id = exp2.body.data.id as string;

    const reverseRace = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(ctx.app)
          .post(`/api/v1/transactions/${exp2Id}/reverse`)
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .send({ reason: "Cancel" }),
      ),
    );

    expect(reverseRace.filter((r) => r.status === 201)).toHaveLength(1);
    expect(reverseRace.filter((r) => r.status === 409)).toHaveLength(3);

    const recon = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recon.body.data.isHealthy).toBe(true);
  });
});
