import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Phase 3 Step 6: Reminders Module (EMI, Credit Card Statement/Due, Subscription Sync, Lifecycle, Reversals & Isolation)", () => {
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
      fullName: "Reminder User",
      email,
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(catsRes.status).toBe(200);
    const categories = catsRes.body.data as Array<{ id: string; name: string; kind: string }>;
    const billsCat = categories.find((c) => c.name === "Bills" && c.kind === "EXPENSE")!;
    const shoppingCat = categories.find((c) => c.name === "Shopping" && c.kind === "EXPENSE")!;

    const bankRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC Bank",
        nickname: "Main HDFC",
        openingBalancePaise: "50000000", // ₹5,00,000
        openingDate: "2026-01-01",
      });
    expect(bankRes.status).toBe(201);
    const bankAccount = bankRes.body.data as { id: string; balancePaise: string };

    const cardRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "ICICI Bank",
        cardName: "Sapphiro",
        last4: "7777",
        network: "VISA",
        creditLimitPaise: "20000000", // ₹2,00,000
        statementCycleDay: 20,
        gracePeriodDays: 20,
        openingDate: "2026-01-01",
      });
    expect(cardRes.status).toBe(201);
    const card = cardRes.body.data as { id: string };

    return { auth, billsCat, shoppingCat, bankAccount, card };
  }

  it("generates EMI, credit-card statement/due, and subscription reminders in IST across month-end & leap dates without touching ledger balances", async () => {
    const { auth, billsCat, shoppingCat, bankAccount, card } =
      await setupUserFixtures("rem-sync@example.com");

    // 1. Bank Loan EMI starting on leap-year Mar 1, 2028 (lead 3 -> 2028-02-27 09:00 IST)
    const emiRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: bankAccount.id,
        title: "Leap Car Loan",
        principalPaise: "1200000",
        annualInterestBps: 0,
        gstRateBps: 0,
        tenureMonths: 3,
        startDate: "2028-03-01",
        emiDayOfMonth: 1,
      });
    expect(emiRes.status).toBe(201);
    const emi = emiRes.body.data;

    // Partial payment on EMI #1 (PARTIALLY_PAID -> reminder remains active & tracks remaining balance!)
    const partialPay = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: "100000" });
    expect(partialPay.status).toBe(201);

    // 2. Credit card purchase in 2028-01-21..2028-02-20 cycle (stmt closes 2028-02-20, due 2028-03-11)
    const purchaseRes = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shoppingCat.id,
        amountPaise: "500000",
        description: "Feb flight",
        occurredAt: "2028-02-05T10:00:00.000Z",
      });
    expect(purchaseRes.status).toBe(201);

    // Generate statement up to 2028-02-22 -> 2028-02-20 stmt closes (due 2028-03-11); next open cycle closes 2028-03-20
    const genRes = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-02-22" });
    expect(genRes.status).toBe(200);
    const stmtsRes = await request(ctx.app)
      .get(`/api/v1/credit-cards/${card.id}/statements`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const febStmt = stmtsRes.body.data.statements[0] as { id: string; dueDate: string };
    expect(febStmt.dueDate).toBe("2028-03-11");

    // 3. Subscription due on 2028-02-29 (leap day) with 4-day lead
    const subRes = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        name: "Leap Day Hosting",
        amountPaise: "150000",
        cadence: "YEARLY",
        anchorDay: 29,
        nextDueDate: "2028-02-29",
        categoryId: billsCat.id,
        bankAccountId: bankAccount.id,
        reminderLeadDays: 4,
      });
    expect(subRes.status).toBe(201);
    const subId = subRes.body.data.id as string;

    // Record bank balance right before sync
    const bankBefore = await request(ctx.app)
      .get(`/api/v1/accounts/${bankAccount.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const balanceBeforeSync = bankBefore.body.data.balancePaise as string;

    // Sync asOfDate 2028-02-22 with windowDays 30 -> captures EMI #1 (2028-03-01), Sub (2028-02-29), CC bill due (2028-03-11), and CC stmt gen (2028-03-20)!
    const sync1 = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-02-22", windowDays: 30 });
    expect(sync1.status).toBe(200);
    expect(sync1.body.data.asOfDateIst).toBe("2028-02-22");
    expect(sync1.body.data.createdCount).toBeGreaterThanOrEqual(7);
    expect(sync1.body.data.localNotificationScheduleCount).toBe(sync1.body.data.createdCount);

    // Concurrent re-syncs produce ZERO duplicates!
    const concSyncs = await Promise.all(
      [1, 2, 3].map(() =>
        request(ctx.app)
          .post("/api/v1/reminders/sync")
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .send({ asOfDate: "2028-02-22", windowDays: 30 }),
      ),
    );
    for (const r of concSyncs) {
      expect(r.status).toBe(200);
      expect(r.body.data.createdCount).toBe(0);
    }

    // Ledger balance remained 100% untouched by sync
    const bankAfter = await request(ctx.app)
      .get(`/api/v1/accounts/${bankAccount.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(bankAfter.body.data.balancePaise).toBe(balanceBeforeSync);

    // Verify IST timestamp accuracy for leap-year EMI 2028-03-01 lead 3 days -> 2028-02-27 09:00 IST == 2028-02-27T03:30:00.000Z
    const emiRems = await request(ctx.app)
      .get(
        `/api/v1/reminders?type=EMI_DUE&relatedEntityType=EmiInstallment&relatedId=${emi.installments[0].id}`,
      )
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(emiRems.status).toBe(200);
    expect(emiRems.body.data).toHaveLength(2);
    const emiLead3 = (
      emiRems.body.data as Array<{ dedupKey: string; remindAt: string; body: string }>
    ).find((r) => r.dedupKey.endsWith(":3"))!;
    expect(emiLead3.remindAt).toBe("2028-02-27T03:30:00.000Z");
    expect(emiLead3.body).toContain("300000"); // remaining payable after 100000 partial!

    // Verify CC statement generation reminder exists & auto-completes when March statement generates
    const ccRems = await request(ctx.app)
      .get("/api/v1/reminders?type=CC_BILL_DUE&limit=50")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(ccRems.status).toBe(200);
    const stmtGenRem = (ccRems.body.data as Array<{ dedupKey: string }>).find((r) =>
      r.dedupKey?.startsWith(`CC_STATEMENT_GEN:${card.id}:2028-03-20`),
    );
    expect(stmtGenRem).toBeDefined();

    // Pay credit card bill in full AND record subscription payment -> sync auto-completes both!
    const billPayRes = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        bankAccountId: bankAccount.id,
        amountPaise: "500000",
        occurredAt: "2028-02-25T10:00:00.000Z",
      });
    expect(billPayRes.status).toBe(201);

    const subPayRes = await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/record-payment`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(subPayRes.status).toBe(201);

    const syncAfterPay = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-02-22", windowDays: 30 });
    expect(syncAfterPay.status).toBe(200);
    expect(syncAfterPay.body.data.autoCompletedCount).toBe(5); // 3 CC_BILL_DUE + 2 SUBSCRIPTION_RENEWAL

    // Reverse both CC_PAYMENT and SubscriptionPayment -> reversal hook automatically restores COMPLETED reminders back to PENDING!
    const revCardPay = await request(ctx.app)
      .post(`/api/v1/transactions/${billPayRes.body.data.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Reopen statement reminder" });
    expect(revCardPay.status).toBe(201);

    const revSubPay = await request(ctx.app)
      .post(`/api/v1/transactions/${subPayRes.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Reopen subscription reminder" });
    expect(revSubPay.status).toBe(201);

    const restoredCardRems = await request(ctx.app)
      .get(`/api/v1/reminders?relatedEntityType=CreditCardStatement&relatedId=${febStmt.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(restoredCardRems.status).toBe(200);
    expect(restoredCardRems.body.data).toHaveLength(3);
    for (const r of restoredCardRems.body.data as Array<{
      status: string;
      completedAt: string | null;
    }>) {
      expect(r.status).toBe("PENDING");
      expect(r.completedAt).toBeNull();
    }

    const restoredSubRems = await request(ctx.app)
      .get(`/api/v1/reminders?relatedEntityType=Subscription&relatedId=${subId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(restoredSubRems.status).toBe(200);
    expect(restoredSubRems.body.data).toHaveLength(2);
    for (const r of restoredSubRems.body.data as Array<{ status: string }>) {
      expect(r.status).toBe("PENDING");
    }
  });

  it("handles lifecycle transitions (create, complete, dismiss, snooze, cancel), overdue filtering, stale cleanup, EMI reversals, polymorphic validation & multi-tenant isolation", async () => {
    const userA = await setupUserFixtures("rem-life-a@example.com");
    const userB = await setupUserFixtures("rem-life-b@example.com");

    // 1. Overdue reminder (dueDate < todayIst)
    const pastCustom = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        type: "CUSTOM",
        title: "Pay Society Maintenance",
        body: "Overdue society bill",
        dueDate: "2026-01-10",
      });
    expect(pastCustom.status).toBe(201);
    expect(pastCustom.body.data.isOverdue).toBe(true);
    expect(pastCustom.body.data.remindAt).toBe("2026-01-10T03:30:00.000Z");

    const overdueQuery = await request(ctx.app)
      .get("/api/v1/reminders?overdue=true")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(overdueQuery.status).toBe(200);
    expect((overdueQuery.body.data as Array<{ id: string }>).map((r) => r.id)).toContain(
      pastCustom.body.data.id,
    );

    // Past explicit snooze is rejected (400 VALIDATION_ERROR); relative snooze on overdue anchors >= now
    const pastSnoozeFail = await request(ctx.app)
      .post(`/api/v1/reminders/${pastCustom.body.data.id}/snooze`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ remindAt: "2026-01-10T04:30:00.000Z" });
    expect(pastSnoozeFail.status).toBe(400);
    expect(pastSnoozeFail.body.error.code).toBe("VALIDATION_ERROR");

    const beforeSnoozeMs = Date.now();
    const snoozeRes = await request(ctx.app)
      .post(`/api/v1/reminders/${pastCustom.body.data.id}/snooze`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ snoozeMinutes: 60 });
    expect(snoozeRes.status).toBe(200);
    expect(new Date(snoozeRes.body.data.remindAt as string).getTime()).toBeGreaterThanOrEqual(
      beforeSnoozeMs + 59 * 60_000,
    );

    const completeRes = await request(ctx.app)
      .post(`/api/v1/reminders/${pastCustom.body.data.id}/complete`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.data.status).toBe("COMPLETED");
    expect(completeRes.body.data.isOverdue).toBe(false);

    const terminalFail = await request(ctx.app)
      .post(`/api/v1/reminders/${pastCustom.body.data.id}/dismiss`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(terminalFail.status).toBe(409);
    expect(terminalFail.body.error.code).toBe("INVALID_REMINDER_TRANSITION");

    // 2. Active EMI & Subscription stale cleanup & EMI initial-entry reversal cancellation
    const emiRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: userA.bankAccount.id,
        title: "Cancellable EMI",
        principalPaise: "500000",
        annualInterestBps: 0,
        gstRateBps: 0,
        tenureMonths: 2,
        startDate: "2026-12-22",
        emiDayOfMonth: 22,
      });
    expect(emiRes.status).toBe(201);
    const emiId = emiRes.body.data.id as string;
    const inst1Id = emiRes.body.data.installments[0].id as string;

    const subRes = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        name: "Streaming Sub",
        amountPaise: "49900",
        cadence: "MONTHLY",
        nextDueDate: "2026-12-25",
        categoryId: userA.billsCat.id,
        creditCardId: userA.card.id,
        reminderLeadDays: 3,
      });
    expect(subRes.status).toBe(201);
    const subId = subRes.body.data.id as string;

    await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ asOfDate: "2026-12-17", windowDays: 30 });

    // User dismisses one EMI reminder -> subsequent sync must NOT recreate dismissed dedupKey!
    const emiRemList = await request(ctx.app)
      .get(`/api/v1/reminders?relatedEntityType=EmiInstallment&relatedId=${inst1Id}`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(emiRemList.body.data).toHaveLength(2);
    const dismissRes = await request(ctx.app)
      .post(`/api/v1/reminders/${emiRemList.body.data[0].id}/dismiss`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(dismissRes.status).toBe(200);
    expect(dismissRes.body.data.status).toBe("DISMISSED");

    const resyncDismissed = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ asOfDate: "2026-12-17", windowDays: 30 });
    expect(resyncDismissed.body.data.createdCount).toBe(0);

    // Reverse EMI initialEntryId (cancelling EMI) -> active reminder automatically moves to CANCELLED!
    const revEmiInit = await request(ctx.app)
      .post(`/api/v1/transactions/${emiRes.body.data.initialEntryId}/reverse`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ reason: "Cancel loan" });
    expect(revEmiInit.status).toBe(201);

    const emiRemAfterRev = await request(ctx.app)
      .get(`/api/v1/reminders?relatedEntityType=EmiInstallment&relatedId=${inst1Id}`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    const statusesAfterRev = (emiRemAfterRev.body.data as Array<{ status: string }>).map(
      (r) => r.status,
    );
    expect(statusesAfterRev.sort()).toEqual(["CANCELLED", "DISMISSED"]);

    // Cancel subscription -> next sync marks subscription reminders CANCELLED; archived card cancels card reminders!
    await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/cancel`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    await request(ctx.app)
      .delete(`/api/v1/credit-cards/${userA.card.id}`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);

    const syncCleanup = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ asOfDate: "2026-12-17", windowDays: 30 });
    expect(syncCleanup.status).toBe(200);
    expect(syncCleanup.body.data.staleCancelledCount).toBeGreaterThanOrEqual(2);

    // Linking new reminder to CANCELLED subscription -> 409 SUBSCRIPTION_NOT_ACTIVE
    const linkCancelledSub = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        type: "SUBSCRIPTION_RENEWAL",
        title: "Invalid Link",
        relatedEntityType: "Subscription",
        relatedId: subId,
        dueDate: "2026-12-25",
      });
    expect(linkCancelledSub.status).toBe(409);

    // 3. Polymorphic validation & cross-tenant isolation
    const halfPair = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        type: "CUSTOM",
        title: "Bad pair",
        relatedEntityType: "Subscription",
        dueDate: "2026-12-25",
      });
    expect(halfPair.status).toBe(400);

    const mismatchedType = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        type: "EMI_DUE",
        title: "Type mismatch",
        relatedEntityType: "Subscription",
        relatedId: subId,
        dueDate: "2026-12-25",
      });
    expect(mismatchedType.status).toBe(400);

    // User B tries to link to User A's subscription/EMI or access User A's reminder -> 404!
    const crossLink = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${userB.auth.accessToken}`)
      .send({
        type: "SUBSCRIPTION_RENEWAL",
        title: "Cross-user hijack",
        relatedEntityType: "Subscription",
        relatedId: subId,
        dueDate: "2026-12-25",
      });
    expect(crossLink.status).toBe(404);

    const crossGet = await request(ctx.app)
      .get(`/api/v1/reminders/${pastCustom.body.data.id}`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`);
    expect(crossGet.status).toBe(404);

    const crossCancel = await request(ctx.app)
      .post(`/api/v1/reminders/${pastCustom.body.data.id}/cancel`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`);
    expect(crossCancel.status).toBe(404);

    const nonExistentLink = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${userB.auth.accessToken}`)
      .send({
        type: "CC_BILL_DUE",
        title: "Missing stmt",
        relatedEntityType: "CreditCardStatement",
        relatedId: randomUUID(),
        dueDate: "2026-12-25",
      });
    expect(nonExistentLink.status).toBe(404);

    const recRes = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.isHealthy).toBe(true);
    expect(emiId).toBeDefined();
  });

  it("handles EMI foreclosure -> sync -> foreclosure reversal restoration and concurrent same-user foreclosure reversals", async () => {
    const { auth, bankAccount } = await setupUserFixtures("rem-foreclose@example.com");

    // Plan A (3 installments) and Plan B (3 installments)
    const planARes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: bankAccount.id,
        title: "Plan A Foreclose",
        principalPaise: "900000",
        annualInterestBps: 0,
        gstRateBps: 0,
        tenureMonths: 3,
        startDate: "2028-04-01",
        emiDayOfMonth: 1,
      });
    expect(planARes.status).toBe(201);
    const planA = planARes.body.data;

    const planBRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: bankAccount.id,
        title: "Plan B Foreclose",
        principalPaise: "600000",
        annualInterestBps: 0,
        gstRateBps: 0,
        tenureMonths: 3,
        startDate: "2028-04-05",
        emiDayOfMonth: 5,
      });
    expect(planBRes.status).toBe(201);
    const planB = planBRes.body.data;

    // Post full payment on Plan A installment #1, sync to generate all Apr reminders
    const payA1 = await request(ctx.app)
      .post(`/api/v1/emis/${planA.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: "300000" });
    expect(payA1.status).toBe(201);

    const syncInit = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-04-01", windowDays: 45 });
    expect(syncInit.status).toBe(200);

    // Dismiss one Plan A installment #2 reminder (lead 3) and leave lead 0 PENDING; pay+complete inst #1 separately
    const a2RemsRes = await request(ctx.app)
      .get(
        `/api/v1/reminders?relatedEntityType=EmiInstallment&relatedId=${planA.installments[1].id}`,
      )
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(a2RemsRes.body.data).toHaveLength(2);
    const a2Lead3 = (a2RemsRes.body.data as Array<{ id: string; dedupKey: string }>).find((r) =>
      r.dedupKey.endsWith(":3"),
    )!;
    const a2Lead0 = (a2RemsRes.body.data as Array<{ id: string; dedupKey: string }>).find((r) =>
      r.dedupKey.endsWith(":0"),
    )!;
    await request(ctx.app)
      .post(`/api/v1/reminders/${a2Lead3.id}/dismiss`)
      .set("Authorization", `Bearer ${auth.accessToken}`);

    // Foreclose both Plan A and Plan B
    const forecloseA = await request(ctx.app)
      .post(`/api/v1/emis/${planA.id}/foreclose`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ foreclosureFeePaise: "0" });
    expect(forecloseA.status).toBe(201);
    const forecloseAEntryId = forecloseA.body.data.entry.id as string;

    const forecloseB = await request(ctx.app)
      .post(`/api/v1/emis/${planB.id}/foreclose`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ foreclosureFeePaise: "0" });
    expect(forecloseB.status).toBe(201);
    const forecloseBEntryId = forecloseB.body.data.entry.id as string;

    // Run sync while foreclosed -> active reminders on foreclosed installments move to CANCELLED; DISMISSED remains DISMISSED
    const syncWhileForeclosed = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-04-01", windowDays: 45 });
    expect(syncWhileForeclosed.status).toBe(200);
    expect(syncWhileForeclosed.body.data.staleCancelledCount).toBeGreaterThanOrEqual(3);

    const a2Lead0Cancelled = await request(ctx.app)
      .get(`/api/v1/reminders/${a2Lead0.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(a2Lead0Cancelled.body.data.status).toBe("CANCELLED");

    // Concurrently reverse BOTH foreclosures for the same user!
    const [revA, revB] = await Promise.all([
      request(ctx.app)
        .post(`/api/v1/transactions/${forecloseAEntryId}/reverse`)
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({ reason: "Concurrent reverse Plan A" }),
      request(ctx.app)
        .post(`/api/v1/transactions/${forecloseBEntryId}/reverse`)
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({ reason: "Concurrent reverse Plan B" }),
    ]);
    expect(revA.status).toBe(201);
    expect(revB.status).toBe(201);

    // Sync-cancelled reminder on Plan A #2 is restored to PENDING; user DISMISSED stays DISMISSED!
    const a2RemsAfterRev = await request(ctx.app)
      .get(
        `/api/v1/reminders?relatedEntityType=EmiInstallment&relatedId=${planA.installments[1].id}`,
      )
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const byIdA2 = new Map(
      (
        a2RemsAfterRev.body.data as Array<{
          id: string;
          status: string;
          completedAt: string | null;
        }>
      ).map((r) => [r.id, r]),
    );
    expect(byIdA2.get(a2Lead0.id)?.status).toBe("PENDING");
    expect(byIdA2.get(a2Lead0.id)?.completedAt).toBeNull();
    expect(byIdA2.get(a2Lead3.id)?.status).toBe("DISMISSED");

    // Plan B installment #1 reminder also restored cleanly despite concurrent reversal!
    const b1RemsAfterRev = await request(ctx.app)
      .get(
        `/api/v1/reminders?relatedEntityType=EmiInstallment&relatedId=${planB.installments[0].id}`,
      )
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(
      (b1RemsAfterRev.body.data as Array<{ status: string }>).every((r) => r.status === "PENDING"),
    ).toBe(true);

    // Subsequent sync produces 0 duplicates and preserves restored PENDING reminders
    const resyncAfterForecloseRev = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-04-01", windowDays: 45 });
    expect(resyncAfterForecloseRev.status).toBe(200);
    expect(resyncAfterForecloseRev.body.data.createdCount).toBe(0);
  });

  it("handles EMI installment completion/reversal, CC statementCycleDay rescheduling & gen completion, subscription rescheduling, snooze survival & Expo sync contract", async () => {
    const { auth, billsCat, shoppingCat, bankAccount, card } = await setupUserFixtures(
      "rem-contract@example.com",
    );

    // 1. EMI installment full payment -> auto-completed -> payment reversal -> restored PENDING
    const emiRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: bankAccount.id,
        title: "Full Pay Reopen EMI",
        principalPaise: "400000",
        annualInterestBps: 0,
        gstRateBps: 0,
        tenureMonths: 2,
        startDate: "2028-03-01",
        emiDayOfMonth: 1,
      });
    expect(emiRes.status).toBe(201);
    const emi = emiRes.body.data;

    // 2. Credit card purchase & Feb statement generation -> next open cycle closes 2028-03-20
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: shoppingCat.id,
        amountPaise: "100000",
        description: "Feb purchase",
        occurredAt: "2028-02-05T10:00:00.000Z",
      });
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-02-22" });

    // 3. Subscription due 2028-03-05 & manual far-future reminder outside 30-day window
    const subRes = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        name: "Reschedulable Sub",
        amountPaise: "25000",
        cadence: "MONTHLY",
        nextDueDate: "2028-03-05",
        categoryId: billsCat.id,
        bankAccountId: bankAccount.id,
        reminderLeadDays: 2,
      });
    expect(subRes.status).toBe(201);
    const subId = subRes.body.data.id as string;

    const farManual = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        type: "CUSTOM",
        title: "Annual Insurance Review",
        dueDate: "2028-10-15",
      });
    expect(farManual.status).toBe(201);
    const farManualId = farManual.body.data.id as string;

    const overdueManual = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        type: "SALARY_CHECKIN",
        title: "Log Jan Salary",
        dueDate: "2028-02-15",
      });
    expect(overdueManual.status).toBe(201);
    const overdueManualId = overdueManual.body.data.id as string;

    const sync1 = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-02-22", windowDays: 30 });
    expect(sync1.status).toBe(200);
    expect(sync1.body.data.deliveredRemotely).toBe(false);

    // Check Expo payload fields: deep-link metadata, overdue vs future triggers, & out-of-window active preservation
    const schedules1 = sync1.body.data.localNotificationSchedules as Array<{
      reminderId: string;
      notificationId: string;
      type: string;
      relatedEntityType: string | null;
      relatedId: string | null;
      isOverdue: boolean;
      triggerKind: string;
      triggerTimestampMs: number;
      scheduledTriggerTimestampMs: number | null;
    }>;
    const overdueSched = schedules1.find((s) => s.reminderId === overdueManualId)!;
    expect(overdueSched.notificationId).toBe(overdueManualId);
    expect(overdueSched.isOverdue).toBe(true);
    expect(overdueSched.triggerKind).toBe("OVERDUE_IMMEDIATE");
    expect(overdueSched.scheduledTriggerTimestampMs).toBeNull();

    const emiSched = schedules1.find((s) => s.relatedId === emi.installments[0].id)!;
    expect(emiSched.type).toBe("EMI_DUE");
    expect(emiSched.relatedEntityType).toBe("EmiInstallment");
    expect(emiSched.isOverdue).toBe(false);
    expect(emiSched.triggerKind).toBe("SCHEDULED_FUTURE");
    expect(emiSched.scheduledTriggerTimestampMs).toBe(emiSched.triggerTimestampMs);

    // Manual far-future reminder stays PENDING and in activeReminderIds, NOT cancelNotificationIds
    expect(sync1.body.data.activeReminderIds).toContain(farManualId);
    expect(sync1.body.data.cancelNotificationIds).not.toContain(farManualId);

    // 4. Snooze EMI #1 lead=0 reminder & verify snooze survives repeated syncs; also snooze beyond window
    const emi1Rems = await request(ctx.app)
      .get(`/api/v1/reminders?relatedEntityType=EmiInstallment&relatedId=${emi.installments[0].id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const emi1Lead0 = (emi1Rems.body.data as Array<{ id: string; dedupKey: string }>).find((r) =>
      r.dedupKey.endsWith(":0"),
    )!;
    const emi1Lead3 = (emi1Rems.body.data as Array<{ id: string; dedupKey: string }>).find((r) =>
      r.dedupKey.endsWith(":3"),
    )!;
    const snoozedEmi = await request(ctx.app)
      .post(`/api/v1/reminders/${emi1Lead0.id}/snooze`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ snoozeDays: 2 });
    expect(snoozedEmi.status).toBe(200);
    expect(snoozedEmi.body.data.remindAt).toBe("2028-03-03T03:30:00.000Z");

    const syncAfterSnooze = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-02-22", windowDays: 30 });
    expect(syncAfterSnooze.body.data.createdCount).toBe(0);
    const emi1AfterResync = await request(ctx.app)
      .get(`/api/v1/reminders/${emi1Lead0.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(emi1AfterResync.body.data.remindAt).toBe("2028-03-03T03:30:00.000Z");

    // 5. Full EMI installment #1 payment -> sync auto-completes -> payment reversal -> restored PENDING
    const emiFullPay = await request(ctx.app)
      .post(`/api/v1/emis/${emi.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: "200000" });
    expect(emiFullPay.status).toBe(201);
    const emiPayEntryId = emiFullPay.body.data.payment.journalEntryId as string;

    // Also test SENT validation consistency on emi1Lead3 before completion
    const markSent = await request(ctx.app)
      .patch(`/api/v1/reminders/${emi1Lead3.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ status: "SENT" });
    expect(markSent.status).toBe(200);
    expect(markSent.body.data.status).toBe("SENT");

    const syncEmiDone = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-02-22", windowDays: 30 });
    expect(syncEmiDone.body.data.autoCompletedCount).toBe(2);
    expect(syncEmiDone.body.data.cancelNotificationIds).toContain(emi1Lead0.id);
    expect(syncEmiDone.body.data.cancelNotificationIds).toContain(emi1Lead3.id);

    // Reverse EMI installment payment -> both COMPLETED reminders restored to PENDING
    const revEmiPay = await request(ctx.app)
      .post(`/api/v1/transactions/${emiPayEntryId}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Reopen installment reminders" });
    expect(revEmiPay.status).toBe(201);
    const emi1Reopened = await request(ctx.app)
      .get(`/api/v1/reminders?relatedEntityType=EmiInstallment&relatedId=${emi.installments[0].id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(
      (emi1Reopened.body.data as Array<{ status: string }>).every((r) => r.status === "PENDING"),
    ).toBe(true);

    // Terminal -> SENT is rejected with 409 INVALID_REMINDER_TRANSITION
    await request(ctx.app)
      .post(`/api/v1/reminders/${overdueManualId}/complete`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const terminalSentFail = await request(ctx.app)
      .patch(`/api/v1/reminders/${overdueManualId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ status: "SENT" });
    expect(terminalSentFail.status).toBe(409);
    expect(terminalSentFail.body.error.code).toBe("INVALID_REMINDER_TRANSITION");

    // 6. Change CreditCard statementCycleDay (20 -> 25) -> old 2028-03-20 CC_STATEMENT_GEN stale-cancelled; 2028-03-25 generated; DISMISSED preserved
    const ccGenList1 = await request(ctx.app)
      .get("/api/v1/reminders?type=CC_BILL_DUE&limit=50")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const march20GenLead2 = (ccGenList1.body.data as Array<{ id: string; dedupKey: string }>).find(
      (r) => r.dedupKey === `CC_STATEMENT_GEN:${card.id}:2028-03-20:2`,
    )!;
    const march20GenLead0 = (ccGenList1.body.data as Array<{ id: string; dedupKey: string }>).find(
      (r) => r.dedupKey === `CC_STATEMENT_GEN:${card.id}:2028-03-20:0`,
    )!;
    await request(ctx.app)
      .post(`/api/v1/reminders/${march20GenLead2.id}/dismiss`)
      .set("Authorization", `Bearer ${auth.accessToken}`);

    const patchCard = await request(ctx.app)
      .patch(`/api/v1/credit-cards/${card.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ statementCycleDay: 15 });
    expect(patchCard.status).toBe(200);

    // Also reschedule Subscription nextDueDate 2028-03-05 -> 2028-03-18
    const patchSub = await request(ctx.app)
      .patch(`/api/v1/subscriptions/${subId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ nextDueDate: "2028-03-18" });
    expect(patchSub.status).toBe(200);

    const syncResched = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-02-22", windowDays: 40 });
    expect(syncResched.status).toBe(200);
    // 1 CC_STATEMENT_GEN lead0 + 2 SUBSCRIPTION_RENEWAL stale cancelled
    expect(syncResched.body.data.staleCancelledCount).toBeGreaterThanOrEqual(3);
    expect(syncResched.body.data.cancelNotificationIds).toContain(march20GenLead0.id);
    const cancelItems = syncResched.body.data.cancellationItems as Array<{
      reminderId: string;
      status: string;
      type: string;
      relatedEntityType: string | null;
      relatedId: string | null;
    }>;
    expect(cancelItems.find((c) => c.reminderId === march20GenLead0.id)?.status).toBe("CANCELLED");

    const dismissedCheck = await request(ctx.app)
      .get(`/api/v1/reminders/${march20GenLead2.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(dismissedCheck.body.data.status).toBe("DISMISSED");

    // 7. Generate March 2028-03-15 statement -> sync auto-completes 2028-03-15 CC_STATEMENT_GEN & creates Apr cycle gen!
    const genMarch = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/statements/generate`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-03-16" });
    expect(genMarch.status).toBe(200);

    const syncAfterGenMarch = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ asOfDate: "2028-03-16", windowDays: 40 });
    expect(syncAfterGenMarch.status).toBe(200);
    expect(syncAfterGenMarch.body.data.autoCompletedCount).toBeGreaterThanOrEqual(2);

    const ccAfterGen = await request(ctx.app)
      .get("/api/v1/reminders?type=CC_BILL_DUE&limit=100")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const march15Rems = (
      ccAfterGen.body.data as Array<{ dedupKey: string; status: string }>
    ).filter((r) => r.dedupKey?.startsWith(`CC_STATEMENT_GEN:${card.id}:2028-03-15`));
    expect(march15Rems).toHaveLength(2);
    expect(march15Rems.every((r) => r.status === "COMPLETED")).toBe(true);

    const apr15Rems = (ccAfterGen.body.data as Array<{ dedupKey: string; status: string }>).filter(
      (r) => r.dedupKey?.startsWith(`CC_STATEMENT_GEN:${card.id}:2028-04-15`),
    );
    expect(apr15Rems).toHaveLength(2);
    expect(apr15Rems.every((r) => r.status === "PENDING")).toBe(true);

    const subRemsAfter = await request(ctx.app)
      .get(`/api/v1/reminders?relatedEntityType=Subscription&relatedId=${subId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const subStatuses = new Map(
      (subRemsAfter.body.data as Array<{ dueDate: string; status: string }>).map((r) => [
        `${r.dueDate}:${r.status}`,
        true,
      ]),
    );
    expect(subStatuses.get("2028-03-05:CANCELLED")).toBe(true);
    expect(subStatuses.get("2028-03-18:PENDING")).toBe(true);
  });

  it("reconciles >500 inactive reminders via paginated cursors, safe retries, and independent multi-device acknowledgements", async () => {
    const device1 = await registerTestUser(ctx.app, {
      fullName: "Multi Device User",
      email: "rem-cursor@example.com",
    });
    const loginDevice2 = await request(ctx.app).post("/api/v1/auth/login").send({
      email: "rem-cursor@example.com",
      password: "StrongPass123",
      deviceName: "Galaxy Tab S9",
      devicePlatform: "android",
    });
    expect(loginDevice2.status).toBe(200);
    const device2Token = loginDevice2.body.data.accessToken as string;
    const device2SessionId = loginDevice2.body.data.sessionId as string;

    const otherUser = await registerTestUser(ctx.app, {
      fullName: "Other Cursor User",
      email: "rem-cursor-other@example.com",
    });

    // Seed 560 inactive reminders (MIX of CANCELLED / COMPLETED / DISMISSED) so DB trigger assigns sequential cancellationSeq
    const totalInactive = 560;
    const statuses = ["CANCELLED", "COMPLETED", "DISMISSED"] as const;
    const seedRows = Array.from({ length: totalInactive }, (_, idx) => ({
      id: randomUUID(),
      userId: device1.user.id,
      type: "CUSTOM" as const,
      title: `Historical Reminder #${idx + 1}`,
      body: null,
      dueDate: new Date("2028-01-15T00:00:00.000Z"),
      remindAt: new Date("2028-01-15T03:30:00.000Z"),
      status: statuses[idx % statuses.length]!,
      completedAt: idx % 3 === 1 ? new Date("2028-01-15T10:00:00.000Z") : null,
    }));
    await ctx.db.prisma.reminder.createMany({ data: seedRows });

    // Also add 1 active PENDING reminder so we verify active IDs stay unaffected
    const activeRemRes = await request(ctx.app)
      .post("/api/v1/reminders")
      .set("Authorization", `Bearer ${device1.accessToken}`)
      .send({
        type: "CUSTOM",
        title: "Keep Me Scheduled",
        dueDate: "2028-03-01",
      });
    expect(activeRemRes.status).toBe(201);
    const activeRemId = activeRemRes.body.data.id as string;

    // 1. Device 1 syncs with cancellationLimit 200 -> returns first 200, hasMore=true, cancellationsAcknowledged=false
    const d1Sync1 = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${device1.accessToken}`)
      .send({ asOfDate: "2028-02-22", windowDays: 30, cancellationLimit: 200 });
    expect(d1Sync1.status).toBe(200);
    expect(d1Sync1.body.data.activeReminderIds).toContain(activeRemId);
    expect(d1Sync1.body.data.cancelNotificationIds).toHaveLength(200);
    expect(d1Sync1.body.data.cancellationReconciliation).toMatchObject({
      deviceSessionId: device1.sessionId,
      limit: 200,
      returnedCount: 200,
      totalUnacknowledgedCount: 560,
      hasMore: true,
      acknowledgedCursor: null,
      cancellationsAcknowledged: false,
    });
    const page1Cursor = d1Sync1.body.data.cancellationReconciliation.nextCursor as string;
    expect(typeof page1Cursor).toBe("string");

    // 2. Retry BEFORE client ack -> returns exact same 200 items & totalUnacknowledgedCount=560 (never claims ack early!)
    const d1Retry = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${device1.accessToken}`)
      .send({ asOfDate: "2028-02-22", windowDays: 30, cancellationLimit: 200 });
    expect(d1Retry.status).toBe(200);
    expect(d1Retry.body.data.cancelNotificationIds).toEqual(
      d1Sync1.body.data.cancelNotificationIds,
    );
    expect(d1Retry.body.data.cancellationReconciliation.totalUnacknowledgedCount).toBe(560);
    expect(d1Retry.body.data.cancellationReconciliation.cancellationsAcknowledged).toBe(false);

    // 3. Stateless pagination via GET /cancellations traverses all 560 items without acknowledging yet
    const collectedIds = new Set<string>(d1Sync1.body.data.cancelNotificationIds as string[]);
    const page2Res = await request(ctx.app)
      .get(`/api/v1/reminders/cancellations?cursor=${encodeURIComponent(page1Cursor)}&limit=200`)
      .set("Authorization", `Bearer ${device1.accessToken}`);
    expect(page2Res.status).toBe(200);
    expect(page2Res.body.data.cancelNotificationIds).toHaveLength(200);
    expect(page2Res.body.data.cancellationReconciliation.hasMore).toBe(true);
    expect(page2Res.body.data.cancellationReconciliation.cancellationsAcknowledged).toBe(false);
    for (const id of page2Res.body.data.cancelNotificationIds as string[]) {
      collectedIds.add(id);
    }
    const page2Cursor = page2Res.body.data.cancellationReconciliation.nextCursor as string;

    const page3Res = await request(ctx.app)
      .get(`/api/v1/reminders/cancellations?cursor=${encodeURIComponent(page2Cursor)}&limit=200`)
      .set("Authorization", `Bearer ${device1.accessToken}`);
    expect(page3Res.status).toBe(200);
    expect(page3Res.body.data.cancelNotificationIds).toHaveLength(160);
    expect(page3Res.body.data.cancellationReconciliation.hasMore).toBe(false);
    expect(page3Res.body.data.cancellationReconciliation.cancellationsAcknowledged).toBe(false);
    for (const id of page3Res.body.data.cancelNotificationIds as string[]) {
      collectedIds.add(id);
    }
    const page3Cursor = page3Res.body.data.cancellationReconciliation.nextCursor as string;
    expect(collectedIds.size).toBe(560);
    for (const row of seedRows) {
      expect(collectedIds.has(row.id)).toBe(true);
    }

    // 4. Device 1 explicitly acks page 1 -> subsequent sync omits items 1..200 and starts at 201..400
    const ack1 = await request(ctx.app)
      .post("/api/v1/reminders/cancellations/ack")
      .set("Authorization", `Bearer ${device1.accessToken}`)
      .send({ cursor: page1Cursor });
    expect(ack1.status).toBe(200);
    expect(ack1.body.data.advanced).toBe(true);
    expect(ack1.body.data.remainingUnacknowledgedCount).toBe(360);

    const d1AfterAck1 = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${device1.accessToken}`)
      .send({ asOfDate: "2028-02-22", windowDays: 30, cancellationLimit: 200 });
    expect(d1AfterAck1.status).toBe(200);
    expect(d1AfterAck1.body.data.cancelNotificationIds).toEqual(
      page2Res.body.data.cancelNotificationIds,
    );
    expect(d1AfterAck1.body.data.cancellationReconciliation.totalUnacknowledgedCount).toBe(360);
    expect(d1AfterAck1.body.data.cancellationReconciliation.acknowledgedCursor).toBe(page1Cursor);

    // 5. Device 1 acks final page 3; stale replay of page1Cursor must NOT roll cursor back
    const ack3 = await request(ctx.app)
      .post("/api/v1/reminders/cancellations/ack")
      .set("Authorization", `Bearer ${device1.accessToken}`)
      .send({ cursor: page3Cursor });
    expect(ack3.status).toBe(200);
    expect(ack3.body.data.advanced).toBe(true);
    expect(ack3.body.data.remainingUnacknowledgedCount).toBe(0);

    const staleAckReplay = await request(ctx.app)
      .post("/api/v1/reminders/cancellations/ack")
      .set("Authorization", `Bearer ${device1.accessToken}`)
      .send({ cursor: page1Cursor });
    expect(staleAckReplay.status).toBe(200);
    expect(staleAckReplay.body.data.advanced).toBe(false);
    expect(staleAckReplay.body.data.acknowledgedCursor).toBe(page3Cursor);
    expect(staleAckReplay.body.data.remainingUnacknowledgedCount).toBe(0);

    const d1CaughtUp = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${device1.accessToken}`)
      .send({ asOfDate: "2028-02-22", windowDays: 30, cancellationLimit: 200 });
    expect(d1CaughtUp.status).toBe(200);
    expect(d1CaughtUp.body.data.cancelNotificationIds).toEqual([]);
    expect(d1CaughtUp.body.data.cancellationItems).toEqual([]);
    expect(d1CaughtUp.body.data.cancellationReconciliation).toMatchObject({
      hasMore: false,
      nextCursor: null,
      totalUnacknowledgedCount: 0,
      acknowledgedCursor: page3Cursor,
      cancellationsAcknowledged: true,
    });

    // 6. Device 2 (independent session of same user) still receives all 560 unacknowledged items!
    const d2Sync1 = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${device2Token}`)
      .send({ asOfDate: "2028-02-22", windowDays: 30, cancellationLimit: 300 });
    expect(d2Sync1.status).toBe(200);
    expect(d2Sync1.body.data.cancelNotificationIds).toHaveLength(300);
    expect(d2Sync1.body.data.cancellationReconciliation).toMatchObject({
      deviceSessionId: device2SessionId,
      totalUnacknowledgedCount: 560,
      hasMore: true,
      acknowledgedCursor: null,
      cancellationsAcknowledged: false,
    });

    // Concurrent Device 2 sync + ack + page check executes safely
    const d2SyncPage2 = await request(ctx.app)
      .post("/api/v1/reminders/sync")
      .set("Authorization", `Bearer ${device2Token}`)
      .send({
        asOfDate: "2028-02-22",
        windowDays: 30,
        cancellationCursor: d2Sync1.body.data.cancellationReconciliation.nextCursor as string,
        cancellationLimit: 300,
      });
    expect(d2SyncPage2.status).toBe(200);
    expect(d2SyncPage2.body.data.cancelNotificationIds).toHaveLength(260);
    expect(d2SyncPage2.body.data.cancellationReconciliation.hasMore).toBe(false);

    const [d2AckRes, d2ConcurrentSync] = await Promise.all([
      request(ctx.app)
        .post("/api/v1/reminders/cancellations/ack")
        .set("Authorization", `Bearer ${device2Token}`)
        .send({ cursor: d2SyncPage2.body.data.cancellationReconciliation.nextCursor as string }),
      request(ctx.app)
        .post("/api/v1/reminders/sync")
        .set("Authorization", `Bearer ${device2Token}`)
        .send({ asOfDate: "2028-02-22", windowDays: 30 }),
    ]);
    expect(d2AckRes.status).toBe(200);
    expect(d2ConcurrentSync.status).toBe(200);

    const d2CaughtUp = await request(ctx.app)
      .get("/api/v1/reminders/cancellations")
      .set("Authorization", `Bearer ${device2Token}`);
    expect(d2CaughtUp.status).toBe(200);
    expect(d2CaughtUp.body.data.cancelNotificationIds).toEqual([]);
    expect(d2CaughtUp.body.data.cancellationReconciliation.cancellationsAcknowledged).toBe(true);

    // 7. New cancellation event after catch-up (dismiss activeRemId) is delivered once to BOTH devices!
    const dismissActive = await request(ctx.app)
      .post(`/api/v1/reminders/${activeRemId}/dismiss`)
      .set("Authorization", `Bearer ${device1.accessToken}`);
    expect(dismissActive.status).toBe(200);

    const [d1Delta, d2Delta] = await Promise.all([
      request(ctx.app)
        .get("/api/v1/reminders/cancellations")
        .set("Authorization", `Bearer ${device1.accessToken}`),
      request(ctx.app)
        .get("/api/v1/reminders/cancellations")
        .set("Authorization", `Bearer ${device2Token}`),
    ]);
    expect(d1Delta.body.data.cancelNotificationIds).toEqual([activeRemId]);
    expect(d2Delta.body.data.cancelNotificationIds).toEqual([activeRemId]);

    // 8. Malformed or cross-tenant cursor is rejected with 400 VALIDATION_ERROR
    const badCursor = await request(ctx.app)
      .get("/api/v1/reminders/cancellations?cursor=not-a-valid-cursor")
      .set("Authorization", `Bearer ${device1.accessToken}`);
    expect(badCursor.status).toBe(400);
    expect(badCursor.body.error.code).toBe("VALIDATION_ERROR");

    const crossTenantAck = await request(ctx.app)
      .post("/api/v1/reminders/cancellations/ack")
      .set("Authorization", `Bearer ${otherUser.accessToken}`)
      .send({ cursor: page3Cursor });
    expect(crossTenantAck.status).toBe(400);
    expect(crossTenantAck.body.error.code).toBe("VALIDATION_ERROR");
  });
});
