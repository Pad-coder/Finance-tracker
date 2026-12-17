import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Phase 3 Step 4: EMI Management Module (Creation Modes, Statement Conversion, LIFO Reversals, Foreclosure & Concurrency)", () => {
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

  async function setupUserFixtures(email: string) {
    const auth = await registerTestUser(ctx.app, {
      fullName: "EMI Test User",
      email,
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(catsRes.status).toBe(200);
    const categories = catsRes.body.data as Array<{ id: string; name: string; kind: string }>;
    const shoppingCat = categories.find((c) => c.name === "Shopping" && c.kind === "EXPENSE")!;
    const emiInterestCat = categories.find(
      (c) => c.name === "EMI Interest" && c.kind === "EXPENSE",
    )!;
    const bankChargesCat = categories.find(
      (c) => c.name === "Bank Charges" && c.kind === "EXPENSE",
    )!;

    const bankRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC Bank",
        nickname: "Primary HDFC",
        openingBalancePaise: "50000000", // ₹5,00,000
        openingDate: "2026-01-01",
      });
    expect(bankRes.status).toBe(201);
    const bankAccount = bankRes.body.data as { id: string; ledgerAccountId: string };

    const cardRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "HDFC Bank",
        cardName: "Millennia",
        last4: "4242",
        network: "VISA",
        creditLimitPaise: "10000000", // ₹1,00,000
        statementCycleDay: 20,
        gracePeriodDays: 20,
        openingDate: "2026-01-01",
      });
    expect(cardRes.status).toBe(201);
    const card = cardRes.body.data as { id: string; ledgerAccountId: string };

    return {
      auth,
      shoppingCat,
      emiInterestCat,
      bankChargesCat,
      bankAccount,
      card,
    };
  }

  it("supports NEW_PURCHASE, NEW_LOAN_DISBURSEMENT, OPENING_EXISTING, filtering, and schedule validation", async () => {
    const { auth, shoppingCat, bankAccount, card } =
      await setupUserFixtures("emi-modes@example.com");

    // 1. NEW_PURCHASE card EMI with processing fee
    const newPurchaseRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .set("Idempotency-Key", randomUUID())
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "NEW_PURCHASE",
        creditCardId: card.id,
        categoryId: shoppingCat.id,
        title: "Laptop EMI",
        merchant: "Apple Store",
        principalPaise: "6000000", // ₹60,000
        annualInterestBps: 1200, // 12%
        gstRateBps: 1800, // 18%
        processingFeePaise: "50000", // ₹500
        tenureMonths: 6,
        startDate: "2026-03-05",
        emiDayOfMonth: 5,
      });
    expect(newPurchaseRes.status).toBe(201);
    const newPurchaseEmi = newPurchaseRes.body.data;
    expect(newPurchaseEmi.sourceType).toBe("CREDIT_CARD");
    expect(newPurchaseEmi.creationMode).toBe("NEW_PURCHASE");
    expect(newPurchaseEmi.status).toBe("ACTIVE");
    expect(newPurchaseEmi.installments).toHaveLength(6);
    expect(newPurchaseEmi.remainingPrincipalPaise).toBe("6000000");

    // Verify sum of principal installments matches original principal
    const sumPrincipal = (newPurchaseEmi.installments as Array<{ principalPaise: string }>).reduce(
      (acc, i) => acc + BigInt(i.principalPaise),
      0n,
    );
    expect(sumPrincipal).toBe(6000000n);

    // Verify card outstanding is ₹500 (processing fee) and activeEmiPrincipal is ₹60,000
    const cardGetRes = await request(ctx.app)
      .get(`/api/v1/credit-cards/${card.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(cardGetRes.status).toBe(200);
    expect(cardGetRes.body.data.outstandingPaise).toBe("50000");
    expect(cardGetRes.body.data.activeEmiPrincipalPaise).toBe("6000000");
    expect(cardGetRes.body.data.availableCreditPaise).toBe("3950000"); // ₹1,00,000 - ₹500 - ₹60,000

    // 2. NEW_LOAN_DISBURSEMENT bank loan with processing fee
    const loanRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .set("Idempotency-Key", randomUUID())
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: bankAccount.id,
        title: "Personal Loan",
        principalPaise: "10000000", // ₹1,00,000
        annualInterestBps: 1400,
        gstRateBps: 0,
        processingFeePaise: "100000", // ₹1,000
        tenureMonths: 12,
        startDate: "2026-03-10",
        emiDayOfMonth: 10,
      });
    expect(loanRes.status).toBe(201);
    const loanEmi = loanRes.body.data;
    expect(loanEmi.sourceType).toBe("BANK_LOAN");
    expect(loanEmi.creationMode).toBe("NEW_LOAN_DISBURSEMENT");
    expect(loanEmi.installments).toHaveLength(12);

    // Bank balance should be ₹5,00,000 + ₹1,00,000 - ₹1,000 = ₹5,99,000
    const bankGetRes = await request(ctx.app)
      .get(`/api/v1/accounts/${bankAccount.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(bankGetRes.status).toBe(200);
    expect(bankGetRes.body.data.balancePaise).toBe("59900000");

    // 3. OPENING_EXISTING bank loan
    const openingRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .set("Idempotency-Key", randomUUID())
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "OPENING_EXISTING",
        bankAccountId: bankAccount.id,
        title: "Existing Bike Loan",
        principalPaise: "4000000", // ₹40,000 remaining
        annualInterestBps: 0, // Zero-interest EMI
        gstRateBps: 0,
        tenureMonths: 4,
        startDate: "2026-03-15",
        emiDayOfMonth: 15,
      });
    expect(openingRes.status).toBe(201);
    expect(openingRes.body.data.installments).toHaveLength(4);
    expect(openingRes.body.data.installments[0].interestPaise).toBe("0");
    expect(openingRes.body.data.installments[0].principalPaise).toBe("1000000");

    // 4. Filter list endpoint & detail endpoint
    const listAll = await request(ctx.app)
      .get("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(listAll.status).toBe(200);
    expect(listAll.body.data).toHaveLength(3);

    const listCardOnly = await request(ctx.app)
      .get(`/api/v1/emis?sourceType=CREDIT_CARD&creditCardId=${card.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(listCardOnly.status).toBe(200);
    expect(listCardOnly.body.data).toHaveLength(1);
    expect(listCardOnly.body.data[0].id).toBe(newPurchaseEmi.id);

    const detailRes = await request(ctx.app)
      .get(`/api/v1/emis/${loanEmi.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.installments).toHaveLength(12);

    // 5. Tiny principal violating EMI amortization yields 422 INVALID_EMI_SCHEDULE
    const invalidScheduleRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: bankAccount.id,
        title: "Invalid Tiny EMI",
        principalPaise: "5",
        annualInterestBps: 10000,
        gstRateBps: 0,
        tenureMonths: 3,
        startDate: "2026-03-01",
        emiDayOfMonth: 1,
      });
    expect(invalidScheduleRes.status).toBe(422);
    expect(invalidScheduleRes.body.error.code).toBe("INVALID_EMI_SCHEDULE");

    // 6. Ledger reconciliation healthy
    const recRes = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.isHealthy).toBe(true);
    expect(recRes.body.data.isTrialBalanceMatched).toBe(true);
  });

  it("rejects invalid creation-mode combinations and enforces shared credit limits", async () => {
    const { auth, shoppingCat, bankAccount, card } =
      await setupUserFixtures("emi-limits@example.com");

    // Invalid creation-mode matrix checks (400)
    const badCombo1 = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_PURCHASE",
        creditCardId: card.id,
        categoryId: shoppingCat.id,
        title: "Bad Combo",
        principalPaise: "100000",
        annualInterestBps: 0,
        tenureMonths: 3,
        startDate: "2026-03-01",
        emiDayOfMonth: 1,
      });
    expect(badCombo1.status).toBe(400);

    const badCombo2 = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "CONVERT_CARD_PURCHASE",
        creditCardId: card.id,
        categoryId: shoppingCat.id,
        convertedFromEntryId: randomUUID(),
        title: "Bad Convert",
        principalPaise: "100000",
        annualInterestBps: 0,
        tenureMonths: 3,
        startDate: "2026-03-01",
        emiDayOfMonth: 1,
      });
    expect(badCombo2.status).toBe(400);

    const badCombo3 = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: bankAccount.id,
        categoryId: shoppingCat.id,
        title: "Bad Loan",
        principalPaise: "100000",
        annualInterestBps: 0,
        tenureMonths: 3,
        startDate: "2026-03-01",
        emiDayOfMonth: 1,
      });
    expect(badCombo3.status).toBe(400);

    // Reserve ₹60,000 via NEW_PURCHASE card EMI (card limit ₹1,00,000)
    const emiRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "NEW_PURCHASE",
        creditCardId: card.id,
        categoryId: shoppingCat.id,
        title: "TV EMI",
        principalPaise: "6000000",
        annualInterestBps: 1200,
        gstRateBps: 1800,
        tenureMonths: 6,
        startDate: "2026-03-05",
        emiDayOfMonth: 5,
      });
    expect(emiRes.status).toBe(201);

    // Try a ₹50,000 regular card purchase -> exceeds remaining ₹40,000 limit
    const exceedPurchase = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shoppingCat.id,
        amountPaise: "5000000",
        description: "Over limit watch",
      });
    expect(exceedPurchase.status).toBe(409);
    expect(exceedPurchase.body.error.code).toBe("CREDIT_LIMIT_EXCEEDED");

    // Try a ₹30,000 regular card purchase -> fits inside remaining ₹40,000 limit
    const okPurchase = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shoppingCat.id,
        amountPaise: "3000000",
        description: "Headphones",
      });
    expect(okPurchase.status).toBe(201);

    // Remaining available credit should now be ₹10,000 -> another ₹15,000 card EMI must fail
    const exceedEmi = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "OPENING_EXISTING",
        creditCardId: card.id,
        title: "Over Limit Existing EMI",
        principalPaise: "1500000",
        annualInterestBps: 0,
        tenureMonths: 3,
        startDate: "2026-03-05",
        emiDayOfMonth: 5,
      });
    expect(exceedEmi.status).toBe(409);
    expect(exceedEmi.body.error.code).toBe("CREDIT_LIMIT_EXCEEDED");
  });

  it("handles CONVERT_CARD_PURCHASE on billed statement with StatementCreditAllocation, snapshot immutability, reversal restoration & re-conversion", async () => {
    const { auth, shoppingCat, card } = await setupUserFixtures("emi-convert@example.com");

    // Make a ₹24,000 purchase in Cycle 1 (2026-01-25 falls in 2026-01-21..2026-02-20 cycle)
    const purchaseRes = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shoppingCat.id,
        amountPaise: "2400000", // ₹24,000
        description: "Phone Purchase",
        merchant: "Electronics Hub",
        occurredAt: "2026-01-25T10:00:00.000Z",
      });
    expect(purchaseRes.status).toBe(201);
    const purchaseEntryId = purchaseRes.body.data.id as string;

    // Generate statements up to 2026-02-25 -> Cycle 1 closes 2026-02-20 with ₹24,000 closingBalance
    // Generate statements up to 2026-02-25 -> Cycle 1 (01-01..01-20) & Cycle 2 (01-21..02-20 with ₹24,000)
    const genRes = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2026-02-25" });
    expect(genRes.status).toBe(200);
    expect(genRes.body.data).toHaveLength(2);

    const stmtsBefore = await request(ctx.app)
      .get(`/api/v1/credit-cards/${card.id}/statements`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(stmtsBefore.status).toBe(200);
    const stmt1Id = stmtsBefore.body.data.statements[0].id as string;
    expect(stmtsBefore.body.data.statements[0].closingBalancePaise).toBe("2400000");
    expect(stmtsBefore.body.data.statements[0].status).toBe("OVERDUE");

    // Wrong principal convert rejected (400)
    const badPrincipal = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "CONVERT_CARD_PURCHASE",
        creditCardId: card.id,
        convertedFromEntryId: purchaseEntryId,
        title: "Mismatch Principal",
        principalPaise: "2000000",
        annualInterestBps: 1200,
        gstRateBps: 1800,
        tenureMonths: 3,
        startDate: "2026-03-05",
        emiDayOfMonth: 5,
      });
    expect(badPrincipal.status).toBe(400);

    // Valid billed conversion on 2026-02-26
    const convertRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .set("Idempotency-Key", randomUUID())
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "CONVERT_CARD_PURCHASE",
        creditCardId: card.id,
        convertedFromEntryId: purchaseEntryId,
        title: "Phone 3M EMI",
        principalPaise: "2400000",
        annualInterestBps: 1200,
        gstRateBps: 1800,
        tenureMonths: 3,
        startDate: "2026-03-05",
        emiDayOfMonth: 5,
        occurredAt: "2026-02-26T10:00:00.000Z",
      });
    expect(convertRes.status).toBe(201);
    const convertedEmi = convertRes.body.data;
    expect(convertedEmi.creationMode).toBe("CONVERT_CARD_PURCHASE");
    expect(convertedEmi.convertedFromEntryId).toBe(purchaseEntryId);

    // Statement snapshot remains immutable (closingBalancePaise still 2400000), but creditsAppliedPaise = 2400000 -> PAID
    const stmtDetailAfter = await request(ctx.app)
      .get(`/api/v1/credit-cards/${card.id}/statements/${stmt1Id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(stmtDetailAfter.status).toBe(200);
    expect(stmtDetailAfter.body.data.closingBalancePaise).toBe("2400000");
    expect(stmtDetailAfter.body.data.creditsAppliedPaise).toBe("2400000");
    expect(stmtDetailAfter.body.data.remainingDuePaise).toBe("0");
    expect(stmtDetailAfter.body.data.status).toBe("PAID");
    expect(stmtDetailAfter.body.data.creditAllocations).toHaveLength(1);
    expect(stmtDetailAfter.body.data.creditAllocations[0].allocationKind).toBe("DIRECT");

    // Card balance now shows outstandingPaise = 0, activeEmiPrincipalPaise = 2400000, availableCredit = ₹76,000
    const cardAfterConvert = await request(ctx.app)
      .get(`/api/v1/credit-cards/${card.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(cardAfterConvert.status).toBe(200);
    expect(cardAfterConvert.body.data.outstandingPaise).toBe("0");
    expect(cardAfterConvert.body.data.activeEmiPrincipalPaise).toBe("2400000");
    expect(cardAfterConvert.body.data.availableCreditPaise).toBe("7600000");

    // Duplicate conversion rejected (409 EMI_ALREADY_CONVERTED)
    const dupConvert = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "CONVERT_CARD_PURCHASE",
        creditCardId: card.id,
        convertedFromEntryId: purchaseEntryId,
        title: "Dup Convert",
        principalPaise: "2400000",
        annualInterestBps: 1200,
        gstRateBps: 1800,
        tenureMonths: 3,
        startDate: "2026-03-05",
        emiDayOfMonth: 5,
      });
    expect(dupConvert.status).toBe(409);
    expect(dupConvert.body.error.code).toBe("EMI_ALREADY_CONVERTED");

    // Refunding or reversing original purchase is blocked while EMI conversion is active
    const refundBlocked = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/refunds`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        originalTransactionId: purchaseEntryId,
        amountPaise: "500000",
        description: "Partial refund blocked while EMI active",
      });
    expect(refundBlocked.status).toBe(409);
    expect(refundBlocked.body.error.code).toBe("HAS_ACTIVE_EMI_CONVERSION");

    const reversePurchaseBlocked = await request(ctx.app)
      .post(`/api/v1/transactions/${purchaseEntryId}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Try reverse while EMI active" });
    expect(reversePurchaseBlocked.status).toBe(409);
    expect(reversePurchaseBlocked.body.error.code).toBe("HAS_ACTIVE_EMI_CONVERSION");

    // Reverse the EMI conversion entry (initialEntryId) -> cancels EMI, reverses StatementCreditAllocation, restores statement unpaid balance
    const reverseConvRes = await request(ctx.app)
      .post(`/api/v1/transactions/${convertedEmi.initialEntryId}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Cancelled EMI conversion" });
    expect(reverseConvRes.status).toBe(201);

    const cancelledEmiRes = await request(ctx.app)
      .get(`/api/v1/emis/${convertedEmi.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(cancelledEmiRes.status).toBe(200);
    expect(cancelledEmiRes.body.data.status).toBe("CANCELLED");
    expect(cancelledEmiRes.body.data.remainingPrincipalPaise).toBe("0");

    const stmtRestored = await request(ctx.app)
      .get(`/api/v1/credit-cards/${card.id}/statements/${stmt1Id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(stmtRestored.status).toBe(200);
    expect(stmtRestored.body.data.creditsAppliedPaise).toBe("0");
    expect(stmtRestored.body.data.remainingDuePaise).toBe("2400000");
    expect(stmtRestored.body.data.status).toBe("OVERDUE");

    // Purchase can now be re-converted into a new EMI plan cleanly!
    const reconvertRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "CONVERT_CARD_PURCHASE",
        creditCardId: card.id,
        convertedFromEntryId: purchaseEntryId,
        title: "Phone 6M Re-converted EMI",
        principalPaise: "2400000",
        annualInterestBps: 1500,
        gstRateBps: 1800,
        tenureMonths: 6,
        startDate: "2026-03-05",
        emiDayOfMonth: 5,
      });
    expect(reconvertRes.status).toBe(201);
    expect(reconvertRes.body.data.status).toBe("ACTIVE");
    expect(reconvertRes.body.data.installments).toHaveLength(6);
  });

  it("enforces sequential installment posting, LIFO reversal, COMPLETED->ACTIVE restoration, and foreclosure lifecycle", async () => {
    const { auth, shoppingCat, bankAccount, card } = await setupUserFixtures(
      "emi-lifecycle@example.com",
    );

    const emiRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "NEW_PURCHASE",
        creditCardId: card.id,
        categoryId: shoppingCat.id,
        title: "Camera 3M EMI",
        principalPaise: "3000000", // ₹30,000
        annualInterestBps: 1200,
        gstRateBps: 1800,
        tenureMonths: 3,
        startDate: "2026-03-05",
        emiDayOfMonth: 5,
      });
    expect(emiRes.status).toBe(201);
    const emi = emiRes.body.data;

    // Out-of-order installment #2 must fail
    const outOfOrderPost = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/2/post`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(outOfOrderPost.status).toBe(409);
    expect(outOfOrderPost.body.error.code).toBe("EMI_INSTALLMENT_OUT_OF_ORDER");

    // Post #1, #2, #3 sequentially
    const p1 = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/post`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(p1.status).toBe(201);

    // Reversing initial conversion/creation entry fails while #1 is posted
    const revInitialBlocked = await request(ctx.app)
      .post(`/api/v1/transactions/${emi.initialEntryId}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Blocked by posted installment" });
    expect(revInitialBlocked.status).toBe(409);
    expect(revInitialBlocked.body.error.code).toBe("EMI_HAS_POSTED_INSTALLMENTS");

    const p2 = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/2/post`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(p2.status).toBe(201);

    const p3 = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/3/post`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(p3.status).toBe(201);
    expect(p3.body.data.emiPlan.status).toBe("COMPLETED");
    expect(p3.body.data.emiPlan.remainingPrincipalPaise).toBe("0");

    // Non-LIFO reversal of #1 rejected
    const revInst1OutOfOrder = await request(ctx.app)
      .post(`/api/v1/transactions/${p1.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Out of order reversal" });
    expect(revInst1OutOfOrder.status).toBe(409);
    expect(revInst1OutOfOrder.body.error.code).toBe("EMI_REVERSAL_OUT_OF_ORDER");

    // LIFO reversal of #3 restores COMPLETED -> ACTIVE!
    const revInst3 = await request(ctx.app)
      .post(`/api/v1/transactions/${p3.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Undo final installment" });
    expect(revInst3.status).toBe(201);

    const afterRev3 = await request(ctx.app)
      .get(`/api/v1/emis/${emi.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(afterRev3.status).toBe(200);
    expect(afterRev3.body.data.status).toBe("ACTIVE");
    expect(afterRev3.body.data.remainingPrincipalPaise).toBe(
      p3.body.data.installment.principalPaise,
    );
    expect(afterRev3.body.data.installments[2].status).toBe("SCHEDULED");

    // Reverse #2 too so two installments (#2, #3) remain SCHEDULED, leaving #1 POSTED
    const revInst2 = await request(ctx.app)
      .post(`/api/v1/transactions/${p2.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Undo #2 before foreclosure" });
    expect(revInst2.status).toBe(201);

    // Foreclose remaining principal with ₹250 fee via bankAccount
    const forecloseKey = randomUUID();
    const forecloseRes = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/foreclose`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .set("Idempotency-Key", forecloseKey)
      .send({
        foreclosureFeePaise: "25000",
        bankAccountId: bankAccount.id,
      });
    expect(forecloseRes.status).toBe(201);
    expect(forecloseRes.body.data.emiPlan.status).toBe("FORECLOSED");
    expect(forecloseRes.body.data.emiPlan.remainingPrincipalPaise).toBe("0");
    expect(forecloseRes.body.data.emiPlan.installments[1].status).toBe("FORECLOSED");
    expect(forecloseRes.body.data.emiPlan.installments[2].status).toBe("FORECLOSED");

    // Foreclosure idempotency replay
    const forecloseReplay = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/foreclose`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .set("Idempotency-Key", forecloseKey)
      .send({
        foreclosureFeePaise: "25000",
        bankAccountId: bankAccount.id,
      });
    expect(forecloseReplay.status).toBe(200);
    expect(forecloseReplay.body.meta.replayed).toBe(true);

    // Reversing installment #1 while FORECLOSED is blocked
    const revInst1WhileForeclosed = await request(ctx.app)
      .post(`/api/v1/transactions/${p1.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Blocked while foreclosed" });
    expect(revInst1WhileForeclosed.status).toBe(409);
    expect(revInst1WhileForeclosed.body.error.code).toBe("EMI_ALREADY_FORECLOSED");

    // Reverse foreclosure -> restores ACTIVE and SCHEDULED installments
    const revForecloseRes = await request(ctx.app)
      .post(`/api/v1/transactions/${forecloseRes.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Foreclosure reversed" });
    expect(revForecloseRes.status).toBe(201);

    const restoredAfterForecloseRev = await request(ctx.app)
      .get(`/api/v1/emis/${emi.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(restoredAfterForecloseRev.status).toBe(200);
    expect(restoredAfterForecloseRev.body.data.status).toBe("ACTIVE");
    expect(restoredAfterForecloseRev.body.data.foreclosureEntryId).toBeNull();
    expect(restoredAfterForecloseRev.body.data.installments[1].status).toBe("SCHEDULED");
    expect(restoredAfterForecloseRev.body.data.installments[2].status).toBe("SCHEDULED");

    // AuditLog recorded both EMI_FORECLOSED and EMI_FORECLOSURE_REVERSED
    const auditLogs = await ctx.db.prisma.auditLog.findMany({
      where: { userId: auth.user.id, entityId: emi.id },
      orderBy: { createdAt: "asc" },
    });
    expect(auditLogs.map((a) => a.action)).toEqual(["EMI_FORECLOSED", "EMI_FORECLOSURE_REVERSED"]);

    // Filter transactions endpoint with EMI_INSTALLMENT & EMI_FORECLOSURE
    const instTxns = await request(ctx.app)
      .get("/api/v1/transactions?kind=EMI_INSTALLMENT")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(instTxns.status).toBe(200);
    expect(instTxns.body.data.length).toBeGreaterThanOrEqual(3);

    const forecloseTxns = await request(ctx.app)
      .get(`/api/v1/credit-cards/${card.id}/transactions?kind=EMI_FORECLOSURE`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(forecloseTxns.status).toBe(200);

    const recRes = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.isHealthy).toBe(true);
    expect(recRes.body.data.isTrialBalanceMatched).toBe(true);
  });

  it("handles concurrent EMI creations, duplicate conversions, installment posts, cross-user isolation, and DB deletion triggers", async () => {
    const userA = await setupUserFixtures("emi-conc-a@example.com");
    const userB = await setupUserFixtures("emi-conc-b@example.com");

    // 1. Concurrent card EMI creation near limit (3 x ₹50,000 against ₹1,00,000 card limit -> exact 2 win, 1 fails)
    const concurrentEmis = await Promise.all(
      [1, 2, 3].map((idx) =>
        request(ctx.app)
          .post("/api/v1/emis")
          .set("Authorization", `Bearer ${userA.auth.accessToken}`)
          .send({
            sourceType: "CREDIT_CARD",
            creationMode: "NEW_PURCHASE",
            creditCardId: userA.card.id,
            categoryId: userA.shoppingCat.id,
            title: `Concurrent EMI #${idx}`,
            principalPaise: "5000000", // ₹50,000
            annualInterestBps: 1200,
            gstRateBps: 1800,
            tenureMonths: 3,
            startDate: "2026-03-05",
            emiDayOfMonth: 5,
          }),
      ),
    );
    const createdEmis = concurrentEmis.filter((r) => r.status === 201);
    const limitRejected = concurrentEmis.filter(
      (r) => r.status === 409 && r.body.error.code === "CREDIT_LIMIT_EXCEEDED",
    );
    expect(createdEmis).toHaveLength(2);
    expect(limitRejected).toHaveLength(1);

    const cardAfterConc = await request(ctx.app)
      .get(`/api/v1/credit-cards/${userA.card.id}`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(cardAfterConc.status).toBe(200);
    expect(cardAfterConc.body.data.activeEmiPrincipalPaise).toBe("10000000");
    expect(cardAfterConc.body.data.availableCreditPaise).toBe("0");

    // 2. Concurrent duplicate conversion of the same purchase -> 1 wins, 1 loses with 409
    const purchaseForConc = await request(ctx.app)
      .post(`/api/v1/credit-cards/${userB.card.id}/purchases`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`)
      .send({
        categoryId: userB.shoppingCat.id,
        amountPaise: "2000000",
        description: "Bike Gear",
      });
    expect(purchaseForConc.status).toBe(201);

    const concConvert = await Promise.all(
      [1, 2].map(() =>
        request(ctx.app)
          .post("/api/v1/emis")
          .set("Authorization", `Bearer ${userB.auth.accessToken}`)
          .send({
            sourceType: "CREDIT_CARD",
            creationMode: "CONVERT_CARD_PURCHASE",
            creditCardId: userB.card.id,
            convertedFromEntryId: purchaseForConc.body.data.id,
            title: "Concurrent Convert",
            principalPaise: "2000000",
            annualInterestBps: 1000,
            gstRateBps: 1800,
            tenureMonths: 4,
            startDate: "2026-03-05",
            emiDayOfMonth: 5,
          }),
      ),
    );
    expect(concConvert.filter((r) => r.status === 201)).toHaveLength(1);
    expect(
      concConvert.filter((r) => r.status === 409 && r.body.error.code === "EMI_ALREADY_CONVERTED"),
    ).toHaveLength(1);

    // 3. Concurrent installment #1 posting without idempotency -> 1 succeeds, 1 fails 409
    const targetEmiId = createdEmis[0]!.body.data.id as string;
    const concPost = await Promise.all(
      [1, 2].map(() =>
        request(ctx.app)
          .post(`/api/v1/emis/${targetEmiId}/installments/1/post`)
          .set("Authorization", `Bearer ${userA.auth.accessToken}`)
          .send({}),
      ),
    );
    expect(concPost.filter((r) => r.status === 201)).toHaveLength(1);
    expect(
      concPost.filter(
        (r) => r.status === 409 && r.body.error.code === "INSTALLMENT_ALREADY_POSTED",
      ),
    ).toHaveLength(1);

    // Same idempotency key replays #2 installment safely without double posting
    const inst2Key = randomUUID();
    const firstPost2 = await request(ctx.app)
      .post(`/api/v1/emis/${targetEmiId}/installments/2/post`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .set("Idempotency-Key", inst2Key)
      .send({});
    const replayPost2 = await request(ctx.app)
      .post(`/api/v1/emis/${targetEmiId}/installments/2/post`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .set("Idempotency-Key", inst2Key)
      .send({});
    expect(firstPost2.status).toBe(201);
    expect(replayPost2.status).toBe(200);
    expect(replayPost2.body.meta.replayed).toBe(true);
    expect(replayPost2.body.data.entry.id).toBe(firstPost2.body.data.entry.id);

    // 4. Multi-tenant isolation: User B cannot view/post/foreclose User A's EMI or use User A's card
    const crossGet = await request(ctx.app)
      .get(`/api/v1/emis/${targetEmiId}`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`);
    expect(crossGet.status).toBe(404);

    const crossPost = await request(ctx.app)
      .post(`/api/v1/emis/${targetEmiId}/installments/3/post`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`)
      .send({});
    expect(crossPost.status).toBe(404);

    const crossForeclose = await request(ctx.app)
      .post(`/api/v1/emis/${targetEmiId}/foreclose`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`)
      .send({});
    expect(crossForeclose.status).toBe(404);

    const crossCreateOnOtherCard = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${userB.auth.accessToken}`)
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "NEW_PURCHASE",
        creditCardId: userA.card.id,
        categoryId: userB.shoppingCat.id,
        title: "Cross-user card hijack",
        principalPaise: "500000",
        annualInterestBps: 0,
        tenureMonths: 2,
        startDate: "2026-03-05",
        emiDayOfMonth: 5,
      });
    expect(crossCreateOnOtherCard.status).toBe(404);

    // 5. History protection triggers block physical DELETE on EmiPlan / EmiInstallment
    await expect(
      ctx.db.prisma.$executeRawUnsafe(
        `DELETE FROM "EmiInstallment" WHERE "emiPlanId" = $1::uuid`,
        targetEmiId,
      ),
    ).rejects.toThrow(/P0001|cannot be physically deleted/i);

    await expect(
      ctx.db.prisma.$executeRawUnsafe(`DELETE FROM "EmiPlan" WHERE id = $1::uuid`, targetEmiId),
    ).rejects.toThrow(/P0001|Cannot physically delete EmiPlan/i);
  });
});
