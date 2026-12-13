import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Phase 2: Credit Cards CRUD, Limits, Ledger Accounting & Tenant Isolation", () => {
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

  it("supports unlimited cards, opening balances, purchases, credit limits, refunds, adjustments, reversals, and reconciliation", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Arjun Verma",
      email: "arjun@example.com",
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const cats = catsRes.body.data as Array<{
      id: string;
      ledgerAccountId: string;
      name: string;
      kind: string;
    }>;
    const shoppingCat = cats.find((c) => c.name === "Shopping" && c.kind === "EXPENSE")!;
    const salaryCat = cats.find((c) => c.name === "Salary" && c.kind === "INCOME")!;

    // Create 3 cards (demonstrating multiple/unlimited cards per user)
    const card1Res = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "HDFC Bank",
        cardName: "Millennia",
        last4: "1111",
        network: "VISA",
        creditLimitPaise: "5000000", // ₹50,000
        statementCycleDay: 15,
        gracePeriodDays: 20,
        openingDate: "2026-10-01",
        openingBalancePaise: "1000000", // ₹10,000 opening balance
      });
    expect(card1Res.status).toBe(201);
    const card1Id = card1Res.body.data.id as string;
    expect(card1Res.body.data.outstandingPaise).toBe("1000000");
    expect(card1Res.body.data.availableCreditPaise).toBe("4000000");
    expect(card1Res.body.data.balanceVerified).toBe(true);

    const card2Res = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "ICICI Bank",
        cardName: "Amazon Pay",
        last4: "2222",
        network: "MASTERCARD",
        creditLimitPaise: "3000000",
        statementCycleDay: 20,
      });
    const card3Res = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "Axis Bank",
        cardName: "Ace",
        last4: "3333",
        network: "RUPAY",
        creditLimitPaise: "2000000",
        statementCycleDay: 99,
      });
    expect(card2Res.status).toBe(201);
    expect(card3Res.status).toBe(201);

    // Reject opening balance exceeding credit limit
    const badOpeningRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "SBI",
        cardName: "Cashback",
        last4: "4444",
        creditLimitPaise: "100000",
        statementCycleDay: 10,
        openingBalancePaise: "200000",
      });
    expect(badOpeningRes.status).toBe(409);
    expect(badOpeningRes.body.error.code).toBe("CREDIT_LIMIT_EXCEEDED");

    // Purchase ₹15,000 on card1 -> outstanding ₹25,000, available ₹25,000
    const purchase1 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card1Id}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shoppingCat.id,
        amountPaise: "1500000",
        description: "Monitor",
        merchant: "Amazon",
      });
    expect(purchase1.status).toBe(201);
    const purchase1Id = purchase1.body.data.id as string;

    // Reject INCOME category on card purchase
    const badCatPurchase = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card1Id}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: salaryCat.id,
        amountPaise: "10000",
        description: "Invalid category kind",
      });
    expect(badCatPurchase.status).toBe(400);

    // Reject purchase exceeding remaining ₹25,000 available credit
    const overLimit = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card1Id}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shoppingCat.id,
        amountPaise: "2600000", // ₹26,000 > ₹25,000 available
        description: "Too expensive",
      });
    expect(overLimit.status).toBe(409);
    expect(overLimit.body.error.code).toBe("CREDIT_LIMIT_EXCEEDED");

    // Partial refund ₹5,000 against ₹15,000 purchase -> outstanding ₹20,000, Shopping expense net ₹10,000
    const refund1 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card1Id}/refunds`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        originalTransactionId: purchase1Id,
        amountPaise: "500000",
        description: "Partial cashback/refund",
      });
    expect(refund1.status).toBe(201);

    // Over-refund ₹11,000 rejected (₹5k + ₹11k > ₹15k)
    const overRefund = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card1Id}/refunds`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        originalTransactionId: purchase1Id,
        amountPaise: "1100000",
        description: "Over refund",
      });
    expect(overRefund.status).toBe(409);
    expect(overRefund.body.error.code).toBe("REFUND_EXCEEDS_ORIGINAL");

    // Card debt adjustment (+₹500 late fee, then -₹200 waiver)
    const adjInc = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card1Id}/adjustments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        direction: "INCREASE",
        amountPaise: "50000",
        reason: "Annual fee reconciliation",
      });
    expect(adjInc.status).toBe(201);

    const adjDec = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card1Id}/adjustments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        direction: "DECREASE",
        amountPaise: "20000",
        reason: "Fee partial waiver",
      });
    expect(adjDec.status).toBe(201);
    const adjDecId = adjDec.body.data.id as string;

    // Reverse the -₹200 adjustment -> outstanding = 10,000 + 15,000 - 5,000 + 500 = ₹20,500
    const revAdj = await request(ctx.app)
      .post(`/api/v1/transactions/${adjDecId}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Waiver cancelled" });
    expect(revAdj.status).toBe(201);

    const cardCheck = await request(ctx.app)
      .get(`/api/v1/credit-cards/${card1Id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(cardCheck.body.data.outstandingPaise).toBe("2050000");
    expect(cardCheck.body.data.availableCreditPaise).toBe("2950000");
    expect(cardCheck.body.data.balanceVerified).toBe(true);

    // Shopping EXPENSE should equal ₹10,000 (15,000 - 5,000); opening balance ₹10,000 is NOT expense!
    const shopBal = await request(ctx.app)
      .get(`/api/v1/ledger/accounts/${shoppingCat.ledgerAccountId}/balance`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(shopBal.body.data.computedBalancePaise).toBe("1000000");

    // Card transactions filter endpoint works
    const cardTxList = await request(ctx.app)
      .get(`/api/v1/credit-cards/${card1Id}/transactions`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(cardTxList.status).toBe(200);
    expect(cardTxList.body.data.length).toBe(6);

    // Full ledger reconciliation healthy
    const recon = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recon.body.data.isHealthy).toBe(true);
    expect(recon.body.data.isTrialBalanceMatched).toBe(true);
  });

  it("enforces cross-user isolation, composite DB foreign keys, history-delete protection, and safe archival", async () => {
    const userA = await registerTestUser(ctx.app, {
      fullName: "Card Owner A",
      email: "carda@example.com",
    });
    const userB = await registerTestUser(ctx.app, {
      fullName: "Card Owner B",
      email: "cardb@example.com",
    });

    const bankARes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC",
        nickname: "A Bank",
        openingBalancePaise: "5000000",
      });
    const bankAId = bankARes.body.data.id as string;

    const cardBRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${userB.accessToken}`)
      .send({
        issuerBank: "ICICI",
        cardName: "B Card",
        last4: "8888",
        creditLimitPaise: "2000000",
        statementCycleDay: 15,
        openingDate: "2026-10-01",
        openingBalancePaise: "500000",
      });
    const cardBId = cardBRes.body.data.id as string;
    const cardBLedgerId = cardBRes.body.data.ledgerAccountId as string;

    const catsA = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${userA.accessToken}`);
    const foodA = (catsA.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    // Cross-user API attempts all return 404
    expect(
      (
        await request(ctx.app)
          .get(`/api/v1/credit-cards/${cardBId}`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(ctx.app)
          .patch(`/api/v1/credit-cards/${cardBId}`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({ cardName: "Stolen" })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(ctx.app)
          .post(`/api/v1/credit-cards/${cardBId}/purchases`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({ categoryId: foodA.id, amountPaise: "1000", description: "Steal" })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(ctx.app)
          .post(`/api/v1/credit-cards/${cardBId}/payments`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({ bankAccountId: bankAId, amountPaise: "1000" })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(ctx.app)
          .post(`/api/v1/credit-cards/${cardBId}/statements/generate`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({ asOfDate: "2026-12-01" })
      ).status,
    ).toBe(404);

    // Cross-user composite FK blocked at PostgreSQL level (23503)
    const unattachedLiabilityA = await ctx.db.prisma.ledgerAccount.create({
      data: { userId: userA.user.id, name: "A Liability", type: "LIABILITY" },
    });
    await expect(
      ctx.db.pool.query(
        `INSERT INTO "CreditCard" (id, "userId", "ledgerAccountId", "issuerBank", "cardName", last4, "creditLimitPaise", "statementCycleDay", "openingDate", "updatedAt")
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'Fake', 'Fake', '1234', 100000, 15, CURRENT_DATE, NOW())`,
        [randomUUID(), userB.user.id, unattachedLiabilityA.id],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    await expect(
      ctx.db.pool.query(
        `INSERT INTO "CreditCardStatement" (id, "userId", "creditCardId", "cycleStartDate", "cycleEndDate", "dueDate", "updatedAt")
         VALUES ($1::uuid, $2::uuid, $3::uuid, '2026-10-16', '2026-11-15', '2026-12-05', NOW())`,
        [randomUUID(), userA.user.id, cardBId],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    // History-delete trigger blocks direct SQL deletion of cardB (P0001)
    await expect(
      ctx.db.pool.query(`DELETE FROM "CreditCard" WHERE id = $1::uuid`, [cardBId]),
    ).rejects.toMatchObject({ code: "P0001" });
    await expect(
      ctx.db.pool.query(`DELETE FROM "LedgerAccount" WHERE id = $1::uuid`, [cardBLedgerId]),
    ).rejects.toMatchObject({ code: "23503" });

    // API archival succeeds cleanly & blocks new purchases
    const archRes = await request(ctx.app)
      .delete(`/api/v1/credit-cards/${cardBId}`)
      .set("Authorization", `Bearer ${userB.accessToken}`);
    expect(archRes.status).toBe(200);
    expect(archRes.body.data.isArchived).toBe(true);
    expect(archRes.body.data.outstandingPaise).toBe("500000");

    const catsB = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${userB.accessToken}`);
    const foodB = (catsB.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;
    const blockedPurchase = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardBId}/purchases`)
      .set("Authorization", `Bearer ${userB.accessToken}`)
      .send({ categoryId: foodB.id, amountPaise: "5000", description: "After archive" });
    expect(blockedPurchase.status).toBe(409);
    expect(blockedPurchase.body.error.code).toBe("ACCOUNT_ARCHIVED");
  });
});
