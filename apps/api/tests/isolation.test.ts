import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Multi-User Isolation & Composite Foreign Keys (PostgreSQL Integration)", () => {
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

  it("blocks cross-user API reads, mutations, transfers, refunds, reversals, and savings goals", async () => {
    const userA = await registerTestUser(ctx.app, {
      fullName: "User A",
      email: "usera@example.com",
    });
    const userB = await registerTestUser(ctx.app, {
      fullName: "User B",
      email: "userb@example.com",
    });

    // User A creates an account with ₹10,000 opening balance
    const accARes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC Bank",
        nickname: "A Primary",
        openingBalancePaise: "1000000",
      });
    expect(accARes.status).toBe(201);
    const accAId = accARes.body.data.id as string;
    const ledgerAccAId = accARes.body.data.ledgerAccountId as string;

    // User B creates an account with ₹10,000 opening balance
    const accBRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${userB.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "ICICI Bank",
        nickname: "B Primary",
        openingBalancePaise: "1000000",
      });
    expect(accBRes.status).toBe(201);
    const accBId = accBRes.body.data.id as string;

    // Fetch User A & B categories
    const catsARes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${userA.accessToken}`);
    const catsBRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${userB.accessToken}`);

    const foodA = (catsARes.body.data as Array<{ id: string; name: string; kind: string }>).find(
      (c) => c.name === "Food" && c.kind === "EXPENSE",
    )!;
    const foodB = (catsBRes.body.data as Array<{ id: string; name: string; kind: string }>).find(
      (c) => c.name === "Food" && c.kind === "EXPENSE",
    )!;

    // User B logs an expense of ₹500
    const expBRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${userB.accessToken}`)
      .send({
        accountId: accBId,
        categoryId: foodB.id,
        amountPaise: "50000",
        description: "B Lunch",
      });
    expect(expBRes.status).toBe(201);
    const expBId = expBRes.body.data.id as string;

    // User B creates a savings goal
    const goalBRes = await request(ctx.app)
      .post("/api/v1/savings-goals")
      .set("Authorization", `Bearer ${userB.accessToken}`)
      .send({
        name: "B Emergency Fund",
        targetAmountPaise: "5000000",
        linkedAccountId: accBId,
      });
    expect(goalBRes.status).toBe(201);
    const goalBId = goalBRes.body.data.id as string;

    // 1. User A cannot read, update, or archive User B's account
    expect(
      (
        await request(ctx.app)
          .get(`/api/v1/accounts/${accBId}`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(ctx.app)
          .patch(`/api/v1/accounts/${accBId}`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({ nickname: "Hacked" })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(ctx.app)
          .delete(`/api/v1/accounts/${accBId}`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
      ).status,
    ).toBe(404);

    // 2. User A cannot create an expense using User B's category
    expect(
      (
        await request(ctx.app)
          .post("/api/v1/transactions/expense")
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({
            accountId: accAId,
            categoryId: foodB.id,
            amountPaise: "10000",
            description: "Cross-tenant category",
          })
      ).status,
    ).toBe(404);

    // 3. User A cannot transfer to User B's account
    expect(
      (
        await request(ctx.app)
          .post("/api/v1/transactions/transfer")
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({
            fromAccountId: accAId,
            toAccountId: accBId,
            amountPaise: "100000",
            description: "Cross-tenant transfer",
          })
      ).status,
    ).toBe(404);

    // 4. User A cannot refund User B's expense
    expect(
      (
        await request(ctx.app)
          .post("/api/v1/transactions/refund")
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({
            accountId: accAId,
            originalTransactionId: expBId,
            amountPaise: "50000",
            description: "Cross-tenant refund",
          })
      ).status,
    ).toBe(404);

    // 5. User A cannot reverse User B's transaction
    expect(
      (
        await request(ctx.app)
          .post(`/api/v1/transactions/${expBId}/reverse`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({ reason: "Cross-tenant reverse" })
      ).status,
    ).toBe(404);

    // 6. User A cannot access or link User B's savings goal or bank account
    expect(
      (
        await request(ctx.app)
          .get(`/api/v1/savings-goals/${goalBId}`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(ctx.app)
          .post(`/api/v1/savings-goals/${goalBId}/allocations`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({ direction: "ALLOCATE", amountPaise: "10000" })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(ctx.app)
          .post("/api/v1/savings-goals")
          .set("Authorization", `Bearer ${userA.accessToken}`)
          .send({
            name: "Steal Link",
            targetAmountPaise: "100000",
            linkedAccountId: accBId,
          })
      ).status,
    ).toBe(404);

    // 7. User A cannot query User B's ledger account balance or entries
    const accBDetail = await ctx.db.prisma.bankAccount.findUniqueOrThrow({ where: { id: accBId } });
    expect(
      (
        await request(ctx.app)
          .get(`/api/v1/ledger/accounts/${accBDetail.ledgerAccountId}/balance`)
          .set("Authorization", `Bearer ${userA.accessToken}`)
      ).status,
    ).toBe(404);

    // Verify User B's balances remained completely untouched (₹10,000 - ₹500 = ₹9,500)
    const verifyB = await request(ctx.app)
      .get(`/api/v1/accounts/${accBId}`)
      .set("Authorization", `Bearer ${userB.accessToken}`);
    expect(verifyB.body.data.balancePaise).toBe("950000");

    // Verify User A's balances remained untouched (₹10,000)
    const verifyA = await request(ctx.app)
      .get(`/api/v1/accounts/${accAId}`)
      .set("Authorization", `Bearer ${userA.accessToken}`);
    expect(verifyA.body.data.balancePaise).toBe("1000000");
    expect(foodA.id).not.toBe(foodB.id);
    expect(ledgerAccAId).toBeTypeOf("string");
  });

  it("rejects cross-user references at the PostgreSQL database composite FK layer", async () => {
    const userA = await registerTestUser(ctx.app, {
      fullName: "DB User A",
      email: "dba@example.com",
    });
    const userB = await registerTestUser(ctx.app, {
      fullName: "DB User B",
      email: "dbb@example.com",
    });

    const accARes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC",
        nickname: "A Acc",
        openingBalancePaise: "500000",
      });
    const accBRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${userB.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "SBI",
        nickname: "B Acc",
        openingBalancePaise: "500000",
      });

    const ledgerAId = accARes.body.data.ledgerAccountId as string;
    const ledgerBId = accBRes.body.data.ledgerAccountId as string;
    const bankBId = accBRes.body.data.id as string;

    const catsA = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${userA.accessToken}`);
    const foodA = (
      catsA.body.data as Array<{ id: string; ledgerAccountId: string; name: string }>
    ).find((c) => c.name === "Food")!;

    // Attempt 1: Insert JournalEntry for User A with a JournalLine pointing to User B's LedgerAccount
    const fakeEntryId = randomUUID();
    await expect(
      ctx.db.pool.query("BEGIN").then(async () => {
        try {
          await ctx.db.pool.query(
            `INSERT INTO "JournalEntry" (id, "userId", kind, "occurredAt", "postedDateIst", description)
             VALUES ($1::uuid, $2::uuid, 'EXPENSE', NOW(), CURRENT_DATE, 'Malicious')`,
            [fakeEntryId, userA.user.id],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'DEBIT', 1000)`,
            [randomUUID(), userA.user.id, fakeEntryId, foodA.ledgerAccountId],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'CREDIT', 1000)`,
            [randomUUID(), userA.user.id, fakeEntryId, ledgerBId], // User B's ledger account!
          );
          await ctx.db.pool.query("COMMIT");
        } catch (err) {
          await ctx.db.pool.query("ROLLBACK");
          throw err;
        }
      }),
    ).rejects.toMatchObject({ code: "23503" });

    // Attempt 2: Insert BankAccount for User A pointing to an unattached LedgerAccount owned by User B
    const unattachedLedgerB = await ctx.db.prisma.ledgerAccount.create({
      data: {
        userId: userB.user.id,
        name: "B Unattached Asset",
        type: "ASSET",
      },
    });
    await expect(
      ctx.db.pool.query(
        `INSERT INTO "BankAccount" (id, "userId", "ledgerAccountId", "accountType", "bankName", nickname, "openingDate", "updatedAt")
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'SAVINGS', 'Fake', 'Fake', CURRENT_DATE, NOW())`,
        [randomUUID(), userA.user.id, unattachedLedgerB.id],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    // Attempt 3: Insert SavingsGoal for User A linked to User B's BankAccount
    await expect(
      ctx.db.pool.query(
        `INSERT INTO "SavingsGoal" (id, "userId", name, "targetAmountPaise", "linkedAccountId", "updatedAt")
         VALUES ($1::uuid, $2::uuid, 'Malicious Goal', 100000, $3::uuid, NOW())`,
        [randomUUID(), userA.user.id, bankBId],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    // Attempt 4: Verify ledgerAId is still unpolluted
    const balA = await request(ctx.app)
      .get(`/api/v1/ledger/accounts/${ledgerAId}/balance`)
      .set("Authorization", `Bearer ${userA.accessToken}`);
    expect(balA.body.data.computedBalancePaise).toBe("500000");
  });
});
