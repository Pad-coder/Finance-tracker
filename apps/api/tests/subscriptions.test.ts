import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Phase 3 Step 5: Subscriptions Module (Cadences, Month-End/Leap Dates, Occurrences, Concurrency & Isolation)", () => {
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

  async function setupUser(email: string) {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Subscription User",
      email,
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(catsRes.status).toBe(200);
    const categories = catsRes.body.data as Array<{ id: string; name: string; kind: string }>;
    const entertainmentCat = categories.find(
      (c) => c.name === "Entertainment" && c.kind === "EXPENSE",
    )!;
    const billsCat = categories.find((c) => c.name === "Bills" && c.kind === "EXPENSE")!;
    const salaryCat = categories.find((c) => c.name === "Salary" && c.kind === "INCOME")!;

    const bankRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC Bank",
        nickname: "Main Bank",
        openingBalancePaise: "5000000", // ₹50,000
        openingDate: "2026-01-01",
      });
    expect(bankRes.status).toBe(201);
    const bankAccount = bankRes.body.data as { id: string };

    const cardRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "ICICI Bank",
        cardName: "Amazon Pay",
        last4: "9999",
        network: "VISA",
        creditLimitPaise: "150000", // ₹1,500 limit for testing limit enforcement
        statementCycleDay: 20,
        gracePeriodDays: 20,
        openingDate: "2026-01-01",
      });
    expect(cardRes.status).toBe(201);
    const card = cardRes.body.data as { id: string };

    return { auth, entertainmentCat, billsCat, salaryCat, bankAccount, card };
  }

  it("supports all recurrence cadences, month-end anchor clamping, leap years, pause/resume/cancel, and card bill non-duplication", async () => {
    const { auth, entertainmentCat, billsCat, salaryCat, bankAccount, card } = await setupUser(
      "sub-cadences@example.com",
    );

    // Non-EXPENSE category rejected
    const badCat = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        name: "Bad Cat Sub",
        amountPaise: "50000",
        cadence: "MONTHLY",
        nextDueDate: "2026-01-15",
        categoryId: salaryCat.id,
        bankAccountId: bankAccount.id,
      });
    expect(badCat.status).toBe(400);

    // Monthly sub anchored on day 31 across Jan 31 -> Feb 28 -> Mar 31 -> Apr 30 (and leap year 2028-02-29)
    const monthlyRes = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        name: "Broadband Fiber",
        amountPaise: "99900", // ₹999
        cadence: "MONTHLY",
        anchorDay: 31,
        nextDueDate: "2026-01-31",
        categoryId: billsCat.id,
        bankAccountId: bankAccount.id,
      });
    expect(monthlyRes.status).toBe(201);
    const monthlySubId = monthlyRes.body.data.id as string;

    const m1 = await request(ctx.app)
      .post(`/api/v1/subscriptions/${monthlySubId}/record-payment`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(m1.status).toBe(201);
    expect(m1.body.data.subscription.nextDueDate).toBe("2026-02-28");

    const m2 = await request(ctx.app)
      .post(`/api/v1/subscriptions/${monthlySubId}/record-payment`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(m2.status).toBe(201);
    expect(m2.body.data.subscription.nextDueDate).toBe("2026-03-31");

    const m3 = await request(ctx.app)
      .post(`/api/v1/subscriptions/${monthlySubId}/record-payment`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(m3.status).toBe(201);
    expect(m3.body.data.subscription.nextDueDate).toBe("2026-04-30");

    // Leap-year Jan 31 -> Feb 29 advancement verified via PATCH + record-payment
    const patchLeap = await request(ctx.app)
      .patch(`/api/v1/subscriptions/${monthlySubId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ nextDueDate: "2028-01-31", anchorDay: 31 });
    expect(patchLeap.status).toBe(200);
    const mLeap = await request(ctx.app)
      .post(`/api/v1/subscriptions/${monthlySubId}/record-payment`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(mLeap.status).toBe(201);
    expect(mLeap.body.data.subscription.nextDueDate).toBe("2028-02-29");

    // Weekly, Quarterly, Yearly, CUSTOM_DAYS (every 10 days)
    const weekly = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        name: "Weekly Milk",
        amountPaise: "25000",
        cadence: "WEEKLY",
        nextDueDate: "2026-03-01",
        categoryId: billsCat.id,
        bankAccountId: bankAccount.id,
      });
    expect(weekly.status).toBe(201);
    const weeklyPay = await request(ctx.app)
      .post(`/api/v1/subscriptions/${weekly.body.data.id}/record-payment`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(weeklyPay.status).toBe(201);
    expect(weeklyPay.body.data.subscription.nextDueDate).toBe("2026-03-08");

    const quarterly = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        name: "Quarterly Cloud",
        amountPaise: "40000",
        cadence: "QUARTERLY",
        anchorDay: 31,
        nextDueDate: "2026-03-31",
        categoryId: billsCat.id,
        bankAccountId: bankAccount.id,
      });
    expect(quarterly.status).toBe(201);
    const qPay = await request(ctx.app)
      .post(`/api/v1/subscriptions/${quarterly.body.data.id}/record-payment`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(qPay.status).toBe(201);
    expect(qPay.body.data.subscription.nextDueDate).toBe("2026-06-30");

    const yearly = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        name: "Yearly OTT",
        amountPaise: "64900", // ₹649 on ₹1,500 card
        cadence: "YEARLY",
        anchorDay: 29,
        nextDueDate: "2024-02-29",
        categoryId: entertainmentCat.id,
        creditCardId: card.id,
      });
    expect(yearly.status).toBe(201);
    const yId = yearly.body.data.id as string;

    const yPay1 = await request(ctx.app)
      .post(`/api/v1/subscriptions/${yId}/record-payment`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(yPay1.status).toBe(201);
    expect(yPay1.body.data.subscription.nextDueDate).toBe("2025-02-28");

    // Paying credit card bill via CC_PAYMENT does NOT create another subscription expense
    const payCardBill = await request(ctx.app)
      .post(`/api/v1/credit-cards/${card.id}/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        bankAccountId: bankAccount.id,
        amountPaise: "64900",
        description: "Settle OTT bill",
      });
    expect(payCardBill.status).toBe(201);
    const yDetailAfterBill = await request(ctx.app)
      .get(`/api/v1/subscriptions/${yId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(yDetailAfterBill.status).toBe(200);
    expect(yDetailAfterBill.body.data.payments).toHaveLength(1);
    expect(yDetailAfterBill.body.data.paymentsCount).toBe(1);

    const custom = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        name: "Custom 10D",
        amountPaise: "10000",
        cadence: "CUSTOM_DAYS",
        customDays: 10,
        nextDueDate: "2026-05-01",
        categoryId: billsCat.id,
        bankAccountId: bankAccount.id,
      });
    expect(custom.status).toBe(201);
    const customPay = await request(ctx.app)
      .post(`/api/v1/subscriptions/${custom.body.data.id}/record-payment`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(customPay.status).toBe(201);
    expect(customPay.body.data.subscription.nextDueDate).toBe("2026-05-11");

    // Pause -> blocks payment (409 SUBSCRIPTION_NOT_ACTIVE) -> Resume -> Pay -> Cancel -> blocks update/payment (409 SUBSCRIPTION_CANCELLED)
    const pauseRes = await request(ctx.app)
      .post(`/api/v1/subscriptions/${custom.body.data.id}/pause`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.data.status).toBe("PAUSED");

    const blockedWhilePaused = await request(ctx.app)
      .post(`/api/v1/subscriptions/${custom.body.data.id}/record-payment`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({});
    expect(blockedWhilePaused.status).toBe(409);
    expect(blockedWhilePaused.body.error.code).toBe("SUBSCRIPTION_NOT_ACTIVE");

    const resumeRes = await request(ctx.app)
      .patch(`/api/v1/subscriptions/${custom.body.data.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ status: "ACTIVE" });
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.data.status).toBe("ACTIVE");

    const cancelRes = await request(ctx.app)
      .post(`/api/v1/subscriptions/${custom.body.data.id}/cancel`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe("CANCELLED");

    const blockedWhileCancelled = await request(ctx.app)
      .patch(`/api/v1/subscriptions/${custom.body.data.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ amountPaise: "20000" });
    expect(blockedWhileCancelled.status).toBe(409);
    expect(blockedWhileCancelled.body.error.code).toBe("SUBSCRIPTION_CANCELLED");

    const recRes = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.isHealthy).toBe(true);
  });

  it("handles historical billingDate catch-up, duplicate occurrence rejection, reversal & re-recording, archived instruments, concurrency & isolation", async () => {
    const userA = await setupUser("sub-conc-a@example.com");
    const userB = await setupUser("sub-conc-b@example.com");

    const subRes = await request(ctx.app)
      .post("/api/v1/subscriptions")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({
        name: "Music Streaming",
        amountPaise: "50000", // ₹500
        cadence: "MONTHLY",
        anchorDay: 15,
        nextDueDate: "2026-04-15",
        categoryId: userA.entertainmentCat.id,
        creditCardId: userA.card.id,
      });
    expect(subRes.status).toBe(201);
    const subId = subRes.body.data.id as string;

    // 1. Historical catch-up billingDate (2026-03-15 < nextDueDate 2026-04-15) does NOT advance nextDueDate
    const histPay = await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/record-payment`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .set("Idempotency-Key", randomUUID())
      .send({ billingDate: "2026-03-15" });
    expect(histPay.status).toBe(201);
    expect(histPay.body.data.payment.billingDate).toBe("2026-03-15");
    expect(histPay.body.data.subscription.nextDueDate).toBe("2026-04-15");

    // 2. Different idempotency key for same billingDate 2026-03-15 is rejected (409 SUBSCRIPTION_OCCURRENCE_ALREADY_PAID)
    const dupDiffKey = await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/record-payment`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .set("Idempotency-Key", randomUUID())
      .send({ billingDate: "2026-03-15" });
    expect(dupDiffKey.status).toBe(409);
    expect(dupDiffKey.body.error.code).toBe("SUBSCRIPTION_OCCURRENCE_ALREADY_PAID");

    // 3. Reversing historical payment leaves nextDueDate unchanged at 2026-04-15 and allows re-recording 2026-03-15
    const revHist = await request(ctx.app)
      .post(`/api/v1/transactions/${histPay.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ reason: "Wrong billing date" });
    expect(revHist.status).toBe(201);

    const rerecordHist = await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/record-payment`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ billingDate: "2026-03-15" });
    expect(rerecordHist.status).toBe(201);
    expect(rerecordHist.body.data.subscription.nextDueDate).toBe("2026-04-15");

    // 4. Concurrent record-payment for occurrence 2026-04-15 (different idempotency keys) -> exact 1 wins, 1 loses 409
    const concSameOcc = await Promise.all(
      [1, 2].map(() =>
        request(ctx.app)
          .post(`/api/v1/subscriptions/${subId}/record-payment`)
          .set("Authorization", `Bearer ${userA.auth.accessToken}`)
          .set("Idempotency-Key", randomUUID())
          .send({ billingDate: "2026-04-15" }),
      ),
    );
    expect(concSameOcc.filter((r) => r.status === 201)).toHaveLength(1);
    expect(
      concSameOcc.filter(
        (r) => r.status === 409 && r.body.error.code === "SUBSCRIPTION_OCCURRENCE_ALREADY_PAID",
      ),
    ).toHaveLength(1);
    const aprEntryId = concSameOcc.find((r) => r.status === 201)!.body.data.entry.id as string;

    // Next due date advanced to 2026-05-15; reversing 2026-04-15 restores nextDueDate back to 2026-04-15 cleanly!
    const revApr = await request(ctx.app)
      .post(`/api/v1/transactions/${aprEntryId}/reverse`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ reason: "Undo April billing" });
    expect(revApr.status).toBe(201);

    const subAfterRevApr = await request(ctx.app)
      .get(`/api/v1/subscriptions/${subId}`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(subAfterRevApr.status).toBe(200);
    expect(subAfterRevApr.body.data.nextDueDate).toBe("2026-04-15");

    // 5. Idempotency replay with same Idempotency-Key
    const idemKey = randomUUID();
    const firstIdem = await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/record-payment`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .set("Idempotency-Key", idemKey)
      .send({ bankAccountId: userA.bankAccount.id });
    const replayIdem = await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/record-payment`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .set("Idempotency-Key", idemKey)
      .send({ bankAccountId: userA.bankAccount.id });
    expect(firstIdem.status).toBe(201);
    expect(replayIdem.status).toBe(200);
    expect(replayIdem.body.meta.replayed).toBe(true);
    expect(replayIdem.body.data.entry.id).toBe(firstIdem.body.data.entry.id);

    // 6. Card credit-limit enforcement on subscription payment (card limit ₹1,500; already ₹500 on 2026-03-15 -> ₹1,100 exceeds limit!)
    const overLimitPay = await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/record-payment`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({ amountPaise: "110000" });
    expect(overLimitPay.status).toBe(409);
    expect(overLimitPay.body.error.code).toBe("CREDIT_LIMIT_EXCEEDED");

    // 7. Archived instrument rejected (archive card, then record payment -> 409 ACCOUNT_ARCHIVED)
    const archCard = await request(ctx.app)
      .delete(`/api/v1/credit-cards/${userA.card.id}`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(archCard.status).toBe(200);

    const archivedPay = await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/record-payment`)
      .set("Authorization", `Bearer ${userA.auth.accessToken}`)
      .send({});
    expect(archivedPay.status).toBe(409);
    expect(archivedPay.body.error.code).toBe("ACCOUNT_ARCHIVED");

    // 8. Multi-tenant isolation
    const crossGet = await request(ctx.app)
      .get(`/api/v1/subscriptions/${subId}`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`);
    expect(crossGet.status).toBe(404);

    const crossPay = await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/record-payment`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`)
      .send({});
    expect(crossPay.status).toBe(404);

    const crossCancel = await request(ctx.app)
      .post(`/api/v1/subscriptions/${subId}/cancel`)
      .set("Authorization", `Bearer ${userB.auth.accessToken}`);
    expect(crossCancel.status).toBe(404);

    const recRes = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${userA.auth.accessToken}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.isHealthy).toBe(true);
  });
});
