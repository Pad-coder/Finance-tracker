import { paiseToString, parseBankSms } from "@rupee-ledger/shared";
import request from "supertest";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { createDatabase } from "../src/database/prisma.js";
import { cleanTestDatabase } from "./helpers/test-db.js";

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://rupee:rupee_dev_password@localhost:5432/rupee_ledger_test?schema=public";

const env = loadEnv({
  NODE_ENV: "test",
  DATABASE_URL: TEST_DB_URL,
  JWT_ACCESS_SECRET: "test_secret_at_least_32_characters_long_123456",
});

const db = createDatabase(TEST_DB_URL);
const app = createApp({ prisma: db.prisma, pool: db.pool, env, importsRateLimitMax: 200 });

async function registerUser(email: string, fullName: string) {
  const res = await request(app).post("/api/v1/auth/register").send({
    fullName,
    email,
    password: "Password123!",
  });
  expect(res.status).toBe(201);
  return {
    token: res.body.data.accessToken as string,
    userId: res.body.data.user.id as string,
  };
}

function buildApiSmsItem(body: string, senderId: string | null, requireDltSender = false) {
  const parsed = parseBankSms({
    body,
    senderId,
    occurredAt: new Date("2026-12-20T06:00:00.000Z"),
    requireDltSender,
  });
  expect(parsed.status).toBe("PARSED");
  if (parsed.status !== "PARSED") throw new Error("Expected PARSED SMS");
  const c = parsed.candidate;
  return {
    sourceType: "ANDROID_SMS" as const,
    senderId: c.senderId,
    detectedKind: c.detectedKind,
    eventType: c.eventType,
    possibleEventTypes: c.possibleEventTypes,
    amountPaise: paiseToString(c.amountPaise),
    accountLast4: c.accountLast4,
    sourceAccountLast4: c.sourceAccountLast4,
    destinationAccountLast4: c.destinationAccountLast4,
    ambiguousCardSuffixes: c.ambiguousCardSuffixes,
    bankCode: c.bankCode,
    bankName: c.bankName,
    cardProductName: c.cardProductName,
    merchant: c.merchant,
    normalizedMerchant: c.normalizedMerchant,
    merchantKind: c.merchantKind,
    isOpaqueMerchant: c.isOpaqueMerchant,
    suggestedCategoryName: c.suggestedCategoryName,
    suggestedCategoryReason: c.suggestedCategoryReason,
    reviewReason: c.reviewReason,
    needsReview: c.needsReview,
    isCardInstrument: c.isCardInstrument,
    referenceNumber: c.referenceNumber,
    occurredAt: c.occurredAt.toISOString(),
    confidenceScore: c.confidenceScore,
  };
}

describe("Phase 3: SMS Card Intelligence, Discovered Cards, Learned Rules & Ownership Resolution", () => {
  beforeAll(async () => {
    await db.prisma.$connect();
  });

  beforeEach(async () => {
    await cleanTestDatabase(db);
  });

  it("handles all 5 reference SMS fixtures end-to-end: CUB transfer vs unknown credit, ICICI & HDFC Pixel Go discovery/disambiguation, VPA learning, and ledger/analytics accuracy", async () => {
    const user = await registerUser("smsintel1@example.com", "Intel User");

    // Register CUB 6432 and destination account 7853 (note: 6149 NOT registered yet)
    const cubMain = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        accountType: "SAVINGS",
        bankName: "City Union Bank",
        nickname: "CUB Main",
        last4: "6432",
        openingBalancePaise: "2500000", // ₹25,000
      });
    expect(cubMain.status).toBe(201);
    const cubMainId = cubMain.body.data.id as string;

    const cubDest = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        accountType: "SAVINGS",
        bankName: "City Union Bank",
        nickname: "CUB Reserve",
        last4: "7853",
        openingBalancePaise: "100000",
      });
    expect(cubDest.status).toBe(201);
    const cubDestId = cubDest.body.data.id as string;

    // Also create a BankAccount ending in 9859 AND two HDFC cards (Pixel Go 9859 will be discovered later, Millennia 9859 exists!)
    // Proves card SMS never falsely matches BankAccount 9859 and disambiguates same-last4 cards by cardProductName.
    await request(app).post("/api/v1/accounts").set("Authorization", `Bearer ${user.token}`).send({
      accountType: "SAVINGS",
      bankName: "HDFC Bank",
      nickname: "HDFC SameLast4",
      last4: "9859",
      openingBalancePaise: "100000",
    });

    await request(app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        issuerBank: "HDFC Bank",
        cardName: "Millennia",
        last4: "9859",
        creditLimitPaise: "5000000",
        statementCycleDay: 15,
      });

    const catsRes = await request(app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${user.token}`);
    const categories = catsRes.body.data as Array<{ id: string; name: string; kind: string }>;
    const groceriesCat = categories.find((c) => c.name === "Groceries" && c.kind === "EXPENSE")!;
    const salaryCat = categories.find((c) => c.name === "Other Income" && c.kind === "INCOME")!;

    // Ingest all 5 authoritative SMS fixtures via real parseBankSms -> POST /api/v1/imports/sms/batch
    const fix1 = buildApiSmsItem(
      "Your a/c no. XXXXXXXX6432 is credited for Rs.1.00 on 20-12-2026 and debited from a/c no. XXXXXXXX6149 (UPI Ref no 635404658701) -CUB",
      null,
    );
    const fix2 = buildApiSmsItem(
      "Your a/c no. XXXXXXXX6432 is debited for Rs.19000.00 on 19-12-2026 and credited to a/c no. XXXXXXXX7853 (UPI Ref no 671909365625)",
      "AD-CUBBNK",
      true,
    );
    const fix3 = buildApiSmsItem(
      "ICICI Bank Credit Card XX8002 debited for INR 81.00 on 20-Dec-26 for UPI-672059972229-JJ Store. To dispute call 18001080/SMS BLOCK 8002 to 9215676766",
      "VK-ICICIC",
      true,
    );
    const fix4 = buildApiSmsItem(
      "A transaction of Rs. 46.00 was made using your HDFC Bank Pixel Go Credit Card at vyapar.175693334206@hdfcbank via UPI 131962075396 on 28/10/26 at 06:18. Not you? Block your Card: https://1.hdfc.bank.in/HDFCBK/s/gnaW7JdY or SMS BLOCKPCC 9859 to 8433642286",
      "AD-HDFCCC",
      true,
    );
    const fix5 = buildApiSmsItem(
      "A transaction of Rs. 20000.00 was made using your HDFC Bank Pixel Go Credit Card at 9843094793m@pnb via UPI 131536002542 on 19/10/26 at 13:12. Not you? Block your Card: https://1.hdfc.bank.in/HDFCBK/s/bZv2Eq3A or SMS BLOCKPCC 9859 to 8433642286",
      "AD-HDFCCC",
      true,
    );

    const batchRes = await request(app)
      .post("/api/v1/imports/sms/batch")
      .set("Authorization", `Bearer ${user.token}`)
      .set("Idempotency-Key", "00000000-0000-4000-8000-000000000101")
      .send({ candidates: [fix1, fix2, fix3, fix4, fix5] });

    expect(batchRes.status).toBe(201);
    const cands = batchRes.body.data.candidates as Array<Record<string, unknown>>;
    const discovered = batchRes.body.data.discoveredCards as Array<Record<string, unknown>>;
    expect(cands).toHaveLength(5);

    // Zero confirmed CreditCard rows auto-created, 2 DiscoveredCardCandidates staged (ICICI 8002 + HDFC Pixel Go 9859)
    expect(discovered).toHaveLength(2);
    const discIcici = discovered.find((d) => d.last4 === "8002") as {
      id: string;
      cardProductName: string | null;
      detectionCount: number;
      last4: string;
    };
    const discPixelGo = discovered.find((d) => d.last4 === "9859") as {
      id: string;
      cardProductName: string | null;
      detectionCount: number;
      last4: string;
    };
    expect(discPixelGo.cardProductName).toBe("Pixel Go");
    expect(discPixelGo.detectionCount).toBe(2);

    const [c1, c2, c3, c4, c5] = cands as Array<{
      id: string;
      status: string;
      detectedKind: string | null;
      detectedEventType: string;
      matchedBankAccountId: string | null;
      toBankAccountId: string | null;
      matchedCreditCardId: string | null;
      discoveredCardId: string | null;
      suggestedCategoryId: string | null;
      normalizedMerchant: string | null;
      isOpaqueMerchant: boolean;
      reviewReason: string | null;
    }>;

    // Fixture 1 (6149 unknown): persisted cleanly as UNKNOWN + NEEDS_REVIEW (cannot confirm as-is)
    expect(c1.status).toBe("NEEDS_REVIEW");
    expect(c1.detectedKind).toBeNull();
    expect(c1.detectedEventType).toBe("UNKNOWN");
    expect(c1.reviewReason).toBe("SOURCE_ACCOUNT_OWNERSHIP_UNKNOWN");
    expect(c1.suggestedCategoryId).toBeNull();

    const failConfirmUnknown = await request(app)
      .post(`/api/v1/imports/candidates/${c1.id}/confirm`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    expect(failConfirmUnknown.status).toBe(400);

    // Classify Fixture 1 explicitly as INCOME and confirm
    const confirmC1 = await request(app)
      .post(`/api/v1/imports/candidates/${c1.id}/confirm`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        eventType: "INCOME",
        bankAccountId: cubMainId,
        categoryId: salaryCat.id,
        description: "CUB Credit from XX6149",
      });
    expect(confirmC1.status).toBe(201);

    // Fixture 2: CUB transfer matched source 6432 and destination 7853; confirming creates TRANSFER (zero expenses!)
    expect(c2.detectedEventType).toBe("ACCOUNT_TRANSFER");
    expect(c2.detectedKind).toBe("TRANSFER");
    expect(c2.matchedBankAccountId).toBe(cubMainId);
    expect(c2.toBankAccountId).toBe(cubDestId);
    const confirmC2 = await request(app)
      .post(`/api/v1/imports/candidates/${c2.id}/confirm`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({ description: "Transfer to Reserve" });
    expect(confirmC2.status).toBe(201);
    expect(confirmC2.body.data.transaction.kind).toBe("TRANSFER");

    // Fixture 3, 4, 5 matched NO BankAccount (even 9859!), flagged discovered cards
    expect(c3.matchedBankAccountId).toBeNull();
    expect(c3.discoveredCardId).toBe(discIcici.id);
    expect(c4.matchedBankAccountId).toBeNull();
    expect(c4.matchedCreditCardId).toBeNull(); // Millennia 9859 was NOT mis-matched for Pixel Go 9859!
    expect(c4.discoveredCardId).toBe(discPixelGo.id);
    expect(c4.normalizedMerchant).toBe("vpa:vyapar.175693334206@hdfcbank");
    expect(c4.isOpaqueMerchant).toBe(true);
    expect(c5.discoveredCardId).toBe(discPixelGo.id);

    // Approve both discovered cards -> back-links pending candidates c3, c4, c5 automatically
    const approveIcici = await request(app)
      .post(`/api/v1/imports/discovered-cards/${discIcici.id}/approve`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        cardName: "ICICI Platinum",
        creditLimitPaise: "10000000",
        statementCycleDay: 20,
      });
    expect(approveIcici.status).toBe(201);

    const approvePixel = await request(app)
      .post(`/api/v1/imports/discovered-cards/${discPixelGo.id}/approve`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        cardName: "Pixel Go",
        creditLimitPaise: "10000000",
        statementCycleDay: 10,
      });
    expect(approvePixel.status).toBe(201);
    const pixelCardId = approvePixel.body.data.creditCard.id as string;

    // Verify back-link and confirm Fixture 4 with corrected category (Groceries) -> teaches MerchantCategoryRule!
    const afterBacklink = await request(app)
      .get("/api/v1/imports/candidates")
      .set("Authorization", `Bearer ${user.token}`);
    const refetchedC4 = (
      afterBacklink.body.data as Array<{ id: string; matchedCreditCardId: string | null }>
    ).find((x) => x.id === c4.id)!;
    expect(refetchedC4.matchedCreditCardId).toBe(pixelCardId);

    const confirmC4 = await request(app)
      .post(`/api/v1/imports/candidates/${c4.id}/confirm`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        eventType: "CREDIT_CARD_PURCHASE",
        categoryId: groceriesCat.id,
        description: "Pixel Go VPA Store",
      });
    expect(confirmC4.status).toBe(201);

    // Check learned rule exists & repeat SMS for vyapar.175693334206@hdfcbank auto-suggests Groceries!
    const rulesRes = await request(app)
      .get("/api/v1/imports/category-rules")
      .set("Authorization", `Bearer ${user.token}`);
    expect(rulesRes.status).toBe(200);
    expect(rulesRes.body.data).toHaveLength(1);
    expect(rulesRes.body.data[0].normalizedMerchant).toBe("vpa:vyapar.175693334206@hdfcbank");
    expect(rulesRes.body.data[0].categoryId).toBe(groceriesCat.id);

    const repeatVpa = buildApiSmsItem(
      "A transaction of Rs. 99.00 was made using your HDFC Bank Pixel Go Credit Card at vyapar.175693334206@hdfcbank via UPI 999888777666 on 20/12/26 at 09:00. Not you? Block your Card: https://1.hdfc.bank.in/HDFCBK/s/test or SMS BLOCKPCC 9859 to 8433642286",
      "AD-HDFCCC",
      true,
    );
    const repeatRes = await request(app)
      .post("/api/v1/imports/sms/batch")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ candidates: [repeatVpa] });
    expect(repeatRes.status).toBe(201);
    expect(repeatRes.body.data.candidates[0].suggestedCategoryId).toBe(groceriesCat.id);
    expect(repeatRes.body.data.candidates[0].matchedCreditCardId).toBe(pixelCardId);

    // Confirm c3 (₹81) and c5 (₹20,000)
    expect(
      (
        await request(app)
          .post(`/api/v1/imports/candidates/${c3.id}/confirm`)
          .set("Authorization", `Bearer ${user.token}`)
          .send({})
      ).status,
    ).toBe(201);
    expect(
      (
        await request(app)
          .post(`/api/v1/imports/candidates/${c5.id}/confirm`)
          .set("Authorization", `Bearer ${user.token}`)
          .send({})
      ).status,
    ).toBe(201);

    // Verify December expenses exclude ₹19,000 CUB transfer and include ₹81 ICICI purchase (c4 & c5 are in October)
    const decDashboard = await request(app)
      .get("/api/v1/analytics/dashboard?month=2026-12")
      .set("Authorization", `Bearer ${user.token}`);
    expect(decDashboard.status).toBe(200);
    expect(decDashboard.body.data.expenses.totalExpensePaise).toBe("8100");
    expect(decDashboard.body.data.income.totalIncomePaise).toBe("100");
    expect(decDashboard.body.data.cashFlow.internalTransfersPaise).toBe("1900000");
  });

  it("auto-resolves CUB incoming credit to ACCOUNT_TRANSFER when source account is owned, handles concurrent confirm race, safe purge, and tenant isolation", async () => {
    const userA = await registerUser("intel-a@example.com", "User A");
    const userB = await registerUser("intel-b@example.com", "User B");

    // Register BOTH 6149 (source) and 6432 (dest) for User A
    const accSrc = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({
        accountType: "SAVINGS",
        bankName: "City Union Bank",
        nickname: "Source 6149",
        last4: "6149",
        openingBalancePaise: "500000",
      });
    const accDst = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({
        accountType: "SAVINGS",
        bankName: "City Union Bank",
        nickname: "Dest 6432",
        last4: "6432",
        openingBalancePaise: "500000",
      });
    expect(accSrc.status).toBe(201);
    expect(accDst.status).toBe(201);

    const fix1 = buildApiSmsItem(
      "Your a/c no. XXXXXXXX6432 is credited for Rs.1.00 on 20-12-2026 and debited from a/c no. XXXXXXXX6149 (UPI Ref no 635404658701) -CUB",
      null,
    );
    const fix4 = buildApiSmsItem(
      "A transaction of Rs. 46.00 was made using your HDFC Bank Pixel Go Credit Card at vyapar.175693334206@hdfcbank via UPI 131962075396 on 28/10/26 at 06:18. Not you? Block your Card: https://1.hdfc.bank.in/HDFCBK/s/gnaW7JdY or SMS BLOCKPCC 9859 to 8433642286",
      "AD-HDFCCC",
      true,
    );

    const batchRes = await request(app)
      .post("/api/v1/imports/sms/batch")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({ candidates: [fix1, fix4] });
    expect(batchRes.status).toBe(201);

    const [candTransfer, candPixelPending] = batchRes.body.data.candidates as Array<{
      id: string;
      editedEventType: string | null;
      editedKind: string | null;
      matchedBankAccountId: string | null;
      toBankAccountId: string | null;
      discoveredCardId: string | null;
    }>;

    // Ownership resolution switched incoming credit cleanly to pre-matched ACCOUNT_TRANSFER (requires explicit user confirmation)
    expect(candTransfer.editedEventType).toBe("ACCOUNT_TRANSFER");
    expect(candTransfer.editedKind).toBe("TRANSFER");
    expect(candTransfer.matchedBankAccountId).toBe(accSrc.body.data.id);
    expect(candTransfer.toBankAccountId).toBe(accDst.body.data.id);

    // Concurrent confirmations on same candidate with distinct idempotency keys: strictly 1 wins (201), 1 returns 409
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/v1/imports/candidates/${candTransfer.id}/confirm`)
        .set("Authorization", `Bearer ${userA.token}`)
        .set("Idempotency-Key", "race-1")
        .send({}),
      request(app)
        .post(`/api/v1/imports/candidates/${candTransfer.id}/confirm`)
        .set("Authorization", `Bearer ${userA.token}`)
        .set("Idempotency-Key", "race-2")
        .send({}),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);

    // Cross-user isolation on discovered cards & purge
    const discId = candPixelPending.discoveredCardId!;
    const crossIgnore = await request(app)
      .post(`/api/v1/imports/discovered-cards/${discId}/ignore`)
      .set("Authorization", `Bearer ${userB.token}`);
    expect(crossIgnore.status).toBe(404);

    // Safe pending purge deletes candPixelPending while preserving POSTED candTransfer & unlinking sourceCandidateId cleanly
    const purgeRes = await request(app)
      .delete("/api/v1/imports/candidates/pending")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({});
    expect(purgeRes.status).toBe(200);
    expect(purgeRes.body.data.deletedCount).toBe(1);

    const remainingCands = await request(app)
      .get("/api/v1/imports/candidates")
      .set("Authorization", `Bearer ${userA.token}`);
    expect(remainingCands.body.data).toHaveLength(1);
    expect(remainingCands.body.data[0].status).toBe("POSTED");
  });
});
