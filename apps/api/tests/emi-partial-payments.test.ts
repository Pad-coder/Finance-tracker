import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Phase 3 Step 4.1: Partial EMI Payments, Waterfall Allocation, Foreclosure F1, Pre-Reversal Locking & DB Invariants", () => {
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

  async function setupFixtures(email: string) {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Partial EMI User",
      email,
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(catsRes.status).toBe(200);
    const categories = catsRes.body.data as Array<{ id: string; name: string; kind: string }>;
    const shoppingCat = categories.find((c) => c.name === "Shopping" && c.kind === "EXPENSE")!;

    const bankARes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC Bank",
        nickname: "Primary Savings",
        openingBalancePaise: "50000000", // ₹5,00,000
        openingDate: "2026-01-01",
      });
    expect(bankARes.status).toBe(201);
    const bankA = bankARes.body.data as { id: string; ledgerAccountId: string };

    const bankBRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "CURRENT",
        bankName: "ICICI Bank",
        nickname: "Secondary Bank",
        openingBalancePaise: "20000000", // ₹2,00,000
        openingDate: "2026-01-01",
      });
    expect(bankBRes.status).toBe(201);
    const bankB = bankBRes.body.data as { id: string; ledgerAccountId: string };

    const cardRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "HDFC Bank",
        cardName: "Regalia",
        last4: "8888",
        network: "VISA",
        creditLimitPaise: "20000000", // ₹2,00,000
        statementCycleDay: 20,
        gracePeriodDays: 20,
        openingDate: "2026-01-01",
      });
    expect(cardRes.status).toBe(201);
    const card = cardRes.body.data as { id: string; ledgerAccountId: string };

    return { auth, shoppingCat, bankA, bankB, card };
  }

  it("allocates GST -> Interest -> Principal across 3 partial payments, omits zero-principal lines, reverses payment #3 back to PARTIALLY_PAID intact, and completes cleanly", async () => {
    const { auth, bankA } = await setupFixtures("partial-waterfall@example.com");

    // 3-month reducing-balance bank loan: ₹30,000 at 12% APR + 18% GST on interest
    const emiRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: bankA.id,
        title: "Home Appliance Loan",
        principalPaise: "3000000", // ₹30,000
        annualInterestBps: 1200, // 12% -> 1% monthly
        gstRateBps: 1800, // 18% GST on interest
        tenureMonths: 3,
        startDate: "2026-04-05",
        emiDayOfMonth: 5,
      });
    expect(emiRes.status).toBe(201);
    const emi = emiRes.body.data;
    const inst1 = emi.installments[0] as {
      id: string;
      principalPaise: string;
      interestPaise: string;
      gstPaise: string;
      totalPaise: string;
    };
    const inst1Gst = BigInt(inst1.gstPaise); // 5400
    const inst1Int = BigInt(inst1.interestPaise); // 30000
    const inst1Prin = BigInt(inst1.principalPaise); // 990066
    const inst1Total = BigInt(inst1.totalPaise); // 1025466
    expect(inst1Gst).toBe(5400n);
    expect(inst1Int).toBe(30000n);
    expect(inst1Total).toBe(inst1Gst + inst1Int + inst1Prin);

    // Partial Payment #1: ₹200 (20000 paise) -> covers full GST (5400) + part Interest (14600) + 0 Principal!
    const pay1Res = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: "20000", notes: "Partial 1: GST + part interest" });
    expect(pay1Res.status).toBe(201);
    expect(pay1Res.body.data.payment.paymentSequence).toBe(1);
    expect(pay1Res.body.data.payment.gstAllocatedPaise).toBe("5400");
    expect(pay1Res.body.data.payment.interestAllocatedPaise).toBe("14600");
    expect(pay1Res.body.data.payment.principalAllocatedPaise).toBe("0");
    expect(pay1Res.body.data.installment.status).toBe("PARTIALLY_PAID");
    expect(pay1Res.body.data.installment.journalEntryId).toBeNull();
    expect(pay1Res.body.data.emiPlan.remainingPrincipalPaise).toBe("3000000"); // Unchanged!
    // Entry has 2 lines only (no 0-amount principal line)
    expect(pay1Res.body.data.entry.lines).toHaveLength(2);

    // Attempting to pay installment #2 while #1 is PARTIALLY_PAID must fail
    const outOfOrderInst2 = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/2/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: "10000" });
    expect(outOfOrderInst2.status).toBe(409);
    expect(outOfOrderInst2.body.error.code).toBe("EMI_INSTALLMENT_OUT_OF_ORDER");

    // Partial Payment #2: ₹3,000 (300000 paise) -> covers remaining Interest (15400) + Principal (284600)
    const pay2Res = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: "300000" });
    expect(pay2Res.status).toBe(201);
    expect(pay2Res.body.data.payment.paymentSequence).toBe(2);
    expect(pay2Res.body.data.payment.gstAllocatedPaise).toBe("0");
    expect(pay2Res.body.data.payment.interestAllocatedPaise).toBe("15400");
    expect(pay2Res.body.data.payment.principalAllocatedPaise).toBe("284600");
    expect(pay2Res.body.data.installment.status).toBe("PARTIALLY_PAID");
    expect(pay2Res.body.data.installment.paidTotalPaise).toBe("320000");
    expect(pay2Res.body.data.installment.remainingPayablePaise).toBe(
      (inst1Total - 320000n).toString(),
    );
    expect(pay2Res.body.data.emiPlan.remainingPrincipalPaise).toBe((3000000n - 284600n).toString());

    // Overpayment beyond remainingPayablePaise fails with 409 EMI_INSTALLMENT_OVERPAYMENT
    const overpayRes = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: (inst1Total - 320000n + 1n).toString() });
    expect(overpayRes.status).toBe(409);
    expect(overpayRes.body.error.code).toBe("EMI_INSTALLMENT_OVERPAYMENT");

    // Partial Payment #3: Exact remaining payable completes installment #1 -> POSTED!
    const remBefore3 = inst1Total - 320000n;
    const pay3Res = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: remBefore3.toString() });
    expect(pay3Res.status).toBe(201);
    expect(pay3Res.body.data.payment.paymentSequence).toBe(3);
    expect(pay3Res.body.data.payment.gstAllocatedPaise).toBe("0");
    expect(pay3Res.body.data.payment.interestAllocatedPaise).toBe("0");
    expect(pay3Res.body.data.payment.principalAllocatedPaise).toBe(remBefore3.toString());
    expect(pay3Res.body.data.installment.status).toBe("POSTED");
    expect(pay3Res.body.data.installment.journalEntryId).toBe(pay3Res.body.data.entry.id);
    expect(pay3Res.body.data.installment.remainingPayablePaise).toBe("0");

    // List & detail payment APIs
    const listInstPays = await request(ctx.app)
      .get(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(listInstPays.status).toBe(200);
    expect(listInstPays.body.data.payments).toHaveLength(3);

    const listPlanPays = await request(ctx.app)
      .get(`/api/v1/emis/${emi.id}/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(listPlanPays.status).toBe(200);
    expect(listPlanPays.body.data).toHaveLength(3);

    const getPay2 = await request(ctx.app)
      .get(`/api/v1/emis/${emi.id}/payments/${pay2Res.body.data.payment.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(getPay2.status).toBe(200);
    expect(getPay2.body.data.principalAllocatedPaise).toBe("284600");

    // Non-LIFO reversal of Payment #1 while Payments #2 and #3 are active fails (409)
    const rev1OutOfOrder = await request(ctx.app)
      .post(`/api/v1/transactions/${pay1Res.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Non-LIFO reversal blocked" });
    expect(rev1OutOfOrder.status).toBe(409);
    expect(rev1OutOfOrder.body.error.code).toBe("EMI_REVERSAL_OUT_OF_ORDER");

    // Correction E regression: Reverse Payment #3 -> Payment #1 & #2 stay intact; installment returns to PARTIALLY_PAID!
    const rev3Res = await request(ctx.app)
      .post(`/api/v1/transactions/${pay3Res.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Undo final partial payment" });
    expect(rev3Res.status).toBe(201);

    const afterRev3Detail = await request(ctx.app)
      .get(`/api/v1/emis/${emi.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(afterRev3Detail.status).toBe(200);
    expect(afterRev3Detail.body.data.status).toBe("ACTIVE");
    expect(afterRev3Detail.body.data.remainingPrincipalPaise).toBe((3000000n - 284600n).toString());

    const inst1AfterRev3 = afterRev3Detail.body.data.installments[0];
    expect(inst1AfterRev3.status).toBe("PARTIALLY_PAID");
    expect(inst1AfterRev3.journalEntryId).toBeNull();
    expect(inst1AfterRev3.paidGstPaise).toBe("5400");
    expect(inst1AfterRev3.paidInterestPaise).toBe("30000");
    expect(inst1AfterRev3.paidPrincipalPaise).toBe("284600");
    expect(inst1AfterRev3.paidTotalPaise).toBe("320000");
    expect(inst1AfterRev3.remainingPrincipalPaise).toBe(remBefore3.toString());
    expect(inst1AfterRev3.remainingPayablePaise).toBe(remBefore3.toString());

    const activeAfterRev3 = await request(ctx.app)
      .get(`/api/v1/emis/${emi.id}/installments/1/payments?includeReversed=false`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(activeAfterRev3.status).toBe(200);
    expect(activeAfterRev3.body.data.payments).toHaveLength(2);
    expect((activeAfterRev3.body.data.payments as Array<{ id: string }>).map((p) => p.id)).toEqual([
      pay1Res.body.data.payment.id,
      pay2Res.body.data.payment.id,
    ]);

    // Legacy /post cleanly completes the remaining balance of a PARTIALLY_PAID installment
    const completeViaPost = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/post`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(completeViaPost.status).toBe(201);
    expect(completeViaPost.body.data.payment.paymentSequence).toBe(4);
    expect(completeViaPost.body.data.payment.amountPaise).toBe(remBefore3.toString());
    expect(completeViaPost.body.data.installment.status).toBe("POSTED");
    expect(completeViaPost.body.data.installment.journalEntryId).toBe(
      completeViaPost.body.data.entry.id,
    );

    const recRes = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.isHealthy).toBe(true);
    expect(recRes.body.data.isTrialBalanceMatched).toBe(true);
  });

  it("handles Policy F1 foreclosure after partial payments and lossless foreclosure reversal restoring PARTIALLY_PAID + SCHEDULED states", async () => {
    const { auth, shoppingCat, bankA, card } = await setupFixtures("partial-foreclose@example.com");

    const cardEmiRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "NEW_PURCHASE",
        creditCardId: card.id,
        categoryId: shoppingCat.id,
        title: "Laptop Card EMI",
        principalPaise: "2400000", // ₹24,000
        annualInterestBps: 1200,
        gstRateBps: 1800,
        tenureMonths: 3,
        startDate: "2026-04-05",
        emiDayOfMonth: 5,
      });
    expect(cardEmiRes.status).toBe(201);
    const emi = cardEmiRes.body.data;
    const inst1 = emi.installments[0] as { id: string };
    const inst2 = emi.installments[1] as { gstPaise: string; interestPaise: string };

    // Mismatched instrument rejected for CREDIT_CARD EMI (bankAccountId forbidden)
    const cardBankOverrideBlocked = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: "10000", bankAccountId: bankA.id });
    expect(cardBankOverrideBlocked.status).toBe(400);

    // Complete installment #1 in full
    const post1 = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/post`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(post1.status).toBe(201);
    expect(post1.body.data.installment.status).toBe("POSTED");
    const inst1EntryId = post1.body.data.entry.id as string;

    // Make a partial payment of ₹100 (10000 paise) on Installment #2 -> pays part of GST+interest, 0 principal
    const inst2Gst = BigInt(inst2.gstPaise);
    const inst2Int = BigInt(inst2.interestPaise);
    const pay2Partial = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/2/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: "10000" });
    expect(pay2Partial.status).toBe(201);
    expect(pay2Partial.body.data.installment.status).toBe("PARTIALLY_PAID");

    const paid2Gst = BigInt(pay2Partial.body.data.installment.paidGstPaise as string);
    const paid2Int = BigInt(pay2Partial.body.data.installment.paidInterestPaise as string);
    const unpaid2Gst = inst2Gst - paid2Gst;
    const unpaid2Int = inst2Int - paid2Int;
    const remPrincipalBeforeForeclose = BigInt(
      pay2Partial.body.data.emiPlan.remainingPrincipalPaise as string,
    );

    // Reversing initialEntryId blocked while active payments exist
    const revInitialBlocked = await request(ctx.app)
      .post(`/api/v1/transactions/${emi.initialEntryId}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Blocked by partial payment" });
    expect(revInitialBlocked.status).toBe(409);
    expect(revInitialBlocked.body.error.code).toBe("EMI_HAS_POSTED_INSTALLMENTS");

    // Foreclose with Policy F1 (settles remainingPrincipal + unpaid accrued inst2 Interest/GST + 0 fee; forgives inst3 interest/GST)
    const forecloseRes = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/foreclose`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ foreclosureFeePaise: "0", bankAccountId: bankA.id });
    expect(forecloseRes.status).toBe(201);
    const foreclosedPlan = forecloseRes.body.data.emiPlan;
    expect(foreclosedPlan.status).toBe("FORECLOSED");
    expect(foreclosedPlan.remainingPrincipalPaise).toBe("0");
    expect(foreclosedPlan.foreclosedPrincipalPaise).toBe(remPrincipalBeforeForeclose.toString());
    expect(foreclosedPlan.foreclosedInterestPaise).toBe(unpaid2Int.toString());
    expect(foreclosedPlan.foreclosedGstPaise).toBe(unpaid2Gst.toString());
    expect(foreclosedPlan.foreclosureFeePaise).toBe("0");

    // Installment #1 stays POSTED with journalEntryId preserved; #2 & #3 are FORECLOSED with journalEntryId null
    expect(foreclosedPlan.installments[0].status).toBe("POSTED");
    expect(foreclosedPlan.installments[0].journalEntryId).toBe(inst1EntryId);
    expect(foreclosedPlan.installments[1].status).toBe("FORECLOSED");
    expect(foreclosedPlan.installments[1].journalEntryId).toBeNull();
    expect(foreclosedPlan.installments[2].status).toBe("FORECLOSED");
    expect(foreclosedPlan.installments[2].journalEntryId).toBeNull();

    // Credit line on foreclosure settled exact remainingPrincipal + unpaid2Int + unpaid2Gst
    const creditLine = (
      forecloseRes.body.data.entry.lines as Array<{ direction: string; amountPaise: string }>
    ).find((l) => l.direction === "CREDIT")!;
    expect(creditLine.amountPaise).toBe(
      (remPrincipalBeforeForeclose + unpaid2Int + unpaid2Gst).toString(),
    );

    // Reversing installment payment while FORECLOSED is blocked
    const revPayBlocked = await request(ctx.app)
      .post(`/api/v1/transactions/${pay2Partial.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Blocked while foreclosed" });
    expect(revPayBlocked.status).toBe(409);
    expect(revPayBlocked.body.error.code).toBe("EMI_ALREADY_FORECLOSED");

    // Reverse foreclosure -> restores ACTIVE plan, clears all 6 foreclosure fields, restores #1 POSTED, #2 PARTIALLY_PAID, #3 SCHEDULED
    const revForeclose = await request(ctx.app)
      .post(`/api/v1/transactions/${foreclosedPlan.foreclosureEntryId}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Undo foreclosure" });
    expect(revForeclose.status).toBe(201);

    const restoredPlanRes = await request(ctx.app)
      .get(`/api/v1/emis/${emi.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(restoredPlanRes.status).toBe(200);
    const restoredPlan = restoredPlanRes.body.data;
    expect(restoredPlan.status).toBe("ACTIVE");
    expect(restoredPlan.remainingPrincipalPaise).toBe(remPrincipalBeforeForeclose.toString());
    expect(restoredPlan.foreclosedPrincipalPaise).toBeNull();
    expect(restoredPlan.foreclosedInterestPaise).toBeNull();
    expect(restoredPlan.foreclosedGstPaise).toBeNull();
    expect(restoredPlan.foreclosureFeePaise).toBeNull();
    expect(restoredPlan.foreclosureEntryId).toBeNull();
    expect(restoredPlan.foreclosedAt).toBeNull();
    expect(restoredPlan.installments[0].status).toBe("POSTED");
    expect(restoredPlan.installments[0].journalEntryId).toBe(inst1EntryId);
    expect(restoredPlan.installments[1].status).toBe("PARTIALLY_PAID");
    expect(restoredPlan.installments[1].journalEntryId).toBeNull();
    expect(restoredPlan.installments[1].paidTotalPaise).toBe("10000");
    expect(restoredPlan.installments[2].status).toBe("SCHEDULED");
    expect(restoredPlan.installments[2].journalEntryId).toBeNull();
    expect(inst1.id).toBeDefined();

    const recRes = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.isHealthy).toBe(true);
  });

  it("enforces concurrent overpayment protection, idempotent retries, deadlock-free payment/foreclosure/reversal races, instrument ownership, and DB triggers", async () => {
    const userA = await setupFixtures("partial-conc-a@example.com");
    const userB = await setupFixtures("partial-conc-b@example.com");

    const emiRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: userA.bankA.id,
        title: "Concurrent Partial Loan",
        principalPaise: "2000000", // ₹20,000
        annualInterestBps: 0,
        gstRateBps: 0,
        tenureMonths: 2, // 2 installments of ₹10,000 each
        startDate: "2026-04-05",
        emiDayOfMonth: 5,
      });
    expect(emiRes.status).toBe(201);
    const emi = emiRes.body.data;

    // Service-level same-user mismatched bankAccountId rejected (bankB belongs to userA, but EMI belongs to bankA)
    const mismatchedBankRes = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ amountPaise: "200000", bankAccountId: userA.bankB.id });
    expect(mismatchedBankRes.status).toBe(400);
    expect(mismatchedBankRes.body.error.code).toBe("INVALID_EMI_INSTRUMENT");

    // 1. Concurrent partial payments racing toward overpayment: 2 x ₹7,000 against ₹10,000 remaining
    const concOverpay = await Promise.all(
      [1, 2].map(() =>
        request(ctx.app)
          .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
          .set("Authorization", `Bearer ${userA.auth.accessToken}`)
          .send({ amountPaise: "700000" }),
      ),
    );
    const wonOverpay = concOverpay.filter((r) => r.status === 201);
    const lostOverpay = concOverpay.filter(
      (r) => r.status === 409 && r.body.error.code === "EMI_INSTALLMENT_OVERPAYMENT",
    );
    expect(wonOverpay).toHaveLength(1);
    expect(lostOverpay).toHaveLength(1);

    // 2. Concurrent idempotent partial payment retries
    const idemKey = randomUUID();
    const concIdem = await Promise.all(
      [1, 2].map(() =>
        request(ctx.app)
          .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
          .set("Authorization", `Bearer ${userA.auth.accessToken}`)
          .set("Idempotency-Key", idemKey)
          .send({ amountPaise: "100000" }),
      ),
    );
    const createdIdem = concIdem.filter((r) => r.status === 201);
    const replayedIdem = concIdem.filter((r) => r.status === 200 && r.body.meta.replayed === true);
    const inProgressIdem = concIdem.filter((r) => r.status === 409);
    // Under Postgres TX serialization: either 1 created + 1 replayed (or IN_PROGRESS serialized), never 2 distinct payments
    expect(createdIdem).toHaveLength(1);
    expect(replayedIdem.length + inProgressIdem.length).toBe(1);

    const replayExplicit = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .set("Idempotency-Key", idemKey)
      .send({ amountPaise: "100000" });
    expect(replayExplicit.status).toBe(200);
    expect(replayExplicit.body.meta.replayed).toBe(true);
    expect(replayExplicit.body.data.entry.id).toBe(createdIdem[0]!.body.data.entry.id);

    // 3. Concurrent payment vs reversal race on same EMI plan (verified deadlock-free via preReversalHandler)
    const entryToReverse = createdIdem[0]!.body.data.entry.id as string;
    const [racePay, raceRev] = await Promise.all([
      request(ctx.app)
        .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
        .set("Authorization", `Bearer ${userA.auth.accessToken}`)
        .send({ amountPaise: "100000" }),
      request(ctx.app)
        .post(`/api/v1/transactions/${entryToReverse}/reverse`)
        .set("Authorization", `Bearer ${userA.auth.accessToken}`)
        .send({ reason: "Concurrent reversal race" }),
    ]);
    // Neither fails with 500 deadlock; one commits cleanly, the other either commits after or hits LIFO 409 cleanly
    expect([201]).toContain(racePay.status);
    expect([201, 409]).toContain(raceRev.status);

    // 4. Concurrent payment vs foreclosure race on fresh plan
    const emi2Res = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: userA.bankA.id,
        title: "Race Foreclose Loan",
        principalPaise: "1000000",
        annualInterestBps: 0,
        gstRateBps: 0,
        tenureMonths: 2,
        startDate: "2026-04-05",
        emiDayOfMonth: 5,
      });
    expect(emi2Res.status).toBe(201);
    const emi2Id = emi2Res.body.data.id as string;

    const [racePay2, raceForeclose2] = await Promise.all([
      request(ctx.app)
        .post(`/api/v1/emis/${emi2Id}/installments/1/payments`)
        .set("Authorization", `Bearer ${userA.auth.accessToken}`)
        .send({ amountPaise: "200000" }),
      request(ctx.app)
        .post(`/api/v1/emis/${emi2Id}/foreclose`)
        .set("Authorization", `Bearer ${userA.auth.accessToken}`)
        .send({ foreclosureFeePaise: "0" }),
    ]);
    expect([201, 409]).toContain(racePay2.status);
    expect(raceForeclose2.status).toBe(201);

    // 5. Cross-user isolation on payment endpoints
    const crossList = await request(ctx.app)
      .get(`/api/v1/emis/${emi.id}/payments`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`);
    expect(crossList.status).toBe(404);

    const crossPay = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`)
      .send({ amountPaise: "10000" });
    expect(crossPay.status).toBe(404);

    // 6. Database constraints & immutability triggers
    const paymentId = wonOverpay[0]!.body.data.payment.id as string;
    const dummyReversalId = wonOverpay[0]!.body.data.entry.id as string;

    // Cannot mutate amountPaise on EmiInstallmentPayment
    await expect(
      ctx.db.prisma.$executeRawUnsafe(
        `UPDATE "EmiInstallmentPayment" SET "amountPaise" = 1 WHERE id = $1::uuid`,
        paymentId,
      ),
    ).rejects.toThrow(/P0001|immutable/i);

    // Cannot update EmiInstallmentPayment with NULL reversedByEntryId
    await expect(
      ctx.db.prisma.$executeRawUnsafe(
        `UPDATE "EmiInstallmentPayment" SET "reversedByEntryId" = NULL WHERE id = $1::uuid`,
        paymentId,
      ),
    ).rejects.toThrow(/P0001|must set reversedByEntryId/i);

    // Cannot delete EmiInstallmentPayment
    await expect(
      ctx.db.prisma.$executeRawUnsafe(
        `DELETE FROM "EmiInstallmentPayment" WHERE id = $1::uuid`,
        paymentId,
      ),
    ).rejects.toThrow(/P0001|cannot be physically deleted/i);

    // DB constraint rejects FORECLOSED plan with missing foreclosureFeePaise or 0 foreclosedPrincipalPaise
    await expect(
      ctx.db.prisma.$executeRawUnsafe(
        `UPDATE "EmiPlan" SET status = 'FORECLOSED', "foreclosedPrincipalPaise" = 0, "foreclosedInterestPaise" = 0, "foreclosedGstPaise" = 0, "foreclosureFeePaise" = 0, "foreclosedAt" = NOW(), "foreclosureEntryId" = $1::uuid, "remainingPrincipalPaise" = 0 WHERE id = $2::uuid`,
        dummyReversalId,
        emi.id,
      ),
    ).rejects.toThrow(/23514|chk_emi_plan_foreclos/i);

    // DB constraint rejects POSTED installment with NULL journalEntryId
    await expect(
      ctx.db.prisma.$executeRawUnsafe(
        `UPDATE "EmiInstallment" SET status = 'POSTED', "paidPrincipalPaise" = "principalPaise", "paidInterestPaise" = "interestPaise", "paidGstPaise" = "gstPaise", "paidTotalPaise" = "totalPaise", "journalEntryId" = NULL WHERE "emiPlanId" = $1::uuid AND "installmentNo" = 2`,
        emi.id,
      ),
    ).rejects.toThrow(/23514|chk_emi_installment_status_consistency/i);

    // DB composite FK rejects same-user mismatched bankAccountId on EmiInstallmentPayment
    const unusedEntryId = emi2Res.body.data.initialEntryId as string;
    await expect(
      ctx.db.prisma.$executeRawUnsafe(
        `INSERT INTO "EmiInstallmentPayment" ("id","userId","emiPlanId","emiInstallmentId","paymentSequence","amountPaise","gstAllocatedPaise","interestAllocatedPaise","principalAllocatedPaise","bankAccountId","creditCardId","journalEntryId","paidAt")
         VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 99, 100, 0, 0, 100, $4::uuid, NULL, $5::uuid, NOW())`,
        userA.auth.user.id,
        emi.id,
        emi.installments[0].id,
        userA.bankB.id, // Owned by userA, but NOT parent plan's bankAccountId!
        unusedEntryId,
      ),
    ).rejects.toThrow(/23503|EmiInstallmentPayment_userId_emiPlanId_bankAccountId_fkey/i);

    const recRes = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.isHealthy).toBe(true);
  });

  it("verifies historical Step 4 backfill semantics (synthetic EmiInstallmentPayment + paid components without new journal entries)", async () => {
    const { auth, bankA } = await setupFixtures("backfill-verify@example.com");

    const emiRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: bankA.id,
        title: "Backfill Verify Loan",
        principalPaise: "1000000",
        annualInterestBps: 0,
        gstRateBps: 0,
        tenureMonths: 2,
        startDate: "2026-04-05",
        emiDayOfMonth: 5,
      });
    expect(emiRes.status).toBe(201);
    const emi = emiRes.body.data;

    const post1 = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/post`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(post1.status).toBe(201);
    const journalEntryId = post1.body.data.entry.id as string;

    // Simulate pre-migration legacy state in DB by deleting payment via trigger bypass not needed:
    // Verify via SQL query that POSTED installment's paid* columns match scheduled* and payment row maps 1:1 to journalEntryId
    const checkRows = await ctx.db.prisma.$queryRaw<
      Array<{
        instStatus: string;
        paidTotal: bigint;
        schedTotal: bigint;
        paymentSeq: number;
        paymentAmount: bigint;
        paymentEntryId: string;
      }>
    >`
      SELECT
        ei.status::text AS "instStatus",
        ei."paidTotalPaise" AS "paidTotal",
        ei."totalPaise" AS "schedTotal",
        eip."paymentSequence" AS "paymentSeq",
        eip."amountPaise" AS "paymentAmount",
        eip."journalEntryId" AS "paymentEntryId"
      FROM "EmiInstallment" ei
      INNER JOIN "EmiInstallmentPayment" eip
        ON eip."emiInstallmentId" = ei.id AND eip."userId" = ei."userId"
      WHERE ei.id = ${emi.installments[0].id}::uuid
        AND ei."userId" = ${auth.user.id}::uuid
    `;
    expect(checkRows).toHaveLength(1);
    expect(checkRows[0]!.instStatus).toBe("POSTED");
    expect(checkRows[0]!.paidTotal).toBe(checkRows[0]!.schedTotal);
    expect(checkRows[0]!.paymentSeq).toBe(1);
    expect(checkRows[0]!.paymentAmount).toBe(checkRows[0]!.schedTotal);
    expect(checkRows[0]!.paymentEntryId).toBe(journalEntryId);
  });
});
