import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Phase 2: Credit Card Concurrency, Deadlock Safety & Idempotency", () => {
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

  it("enforces credit limit under concurrent card purchases without overspending", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Card Concurrency",
      email: "cardconc@example.com",
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const food = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    // ₹5,000 credit limit
    const cardRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "HDFC",
        cardName: "Limit Card",
        last4: "1212",
        creditLimitPaise: "500000",
        statementCycleDay: 15,
      });
    const cardId = cardRes.body.data.id as string;

    // 6 concurrent ₹2,000 purchases -> exactly 2 succeed (₹4,000), 4 fail (CREDIT_LIMIT_EXCEEDED)
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        request(ctx.app)
          .post(`/api/v1/credit-cards/${cardId}/purchases`)
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .send({
            categoryId: food.id,
            amountPaise: "200000",
            description: `Swipe ${i}`,
          }),
      ),
    );

    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(
      results.filter((r) => r.status === 409 && r.body.error.code === "CREDIT_LIMIT_EXCEEDED"),
    ).toHaveLength(4);

    const cardAfter = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(cardAfter.body.data.outstandingPaise).toBe("400000");
    expect(cardAfter.body.data.availableCreditPaise).toBe("100000");
    expect(cardAfter.body.data.balanceVerified).toBe(true);
  });

  it("serializes concurrent bill payments and concurrent statement generation cleanly", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Bill Pay Race",
      email: "billrace@example.com",
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const shopping = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Shopping",
    )!;

    // Bank with ₹5,000 balance
    const bankRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "SBI",
        nickname: "Pay Bank",
        openingBalancePaise: "500000",
      });
    const bankId = bankRes.body.data.id as string;

    const cardRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "Axis",
        cardName: "Race Card",
        last4: "3434",
        creditLimitPaise: "5000000",
        statementCycleDay: 15,
        openingDate: "2026-10-16",
      });
    const cardId = cardRes.body.data.id as string;

    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shopping.id,
        amountPaise: "400000", // ₹4,000 billed
        occurredAt: "2026-11-01T10:00:00.000Z",
        description: "Billed purchase",
      });

    // Concurrent statement generation -> 1 creates, others see unique/lock cleanly without crashing
    const genRace = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(ctx.app)
          .post(`/api/v1/credit-cards/${cardId}/statements/generate`)
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .send({ asOfDate: "2026-11-15" }),
      ),
    );
    expect(genRace.every((r) => r.status === 200)).toBe(true);
    const totalCreated = genRace.reduce((sum, r) => sum + (r.body.data as unknown[]).length, 0);
    expect(totalCreated).toBe(1);

    // 4 concurrent ₹2,000 payments against ₹5,000 bank balance -> 2 succeed (₹4,000), 2 fail (422 INSUFFICIENT_BALANCE)
    const payRace = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(ctx.app)
          .post(`/api/v1/credit-cards/${cardId}/payments`)
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .send({
            bankAccountId: bankId,
            amountPaise: "200000",
            occurredAt: "2026-11-20T10:00:00.000Z",
          }),
      ),
    );
    expect(payRace.filter((r) => r.status === 201)).toHaveLength(2);
    expect(payRace.filter((r) => r.status === 422)).toHaveLength(2);

    const stmtsRes = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}/statements`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(stmtsRes.body.data.statements[0].status).toBe("PAID");
    expect(stmtsRes.body.data.statements[0].paymentsAppliedPaise).toBe("400000");

    const recon = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recon.body.data.isHealthy).toBe(true);
  });

  it("enforces atomic idempotency across concurrent card creations, purchases, and bill payments", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Idem Card User",
      email: "idemcard@example.com",
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const food = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    const bankRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC",
        nickname: "Bank",
        openingBalancePaise: "1000000",
      });
    const bankId = bankRes.body.data.id as string;

    // 1. Concurrent card creation with opening balance + same Idempotency-Key
    const cardKey = randomUUID();
    const cardPayload = {
      issuerBank: "HDFC",
      cardName: "Infinia",
      last4: "4242",
      creditLimitPaise: "5000000",
      statementCycleDay: 15,
      openingBalancePaise: "100000",
    };
    const [c1, c2] = await Promise.all([
      request(ctx.app)
        .post("/api/v1/credit-cards")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .set("Idempotency-Key", cardKey)
        .send(cardPayload),
      request(ctx.app)
        .post("/api/v1/credit-cards")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .set("Idempotency-Key", cardKey)
        .send(cardPayload),
    ]);
    expect([c1.status, c2.status].sort()).toEqual([200, 201]);
    expect(c1.body.data.id).toBe(c2.body.data.id);
    const cardId = c1.body.data.id as string;

    // 2. Concurrent purchase retries + conflicting payload check
    const purchaseKey = randomUUID();
    const purchasePayload = {
      categoryId: food.id,
      amountPaise: "50000",
      description: "Idempotent coffee",
    };
    const pRace = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(ctx.app)
          .post(`/api/v1/credit-cards/${cardId}/purchases`)
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .set("Idempotency-Key", purchaseKey)
          .send(purchasePayload),
      ),
    );
    expect(new Set(pRace.map((r) => r.body.data.id as string)).size).toBe(1);

    const pConflict = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .set("Idempotency-Key", purchaseKey)
      .send({ ...purchasePayload, amountPaise: "60000" });
    expect(pConflict.status).toBe(409);
    expect(pConflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");

    // 3. Concurrent payment retries
    const payKey = randomUUID();
    const payPayload = {
      bankAccountId: bankId,
      amountPaise: "150000",
    };
    const payRace = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(ctx.app)
          .post(`/api/v1/credit-cards/${cardId}/payments`)
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .set("Idempotency-Key", payKey)
          .send(payPayload),
      ),
    );
    expect(new Set(payRace.map((r) => r.body.data.id as string)).size).toBe(1);

    const cardFinal = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(cardFinal.body.data.outstandingPaise).toBe("0"); // 100k + 50k - 150k = 0
  });
});
