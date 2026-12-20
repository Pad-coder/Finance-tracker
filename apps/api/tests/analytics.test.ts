import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AnalyticsRepository } from "../src/modules/analytics/analytics.repository.js";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

describe("Phase 3 Step 7: Analytics & Net Worth Module (Income, Expenses, Cash Flow, Budgets, Net Worth, Snapshots & Concurrency)", () => {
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

  async function setupUser(email: string, openingBalancePaise = "5000000") {
    const auth = await registerTestUser(ctx.app, {
      fullName: "Analytics User",
      email,
    });

    const catsRes = await request(ctx.app)
      .get("/api/v1/categories")
      .set("Authorization", `Bearer ${auth.accessToken}`);
    expect(catsRes.status).toBe(200);
    const categories = catsRes.body.data as Array<{
      id: string;
      name: string;
      kind: string;
      isSystem: boolean;
      ledgerAccountId: string;
    }>;

    const salaryCat = categories.find(
      (c) => c.name === "Salary" && c.kind === "INCOME" && c.isSystem,
    )!;
    const freelanceCat = categories.find((c) => c.name === "Freelance" && c.kind === "INCOME")!;
    const rentCat = categories.find((c) => c.name === "Rent" && c.kind === "EXPENSE")!;
    const shoppingCat = categories.find((c) => c.name === "Shopping" && c.kind === "EXPENSE")!;
    const groceriesCat = categories.find((c) => c.name === "Groceries" && c.kind === "EXPENSE")!;

    const bankARes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "SAVINGS",
        bankName: "HDFC Bank",
        nickname: "Main HDFC",
        openingBalancePaise,
        openingDate: "2024-01-01",
      });
    expect(bankARes.status).toBe(201);
    const bankA = bankARes.body.data as { id: string; ledgerAccountId: string };

    const bankBRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        accountType: "WALLET",
        bankName: "Paytm",
        nickname: "Daily Wallet",
        openingBalancePaise: "0",
        openingDate: "2024-01-01",
      });
    expect(bankBRes.status).toBe(201);
    const wallet = bankBRes.body.data as { id: string; ledgerAccountId: string };

    const cardRes = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${auth.accessToken}`)
      .send({
        issuerBank: "ICICI Bank",
        cardName: "Coral",
        last4: "4242",
        network: "VISA",
        creditLimitPaise: "10000000", // ₹1,00,000
        statementCycleDay: 20,
        gracePeriodDays: 20,
        openingDate: "2024-01-01",
      });
    expect(cardRes.status).toBe(201);
    const card = cardRes.body.data as { id: string; ledgerAccountId: string };

    return {
      auth,
      salaryCat,
      freelanceCat,
      rentCat,
      shoppingCat,
      groceriesCat,
      bankA,
      wallet,
      card,
    };
  }

  it("handles system vs custom Salary categories, card purchases vs bill payments, transfers, loan disbursements, opening/adjustment reversals, and budget reuse", async () => {
    const f = await setupUser("ana-core@example.com", "5000000"); // ₹50,000 opening

    // Custom INCOME category ("Bonus", isSystem = false -> must go to otherIncomePaise!)
    const customSalRes = await request(ctx.app)
      .post("/api/v1/categories")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ name: "Bonus", kind: "INCOME" });
    expect(customSalRes.status).toBe(201);
    const customSalCatId = customSalRes.body.data.id as string;

    // 1. System Salary ₹1,00,000 + Custom "Bonus" ₹15,000 + Freelance ₹5,000 in 2026-10
    await request(ctx.app)
      .post("/api/v1/transactions/income")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        categoryId: f.salaryCat.id,
        amountPaise: "10000000",
        description: "Oct Salary",
        occurredAt: "2026-10-05T10:00:00.000Z",
      });
    await request(ctx.app)
      .post("/api/v1/transactions/income")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        categoryId: customSalCatId,
        amountPaise: "1500000",
        description: "Side Stipend",
        occurredAt: "2026-10-06T10:00:00.000Z",
      });
    await request(ctx.app)
      .post("/api/v1/transactions/income")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        categoryId: f.freelanceCat.id,
        amountPaise: "500000",
        description: "Design gig",
        occurredAt: "2026-10-07T10:00:00.000Z",
      });

    // 2. Bank Rent Expense ₹20,000 + Credit Card Purchase ₹10,000 + CC Bill Payment ₹6,000
    await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        categoryId: f.rentCat.id,
        amountPaise: "2000000",
        description: "Oct Rent",
        occurredAt: "2026-10-08T10:00:00.000Z",
      });
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${f.card.id}/purchases`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        categoryId: f.shoppingCat.id,
        amountPaise: "1000000",
        description: "Card shopping",
        occurredAt: "2026-10-09T10:00:00.000Z",
      });
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${f.card.id}/payments`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        bankAccountId: f.bankA.id,
        amountPaise: "600000",
        occurredAt: "2026-10-15T10:00:00.000Z",
      });

    // 3. Bank-to-Wallet Transfer ₹30,000 + Transfer Reversal; EMI NEW_LOAN_DISBURSEMENT ₹50,000 (TRANSFER LIABILITY->ASSET)
    const xferRes = await request(ctx.app)
      .post("/api/v1/transactions/transfer")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        fromAccountId: f.bankA.id,
        toAccountId: f.wallet.id,
        amountPaise: "3000000",
        description: "Load wallet",
        occurredAt: "2026-10-10T10:00:00.000Z",
      });
    expect(xferRes.status).toBe(201);

    const revXfer = await request(ctx.app)
      .post(`/api/v1/transactions/${xferRes.body.data.id}/reverse`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ reason: "Reverse transfer" });
    expect(revXfer.status).toBe(201);

    const xferKeep = await request(ctx.app)
      .post("/api/v1/transactions/transfer")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        fromAccountId: f.bankA.id,
        toAccountId: f.wallet.id,
        amountPaise: "1000000",
        description: "Keep wallet load",
        occurredAt: "2026-10-11T10:00:00.000Z",
      });
    expect(xferKeep.status).toBe(201);

    const loanRes = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: f.bankA.id,
        title: "Instant Personal Loan",
        principalPaise: "5000000",
        annualInterestBps: 0,
        gstRateBps: 0,
        tenureMonths: 5,
        startDate: "2026-11-01",
        emiDayOfMonth: 1,
        occurredAt: "2026-10-12T10:00:00.000Z",
      });
    expect(loanRes.status).toBe(201);

    // 4. Reversal of OPENING_BALANCE and ADJUSTMENT (both in 2026-10) -> must NOT enter operational cash flow!
    const bankCRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountType: "CURRENT",
        bankName: "SBI",
        nickname: "Side Account",
        openingBalancePaise: "2500000",
        openingDate: "2026-10-02",
      });
    expect(bankCRes.status).toBe(201);
    const bankCId = bankCRes.body.data.id as string;

    const bankCEntries = await request(ctx.app)
      .get(`/api/v1/transactions?accountId=${bankCId}&kind=OPENING_BALANCE`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    const openingEntryId = bankCEntries.body.data[0].id as string;

    const adjRes = await request(ctx.app)
      .post("/api/v1/transactions/adjustment")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: bankCId,
        direction: "INCREASE",
        amountPaise: "200000",
        reason: "Audit error",
        occurredAt: "2026-10-14T10:00:00.000Z",
      });
    expect(adjRes.status).toBe(201);

    await request(ctx.app)
      .post(`/api/v1/transactions/${openingEntryId}/reverse`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ reason: "Wrong opening date" });
    await request(ctx.app)
      .post(`/api/v1/transactions/${adjRes.body.data.id}/reverse`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ reason: "Revert adjustment" });

    // Budget on Rent for 2026-10 to confirm reuse parity
    await request(ctx.app)
      .post("/api/v1/budgets")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        categoryId: f.rentCat.id,
        monthKey: "2026-10",
        limitPaise: "1500000", // ₹15,000 -> Rent ₹20,000 EXCEEDED!
      });

    // Verify Income Analytics
    const incRes = await request(ctx.app)
      .get("/api/v1/analytics/income?month=2026-10")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(incRes.status).toBe(200);
    expect(incRes.body.data.totalIncomePaise).toBe("12000000"); // 100k + 15k + 5k
    expect(incRes.body.data.salaryIncomePaise).toBe("10000000"); // ONLY system Salary!
    expect(incRes.body.data.otherIncomePaise).toBe("2000000"); // custom "Salary" + Freelance

    // Verify Expense Analytics (Rent 20k + Shopping 10k = 30k; CC payment 6k & transfers excluded!)
    const expRes = await request(ctx.app)
      .get("/api/v1/analytics/expenses?month=2026-10")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(expRes.status).toBe(200);
    expect(expRes.body.data.totalExpensePaise).toBe("3000000");

    // Verify Cash Flow Analytics across 2026-10..2026-12 (so Oct reversals & Dec voidEntry both tested)
    const cfRes = await request(ctx.app)
      .get("/api/v1/analytics/cash-flow?from=2026-10-01&to=2026-12-31&granularity=month")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(cfRes.status).toBe(200);
    // Received: 1,20,000 Income + 50,000 Loan Disbursement = 1,70,000
    expect(cfRes.body.data.totalMoneyReceivedPaise).toBe("17000000");
    expect(cfRes.body.data.receivedBreakdown.incomeReceiptsPaise).toBe("12000000");
    expect(cfRes.body.data.receivedBreakdown.loanDisbursementsPaise).toBe("5000000");
    // Spent: 20,000 Bank Rent + 6,000 CC Payment = 26,000 (Opening & Adjustment + their reversals excluded!)
    expect(cfRes.body.data.totalMoneySpentPaise).toBe("2600000");
    expect(cfRes.body.data.spentBreakdown.bankExpensesPaise).toBe("2000000");
    expect(cfRes.body.data.spentBreakdown.creditCardPaymentsPaise).toBe("600000");
    expect(cfRes.body.data.netCashFlowPaise).toBe("14400000"); // 1,70,000 - 26,000
    // Internal transfer: (+30k - 30k reversed + 10k kept) = 10,000
    expect(cfRes.body.data.internalTransfersPaise).toBe("1000000");

    // Verify Budgets Analytics matches /budgets/summary bit-for-bit
    const [anaBudgets, rawBudgets] = await Promise.all([
      request(ctx.app)
        .get("/api/v1/analytics/budgets?month=2026-10&historyMonths=2")
        .set("Authorization", `Bearer ${f.auth.accessToken}`),
      request(ctx.app)
        .get("/api/v1/budgets/summary?month=2026-10")
        .set("Authorization", `Bearer ${f.auth.accessToken}`),
    ]);
    expect(anaBudgets.status).toBe(200);
    expect(anaBudgets.body.data.currentMonth).toEqual(rawBudgets.body.data);
    expect(anaBudgets.body.data.overBudgetCategories).toHaveLength(1);
    expect(anaBudgets.body.data.overBudgetCategories[0].categoryId).toBe(f.rentCat.id);
  });

  it("computes largest expenses (original, refunded, reversed, net), cross-month refunds, EMI partial/foreclosure accounting, and credit utilization", async () => {
    const f = await setupUser("ana-emi@example.com", "20000000"); // ₹2,00,000

    // E1: Bank ₹50,000 in 2026-08, partial refund ₹15,000 in 2026-09
    const e1 = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        categoryId: f.shoppingCat.id,
        amountPaise: "5000000",
        description: "Laptop",
        occurredAt: "2026-08-10T10:00:00.000Z",
      });
    await request(ctx.app)
      .post("/api/v1/transactions/refund")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        originalTransactionId: e1.body.data.id,
        amountPaise: "1500000",
        description: "Partial refund laptop",
        occurredAt: "2026-09-05T10:00:00.000Z",
      });

    // E2: ₹40,000 fully reversed in 2026-08; E3: ₹20,000 untouched in 2026-08
    const e2 = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        categoryId: f.groceriesCat.id,
        amountPaise: "4000000",
        description: "Mistake bulk order",
        occurredAt: "2026-08-11T10:00:00.000Z",
      });
    await request(ctx.app)
      .post(`/api/v1/transactions/${e2.body.data.id}/reverse`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ reason: "Duplicate entry" });

    await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        categoryId: f.groceriesCat.id,
        amountPaise: "2000000",
        description: "Monthly provisions",
        occurredAt: "2026-08-12T10:00:00.000Z",
      });

    // Default largest expenses in 2026-08..09: E1 ranked #1 (net 35k, orig 50k, refund 15k), E3 #2 (20k), E2 excluded!
    const expDefault = await request(ctx.app)
      .get("/api/v1/analytics/expenses?from=2026-08-01&to=2026-09-30")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(expDefault.status).toBe(200);
    const largest = expDefault.body.data.largestTransactions as Array<{
      journalEntryId: string;
      originalAmountPaise: string;
      refundedAmountPaise: string;
      reversedAmountPaise: string;
      netExpensePaise: string;
      isReversed: boolean;
    }>;
    expect(largest.map((x) => x.journalEntryId)).not.toContain(e2.body.data.id);
    expect(largest[0]).toMatchObject({
      journalEntryId: e1.body.data.id,
      originalAmountPaise: "5000000",
      refundedAmountPaise: "1500000",
      reversedAmountPaise: "0",
      netExpensePaise: "3500000",
      isReversed: false,
    });
    expect(largest[1]!.netExpensePaise).toBe("2000000");

    // Cross-month refund leaves 2026-09 net expense negative (-₹15,000)!
    const sepExp = await request(ctx.app)
      .get("/api/v1/analytics/expenses?month=2026-09")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(sepExp.body.data.totalExpensePaise).toBe("-1500000");

    // includeReversed=true surfaces E2 with reversedAmountPaise = 40k, net = 0
    const expIncRev = await request(ctx.app)
      .get(
        "/api/v1/analytics/expenses?month=2026-08&includeReversed=true&includeFullyRefunded=true",
      )
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    const e2Row = (expIncRev.body.data.largestTransactions as typeof largest).find(
      (x) => x.journalEntryId === e2.body.data.id,
    )!;
    expect(e2Row).toMatchObject({
      originalAmountPaise: "4000000",
      refundedAmountPaise: "0",
      reversedAmountPaise: "4000000",
      netExpensePaise: "0",
      isReversed: true,
    });

    // EMI Purchase -> Conversion (with ₹500 fee) -> partial payment -> foreclosure -> reversal
    const cardPurch = await request(ctx.app)
      .post(`/api/v1/credit-cards/${f.card.id}/purchases`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        categoryId: f.shoppingCat.id,
        amountPaise: "2400000",
        description: "Phone for EMI",
        occurredAt: "2026-10-05T10:00:00.000Z",
      });
    const emiConv = await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        sourceType: "CREDIT_CARD",
        creationMode: "CONVERT_CARD_PURCHASE",
        creditCardId: f.card.id,
        convertedFromEntryId: cardPurch.body.data.id,
        title: "Phone 3M EMI",
        principalPaise: "2400000",
        annualInterestBps: 1200,
        gstRateBps: 1800,
        processingFeePaise: "50000",
        tenureMonths: 3,
        startDate: "2026-10-10",
        emiDayOfMonth: 10,
        occurredAt: "2026-10-06T10:00:00.000Z",
      });
    expect(emiConv.status).toBe(201);
    const emiPlan = emiConv.body.data as {
      id: string;
      installments: Array<{
        totalPaise: string;
        interestPaise: string;
        gstPaise: string;
        principalPaise: string;
      }>;
    };
    const inst1 = emiPlan.installments[0]!;

    // Partial payment (100000) + rest of installment #1
    await request(ctx.app)
      .post(`/api/v1/emis/${emiPlan.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ amountPaise: "100000", occurredAt: "2026-10-10T10:00:00.000Z" });
    const inst1Rem = BigInt(inst1.totalPaise) - 100000n;
    await request(ctx.app)
      .post(`/api/v1/emis/${emiPlan.id}/installments/1/payments`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ amountPaise: inst1Rem.toString(), occurredAt: "2026-10-11T10:00:00.000Z" });

    // Only original 24,00,000 + processing 50,000 + inst1 (interest + gst) are in Oct expenses! Principal NOT double counted!
    const expectedOctEmiExp =
      2400000n + 50000n + BigInt(inst1.interestPaise) + BigInt(inst1.gstPaise);
    const octExp = await request(ctx.app)
      .get("/api/v1/analytics/expenses?month=2026-10")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(octExp.body.data.totalExpensePaise).toBe(expectedOctEmiExp.toString());

    // Foreclose with ₹300 fee -> check expense increases strictly by ₹300 fee, then reverse foreclosure
    const foreclose = await request(ctx.app)
      .post(`/api/v1/emis/${emiPlan.id}/foreclose`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ foreclosureFeePaise: "30000", occurredAt: "2026-10-15T10:00:00.000Z" });
    expect(foreclose.status).toBe(201);

    const octExpAfterFc = await request(ctx.app)
      .get("/api/v1/analytics/expenses?month=2026-10")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(octExpAfterFc.body.data.totalExpensePaise).toBe((expectedOctEmiExp + 30000n).toString());

    // Reverse foreclosure -> restores active EMI principal
    await request(ctx.app)
      .post(`/api/v1/transactions/${foreclose.body.data.entry.id}/reverse`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ reason: "Undo foreclosure" });

    // Add a Bank Loan EMI + an overpaid Card 2 to verify credit utilization formula!
    await request(ctx.app)
      .post("/api/v1/emis")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        sourceType: "BANK_LOAN",
        creationMode: "NEW_LOAN_DISBURSEMENT",
        bankAccountId: f.bankA.id,
        title: "Home Improvement Loan",
        principalPaise: "20000000",
        annualInterestBps: 0,
        gstRateBps: 0,
        tenureMonths: 10,
        startDate: "2026-11-01",
        emiDayOfMonth: 1,
        occurredAt: "2026-10-16T10:00:00.000Z",
      });
    const card2Res = await request(ctx.app)
      .post("/api/v1/credit-cards")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        issuerBank: "Axis",
        cardName: "Ace",
        last4: "9999",
        network: "MASTERCARD",
        creditLimitPaise: "5000000", // ₹50,000
        statementCycleDay: 15,
        gracePeriodDays: 20,
        openingDate: "2024-01-01",
      });
    const card2 = card2Res.body.data as { id: string };
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${card2.id}/payments`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        bankAccountId: f.bankA.id,
        amountPaise: "400000", // Overpaid -₹4,000!
        occurredAt: "2026-10-17T10:00:00.000Z",
      });

    const nw = await request(ctx.app)
      .get("/api/v1/analytics/net-worth")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(nw.status).toBe(200);
    // Active Card 1 limit (1,00,000) + Card 2 limit (50,000) = 1,50,000 (15,000,000 paise)
    // Used credit = Card 1 balance (processing 50k + inst1 total) + Card 1 active remaining principal + max(0, -400k Card 2) + 0 Bank Loan EMI
    expect(nw.body.data.creditUtilization.totalLimitPaise).toBe("15000000");
    expect(BigInt(String(nw.body.data.creditUtilization.usedCreditPaise))).toBe(
      50000n + BigInt(inst1.totalPaise) + (2400000n - BigInt(inst1.principalPaise)),
    );
    expect(nw.body.data.userConfiguredNetWorth.creditCardSurplusAssetsPaise).toBe("400000");
    expect(nw.body.data.fullLedgerPosition.ledgerVerified).toBe(true);
    expect(nw.body.data.fullLedgerPosition.unclassifiedBalancePaise).toBe("0");
  });

  it("separates user-configured Net Worth vs full ledger position, reclassifies negative/overpaid balances under chk_net_worth_snapshot_totals, excludes virtual SavingsGoals, and handles archived non-zero accounts", async () => {
    const f = await setupUser("ana-nw@example.com", "8000000"); // Bank A = ₹80,000

    // Bank B: open with ₹10,000, spend ₹5,000, reverse opening -> balance = -₹5,000, then exclude from Net Worth!
    const bankBRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountType: "CURRENT",
        bankName: "Kotak",
        nickname: "Excluded Current",
        openingBalancePaise: "1000000",
        openingDate: "2024-01-01",
      });
    const bankBId = bankBRes.body.data.id as string;
    await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: bankBId,
        categoryId: f.groceriesCat.id,
        amountPaise: "500000",
        description: "Cash spend",
      });
    const bankBOpenTx = await request(ctx.app)
      .get(`/api/v1/transactions?accountId=${bankBId}&kind=OPENING_BALANCE`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    await request(ctx.app)
      .post(`/api/v1/transactions/${bankBOpenTx.body.data[0].id}/reverse`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ reason: "Overdraft test" });
    await request(ctx.app)
      .patch(`/api/v1/accounts/${bankBId}`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ includeInNetWorth: false });

    // Bank C: ₹1,000 and archived (must still count for ledger parity!)
    const bankCRes = await request(ctx.app)
      .post("/api/v1/accounts")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountType: "CASH",
        bankName: "Cash",
        nickname: "Old Wallet",
        openingBalancePaise: "100000",
        openingDate: "2024-01-01",
      });
    await request(ctx.app)
      .delete(`/api/v1/accounts/${bankCRes.body.data.id}`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`);

    // Overpay Card by ₹2,000 (card liability = -200,000 -> reclassified as asset surplus!)
    await request(ctx.app)
      .post(`/api/v1/credit-cards/${f.card.id}/payments`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ bankAccountId: f.bankA.id, amountPaise: "200000" });

    // Virtual SavingsGoal ₹10,000 -> MUST NOT inflate assets!
    const sg = await request(ctx.app)
      .post("/api/v1/savings-goals")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ name: "Emergency", targetAmountPaise: "5000000", linkedAccountId: f.bankA.id });
    await request(ctx.app)
      .post(`/api/v1/savings-goals/${sg.body.data.id}/allocations`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ bankAccountId: f.bankA.id, direction: "ALLOCATE", amountPaise: "1000000" });

    const nw = await request(ctx.app)
      .get("/api/v1/analytics/net-worth")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(nw.status).toBe(200);
    // Bank A = 78k, Bank C = 1k, Card Surplus = 2k -> User Assets = 81k (8100000), User Liab = 0!
    expect(nw.body.data.userConfiguredNetWorth).toMatchObject({
      totalAssetsPaise: "8100000",
      totalLiabilitiesPaise: "0",
      netWorthPaise: "8100000",
      bankAssetsPaise: "7800000",
      cashAndWalletAssetsPaise: "100000",
      creditCardSurplusAssetsPaise: "200000",
    });
    expect(nw.body.data.excludedFromNetWorth).toMatchObject({
      excludedPositiveAssetsPaise: "0",
      excludedBankOverdraftsPaise: "500000",
      excludedNetPaise: "-500000",
      excludedAccountsCount: 1,
    });
    expect(nw.body.data.fullLedgerPosition).toMatchObject({
      totalAssetsPaise: "8100000",
      totalLiabilitiesPaise: "500000",
      netPositionPaise: "7600000",
      ledgerVerified: true,
    });
    expect(nw.body.data.informational).toEqual({
      virtualSavingsGoalAllocatedPaise: "1000000",
      archivedNonZeroAccountsCount: 1,
    });

    // Save NetWorthSnapshot (totalAssets=8100000, totalLiabilities=0 -> satisfies PostgreSQL chk_net_worth_snapshot_totals!)
    const snap = await request(ctx.app)
      .post("/api/v1/analytics/net-worth/snapshots")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({});
    expect(snap.status).toBe(200);
    expect(snap.body.data.snapshots[0]).toMatchObject({
      totalAssetsPaise: "8100000",
      totalLiabilitiesPaise: "0",
      netWorthPaise: "8100000",
    });
  });

  it("enforces completed-months-only exact month-end history (leap year 2024-02-29), ledger/config staleness, current-config policy, concurrent snapshot isolation & lock cleanup, and multi-tenant isolation", async () => {
    const f = await setupUser("ana-hist@example.com", "5000000");
    const other = await setupUser("ana-other@example.com", "99999900");

    // 1. Transactions across Jan-Mar 2024 + IST midnight boundary (2024-02-28T18:30:00Z == 2024-02-29 00:00 IST)
    await request(ctx.app)
      .post("/api/v1/transactions/income")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        categoryId: f.salaryCat.id,
        amountPaise: "2000000",
        description: "Leap Day IST Bonus",
        occurredAt: "2024-02-28T18:30:00.000Z", // 2024-02-29 in IST!
      });
    await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        categoryId: f.groceriesCat.id,
        amountPaise: "500000",
        description: "Mar Spend",
        occurredAt: "2024-03-10T10:00:00.000Z",
      });

    // Save snapshot ONLY on 2024-02-15 (mid-Feb, BEFORE Feb 29 bonus!) and on 2024-03-31
    await request(ctx.app)
      .post("/api/v1/analytics/net-worth/snapshots")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ snapshotDate: "2024-02-15" });
    await request(ctx.app)
      .post("/api/v1/analytics/net-worth/snapshots")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ snapshotDate: "2024-03-31" });

    // Query monthly history across 2024-01..2024-03 -> Feb MUST be exact 2024-02-29 LEDGER_COMPUTED (70k), NEVER 2024-02-15 (50k)!
    const hist1 = await request(ctx.app)
      .get("/api/v1/analytics/net-worth/history?granularity=monthly&from=2024-01-01&to=2024-03-31")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(hist1.status).toBe(200);
    expect(hist1.body.data.points).toHaveLength(3);
    expect(hist1.body.data.points[0]).toMatchObject({
      snapshotDate: "2024-01-31",
      netWorthPaise: "5000000",
      source: "LEDGER_COMPUTED",
    });
    expect(hist1.body.data.points[1]).toMatchObject({
      snapshotDate: "2024-02-29",
      netWorthPaise: "7000000",
      source: "LEDGER_COMPUTED",
    });
    expect(hist1.body.data.points[2]).toMatchObject({
      snapshotDate: "2024-03-31",
      netWorthPaise: "6500000",
      source: "SNAPSHOT",
      isLedgerStale: false,
      isConfigStale: false,
      isStale: false,
      configPolicy: "PERSISTED_AT_SNAPSHOT_TIME",
    });

    // Reject future snapshot & oversized history window & inverted ranges
    const futureSnap = await request(ctx.app)
      .post("/api/v1/analytics/net-worth/snapshots")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ snapshotDate: "2099-01-01" });
    expect(futureSnap.status).toBe(400);
    const badDailyWindow = await request(ctx.app)
      .get("/api/v1/analytics/net-worth/history?granularity=daily&from=2024-01-01&to=2025-12-31")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(badDailyWindow.status).toBe(400);

    // Trigger ledger staleness on 2024-03-31 via backdated expense on 2024-03-20
    await new Promise((resolve) => setTimeout(resolve, 20));
    const lateExpRes = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({
        accountId: f.bankA.id,
        categoryId: f.groceriesCat.id,
        amountPaise: "300000",
        description: "Late-posted Mar bill",
        occurredAt: "2024-03-20T10:00:00.000Z",
      });
    expect(lateExpRes.status).toBe(201);
    const histLedgerStale = await request(ctx.app)
      .get("/api/v1/analytics/net-worth/history?granularity=monthly&from=2024-03-01&to=2024-03-31")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(histLedgerStale.body.data.points[0].isLedgerStale).toBe(true);
    expect(histLedgerStale.body.data.points[0].isStale).toBe(true);

    // Trigger config staleness on 2024-03-31 by toggling includeInNetWorth = false on wallet & rebuild
    await new Promise((resolve) => setTimeout(resolve, 20));
    const patchWalletRes = await request(ctx.app)
      .patch(`/api/v1/accounts/${f.wallet.id}`)
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ includeInNetWorth: false });
    expect(patchWalletRes.status).toBe(200);
    const histConfigStale = await request(ctx.app)
      .get("/api/v1/analytics/net-worth/history?granularity=monthly&from=2024-03-01&to=2024-03-31")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(histConfigStale.body.data.points[0].isConfigStale).toBe(true);
    expect(histConfigStale.body.data.points[0].isStale).toBe(true);

    // Rebuild 2024-03-31 snapshot -> updated to 6,200,000n and stale flags clear!
    const rebuild = await request(ctx.app)
      .post("/api/v1/analytics/net-worth/snapshots")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({ snapshotDate: "2024-03-31" });
    expect(rebuild.status).toBe(200);
    expect(rebuild.body.data.snapshots[0].netWorthPaise).toBe("6200000");

    const histRebuilt = await request(ctx.app)
      .get("/api/v1/analytics/net-worth/history?granularity=monthly&from=2024-03-01&to=2024-03-31")
      .set("Authorization", `Bearer ${f.auth.accessToken}`);
    expect(histRebuilt.body.data.points[0].isStale).toBe(false);

    // Concurrent snapshots + concurrent ledger writes + lock cleanup verification
    const concurrentOps = await Promise.all([
      request(ctx.app)
        .post("/api/v1/analytics/net-worth/snapshots")
        .set("Authorization", `Bearer ${f.auth.accessToken}`)
        .send({}),
      request(ctx.app)
        .post("/api/v1/analytics/net-worth/snapshots")
        .set("Authorization", `Bearer ${f.auth.accessToken}`)
        .send({}),
      request(ctx.app)
        .post("/api/v1/transactions/expense")
        .set("Authorization", `Bearer ${f.auth.accessToken}`)
        .send({
          accountId: f.bankA.id,
          categoryId: f.groceriesCat.id,
          amountPaise: "100000",
          description: "Concurrent spend",
        }),
      request(ctx.app)
        .post("/api/v1/analytics/net-worth/snapshots")
        .set("Authorization", `Bearer ${f.auth.accessToken}`)
        .send({}),
    ]);
    for (const r of concurrentOps) {
      expect([200, 201]).toContain(r.status);
    }

    // Simulate an exception inside session-locked callback and verify lock is released cleanly!
    const directRepo = new AnalyticsRepository(ctx.db.prisma, ctx.db.pool);
    await expect(
      directRepo.runWithSnapshotSessionLock(f.auth.user.id, () =>
        Promise.reject(new Error("Simulated mid-snapshot failure")),
      ),
    ).rejects.toThrow("Simulated mid-snapshot failure");

    const postErrorSnap = await request(ctx.app)
      .post("/api/v1/analytics/net-worth/snapshots")
      .set("Authorization", `Bearer ${f.auth.accessToken}`)
      .send({});
    expect(postErrorSnap.status).toBe(200);

    // Multi-tenant isolation: empty/other user never sees f's ₹61k or ₹99,999.99 cross-leakage
    const otherDash = await request(ctx.app)
      .get("/api/v1/analytics/dashboard?month=2024-02")
      .set("Authorization", `Bearer ${other.auth.accessToken}`);
    expect(otherDash.status).toBe(200);
    expect(otherDash.body.data.income.totalIncomePaise).toBe("0");
    expect(otherDash.body.data.balances.userConfiguredNetWorth.netWorthPaise).toBe("99999900");
  });

  it("handles large BigInt paise precision and 5,000+ transaction history efficiently", async () => {
    const f = await setupUser("ana-perf@example.com", "900000000000001"); // ₹90,000,000,000,000.01

    // Batch-seed 5,000 EXPENSE JournalEntries (10,000 JournalLines) directly in PostgreSQL across 2025-01..2025-10
    const entryCount = 5000;
    const eachAmount = 10000n; // ₹100.00
    const entriesData = Array.from({ length: entryCount }, (_, i) => {
      const month = (i % 10) + 1;
      const day = (i % 28) + 1;
      const iso = `2025-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      return {
        id: randomUUID(),
        userId: f.auth.user.id,
        kind: "EXPENSE" as const,
        occurredAt: new Date(`${iso}T10:00:00.000Z`),
        postedDateIst: new Date(`${iso}T00:00:00.000Z`),
        description: `Bulk tx #${i + 1}`,
      };
    });
    const linesData = entriesData.flatMap((e) => [
      {
        id: randomUUID(),
        userId: f.auth.user.id,
        journalEntryId: e.id,
        ledgerAccountId: f.groceriesCat.ledgerAccountId,
        direction: "DEBIT" as const,
        amountPaise: eachAmount,
      },
      {
        id: randomUUID(),
        userId: f.auth.user.id,
        journalEntryId: e.id,
        ledgerAccountId: f.bankA.ledgerAccountId,
        direction: "CREDIT" as const,
        amountPaise: eachAmount,
      },
    ]);

    await ctx.db.prisma.$transaction(async (tx) => {
      await tx.journalEntry.createMany({ data: entriesData });
      await tx.journalLine.createMany({ data: linesData });
    });
    await ctx.db.prisma.$executeRawUnsafe('ANALYZE "JournalEntry", "JournalLine"');

    const totalSeededSpend = BigInt(entryCount) * eachAmount; // 50_000_000n
    await ctx.db.prisma.ledgerAccount.update({
      where: { id: f.bankA.ledgerAccountId },
      data: { cachedBalancePaise: { decrement: totalSeededSpend } },
    });
    await ctx.db.prisma.ledgerAccount.update({
      where: { id: f.groceriesCat.ledgerAccountId },
      data: { cachedBalancePaise: { increment: totalSeededSpend } },
    });

    const startMs = Date.now();
    const [expRes, cfRes, nwRes, histRes] = await Promise.all([
      request(ctx.app)
        .get("/api/v1/analytics/expenses?from=2025-01-01&to=2025-12-31&granularity=month")
        .set("Authorization", `Bearer ${f.auth.accessToken}`),
      request(ctx.app)
        .get("/api/v1/analytics/cash-flow?from=2025-01-01&to=2025-12-31&granularity=month")
        .set("Authorization", `Bearer ${f.auth.accessToken}`),
      request(ctx.app)
        .get("/api/v1/analytics/net-worth")
        .set("Authorization", `Bearer ${f.auth.accessToken}`),
      request(ctx.app)
        .get(
          "/api/v1/analytics/net-worth/history?granularity=monthly&from=2025-01-01&to=2025-12-31",
        )
        .set("Authorization", `Bearer ${f.auth.accessToken}`),
    ]);
    const elapsedMs = Date.now() - startMs;

    expect(expRes.status).toBe(200);
    expect(cfRes.status).toBe(200);
    expect(nwRes.status).toBe(200);
    expect(histRes.status).toBe(200);
    expect(expRes.body.data.totalExpensePaise).toBe(totalSeededSpend.toString());
    expect(cfRes.body.data.totalMoneySpentPaise).toBe(totalSeededSpend.toString());
    expect(nwRes.body.data.userConfiguredNetWorth.netWorthPaise).toBe(
      (900000000000001n - totalSeededSpend).toString(),
    );
    expect(nwRes.body.data.fullLedgerPosition.ledgerVerified).toBe(true);
    expect(histRes.body.data.points).toHaveLength(12);
    expect(elapsedMs).toBeLessThan(5000);
  });
});
