import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Phase 3 Step 3: Budgets Module (Ledger Consumption, Rollover, Alerts, Concurrency & Isolation)", () => {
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

  it("supports overall and category budget CRUD, duplicate rejection, and safe archival", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Budget CRUD User",
      email: "budget-crud@example.com",
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(catsRes.status).toBe(200);
    const categories = catsRes.body.data as Array<{ id: string; name: string; kind: string }>;
    const foodCat = categories.find((c) => c.name === "Food" && c.kind === "EXPENSE")!;
    const groceriesCat = categories.find((c) => c.name === "Groceries" && c.kind === "EXPENSE")!;
    const salaryCat = categories.find((c) => c.name === "Salary" && c.kind === "INCOME")!;

    // 1. Create overall budget (categoryId omitted -> null)
    const overallRes = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        monthKey: "2026-12",
        limitPaise: "5000000", // ₹50,000
        alertAtPercent: 75,
      });
    expect(overallRes.status).toBe(201);
    expect(overallRes.body.data.categoryId).toBeNull();
    expect(overallRes.body.data.limitPaise).toBe("5000000");
    expect(overallRes.body.data.alertAtPercent).toBe(75);
    expect(overallRes.body.data.isArchived).toBe(false);

    // 2. Duplicate active overall budget for same month rejected (409)
    const dupOverall = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: null,
        monthKey: "2026-12",
        limitPaise: "6000000",
      });
    expect(dupOverall.status).toBe(409);
    expect(dupOverall.body.error.code).toBe("BUDGET_ALREADY_EXISTS");

    // 3. Create category budgets
    const foodRes = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: foodCat.id,
        monthKey: "2026-12",
        limitPaise: "1000000", // ₹10,000
        alertAtPercent: 80,
      });
    expect(foodRes.status).toBe(201);
    expect(foodRes.body.data.categoryName).toBe("Food");

    const groceriesRes = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: groceriesCat.id,
        monthKey: "2026-12",
        limitPaise: "800000",
      });
    expect(groceriesRes.status).toBe(201);

    // Duplicate active category budget rejected (409)
    const dupCat = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: foodCat.id,
        monthKey: "2026-12",
        limitPaise: "1200000",
      });
    expect(dupCat.status).toBe(409);
    expect(dupCat.body.error.code).toBe("BUDGET_ALREADY_EXISTS");

    // Reject INCOME category & archived EXPENSE category
    const incomeBudgetRes = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: salaryCat.id,
        monthKey: "2026-12",
        limitPaise: "500000",
      });
    expect(incomeBudgetRes.status).toBe(400);

    const customCatRes = await request(ctx.app)
      .post("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ name: "Temporary Hobbies", kind: "EXPENSE" });
    expect(customCatRes.status).toBe(201);
    const customCatId = customCatRes.body.data.id as string;
    await request(ctx.app)
      .delete(`/api/v1/categories/${customCatId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    const archivedCatBudgetRes = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: customCatId,
        monthKey: "2026-12",
        limitPaise: "100000",
      });
    expect(archivedCatBudgetRes.status).toBe(409);
    expect(archivedCatBudgetRes.body.error.code).toBe("CATEGORY_ARCHIVED");

    // 4. List & Get single
    const listRes = await request(ctx.app)
      .get("/api/v1/budgets?month=2026-12")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(3);
    expect(listRes.body.meta.monthKey).toBe("2026-12");

    const getOne = await request(ctx.app)
      .get(`/api/v1/budgets/${foodRes.body.data.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(getOne.status).toBe(200);
    expect(getOne.body.data.limitPaise).toBe("1000000");

    // 5. Update limit & threshold
    const patchRes = await request(ctx.app)
      .patch(`/api/v1/budgets/${foodRes.body.data.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        limitPaise: "1200000",
        alertAtPercent: 90,
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.limitPaise).toBe("1200000");
    expect(patchRes.body.data.alertAtPercent).toBe(90);

    // 6. Safe archival via DELETE (row kept in DB with isArchived = true, excluded from active list)
    const archiveRes = await request(ctx.app)
      .delete(`/api/v1/budgets/${foodRes.body.data.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.data.isArchived).toBe(true);

    // Re-archiving rejects cleanly
    const reArchiveRes = await request(ctx.app)
      .delete(`/api/v1/budgets/${foodRes.body.data.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(reArchiveRes.status).toBe(409);
    expect(reArchiveRes.body.error.code).toBe("ALREADY_ARCHIVED");

    // Patching archived budget rejects
    const patchArchivedRes = await request(ctx.app)
      .patch(`/api/v1/budgets/${foodRes.body.data.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ limitPaise: "1500000" });
    expect(patchArchivedRes.status).toBe(409);
    expect(patchArchivedRes.body.error.code).toBe("BUDGET_ARCHIVED");

    // Include archived shows 3, default shows 2
    const activeList = await request(ctx.app)
      .get("/api/v1/budgets?month=2026-12")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(activeList.body.data).toHaveLength(2);

    const allList = await request(ctx.app)
      .get("/api/v1/budgets?month=2026-12&includeArchived=true")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(allList.body.data).toHaveLength(3);

    // Recreating Food budget for same month succeeds cleanly after archival
    const recreateFood = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: foodCat.id,
        monthKey: "2026-12",
        limitPaise: "1500000",
      });
    expect(recreateFood.status).toBe(201);
  });

  it("enforces strict multi-tenant isolation on all Budget endpoints and category links", async () => {
    const userA = await registerTestUser(ctx.app, {
      fullName: "Budget Tenant A",
      email: "budget-tenanta@example.com",
    });
    const userB = await registerTestUser(ctx.app, {
      fullName: "Budget Tenant B",
      email: "budget-tenantb@example.com",
    });

    const catsB = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${userB.accessToken}`);
    const foodB = (catsB.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    // User A creates an overall budget; body.userId spoofing is ignored
    const createA = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        userId: userB.user.id,
        monthKey: "2026-12",
        limitPaise: "500000",
      });
    expect(createA.status).toBe(201);
    const budgetAId = createA.body.data.id as string;

    // User B can independently create their own overall budget for 2026-12
    const createB = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${userB.accessToken}`)
      .send({
        monthKey: "2026-12",
        limitPaise: "900000",
      });
    expect(createB.status).toBe(201);

    // User A cannot create a budget pointing to User B's category
    const crossCatRes = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        categoryId: foodB.id,
        monthKey: "2026-12",
        limitPaise: "100000",
      });
    expect(crossCatRes.status).toBe(404);

    // User B cannot read, summarize, patch, or archive User A's budget
    const [bGet, bSum, bPatch, bDel] = await Promise.all([
      request(ctx.app)
        .get(`/api/v1/budgets/${budgetAId}`)
        .set("Authorization", `Bearer ${userB.accessToken}`),
      request(ctx.app)
        .get(`/api/v1/budgets/${budgetAId}/summary`)
        .set("Authorization", `Bearer ${userB.accessToken}`),
      request(ctx.app)
        .patch(`/api/v1/budgets/${budgetAId}`)
        .set("Authorization", `Bearer ${userB.accessToken}`)
        .send({ limitPaise: "999999" }),
      request(ctx.app)
        .delete(`/api/v1/budgets/${budgetAId}`)
        .set("Authorization", `Bearer ${userB.accessToken}`),
    ]);

    expect(bGet.status).toBe(404);
    expect(bSum.status).toBe(404);
    expect(bPatch.status).toBe(404);
    expect(bDel.status).toBe(404);
  });

  it("derives refund-netted spending, preserves negative spend, clamps utilization to 0, and ignores transfers/CC payments/opening balances", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Budget Accounting User",
      email: "budget-accounting@example.com",
    });

    const [bank1Res, bank2Res, cardRes, catsRes] = await Promise.all([
      request(ctx.app)
        .post("/api/v1/accounts")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountType: "SAVINGS",
          bankName: "HDFC",
          nickname: "Main",
          openingBalancePaise: "10000000", // ₹1,00,000 opening balance
        }),
      request(ctx.app)
        .post("/api/v1/accounts")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountType: "SALARY",
          bankName: "SBI",
          nickname: "Secondary",
          openingBalancePaise: "5000000",
        }),
      request(ctx.app)
        .post("/api/v1/credit-cards")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          issuerBank: "ICICI",
          cardName: "Coral",
          last4: "4321",
          creditLimitPaise: "5000000",
          statementCycleDay: 20,
        }),
      request(ctx.app).get("/api/v1/categories").set("Authorization", `Bearer ${auth.accessToken}`),
    ]);

    const bank1Id = bank1Res.body.data.id as string;
    const bank2Id = bank2Res.body.data.id as string;
    const cardId = cardRes.body.data.id as string;
    const cats = catsRes.body.data as Array<{ id: string; name: string; kind: string }>;
    const foodCat = cats.find((c) => c.name === "Food")!;
    const travelCat = cats.find((c) => c.name === "Travel")!;
    const shoppingCat = cats.find((c) => c.name === "Shopping")!;
    const salaryCat = cats.find((c) => c.name === "Salary")!;

    // Create overall + Food + Travel budgets for 2026-12 (Shopping remains unbudgeted)
    const [overallB, foodB, travelB] = await Promise.all([
      request(ctx.app)
        .post("/api/v1/budgets")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({ monthKey: "2026-12", limitPaise: "1000000", alertAtPercent: 80 }), // ₹10,000
      request(ctx.app)
        .post("/api/v1/budgets")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          categoryId: foodCat.id,
          monthKey: "2026-12",
          limitPaise: "200000",
          alertAtPercent: 80,
        }), // ₹2,000
      request(ctx.app)
        .post("/api/v1/budgets")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          categoryId: travelCat.id,
          monthKey: "2026-12",
          limitPaise: "300000",
          alertAtPercent: 80,
        }), // ₹3,000
    ]);

    // 1. Income (Salary ₹50,000) & Transfer (₹20,000) -> 0 impact on expense budgets
    await request(ctx.app)
      .post("/api/v1/transactions/income")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: bank1Id,
        categoryId: salaryCat.id,
        amountPaise: "5000000",
        occurredAt: "2026-12-05T10:00:00.000Z",
        description: "Dec Salary",
      });
    await request(ctx.app)
      .post("/api/v1/transactions/transfer")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        fromAccountId: bank1Id,
        toAccountId: bank2Id,
        amountPaise: "2000000",
        occurredAt: "2026-12-06T10:00:00.000Z",
        description: "Bank transfer",
      });

    // 2. Food expenses: ₹1,000 bank expense + ₹1,500 card purchase = ₹2,500 gross
    const foodExpRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: bank1Id,
        categoryId: foodCat.id,
        amountPaise: "100000",
        occurredAt: "2026-12-07T10:00:00.000Z",
        description: "Groceries Lunch",
      });
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/purchases`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: foodCat.id,
        amountPaise: "150000",
        occurredAt: "2026-12-08T10:00:00.000Z",
        description: "Dinner Card",
      });

    // 3. CC bill payment (₹1,500) -> MUST NOT double-count as a second expense!
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${cardId}/payments`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        bankAccountId: bank1Id,
        amountPaise: "150000",
        occurredAt: "2026-12-09T10:00:00.000Z",
        description: "Card Bill Payment",
      });

    // 4. Refund ₹800 on Food in same month (net Food = 2500 - 800 = ₹1,700 -> 85% WARNING!)
    await request(ctx.app)
      .post("/api/v1/transactions/refund")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: bank1Id,
        originalTransactionId: foodExpRes.body.data.id,
        amountPaise: "80000",
        occurredAt: "2026-12-10T10:00:00.000Z",
        description: "Food partial refund",
      });

    // 5. Travel: Nov ₹2,000 expense + Dec ₹1,000 expense followed by Dec ₹1,500 refund!
    // Net Travel in Dec = 1000 - 1500 = -₹500 (-50000 paise -> negative spending preserved!)
    const novTravelRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: bank1Id,
        categoryId: travelCat.id,
        amountPaise: "200000",
        occurredAt: "2026-11-25T10:00:00.000Z",
        description: "Nov flight booking",
      });
    await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: bank1Id,
        categoryId: travelCat.id,
        amountPaise: "100000",
        occurredAt: "2026-12-11T10:00:00.000Z",
        description: "Dec cab",
      });
    await request(ctx.app)
      .post("/api/v1/transactions/refund")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: bank1Id,
        originalTransactionId: novTravelRes.body.data.id,
        amountPaise: "150000",
        occurredAt: "2026-12-12T10:00:00.000Z", // Refund posted in Dec reduces Dec consumption!
        description: "Flight cancellation refund",
      });

    // 6. Unbudgeted Shopping expense ₹500 + reversed ₹400 expense (net ₹500)
    await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: bank1Id,
        categoryId: shoppingCat.id,
        amountPaise: "50000",
        occurredAt: "2026-12-13T10:00:00.000Z",
        description: "Unbudgeted shirt",
      });
    const toReverseRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: bank1Id,
        categoryId: shoppingCat.id,
        amountPaise: "40000",
        occurredAt: "2026-12-14T10:00:00.000Z",
        description: "Accidental duplicate",
      });
    await request(ctx.app)
      .post(`/api/v1/transactions/${toReverseRes.body.data.id}/reverse`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ reason: "Entered twice" });

    // 7. Simulated EMI installment ledger entry: DEBIT EmiPrincipal LIABILITY (₹2,000) + DEBIT EXPENSE: EMI Interest (₹300)
    // CREDIT CreditCard LIABILITY (₹2,300) -> Budget MUST count ONLY ₹300 interest, NEVER ₹2,000 principal!
    const emiInterestCat = cats.find((c) => c.name === "EMI Interest" && c.kind === "EXPENSE")!;
    const emiPrincipalLedger = await ctx.db.prisma.ledgerAccount.create({
      data: {
        userId: auth.user.id,
        name: "EMI Principal Test Account",
        type: "LIABILITY",
        isSystem: true,
      },
    });
    const cardRecord = await ctx.db.prisma.creditCard.findFirstOrThrow({
      where: { id: cardId, userId: auth.user.id },
    });
    const emiInterestCatRow = await ctx.db.prisma.category.findFirstOrThrow({
      where: { id: emiInterestCat.id, userId: auth.user.id },
    });
    await ctx.db.prisma.$transaction(async (tx) => {
      const je = await tx.journalEntry.create({
        data: {
          userId: auth.user.id,
          kind: "EMI_INSTALLMENT",
          occurredAt: new Date("2026-12-15T10:00:00.000Z"),
          postedDateIst: new Date("2026-12-15T00:00:00.000Z"),
          description: "EMI Installment #1",
        },
      });
      await tx.journalLine.createMany({
        data: [
          {
            userId: auth.user.id,
            journalEntryId: je.id,
            ledgerAccountId: emiPrincipalLedger.id,
            direction: "DEBIT",
            amountPaise: 200000n,
          },
          {
            userId: auth.user.id,
            journalEntryId: je.id,
            ledgerAccountId: emiInterestCatRow.ledgerAccountId,
            direction: "DEBIT",
            amountPaise: 30000n,
          },
          {
            userId: auth.user.id,
            journalEntryId: je.id,
            ledgerAccountId: cardRecord.ledgerAccountId,
            direction: "CREDIT",
            amountPaise: 230000n,
          },
        ],
      });
    });

    // Check Food single budget summary (170,000 / 200,000 = 85% WARNING)
    const foodSumRes = await request(ctx.app)
      .get(`/api/v1/budgets/${foodB.body.data.id}/summary`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(foodSumRes.status).toBe(200);
    expect(foodSumRes.body.data.grossExpensesPaise).toBe("250000");
    expect(foodSumRes.body.data.refundsAndCreditsPaise).toBe("80000");
    expect(foodSumRes.body.data.spentPaise).toBe("170000");
    expect(foodSumRes.body.data.remainingPaise).toBe("30000");
    expect(foodSumRes.body.data.utilizationPercent).toBe(85);
    expect(foodSumRes.body.data.alertState).toBe("WARNING");
    expect(foodSumRes.body.data.isAlertTriggered).toBe(true);
    expect(foodSumRes.body.data.transactionCount).toBe(3);

    // Check Travel single budget summary (100,000 - 150,000 = -50,000 negative spend, 0% utilization!)
    const travelSumRes = await request(ctx.app)
      .get(`/api/v1/budgets/${travelB.body.data.id}/summary`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(travelSumRes.status).toBe(200);
    expect(travelSumRes.body.data.spentPaise).toBe("-50000");
    expect(travelSumRes.body.data.remainingPaise).toBe("350000"); // 300000 - (-50000)
    expect(travelSumRes.body.data.utilizationPercent).toBe(0);
    expect(travelSumRes.body.data.utilizationBps).toBe(0);
    expect(travelSumRes.body.data.alertState).toBe("OK");

    // Check Month-Wide Summary
    // Total Dec net spend: Food (170,000) + Travel (-50,000) + Shopping (50,000) + EMI Interest (30,000) = 200,000
    // Notice the 200,000 EMI principal repayment is excluded from expenses!
    const monthSumRes = await request(ctx.app)
      .get("/api/v1/budgets/summary?month=2026-12")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(monthSumRes.status).toBe(200);
    expect(monthSumRes.body.data.periodStartIst).toBe("2026-12-01");
    expect(monthSumRes.body.data.periodEndIst).toBe("2026-12-31");
    expect(monthSumRes.body.data.overallBudget.id).toBe(overallB.body.data.id);
    expect(monthSumRes.body.data.overallBudget.spentPaise).toBe("200000");
    expect(monthSumRes.body.data.totalExpensePaise).toBe("200000");
    expect(monthSumRes.body.data.totalBudgetedCategoriesSpentPaise).toBe("120000"); // Food + Travel
    expect(monthSumRes.body.data.unbudgetedExpensePaise).toBe("80000"); // Shopping (50k) + EMI Interest (30k)
    expect(monthSumRes.body.data.alertsCount).toBe(1); // Food WARNING
    expect(monthSumRes.body.data.exceededCount).toBe(0);
  });

  it("handles IST month boundaries, February & leap-year boundaries, multi-month carryover rollover, and alert states", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Rollover & IST User",
      email: "rollover-ist@example.com",
    });

    const [bankRes, catsRes] = await Promise.all([
      request(ctx.app)
        .post("/api/v1/accounts")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountType: "SAVINGS",
          bankName: "HDFC",
          nickname: "Rollover Bank",
          openingBalancePaise: "50000000",
        }),
      request(ctx.app).get("/api/v1/categories").set("Authorization", `Bearer ${auth.accessToken}`),
    ]);
    const bankId = bankRes.body.data.id as string;
    const foodCat = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    // 1. IST month boundary transactions:
    // 2026-11-30T18:29:59Z = 2026-11-30 23:59:59 IST (Nov)
    // 2026-11-30T18:30:00Z = 2026-12-01 00:00:00 IST (Dec)
    // 2028-02-29T18:29:59Z = 2028-02-29 23:59:59 IST (Feb leap day!)
    // 2028-02-29T18:30:00Z = 2028-03-01 00:00:00 IST (Mar)
    await Promise.all([
      request(ctx.app)
        .post("/api/v1/transactions/expense")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountId: bankId,
          categoryId: foodCat.id,
          amountPaise: "100000", // Nov ₹1,000
          occurredAt: "2026-11-30T18:29:59.000Z",
          description: "End of Nov IST",
        }),
      request(ctx.app)
        .post("/api/v1/transactions/expense")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountId: bankId,
          categoryId: foodCat.id,
          amountPaise: "200000", // Dec ₹2,000
          occurredAt: "2026-11-30T18:30:00.000Z",
          description: "Start of Dec IST",
        }),
      request(ctx.app)
        .post("/api/v1/transactions/expense")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountId: bankId,
          categoryId: foodCat.id,
          amountPaise: "150000", // Leap Feb 2028 ₹1,500
          occurredAt: "2028-02-29T18:29:59.000Z",
          description: "Leap Day IST",
        }),
      request(ctx.app)
        .post("/api/v1/transactions/expense")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountId: bankId,
          categoryId: foodCat.id,
          amountPaise: "300000", // Mar 2028 ₹3,000
          occurredAt: "2028-02-29T18:30:00.000Z",
          description: "Mar 1 IST",
        }),
    ]);

    // Multi-month rollover chain: 2026-11 -> 2026-12 -> 2027-01
    // Nov limit ₹5,000, spend ₹1,000 -> carries ₹4,000 to Dec
    // Dec limit ₹5,000 + ₹4,000 carryover = ₹9,000, spend ₹2,000 -> carries ₹7,000 to Jan 2027
    // Jan limit ₹5,000 + ₹7,000 carryover = ₹12,000
    await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: foodCat.id,
        monthKey: "2026-11",
        limitPaise: "500000",
        rolloverEnabled: true,
      });
    const decBudgetRes = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: foodCat.id,
        monthKey: "2026-12",
        limitPaise: "500000",
        rolloverEnabled: true,
      });
    const janBudgetRes = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: foodCat.id,
        monthKey: "2027-01",
        limitPaise: "500000",
        rolloverEnabled: true,
      });

    expect(decBudgetRes.body.data.spentPaise).toBe("200000");
    expect(decBudgetRes.body.data.carriedInFromPreviousPaise).toBe("400000");
    expect(decBudgetRes.body.data.effectiveLimitPaise).toBe("900000");
    expect(decBudgetRes.body.data.remainingPaise).toBe("700000");

    expect(janBudgetRes.body.data.carriedInFromPreviousPaise).toBe("700000");
    expect(janBudgetRes.body.data.effectiveLimitPaise).toBe("1200000");

    // Non-leap Feb 2027 and Leap Feb 2028 summary boundary checks
    const feb2027 = await request(ctx.app)
      .get("/api/v1/budgets/summary?month=2027-02")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(feb2027.body.data.periodStartIst).toBe("2027-02-01");
    expect(feb2027.body.data.periodEndIst).toBe("2027-02-28");

    const feb2028 = await request(ctx.app)
      .get("/api/v1/budgets/summary?month=2028-02")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(feb2028.body.data.periodStartIst).toBe("2028-02-01");
    expect(feb2028.body.data.periodEndIst).toBe("2028-02-29");
    expect(feb2028.body.data.totalExpensePaise).toBe("150000");

    // Alert threshold exact transitions on 2028-02 (limit ₹1,500 vs ₹1,875 -> 80% / 100%)
    const leapBudget = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        categoryId: foodCat.id,
        monthKey: "2028-02",
        limitPaise: "187500", // 150000 / 187500 = exactly 80.00%
        alertAtPercent: 80,
      });
    expect(leapBudget.body.data.utilizationPercent).toBe(80);
    expect(leapBudget.body.data.alertState).toBe("WARNING");

    // Lower threshold to 81 -> OK; lower limit to 150000 -> EXCEEDED (100%)
    const okPatch = await request(ctx.app)
      .patch(`/api/v1/budgets/${leapBudget.body.data.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ alertAtPercent: 81 });
    expect(okPatch.body.data.alertState).toBe("OK");

    const exceededPatch = await request(ctx.app)
      .patch(`/api/v1/budgets/${leapBudget.body.data.id}`)
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({ limitPaise: "150000" });
    expect(exceededPatch.body.data.utilizationPercent).toBe(100);
    expect(exceededPatch.body.data.alertState).toBe("EXCEEDED");
  });

  it("handles concurrent creation, idempotent retries, and large BigInt paise precision", async () => {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Budget Concurrency User",
      email: "budget-conc@example.com",
    });

    const [bankRes, catsRes] = await Promise.all([
      request(ctx.app)
        .post("/api/v1/accounts")
        .set("Authorization", `Bearer ${auth.accessToken}`)
        .send({
          accountType: "SAVINGS",
          bankName: "HDFC",
          nickname: "Whale Bank",
          openingBalancePaise: "9007199254740993000", // > Number.MAX_SAFE_INTEGER
        }),
      request(ctx.app).get("/api/v1/categories").set("Authorization", `Bearer ${auth.accessToken}`),
    ]);
    const bankId = bankRes.body.data.id as string;
    const foodCat = (catsRes.body.data as Array<{ id: string; name: string }>).find(
      (c) => c.name === "Food",
    )!;

    // 1. 6 parallel creation attempts without idempotency key for same overall budget -> 1 wins, 5 conflict (409)
    const concurrentOverall = await Promise.all(
      Array.from({ length: 6 }, () =>
        request(ctx.app)
          .post("/api/v1/budgets")
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .send({
            monthKey: "2026-12",
            limitPaise: "10000000",
          }),
      ),
    );
    const createdCount = concurrentOverall.filter((r) => r.status === 201).length;
    const conflictCount = concurrentOverall.filter((r) => r.status === 409).length;
    expect(createdCount).toBe(1);
    expect(conflictCount).toBe(5);

    // 2. Concurrent idempotent retries with identical Idempotency-Key -> only 1 record created, conflict on different body
    const idemKey = `budget-idem-${randomUUID()}`;
    const retryPayload = {
      categoryId: foodCat.id,
      monthKey: "2026-12",
      limitPaise: "9007199254740993000", // > Number.MAX_SAFE_INTEGER!
      alertAtPercent: 80,
    };

    const parallelIdem = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(ctx.app)
          .post("/api/v1/budgets")
          .set("Authorization", `Bearer ${auth.accessToken}`)
          .set("Idempotency-Key", idemKey)
          .send(retryPayload),
      ),
    );
    expect(parallelIdem.every((r) => r.status === 201 || r.status === 200)).toBe(true);
    const uniqueBudgetIds = new Set(parallelIdem.map((r) => r.body.data.id as string));
    expect(uniqueBudgetIds.size).toBe(1);

    const idemConflictRes = await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .set("Idempotency-Key", idemKey)
      .send({ ...retryPayload, limitPaise: "9007199254740993001" });
    expect(idemConflictRes.status).toBe(409);
    expect(idemConflictRes.body.error.code).toBe("IDEMPOTENCY_CONFLICT");

    // 3. BigInt precision expense calculation past Number.MAX_SAFE_INTEGER
    const whaleExpRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountId: bankId,
        categoryId: foodCat.id,
        amountPaise: "7205759403792794400", // 80.00% of 9007199254740993000 exactly!
        occurredAt: "2026-12-15T12:00:00.000Z",
        description: "Exact 80% BigInt expense",
      });
    expect(whaleExpRes.status).toBe(201);

    const budgetId = Array.from(uniqueBudgetIds)[0]!;
    const getWhaleBudget = await request(ctx.app)
      .get(`/api/v1/budgets/${budgetId}`)
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(getWhaleBudget.status).toBe(200);
    expect(getWhaleBudget.body.data.spentPaise).toBe("7205759403792794400");
    expect(getWhaleBudget.body.data.remainingPaise).toBe("1801439850948198600");
    expect(getWhaleBudget.body.data.utilizationPercent).toBe(80);
    expect(getWhaleBudget.body.data.alertState).toBe("WARNING");
  });
});
