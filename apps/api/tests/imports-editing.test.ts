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

describe("Imported Transaction Editing, Conditional Validation & Audit Trail (PostgreSQL)", () => {
  beforeAll(async () => {
    await db.prisma.$connect();
  });

  beforeEach(async () => {
    await cleanTestDatabase(db);
  });

  it("preserves original parser output & source fingerprint on PATCH, excludes pending edits from analytics, and writes audit trail", async () => {
    const user = await registerUser("edit1@example.com", "Edit User");

    const bankA = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC Bank",
        nickname: "Salary",
        last4: "4321",
        openingBalancePaise: "500000", // ₹5,000
      });
    expect(bankA.status).toBe(201);
    const bankAId = bankA.body.data.id as string;

    const catsRes = await request(app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${user.token}`);
    const expCat = (catsRes.body.data as Array<{ id: string; kind: string }>).find(
      (c) => c.kind === "EXPENSE",
    )!;
    const incCat = (catsRes.body.data as Array<{ id: string; kind: string }>).find(
      (c) => c.kind === "INCOME",
    )!;

    const ingest = await request(app)
      .post("/api/v1/imports/sms/batch")
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        candidates: [
          {
            sourceType: "ANDROID_SMS",
            senderId: "VM-HDFCBK",
            detectedKind: "EXPENSE",
            amountPaise: "125000", // ₹1,250 parsed originally
            accountLast4: "4321",
            merchant: "RAW MERCHANT TEXT",
            referenceNumber: "UTR998877665544",
            occurredAt: "2026-12-10T10:00:00.000Z",
            confidenceScore: 85,
          },
        ],
      });
    expect(ingest.status).toBe(201);
    const cand = ingest.body.data.candidates[0] as {
      id: string;
      dedupHash: string;
      referenceNumber: string;
      amountPaise: string;
      detectedKind: string;
      occurredAt: string;
    };

    // Pending candidate must NOT affect analytics or account balance yet
    const dashBefore = await request(app)
      .get("/api/v1/analytics/dashboard?month=2026-12")
      .set("Authorization", `Bearer ${user.token}`);
    expect(dashBefore.body.data.expenses.totalExpensePaise).toBe("0");

    // Validation failures on PATCH
    const badAmount = await request(app)
      .patch(`/api/v1/imports/candidates/${cand.id}`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        eventType: "EXPENSE",
        amountPaise: "0",
        bankAccountId: bankAId,
        categoryId: expCat.id,
      });
    expect(badAmount.status).toBe(400);

    const badDate = await request(app)
      .patch(`/api/v1/imports/candidates/${cand.id}`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        eventType: "EXPENSE",
        occurredAt: "not-a-date",
        bankAccountId: bankAId,
        categoryId: expCat.id,
      });
    expect(badDate.status).toBe(400);

    const wrongCatKind = await request(app)
      .patch(`/api/v1/imports/candidates/${cand.id}`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        eventType: "EXPENSE",
        bankAccountId: bankAId,
        categoryId: incCat.id, // INCOME category rejected for EXPENSE
      });
    expect(wrongCatKind.status).toBe(400);

    // Valid edit preserving pending state
    const editedRes = await request(app)
      .patch(`/api/v1/imports/candidates/${cand.id}`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        eventType: "EXPENSE",
        amountPaise: "150050",
        occurredAt: "2026-12-11T15:45:00.000+05:30",
        description: "Dinner with team",
        merchant: "Toit Brewpub",
        notes: "Corrected split bill",
        bankAccountId: bankAId,
        categoryId: expCat.id,
      });
    expect(editedRes.status).toBe(200);
    const edited = editedRes.body.data;
    expect(edited.status).toBe("PENDING");
    expect(edited.userCorrected).toBe(true);
    // Original parser output & fingerprint strictly preserved
    expect(edited.amountPaise).toBe("125000");
    expect(edited.detectedKind).toBe("EXPENSE");
    expect(edited.merchant).toBe("RAW MERCHANT TEXT");
    expect(edited.referenceNumber).toBe("UTR998877665544");
    expect(edited.dedupHash).toBe(cand.dedupHash);
    // Edited fields saved separately
    expect(edited.editedAmountPaise).toBe("150050");
    expect(edited.editedDescription).toBe("Dinner with team");
    expect(edited.editedMerchant).toBe("Toit Brewpub");
    expect(edited.editedNotes).toBe("Corrected split bill");

    // Still excluded from analytics while pending!
    const dashWhileEdited = await request(app)
      .get("/api/v1/analytics/dashboard?month=2026-12")
      .set("Authorization", `Bearer ${user.token}`);
    expect(dashWhileEdited.body.data.expenses.totalExpensePaise).toBe("0");

    // Approve & post using saved edits + idempotency key
    const confirm1 = await request(app)
      .post(`/api/v1/imports/candidates/${cand.id}/confirm`)
      .set("Authorization", `Bearer ${user.token}`)
      .set("Idempotency-Key", "approve-key-1")
      .send({});
    expect(confirm1.status).toBe(201);
    expect(confirm1.body.data.transaction.description).toBe("Dinner with team");
    expect(confirm1.body.data.transaction.referenceNumber).toBe("UTR998877665544");
    expect(confirm1.body.data.candidate.dedupHash).toBe(cand.dedupHash);

    // Same idempotency key replays cleanly
    const replay = await request(app)
      .post(`/api/v1/imports/candidates/${cand.id}/confirm`)
      .set("Authorization", `Bearer ${user.token}`)
      .set("Idempotency-Key", "approve-key-1")
      .send({});
    expect(replay.status).toBe(200);
    expect(replay.body.meta.replayed).toBe(true);

    // Second different confirm attempt is rejected 409
    const dupConfirm = await request(app)
      .post(`/api/v1/imports/candidates/${cand.id}/confirm`)
      .set("Authorization", `Bearer ${user.token}`)
      .set("Idempotency-Key", "approve-key-2")
      .send({});
    expect(dupConfirm.status).toBe(409);

    // Editing after POSTED is rejected 409
    const editAfterPost = await request(app)
      .patch(`/api/v1/imports/candidates/${cand.id}`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({ description: "Tamper" });
    expect(editAfterPost.status).toBe(409);

    // Analytics now shows exact edited amount ₹1,500.50 (150050 paise)
    const dashAfter = await request(app)
      .get("/api/v1/analytics/dashboard?month=2026-12")
      .set("Authorization", `Bearer ${user.token}`);
    expect(dashAfter.body.data.expenses.totalExpensePaise).toBe("150050");

    // AuditLog contains both IMPORT_CANDIDATE_EDITED and IMPORT_CANDIDATE_CONFIRMED
    const logs = await db.prisma.auditLog.findMany({
      where: { userId: user.userId, entityId: cand.id },
      orderBy: { createdAt: "asc" },
    });
    expect(logs.map((l) => l.action)).toEqual([
      "IMPORT_CANDIDATE_EDITED",
      "IMPORT_CANDIDATE_CONFIRMED",
    ]);
  });

  it("supports CREDIT_CARD_PURCHASE, TRANSFER, CC_PAYMENT (non-expense + statement allocation), REFUND, REVERSAL, and cross-user isolation", async () => {
    const alice = await registerUser("alice.edit@example.com", "Alice");
    const bob = await registerUser("bob.edit@example.com", "Bob");

    const bank1 = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${alice.token}`)
      .send({
        accountType: "SAVINGS",
        bankName: "CUB",
        nickname: "CUB Main",
        openingBalancePaise: "2000000", // ₹20,000
      });
    const bank2 = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${alice.token}`)
      .send({
        accountType: "WALLET",
        bankName: "UPI Wallet",
        nickname: "Wallet",
        openingBalancePaise: "100000",
      });
    const cardRes = await request(app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${alice.token}`)
      .send({
        issuerBank: "ICICI",
        cardName: "Coral",
        last4: "8888",
        network: "VISA",
        creditLimitPaise: "5000000",
        statementCycleDay: 20,
      });

    const bobBank = await request(app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${bob.token}`)
      .send({
        accountType: "SAVINGS",
        bankName: "SBI",
        nickname: "Bob Acc",
        openingBalancePaise: "500000",
      });

    const b1Id = bank1.body.data.id as string;
    const b2Id = bank2.body.data.id as string;
    const cardId = cardRes.body.data.id as string;
    const bobBankId = bobBank.body.data.id as string;

    const catsRes = await request(app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${alice.token}`);
    const expCat = (catsRes.body.data as Array<{ id: string; kind: string }>).find(
      (c) => c.kind === "EXPENSE",
    )!;

    // Stage 5 SMS candidates for Card Purchase, Transfer, Card Repayment, Refund, Reversal
    const batch = await request(app)
      .post("/api/v1/imports/sms/batch")
      .set("Authorization", `Bearer ${alice.token}`)
      .send({
        candidates: [
          {
            sourceType: "ANDROID_SMS",
            detectedKind: "EXPENSE",
            amountPaise: "300000", // ₹3,000 card purchase
            merchant: "Amazon",
            referenceNumber: "REF-CC-1",
            occurredAt: "2026-12-10T10:00:00.000Z",
            confidenceScore: 90,
          },
          {
            sourceType: "ANDROID_SMS",
            detectedKind: "EXPENSE", // misclassified by parser -> user edits to TRANSFER
            amountPaise: "200000", // ₹2,000 transfer
            merchant: "Self UPI",
            referenceNumber: "REF-XFER-1",
            occurredAt: "2026-12-11T10:00:00.000Z",
            confidenceScore: 65,
          },
          {
            sourceType: "ANDROID_SMS",
            detectedKind: "EXPENSE", // misclassified -> user edits to CC_PAYMENT
            amountPaise: "300000", // ₹3,000 repayment
            merchant: "ICICI Bill",
            referenceNumber: "REF-PAY-1",
            occurredAt: "2026-12-12T10:00:00.000Z",
            confidenceScore: 70,
          },
          {
            sourceType: "ANDROID_SMS",
            detectedKind: "REFUND",
            amountPaise: "50000", // ₹500 refund linked to card purchase
            merchant: "Amazon Refund",
            referenceNumber: "REF-RFD-1",
            occurredAt: "2026-12-13T10:00:00.000Z",
            confidenceScore: 85,
          },
          {
            sourceType: "ANDROID_SMS",
            detectedKind: "EXPENSE",
            amountPaise: "200000", // user changes to REVERSAL of transfer or another expense
            merchant: "Failed Merchant",
            referenceNumber: "REF-REV-1",
            occurredAt: "2026-12-14T10:00:00.000Z",
            confidenceScore: 60,
          },
        ],
      });
    expect(batch.status).toBe(201);
    const [cPurchase, cTransfer, cRepay, cRefund, cReversal] = batch.body.data.candidates as Array<{
      id: string;
    }>;

    // Cross-user isolation: Bob cannot edit or use Alice's candidate, and Alice cannot use Bob's bank account
    const bobEdit = await request(app)
      .patch(`/api/v1/imports/candidates/${cPurchase!.id}`)
      .set("Authorization", `Bearer ${bob.token}`)
      .send({ description: "Hack" });
    expect(bobEdit.status).toBe(404);

    const crossOwnerAcc = await request(app)
      .post(`/api/v1/imports/candidates/${cTransfer!.id}/confirm`)
      .set("Authorization", `Bearer ${alice.token}`)
      .send({
        eventType: "TRANSFER",
        bankAccountId: b1Id,
        toBankAccountId: bobBankId,
      });
    expect(crossOwnerAcc.status).toBe(404);

    // 1. Confirm CREDIT_CARD_PURCHASE
    const rPurchase = await request(app)
      .post(`/api/v1/imports/candidates/${cPurchase!.id}/confirm`)
      .set("Authorization", `Bearer ${alice.token}`)
      .send({
        eventType: "CREDIT_CARD_PURCHASE",
        creditCardId: cardId,
        categoryId: expCat.id,
        description: "Amazon Electronics",
      });
    expect(rPurchase.status).toBe(201);
    const purchaseEntryId = rPurchase.body.data.transaction.id as string;

    // 2. Confirm TRANSFER (missing toBankAccountId rejected first!)
    const badTransfer = await request(app)
      .post(`/api/v1/imports/candidates/${cTransfer!.id}/confirm`)
      .set("Authorization", `Bearer ${alice.token}`)
      .send({ eventType: "TRANSFER", bankAccountId: b1Id });
    expect(badTransfer.status).toBe(400);

    const rTransfer = await request(app)
      .post(`/api/v1/imports/candidates/${cTransfer!.id}/confirm`)
      .set("Authorization", `Bearer ${alice.token}`)
      .send({
        eventType: "TRANSFER",
        bankAccountId: b1Id,
        toBankAccountId: b2Id,
        description: "Wallet Load",
      });
    expect(rTransfer.status).toBe(201);
    const transferEntryId = rTransfer.body.data.transaction.id as string;

    // 3. Confirm CC_PAYMENT (missing card rejected first!)
    const badRepay = await request(app)
      .post(`/api/v1/imports/candidates/${cRepay!.id}/confirm`)
      .set("Authorization", `Bearer ${alice.token}`)
      .send({ eventType: "CC_PAYMENT", bankAccountId: b1Id });
    expect(badRepay.status).toBe(400);

    const rRepay = await request(app)
      .post(`/api/v1/imports/candidates/${cRepay!.id}/confirm`)
      .set("Authorization", `Bearer ${alice.token}`)
      .send({
        eventType: "CC_PAYMENT",
        bankAccountId: b1Id,
        creditCardId: cardId,
        description: "ICICI Card Bill Payment",
      });
    expect(rRepay.status).toBe(201);

    // 4. Confirm REFUND linked to card purchase
    const rRefund = await request(app)
      .post(`/api/v1/imports/candidates/${cRefund!.id}/confirm`)
      .set("Authorization", `Bearer ${alice.token}`)
      .send({
        eventType: "REFUND",
        creditCardId: cardId,
        originalTransactionId: purchaseEntryId,
        description: "Amazon Partial Refund",
      });
    expect(rRefund.status).toBe(201);

    // 5. Confirm REVERSAL (reverses transfer cleanly)
    const rReversal = await request(app)
      .post(`/api/v1/imports/candidates/${cReversal!.id}/confirm`)
      .set("Authorization", `Bearer ${alice.token}`)
      .send({
        eventType: "REVERSAL",
        originalTransactionId: transferEntryId,
        description: "UPI Transfer Reversed",
      });
    expect(rReversal.status).toBe(201);
    expect(rReversal.body.data.transaction.kind).toBe("REVERSAL");

    // Verify analytics: expenses = 300000 (card purchase) - 50000 (refund) = 250000 (TRANSFER & CC_PAYMENT NOT double-counted!)
    const dash = await request(app)
      .get("/api/v1/analytics/dashboard?month=2026-12")
      .set("Authorization", `Bearer ${alice.token}`);
    expect(dash.body.data.expenses.totalExpensePaise).toBe("250000");

    // Verify DB check constraint rejects editedAmountPaise <= 0 directly
    await expect(
      db.prisma.$executeRaw`
        UPDATE "ImportCandidate" SET "editedAmountPaise" = 0 WHERE id = ${cPurchase!.id}::uuid
      `,
    ).rejects.toThrow();
  });
});
