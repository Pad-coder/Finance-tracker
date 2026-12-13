import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Phase 2: Billing Cycles, Feb/Leap Years, Immutable Statements, Payments & Refunds", () => {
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

  it("generates statements across leap year Feb, cycle changes, and enforces DB snapshot immutability", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Cycle Tester",
      email: "cycle@example.com",
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const food = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    // Card with statementCycleDay = 31 (Jan 31 -> Feb 29 leap year 2028 -> Mar 31)
    const cardRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "HDFC",
        cardName: "Regalia",
        last4: "5555",
        creditLimitPaise: "10000000", // ₹1,00,000
        statementCycleDay: 31,
        gracePeriodDays: 20,
        openingDate: "2028-01-05",
      });
    const cardId = cardRes.body.data.id as string;

    // Purchase on Jan 15 (100000) & IST boundary Jan 31 18:35 UTC = Feb 1 00:05 IST (200000)
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: food.id,
        amountPaise: "100000",
        occurredAt: "2028-01-15T10:00:00.000Z",
        description: "Jan Spend",
      });
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: food.id,
        amountPaise: "200000",
        occurredAt: "2028-01-31T18:35:00.000Z", // 2028-02-01 00:05 IST -> belongs to Feb cycle!
        description: "Feb 1 IST Spend",
      });
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: food.id,
        amountPaise: "300000",
        occurredAt: "2028-02-29T12:00:00.000Z", // Leap day!
        description: "Leap Day Spend",
      });

    // Generate statements up to 2028-02-29
    const gen1 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-02-29" });
    expect(gen1.status).toBe(200);
    expect(gen1.body.data).toHaveLength(2);

    const janStmt = gen1.body.data[0];
    const febStmt = gen1.body.data[1];
    expect(janStmt.cycleStartDate).toBe("2028-01-01");
    expect(janStmt.cycleEndDate).toBe("2028-01-31");
    expect(janStmt.closingBalancePaise).toBe("100000");

    expect(febStmt.cycleStartDate).toBe("2028-02-01");
    expect(febStmt.cycleEndDate).toBe("2028-02-29");
    expect(febStmt.dueDate).toBe("2028-03-20");
    expect(febStmt.openingBalancePaise).toBe("100000");
    expect(febStmt.debitsPaise).toBe("500000"); // ₹2,000 + ₹3,000
    expect(febStmt.closingBalancePaise).toBe("600000");

    // Re-running generate up to same date is idempotent (creates 0 new statements)
    const genAgain = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-02-29" });
    expect(genAgain.status).toBe(200);
    expect(genAgain.body.data).toHaveLength(0);

    // Change statementCycleDay from 31 -> 15 and generate March statement
    const patchRes = await request(ctx.app)
      .patch(`/api/v1/credit-cards/${cardId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ statementCycleDay: 15 });
    expect(patchRes.status).toBe(200);

    const gen2 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-03-15" });
    expect(gen2.status).toBe(200);
    expect(gen2.body.data).toHaveLength(1);
    // Next statement seamlessly starts day after Feb 29 -> 2028-03-01 .. 2028-03-15
    expect(gen2.body.data[0].cycleStartDate).toBe("2028-03-01");
    expect(gen2.body.data[0].cycleEndDate).toBe("2028-03-15");

    // Historical Jan & Feb statements remain immutable; DB trigger rejects UPDATE/DELETE on snapshot columns
    await expect(
      ctx.db.pool.query(
        `UPDATE "CreditCardStatement" SET "closingBalancePaise" = 0 WHERE id = $1::uuid`,
        [febStmt.id],
      ),
    ).rejects.toMatchObject({ code: "P0001" });

    await expect(
      ctx.db.pool.query(`DELETE FROM "CreditCardStatement" WHERE id = $1::uuid`, [febStmt.id]),
    ).rejects.toMatchObject({ code: "P0001" });

    // Statement detail includes snapshotted lines, and CreditCardStatementLine is immutable
    const detail = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}/statements/${febStmt.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.lines).toHaveLength(2);

    await expect(
      ctx.db.pool.query(`DELETE FROM "CreditCardStatementLine" WHERE "statementId" = $1::uuid`, [
        febStmt.id,
      ]),
    ).rejects.toMatchObject({ code: "P0001" });
  });

  it("handles partial, multiple, rolling, overdue, and reversed payments without creating expenses", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Payment Tester",
      email: "pay@example.com",
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const cats = catsRes.body.data as Array<{
      id: string;
      ledgerAccountId: string;
      name: string;
    }>;
    const food = cats.find((c) => c.name === "Food")!;

    const bankRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC",
        nickname: "Primary",
        openingBalancePaise: "5000000", // ₹50,000
      });
    const bankId = bankRes.body.data.id as string;

    const cardRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "ICICI",
        cardName: "Sapphiro",
        last4: "7777",
        creditLimitPaise: "5000000",
        statementCycleDay: 15,
        gracePeriodDays: 20,
        openingDate: "2026-09-16",
      });
    const cardId = cardRes.body.data.id as string;

    // Cycle 1 (Sep 16 .. Oct 15, due Nov 4): ₹5,000 purchase on Oct 05
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: food.id,
        amountPaise: "500000",
        occurredAt: "2026-10-05T10:00:00.000Z",
        description: "Oct Dinner",
      });

    // Generate S1 as of Oct 15 (before due date Nov 4, wait: today IST is 2026-12-13 > Nov 4 -> OVERDUE!)
    const genS1 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2026-10-15" });
    const s1Id = genS1.body.data[0].id as string;

    // Generate S2 (Oct 16 .. Nov 15, due Dec 5) with ₹1,000 new purchase -> S2 closing = ₹6,000
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: food.id,
        amountPaise: "100000",
        occurredAt: "2026-10-25T10:00:00.000Z",
        description: "Late Oct Coffee",
      });
    const genS2 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2026-11-15" });
    const s2Id = genS2.body.data[0].id as string;
    expect(genS2.body.data[0].openingBalancePaise).toBe("500000");
    expect(genS2.body.data[0].closingBalancePaise).toBe("600000");

    // Multiple partial payments: Pay ₹3,000, then ₹3,500 (₹500 overpayment!)
    const pay1 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        bankAccountId: bankId,
        amountPaise: "300000",
        occurredAt: "2026-11-20T10:00:00.000Z",
      });
    expect(pay1.status).toBe(201);

    // S1 was OVERDUE -> still OVERDUE with ₹2,000 remaining; S2 has ₹3,000 ROLLOVER_SETTLEMENT applied
    const s1AfterPay1 = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}/statements/${s1Id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(s1AfterPay1.body.data.paymentsAppliedPaise).toBe("300000");
    expect(s1AfterPay1.body.data.remainingDuePaise).toBe("200000");
    expect(s1AfterPay1.body.data.status).toBe("OVERDUE");

    const s2AfterPay1 = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}/statements/${s2Id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(s2AfterPay1.body.data.paymentsAppliedPaise).toBe("300000");
    expect(s2AfterPay1.body.data.remainingDuePaise).toBe("300000");

    // Second payment ₹3,500 -> settles remaining ₹2,000 of S1 (PAID), ₹3,000 of S2 (PAID), + ₹500 surplus!
    const pay2 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        bankAccountId: bankId,
        amountPaise: "350000",
        occurredAt: "2026-11-22T10:00:00.000Z",
      });
    expect(pay2.status).toBe(201);
    const pay2Id = pay2.body.data.id as string;

    const s1AfterPay2 = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}/statements/${s1Id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const s2AfterPay2 = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}/statements/${s2Id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(s1AfterPay2.body.data.status).toBe("PAID");
    expect(s2AfterPay2.body.data.status).toBe("PAID");

    // Card outstanding = -₹500 (-50000 credit surplus), availableCredit = ₹50,500, bank = ₹43,500
    const cardState = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const bankState = await request(ctx.app)
      .get(`/api/v1/accounts/${bankId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(cardState.body.data.outstandingPaise).toBe("-50000");
    expect(cardState.body.data.billedBalancePaise).toBe("0");
    expect(cardState.body.data.availableCreditPaise).toBe("5050000");
    expect(bankState.body.data.balancePaise).toBe("4350000");

    // Food EXPENSE must remain ₹6,000 (CC payments MUST NOT create a second expense!)
    const foodBal = await request(ctx.app)
      .get(`/api/v1/ledger/accounts/${food.ledgerAccountId}/balance`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(foodBal.body.data.computedBalancePaise).toBe("600000");

    // Reverse pay2 -> S1 & S2 return to unpaid/overdue and bank balance restores to ₹47,000!
    const revPay2 = await request(ctx.app)
      .post(`/api/v1/transactions/${pay2Id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Bounced payment" });
    expect(revPay2.status).toBe(201);

    const s1AfterRev = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}/statements/${s1Id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(s1AfterRev.body.data.status).toBe("OVERDUE");
    expect(s1AfterRev.body.data.remainingDuePaise).toBe("200000");

    const bankAfterRev = await request(ctx.app)
      .get(`/api/v1/accounts/${bankId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(bankAfterRev.body.data.balancePaise).toBe("4700000");
  });

  it("handles refunds before and after statement generation without double-counting or mutating snapshots", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Refund Cycle Tester",
      email: "refundcycle@example.com",
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const shopping = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Shopping",
    )!;

    const cardRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "Axis",
        cardName: "Atlas",
        last4: "9999",
        creditLimitPaise: "5000000",
        statementCycleDay: 15,
        gracePeriodDays: 20,
        openingDate: "2026-10-16",
      });
    const cardId = cardRes.body.data.id as string;

    // Purchase ₹5,000 (Nov 01) + Purchase ₹1,000 (Nov 05) + Pre-statement Refund ₹1,000 (Nov 10)
    const p1 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shopping.id,
        amountPaise: "500000",
        occurredAt: "2026-11-01T10:00:00.000Z",
        description: "Jacket",
      });
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shopping.id,
        amountPaise: "100000",
        occurredAt: "2026-11-05T10:00:00.000Z",
        description: "Belt",
      });
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/refunds`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shopping.id,
        amountPaise: "100000",
        occurredAt: "2026-11-10T10:00:00.000Z",
        description: "Belt returned before statement",
      });

    // Generate S1 (Oct 16 .. Nov 15): debits=6000, pre-cycle credits=1000 -> closing=5000
    const genS1 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2026-11-15" });
    expect(genS1.body.data[0].debitsPaise).toBe("600000");
    expect(genS1.body.data[0].creditsPaise).toBe("100000");
    expect(genS1.body.data[0].closingBalancePaise).toBe("500000");
    const s1Id = genS1.body.data[0].id as string;

    // Post-statement refund of ₹2,000 arrives on Nov 20 (during S2) against Jacket
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/refunds`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        originalTransactionId: p1.body.data.id,
        amountPaise: "200000",
        occurredAt: "2026-11-20T10:00:00.000Z",
        description: "Jacket partial refund after S1",
      });

    // S1 historical closingBalancePaise stays ₹5,000, while remainingDuePaise drops to ₹3,000!
    const s1AfterPostRefund = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}/statements/${s1Id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(s1AfterPostRefund.body.data.closingBalancePaise).toBe("500000");
    expect(s1AfterPostRefund.body.data.creditsAppliedPaise).toBe("200000");
    expect(s1AfterPostRefund.body.data.remainingDuePaise).toBe("300000");

    // Card billedBalance = ₹3,000, unbilledBalance = ₹0, outstanding = ₹3,000
    const cardMid = await request(ctx.app)
      .get(`/api/v1/credit-cards/${cardId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(cardMid.body.data.outstandingPaise).toBe("300000");
    expect(cardMid.body.data.billedBalancePaise).toBe("300000");
    expect(cardMid.body.data.unbilledBalancePaise).toBe("0");

    // When S2 closes (Nov 16 .. Dec 15), S2.opening=5000, S2.credits=2000 -> S2.closing=3000 (not double-counted!)
    const genS2 = await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2026-12-15" });
    expect(genS2.body.data[0].openingBalancePaise).toBe("500000");
    expect(genS2.body.data[0].creditsPaise).toBe("200000");
    expect(genS2.body.data[0].closingBalancePaise).toBe("300000");

    const recon = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recon.body.data.isHealthy).toBe(true);
  });
});
