import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Double-Entry Ledger, Accounts, Savings Goals, Invariants & Reconciliation", () => {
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

  it("maintains exact debit-credit parity across opening balance, income, expense, transfer, refund, adjustment, and reversal", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Rohan Mehta",
      email: "rohan@example.com",
    });

    // 1. Create HDFC Bank with ₹50,000 opening balance & SBI Bank with ₹0
    const hdfcRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SALARY",
        bankName: "HDFC Bank",
        nickname: "HDFC Salary",
        last4: "4321",
        openingBalancePaise: "5000000", // ₹50,000.00
        isDefault: true,
      });
    expect(hdfcRes.status).toBe(201);
    const hdfcId = hdfcRes.body.data.id as string;
    const hdfcLedgerId = hdfcRes.body.data.ledgerAccountId as string;

    const sbiRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "SBI",
        nickname: "SBI Savings",
        last4: "9876",
      });
    expect(sbiRes.status).toBe(201);
    const sbiId = sbiRes.body.data.id as string;
    const sbiLedgerId = sbiRes.body.data.ledgerAccountId as string;

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const cats = catsRes.body.data as Array<{
      id: string;
      ledgerAccountId: string;
      name: string;
      kind: string;
    }>;
    const salaryCat = cats.find((c) => c.name === "Salary" && c.kind === "INCOME")!;
    const foodCat = cats.find((c) => c.name === "Food" && c.kind === "EXPENSE")!;

    // 2. Record ₹85,000 income -> HDFC becomes ₹1,35,000 (13,500,000 paise)
    const incRes = await request(ctx.app)
      .post("/api/v1/transactions/income")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: hdfcId,
        categoryId: salaryCat.id,
        amountPaise: "8500000",
        description: "December Salary",
      });
    expect(incRes.status).toBe(201);

    // 3. Record ₹450 expense -> HDFC becomes ₹1,34,550 (13,455,000 paise)
    const expRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: hdfcId,
        categoryId: foodCat.id,
        amountPaise: "45000",
        description: "Swiggy Order",
        merchant: "Swiggy",
      });
    expect(expRes.status).toBe(201);
    const expId = expRes.body.data.id as string;

    // Reject wrong category kind (INCOME category on EXPENSE endpoint)
    const wrongCatRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: hdfcId,
        categoryId: salaryCat.id,
        amountPaise: "10000",
        description: "Wrong kind",
      });
    expect(wrongCatRes.status).toBe(400);

    // 4. Transfer ₹20,000 HDFC -> SBI (HDFC: ₹1,14,550, SBI: ₹20,000)
    const txRes = await request(ctx.app)
      .post("/api/v1/transactions/transfer")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        fromAccountId: hdfcId,
        toAccountId: sbiId,
        amountPaise: "2000000",
        description: "Move to SBI",
      });
    expect(txRes.status).toBe(201);

    // 5. Partial refund ₹200 + ₹250 = ₹450 on Swiggy order (HDFC becomes ₹1,15,000; Food net = 0)
    const ref1 = await request(ctx.app)
      .post("/api/v1/transactions/refund")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: hdfcId,
        originalTransactionId: expId,
        amountPaise: "20000",
        description: "Partial refund 1",
      });
    expect(ref1.status).toBe(201);

    const ref2 = await request(ctx.app)
      .post("/api/v1/transactions/refund")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: hdfcId,
        originalTransactionId: expId,
        amountPaise: "25000",
        description: "Partial refund 2",
      });
    expect(ref2.status).toBe(201);

    // Over-refund ₹1 must be rejected
    const overRef = await request(ctx.app)
      .post("/api/v1/transactions/refund")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: hdfcId,
        originalTransactionId: expId,
        amountPaise: "1",
        description: "Over refund",
      });
    expect(overRef.status).toBe(409);
    expect(overRef.body.error.code).toBe("REFUND_EXCEEDS_ORIGINAL");

    // 6. Positive adjustment +₹500, then Negative adjustment -₹200 on SBI
    const adjInc = await request(ctx.app)
      .post("/api/v1/transactions/adjustment")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: sbiId,
        direction: "INCREASE",
        amountPaise: "50000",
        reason: "Unrecorded passbook interest reconciliation",
      });
    expect(adjInc.status).toBe(201);

    const adjDec = await request(ctx.app)
      .post("/api/v1/transactions/adjustment")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: sbiId,
        direction: "DECREASE",
        amountPaise: "20000",
        reason: "SMS fee reconciliation",
      });
    expect(adjDec.status).toBe(201);
    const adjDecId = adjDec.body.data.id as string;

    // 7. Reverse the -₹200 negative adjustment -> SBI returns to ₹20,500
    const revRes = await request(ctx.app)
      .post(`/api/v1/transactions/${adjDecId}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Fee was waived by bank" });
    expect(revRes.status).toBe(201);
    expect(revRes.body.data.reversesEntryId).toBe(adjDecId);

    // Double reversal is rejected
    const revAgain = await request(ctx.app)
      .post(`/api/v1/transactions/${adjDecId}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Duplicate reverse" });
    expect(revAgain.status).toBe(409);
    expect(revAgain.body.error.code).toBe("ALREADY_REVERSED");

    // Verify natural balances
    // HDFC: 50,000 + 85,000 - 450 - 20,000 + 200 + 250 = ₹1,15,000 (11,500,000)
    // SBI: 0 + 20,000 + 500 - 200 + 200 = ₹20,500 (2,050,000)
    // Salary INCOME: ₹85,000 (8,500,000) -- Opening Balance ₹50,000 NOT counted as income!
    // Food EXPENSE: 450 - 200 - 250 = ₹0 -- Transfer ₹20,000 NOT counted as expense!
    const hdfcBal = await request(ctx.app)
      .get(`/api/v1/ledger/accounts/${hdfcLedgerId}/balance`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const sbiBal = await request(ctx.app)
      .get(`/api/v1/ledger/accounts/${sbiLedgerId}/balance`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const salaryBal = await request(ctx.app)
      .get(`/api/v1/ledger/accounts/${salaryCat.ledgerAccountId}/balance`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const foodBal = await request(ctx.app)
      .get(`/api/v1/ledger/accounts/${foodCat.ledgerAccountId}/balance`)
      .set("Authorization", `Bearer ${auth.accessToken}`);

    expect(hdfcBal.body.data.computedBalancePaise).toBe("11500000");
    expect(sbiBal.body.data.computedBalancePaise).toBe("2050000");
    expect(salaryBal.body.data.computedBalancePaise).toBe("8500000");
    expect(foodBal.body.data.computedBalancePaise).toBe("0");

    // 8. Reconcile reports healthy and matched
    const recon1 = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recon1.status).toBe(200);
    expect(recon1.body.data.isHealthy).toBe(true);
    expect(recon1.body.data.isTrialBalanceMatched).toBe(true);
    expect(recon1.body.data.discrepancies).toEqual([]);

    // 9. Intentionally corrupt cachedBalancePaise directly in DB -> reconcile reports discrepancy without overwriting
    await ctx.db.pool.query(
      `UPDATE "LedgerAccount" SET "cachedBalancePaise" = 999 WHERE id = $1::uuid`,
      [sbiLedgerId],
    );
    const recon2 = await request(ctx.app)
      .post("/api/v1/ledger/reconcile")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(recon2.status).toBe(200);
    expect(recon2.body.data.isHealthy).toBe(false);
    expect(recon2.body.data.discrepancies).toHaveLength(1);
    expect(recon2.body.data.discrepancies[0]).toMatchObject({
      ledgerAccountId: sbiLedgerId,
      cachedBalancePaise: "999",
      computedBalancePaise: "2050000",
    });

    // Verify reconciliation did NOT silently mutate cachedBalancePaise
    const afterCorrupt = await ctx.db.prisma.ledgerAccount.findUniqueOrThrow({
      where: { id: sbiLedgerId },
    });
    expect(afterCorrupt.cachedBalancePaise).toBe(999n);
  });

  it("manages virtual savings goals without fabricating bank assets or double-counting net worth", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Meera",
      email: "meera@example.com",
    });

    const accRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC",
        nickname: "Main",
        openingBalancePaise: "1000000", // ₹10,000
      });
    const accId = accRes.body.data.id as string;

    const goalRes = await request(ctx.app)
      .post("/api/v1/savings-goals")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        name: "Goa Trip",
        targetAmountPaise: "500000", // ₹5,000
        targetDate: "2027-03-01",
        linkedAccountId: accId,
      });
    expect(goalRes.status).toBe(201);
    const goalId = goalRes.body.data.id as string;

    const allocRes = await request(ctx.app)
      .post(`/api/v1/savings-goals/${goalId}/allocations`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        direction: "ALLOCATE",
        amountPaise: "300000", // ₹3,000
        note: "Dec savings",
      });
    expect(allocRes.status).toBe(201);
    expect(allocRes.body.data.allocatedAmountPaise).toBe("300000");
    expect(allocRes.body.data.progressPercent).toBe(60);

    // Over-release rejected
    const overRelease = await request(ctx.app)
      .post(`/api/v1/savings-goals/${goalId}/allocations`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        direction: "RELEASE",
        amountPaise: "400000",
      });
    expect(overRelease.status).toBe(422);
    expect(overRelease.body.error.code).toBe("INSUFFICIENT_BALANCE");

    // Verify zero extra ASSET LedgerAccounts were created and HDFC balance stays ₹10,000
    const assetLedgers = await ctx.db.prisma.ledgerAccount.findMany({
      where: { userId: auth.user.id, type: "ASSET" },
    });
    expect(assetLedgers).toHaveLength(1);
    expect(assetLedgers[0]!.cachedBalancePaise).toBe(1000000n);
  });

  it("enforces archive semantics for accounts/categories and protects system categories", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Kiran",
      email: "kiran@example.com",
    });

    const accRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "CASH",
        bankName: "Wallet",
        nickname: "Cash Wallet",
        openingBalancePaise: "200000",
      });
    const accId = accRes.body.data.id as string;

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const food = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: accId,
        categoryId: food.id,
        amountPaise: "15000",
        description: "Tea",
      });

    // Archive account
    const delAcc = await request(ctx.app)
      .delete(`/api/v1/accounts/${accId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(delAcc.status).toBe(200);
    expect(delAcc.body.data.isArchived).toBe(true);
    expect(delAcc.body.data.balancePaise).toBe("185000");

    // Archived account rejects new transactions
    const newTx = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: accId,
        categoryId: food.id,
        amountPaise: "5000",
        description: "Should fail",
      });
    expect(newTx.status).toBe(409);
    expect(newTx.body.error.code).toBe("ACCOUNT_ARCHIVED");

    // Historical transactions remain accessible
    const history = await request(ctx.app)
      .get(`/api/v1/transactions?accountId=${accId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(history.status).toBe(200);
    expect(history.body.data).toHaveLength(2); // opening balance + tea

    // System category protected from deletion
    const delSysCat = await request(ctx.app)
      .delete(`/api/v1/categories/${food.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(delSysCat.status).toBe(403);
    expect(delSysCat.body.error.code).toBe("SYSTEM_CATEGORY_PROTECTED");

    // Custom category can be created and archived
    const customCat = await request(ctx.app)
      .post("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ name: "Pets", kind: "EXPENSE", colorHex: "#FF5722" });
    expect(customCat.status).toBe(201);
    const delCustom = await request(ctx.app)
      .delete(`/api/v1/categories/${customCat.body.data.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(delCustom.status).toBe(200);
    expect(delCustom.body.data.isArchived).toBe(true);
  });

  it("enforces database-level ledger invariants via PostgreSQL CHECK constraints and deferred/immutability triggers", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Invariants User",
      email: "inv@example.com",
    });

    const accRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "Axis",
        nickname: "Axis Main",
        openingBalancePaise: "50000",
      });
    const ledgerAssetId = accRes.body.data.ledgerAccountId as string;

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const food = (catsRes.body.data as Array<{ ledgerAccountId: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    // 1. Unbalanced JournalEntry rejected at COMMIT by deferred trigger
    const unbalancedId = randomUUID();
    await expect(
      ctx.db.pool.query("BEGIN").then(async () => {
        try {
          await ctx.db.pool.query(
            `INSERT INTO "JournalEntry" (id, "userId", kind, "occurredAt", "postedDateIst", description)
             VALUES ($1::uuid, $2::uuid, 'EXPENSE', NOW(), CURRENT_DATE, 'Unbalanced')`,
            [unbalancedId, auth.user.id],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'DEBIT', 1000)`,
            [randomUUID(), auth.user.id, unbalancedId, food.ledgerAccountId],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'CREDIT', 900)`,
            [randomUUID(), auth.user.id, unbalancedId, ledgerAssetId],
          );
          await ctx.db.pool.query("COMMIT");
        } catch (err) {
          await ctx.db.pool.query("ROLLBACK");
          throw err;
        }
      }),
    ).rejects.toMatchObject({ code: "P0001" });

    // 2. Single-line JournalEntry rejected at COMMIT by deferred trigger
    const singleLineId = randomUUID();
    await expect(
      ctx.db.pool.query("BEGIN").then(async () => {
        try {
          await ctx.db.pool.query(
            `INSERT INTO "JournalEntry" (id, "userId", kind, "occurredAt", "postedDateIst", description)
             VALUES ($1::uuid, $2::uuid, 'EXPENSE', NOW(), CURRENT_DATE, 'Single line')`,
            [singleLineId, auth.user.id],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'DEBIT', 1000)`,
            [randomUUID(), auth.user.id, singleLineId, food.ledgerAccountId],
          );
          await ctx.db.pool.query("COMMIT");
        } catch (err) {
          await ctx.db.pool.query("ROLLBACK");
          throw err;
        }
      }),
    ).rejects.toMatchObject({ code: "P0001" });

    // 3. Zero and negative JournalLine amounts rejected by CHECK constraint (23514)
    const zeroEntryId = randomUUID();
    await expect(
      ctx.db.pool.query("BEGIN").then(async () => {
        try {
          await ctx.db.pool.query(
            `INSERT INTO "JournalEntry" (id, "userId", kind, "occurredAt", "postedDateIst", description)
             VALUES ($1::uuid, $2::uuid, 'EXPENSE', NOW(), CURRENT_DATE, 'Zero')`,
            [zeroEntryId, auth.user.id],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'DEBIT', 0)`,
            [randomUUID(), auth.user.id, zeroEntryId, food.ledgerAccountId],
          );
          await ctx.db.pool.query("COMMIT");
        } catch (err) {
          await ctx.db.pool.query("ROLLBACK");
          throw err;
        }
      }),
    ).rejects.toMatchObject({ code: "23514" });

    await expect(
      ctx.db.pool.query("BEGIN").then(async () => {
        try {
          await ctx.db.pool.query(
            `INSERT INTO "JournalEntry" (id, "userId", kind, "occurredAt", "postedDateIst", description)
             VALUES ($1::uuid, $2::uuid, 'EXPENSE', NOW(), CURRENT_DATE, 'Negative')`,
            [randomUUID(), auth.user.id],
          );
          await ctx.db.pool.query(
            `INSERT INTO "JournalLine" (id, "userId", "journalEntryId", "ledgerAccountId", direction, "amountPaise")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'DEBIT', -500)`,
            [randomUUID(), auth.user.id, zeroEntryId, food.ledgerAccountId],
          );
          await ctx.db.pool.query("COMMIT");
        } catch (err) {
          await ctx.db.pool.query("ROLLBACK");
          throw err;
        }
      }),
    ).rejects.toMatchObject({ code: "23514" });

    // 4. Posted JournalEntry and JournalLine cannot be modified or deleted
    const postedLine = await ctx.db.prisma.journalLine.findFirstOrThrow({
      where: { userId: auth.user.id },
    });

    await expect(
      ctx.db.pool.query(`UPDATE "JournalLine" SET "amountPaise" = 999999 WHERE id = $1::uuid`, [
        postedLine.id,
      ]),
    ).rejects.toMatchObject({ code: "P0001" });

    await expect(
      ctx.db.pool.query(`DELETE FROM "JournalLine" WHERE id = $1::uuid`, [postedLine.id]),
    ).rejects.toMatchObject({ code: "P0001" });

    await expect(
      ctx.db.pool.query(`DELETE FROM "JournalEntry" WHERE id = $1::uuid`, [
        postedLine.journalEntryId,
      ]),
    ).rejects.toMatchObject({ code: "P0001" });
  });
});
