import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanTestDatabase,
  createTestContext,
  registerTestUser,
  type TestContext,
} from "./helpers/test-db.js";

async function expectPgErrorCode(fn: () => Promise<unknown>, expectedCode: string): Promise<void> {
  let caughtCode: string | undefined;
  try {
    await fn();
  } catch (err) {
    caughtCode = (err as { code?: string }).code;
  }
  expect(caughtCode).toBe(expectedCode);
}

describe("Phase 3 Step 1: Database Foundation, Constraints, Indexes, Composite FKs & Triggers", () => {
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

  it("verifies all 7 tables, 8 new enums, extended TransactionKind values, indexes, and triggers in PostgreSQL", async () => {
    const tablesRes = await ctx.db.pool.query<{ table_name: string }>(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN (
          'Budget',
          'EmiPlan',
          'EmiInstallment',
          'Subscription',
          'SubscriptionPayment',
          'Reminder',
          'NetWorthSnapshot'
        )
      ORDER BY table_name;
    `);
    expect(tablesRes.rows.map((r) => r.table_name)).toEqual([
      "Budget",
      "EmiInstallment",
      "EmiPlan",
      "NetWorthSnapshot",
      "Reminder",
      "Subscription",
      "SubscriptionPayment",
    ]);

    const enumsRes = await ctx.db.pool.query<{ enum_name: string }>(`
      SELECT t.typname AS enum_name
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public'
        AND t.typtype = 'e'
        AND t.typname IN (
          'EmiSourceType',
          'EmiCreationMode',
          'EmiStatus',
          'InstallmentStatus',
          'RecurrenceCadence',
          'SubscriptionStatus',
          'ReminderType',
          'ReminderStatus'
        )
      ORDER BY t.typname;
    `);
    expect(enumsRes.rows).toHaveLength(8);

    const txKindRes = await ctx.db.pool.query<{ enumlabel: string }>(`
      SELECT e.enumlabel
      FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'TransactionKind'
      ORDER BY e.enumsortorder;
    `);
    const kindValues = txKindRes.rows.map((r) => r.enumlabel);
    expect(kindValues).toEqual(
      expect.arrayContaining([
        "INCOME",
        "EXPENSE",
        "TRANSFER",
        "REFUND",
        "CC_PAYMENT",
        "OPENING_BALANCE",
        "ADJUSTMENT",
        "REVERSAL",
        "EMI_CONVERSION",
        "EMI_INSTALLMENT",
        "EMI_FORECLOSURE",
      ]),
    );

    const colsRes = await ctx.db.pool.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      udt_name: string;
    }>(`
      SELECT table_name, column_name, data_type, udt_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (
          (table_name = 'Budget' AND column_name IN ('limitPaise', 'carryoverPaise'))
          OR (table_name = 'EmiPlan' AND column_name IN ('principalPaise', 'remainingPrincipalPaise', 'startDate', 'foreclosedAt'))
          OR (table_name = 'EmiInstallment' AND column_name IN ('dueDate', 'principalPaise', 'totalPaise', 'postedAt'))
          OR (table_name = 'Subscription' AND column_name IN ('amountPaise', 'nextDueDate'))
          OR (table_name = 'SubscriptionPayment' AND column_name IN ('billingDate', 'createdAt'))
          OR (table_name = 'Reminder' AND column_name IN ('dueDate', 'remindAt', 'completedAt'))
          OR (table_name = 'NetWorthSnapshot' AND column_name IN ('snapshotDate', 'totalAssetsPaise', 'totalLiabilitiesPaise', 'netWorthPaise'))
        );
    `);

    const byKey = new Map(colsRes.rows.map((r) => [`${r.table_name}.${r.column_name}`, r]));
    expect(byKey.get("Budget.limitPaise")?.udt_name).toBe("int8");
    expect(byKey.get("EmiPlan.principalPaise")?.udt_name).toBe("int8");
    expect(byKey.get("EmiPlan.startDate")?.udt_name).toBe("date");
    expect(byKey.get("EmiPlan.foreclosedAt")?.udt_name).toBe("timestamptz");
    expect(byKey.get("EmiInstallment.dueDate")?.udt_name).toBe("date");
    expect(byKey.get("EmiInstallment.postedAt")?.udt_name).toBe("timestamptz");
    expect(byKey.get("Subscription.nextDueDate")?.udt_name).toBe("date");
    expect(byKey.get("SubscriptionPayment.billingDate")?.udt_name).toBe("date");
    expect(byKey.get("Reminder.dueDate")?.udt_name).toBe("date");
    expect(byKey.get("Reminder.remindAt")?.udt_name).toBe("timestamptz");
    expect(byKey.get("NetWorthSnapshot.snapshotDate")?.udt_name).toBe("date");
    expect(byKey.get("NetWorthSnapshot.netWorthPaise")?.udt_name).toBe("int8");

    const idxRes = await ctx.db.pool.query<{ indexname: string }>(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN (
          'uq_budget_overall_month',
          'uq_emi_active_converted_entry',
          'uq_subscription_active_billing_date'
        )
      ORDER BY indexname;
    `);
    expect(idxRes.rows.map((r) => r.indexname)).toEqual([
      "uq_budget_overall_month",
      "uq_emi_active_converted_entry",
      "uq_subscription_active_billing_date",
    ]);

    const trigRes = await ctx.db.pool.query<{ tgname: string; relname: string }>(`
      SELECT t.tgname, c.relname
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal
        AND t.tgname IN (
          'trg_emi_plan_prevent_delete_with_history',
          'trg_emi_installment_prevent_delete'
        )
      ORDER BY t.tgname;
    `);
    expect(trigRes.rows).toEqual([
      { tgname: "trg_emi_installment_prevent_delete", relname: "EmiInstallment" },
      { tgname: "trg_emi_plan_prevent_delete_with_history", relname: "EmiPlan" },
    ]);
  });

  it("enforces PostgreSQL CHECK constraints, partial unique indexes, composite tenant FKs, and history-delete triggers", async () => {
    const userA = await registerTestUser(ctx.app, {
      fullName: "Phase3 DB User A",
      email: "phase3-dba@example.com",
    });
    const userB = await registerTestUser(ctx.app, {
      fullName: "Phase3 DB User B",
      email: "phase3-dbb@example.com",
    });

    // Provision BankAccount, Category, CreditCard and real transactions via Phase 1/2 APIs
    const [acctARes, catsARes, cardARes, acctBRes, catsBRes, cardBRes] = await Promise.all([
      request(ctx.app)
        .post("/api/v1/accounts")
        .set("Authorization", `Bearer ${userA.accessToken}`)
        .send({
          accountType: "SAVINGS",
          bankName: "HDFC",
          nickname: "A Primary",
          openingBalancePaise: "5000000",
        }),
      request(ctx.app)
        .get("/api/v1/categories")
        .set("Authorization", `Bearer ${userA.accessToken}`),
      request(ctx.app)
        .post("/api/v1/credit-cards")
        .set("Authorization", `Bearer ${userA.accessToken}`)
        .send({
          issuerBank: "HDFC",
          cardName: "Millennia A",
          last4: "1234",
          creditLimitPaise: "10000000",
          statementCycleDay: 15,
        }),
      request(ctx.app)
        .post("/api/v1/accounts")
        .set("Authorization", `Bearer ${userB.accessToken}`)
        .send({
          accountType: "SAVINGS",
          bankName: "SBI",
          nickname: "B Primary",
          openingBalancePaise: "5000000",
        }),
      request(ctx.app)
        .get("/api/v1/categories")
        .set("Authorization", `Bearer ${userB.accessToken}`),
      request(ctx.app)
        .post("/api/v1/credit-cards")
        .set("Authorization", `Bearer ${userB.accessToken}`)
        .send({
          issuerBank: "ICICI",
          cardName: "Amazon B",
          last4: "5678",
          creditLimitPaise: "10000000",
          statementCycleDay: 20,
        }),
    ]);

    expect(acctARes.status).toBe(201);
    expect(cardARes.status).toBe(201);
    expect(acctBRes.status).toBe(201);
    expect(cardBRes.status).toBe(201);

    const bankAId = acctARes.body.data.id as string;
    const bankBId = acctBRes.body.data.id as string;
    const cardAId = cardARes.body.data.id as string;
    const cardBId = cardBRes.body.data.id as string;
    const catA = (catsARes.body.data as Array<{ id: string; kind: string }>).find(
      (c) => c.kind === "EXPENSE",
    )!;
    const catB = (catsBRes.body.data as Array<{ id: string; kind: string }>).find(
      (c) => c.kind === "EXPENSE",
    )!;

    // Create card purchase for User A and bank expense for User B
    const [purchaseARes, purchaseBRes] = await Promise.all([
      request(ctx.app)
        .post(`/api/v1/credit-cards/${cardAId}/purchases`)
        .set("Authorization", `Bearer ${userA.accessToken}`)
        .send({
          categoryId: catA.id,
          amountPaise: "1200000",
          description: "Laptop A",
        }),
      request(ctx.app)
        .post("/api/v1/transactions/expense")
        .set("Authorization", `Bearer ${userB.accessToken}`)
        .send({
          accountId: bankBId,
          categoryId: catB.id,
          amountPaise: "50000",
          description: "Meal B",
        }),
    ]);
    expect(purchaseARes.status).toBe(201);
    expect(purchaseBRes.status).toBe(201);

    const entryAId = purchaseARes.body.data.id as string;
    const entryBId = purchaseBRes.body.data.id as string;

    // Create dedicated LIABILITY LedgerAccounts for EmiPlans
    const emiLedgerA = await ctx.db.prisma.ledgerAccount.create({
      data: {
        userId: userA.user.id,
        name: "EMI Principal: Laptop A",
        type: "LIABILITY",
        isSystem: true,
      },
    });
    const emiLedgerA2 = await ctx.db.prisma.ledgerAccount.create({
      data: {
        userId: userA.user.id,
        name: "EMI Principal: Laptop A Reconvert",
        type: "LIABILITY",
        isSystem: true,
      },
    });
    const emiLedgerB = await ctx.db.prisma.ledgerAccount.create({
      data: {
        userId: userB.user.id,
        name: "EMI Principal: Phone B",
        type: "LIABILITY",
        isSystem: true,
      },
    });

    // 1. Budget CHECK constraints & partial unique index uq_budget_overall_month
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Budget" (id, "userId", "categoryId", "monthKey", "limitPaise", "updatedAt")
           VALUES ($1, $2, NULL, '2026-12', 0, NOW())`,
          [randomUUID(), userA.user.id],
        ),
      "23514",
    );
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Budget" (id, "userId", "categoryId", "monthKey", "limitPaise", "updatedAt")
           VALUES ($1, $2, NULL, '2026-13', 10000, NOW())`,
          [randomUUID(), userA.user.id],
        ),
      "23514",
    );
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Budget" (id, "userId", "categoryId", "monthKey", "limitPaise", "alertAtPercent", "updatedAt")
           VALUES ($1, $2, NULL, '2026-12', 10000, 101, NOW())`,
          [randomUUID(), userA.user.id],
        ),
      "23514",
    );

    // Cross-user Category FK rejected on Budget (23503)
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Budget" (id, "userId", "categoryId", "monthKey", "limitPaise", "updatedAt")
           VALUES ($1, $2, $3, '2026-12', 50000, NOW())`,
          [randomUUID(), userA.user.id, catB.id],
        ),
      "23503",
    );

    // Overall budget uniqueness per user+month, while User B succeeds for same month
    await ctx.db.pool.query(
      `INSERT INTO "Budget" (id, "userId", "categoryId", "monthKey", "limitPaise", "updatedAt")
       VALUES ($1, $2, NULL, '2026-12', 100000, NOW())`,
      [randomUUID(), userA.user.id],
    );
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Budget" (id, "userId", "categoryId", "monthKey", "limitPaise", "updatedAt")
           VALUES ($1, $2, NULL, '2026-12', 200000, NOW())`,
          [randomUUID(), userA.user.id],
        ),
      "23505",
    );
    await ctx.db.pool.query(
      `INSERT INTO "Budget" (id, "userId", "categoryId", "monthKey", "limitPaise", "updatedAt")
       VALUES ($1, $2, NULL, '2026-12', 200000, NOW())`,
      [randomUUID(), userB.user.id],
    );

    // 2. EmiPlan CHECK constraints & composite FKs
    // Tenure > 360 rejected
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "creditCardId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", "updatedAt")
           VALUES ($1, $2, $3, 'CREDIT_CARD', 'NEW_PURCHASE', $4, 'Too Long', 500000, 500000, 1200, 361, '2026-12-15', 15, NOW())`,
          [randomUUID(), userA.user.id, emiLedgerA.id, cardAId],
        ),
      "23514",
    );
    // Annual interest > 10000 rejected
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "creditCardId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", "updatedAt")
           VALUES ($1, $2, $3, 'CREDIT_CARD', 'NEW_PURCHASE', $4, 'High APR', 500000, 500000, 10001, 12, '2026-12-15', 15, NOW())`,
          [randomUUID(), userA.user.id, emiLedgerA.id, cardAId],
        ),
      "23514",
    );
    // Instrument XOR violated (both card and bank provided)
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "creditCardId", "bankAccountId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", "updatedAt")
           VALUES ($1, $2, $3, 'CREDIT_CARD', 'NEW_PURCHASE', $4, $5, 'Bad XOR', 500000, 500000, 1200, 12, '2026-12-15', 15, NOW())`,
          [randomUUID(), userA.user.id, emiLedgerA.id, cardAId, bankAId],
        ),
      "23514",
    );
    // Invalid creation mode combination (NEW_LOAN_DISBURSEMENT with CREDIT_CARD)
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "creditCardId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", "updatedAt")
           VALUES ($1, $2, $3, 'CREDIT_CARD', 'NEW_LOAN_DISBURSEMENT', $4, 'Mode Mismatch', 500000, 500000, 1200, 12, '2026-12-15', 15, NOW())`,
          [randomUUID(), userA.user.id, emiLedgerA.id, cardAId],
        ),
      "23514",
    );

    // Cross-user CreditCard, LedgerAccount, BankAccount, and JournalEntry FKs rejected on EmiPlan (23503)
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "creditCardId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", "updatedAt")
           VALUES ($1, $2, $3, 'CREDIT_CARD', 'NEW_PURCHASE', $4, 'Cross Card', 500000, 500000, 1200, 12, '2026-12-15', 15, NOW())`,
          [randomUUID(), userA.user.id, emiLedgerA.id, cardBId],
        ),
      "23503",
    );
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "creditCardId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", "updatedAt")
           VALUES ($1, $2, $3, 'CREDIT_CARD', 'NEW_PURCHASE', $4, 'Cross Ledger', 500000, 500000, 1200, 12, '2026-12-15', 15, NOW())`,
          [randomUUID(), userA.user.id, emiLedgerB.id, cardAId],
        ),
      "23503",
    );
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "bankAccountId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", "updatedAt")
           VALUES ($1, $2, $3, 'BANK_LOAN', 'NEW_LOAN_DISBURSEMENT', $4, 'Cross Bank', 500000, 500000, 1200, 12, '2026-12-15', 15, NOW())`,
          [randomUUID(), userA.user.id, emiLedgerA.id, bankBId],
        ),
      "23503",
    );
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "creditCardId", "convertedFromEntryId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", "updatedAt")
           VALUES ($1, $2, $3, 'CREDIT_CARD', 'CONVERT_CARD_PURCHASE', $4, $5, 'Cross Entry', 1200000, 1200000, 1500, 6, '2026-12-15', 15, NOW())`,
          [randomUUID(), userA.user.id, emiLedgerA.id, cardAId, entryBId],
        ),
      "23503",
    );

    // Partial unique index uq_emi_active_converted_entry blocks active duplicate, allows CANCELLED + reconvert
    const emiCancelledId = randomUUID();
    await ctx.db.pool.query(
      `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "creditCardId", "convertedFromEntryId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", status, "updatedAt")
       VALUES ($1, $2, $3, 'CREDIT_CARD', 'CONVERT_CARD_PURCHASE', $4, $5, 'Cancelled Conv', 1200000, 0, 1500, 6, '2026-12-15', 15, 'CANCELLED', NOW())`,
      [emiCancelledId, userA.user.id, emiLedgerA2.id, cardAId, entryAId],
    );

    const emiPlanAId = randomUUID();
    await ctx.db.pool.query(
      `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "creditCardId", "convertedFromEntryId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", status, "updatedAt")
       VALUES ($1, $2, $3, 'CREDIT_CARD', 'CONVERT_CARD_PURCHASE', $4, $5, 'Active Conv', 1200000, 1200000, 1500, 6, '2026-12-15', 15, 'ACTIVE', NOW())`,
      [emiPlanAId, userA.user.id, emiLedgerA.id, cardAId, entryAId],
    );

    // Second active conversion of same purchase must fail uq_emi_active_converted_entry (23505)
    const emiLedgerA3 = await ctx.db.prisma.ledgerAccount.create({
      data: {
        userId: userA.user.id,
        name: "EMI Principal: Dup Test",
        type: "LIABILITY",
        isSystem: true,
      },
    });
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiPlan" (id, "userId", "principalLedgerAcctId", "sourceType", "creationMode", "creditCardId", "convertedFromEntryId", title, "principalPaise", "remainingPrincipalPaise", "annualInterestBps", "tenureMonths", "startDate", "emiDayOfMonth", status, "updatedAt")
           VALUES ($1, $2, $3, 'CREDIT_CARD', 'CONVERT_CARD_PURCHASE', $4, $5, 'Dup Conv', 1200000, 1200000, 1500, 6, '2026-12-15', 15, 'ACTIVE', NOW())`,
          [randomUUID(), userA.user.id, emiLedgerA3.id, cardAId, entryAId],
        ),
      "23505",
    );

    // 3. EmiInstallment CHECK constraints, uniqueness, composite FK, and delete triggers
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiInstallment" (id, "userId", "emiPlanId", "installmentNo", "dueDate", "principalPaise", "interestPaise", "gstPaise", "totalPaise")
           VALUES ($1, $2, $3, 1, '2026-12-15', 100000, 1000, 180, 999999)`,
          [randomUUID(), userA.user.id, emiPlanAId],
        ),
      "23514",
    );
    // Cross-user EmiPlan FK rejected
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiInstallment" (id, "userId", "emiPlanId", "installmentNo", "dueDate", "principalPaise", "interestPaise", "gstPaise", "totalPaise")
           VALUES ($1, $2, $3, 1, '2026-12-15', 100000, 1000, 180, 101180)`,
          [randomUUID(), userB.user.id, emiPlanAId],
        ),
      "23503",
    );

    const inst1Id = randomUUID();
    await ctx.db.pool.query(
      `INSERT INTO "EmiInstallment" (id, "userId", "emiPlanId", "installmentNo", "dueDate", "principalPaise", "interestPaise", "gstPaise", "totalPaise", "paidPrincipalPaise", "paidInterestPaise", "paidGstPaise", "paidTotalPaise", "journalEntryId", status)
       VALUES ($1, $2, $3, 1, '2026-12-15', 200000, 15000, 2700, 217700, 200000, 15000, 2700, 217700, $4, 'POSTED')`,
      [inst1Id, userA.user.id, emiPlanAId, entryAId],
    );
    // Duplicate installmentNo on same plan rejected
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "EmiInstallment" (id, "userId", "emiPlanId", "installmentNo", "dueDate", "principalPaise", "interestPaise", "gstPaise", "totalPaise")
           VALUES ($1, $2, $3, 1, '2027-01-15', 200000, 12500, 2250, 214750)`,
          [randomUUID(), userA.user.id, emiPlanAId],
        ),
      "23505",
    );

    // History protection triggers on EmiInstallment and EmiPlan (P0001)
    await expectPgErrorCode(
      () => ctx.db.pool.query(`DELETE FROM "EmiInstallment" WHERE id = $1::uuid`, [inst1Id]),
      "P0001",
    );
    await expectPgErrorCode(
      () => ctx.db.pool.query(`DELETE FROM "EmiPlan" WHERE id = $1::uuid`, [emiPlanAId]),
      "P0001",
    );

    // 4. Subscription & SubscriptionPayment constraints, composite FKs, and uq_subscription_active_billing_date
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Subscription" (id, "userId", name, "amountPaise", cadence, "anchorDay", "nextDueDate", "categoryId", "updatedAt")
           VALUES ($1, $2, 'Zero Fee', 0, 'MONTHLY', 1, '2026-12-01', $3, NOW())`,
          [randomUUID(), userA.user.id, catA.id],
        ),
      "23514",
    );
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Subscription" (id, "userId", name, "amountPaise", cadence, "customDays", "anchorDay", "nextDueDate", "categoryId", "updatedAt")
           VALUES ($1, $2, 'Bad Custom', 49900, 'CUSTOM_DAYS', NULL, 1, '2026-12-01', $3, NOW())`,
          [randomUUID(), userA.user.id, catA.id],
        ),
      "23514",
    );
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Subscription" (id, "userId", name, "amountPaise", cadence, "anchorDay", "nextDueDate", "categoryId", "bankAccountId", "creditCardId", "updatedAt")
           VALUES ($1, $2, 'Both Inst', 49900, 'MONTHLY', 1, '2026-12-01', $3, $4, $5, NOW())`,
          [randomUUID(), userA.user.id, catA.id, bankAId, cardAId],
        ),
      "23514",
    );
    // Cross-user Category FK rejected on Subscription
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Subscription" (id, "userId", name, "amountPaise", cadence, "anchorDay", "nextDueDate", "categoryId", "updatedAt")
           VALUES ($1, $2, 'Cross Cat', 49900, 'MONTHLY', 1, '2026-12-01', $3, NOW())`,
          [randomUUID(), userA.user.id, catB.id],
        ),
      "23503",
    );

    const subAId = randomUUID();
    await ctx.db.pool.query(
      `INSERT INTO "Subscription" (id, "userId", name, "amountPaise", cadence, "anchorDay", "nextDueDate", "categoryId", "creditCardId", "updatedAt")
       VALUES ($1, $2, 'Netflix', 64900, 'MONTHLY', 15, '2026-12-15', $3, $4, NOW())`,
      [subAId, userA.user.id, catA.id, cardAId],
    );

    const subExp1Res = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        accountId: bankAId,
        categoryId: catA.id,
        amountPaise: "64900",
        description: "Sub occurrence 1",
      });
    const subExp2Res = await request(ctx.app)
      .post("/api/v1/transactions/expense")
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({
        accountId: bankAId,
        categoryId: catA.id,
        amountPaise: "64900",
        description: "Sub occurrence 2",
      });
    const subEntry1Id = subExp1Res.body.data.id as string;
    const subEntry2Id = subExp2Res.body.data.id as string;

    // Cross-user Subscription FK rejected on SubscriptionPayment
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "SubscriptionPayment" (id, "userId", "subscriptionId", "billingDate", "journalEntryId")
           VALUES ($1, $2, $3, '2026-12-15', $4)`,
          [randomUUID(), userB.user.id, subAId, entryBId],
        ),
      "23503",
    );

    const subPay1Id = randomUUID();
    await ctx.db.pool.query(
      `INSERT INTO "SubscriptionPayment" (id, "userId", "subscriptionId", "billingDate", "journalEntryId")
       VALUES ($1, $2, $3, '2026-12-15', $4)`,
      [subPay1Id, userA.user.id, subAId, subEntry1Id],
    );
    // Duplicate active payment for same billingDate rejected (uq_subscription_active_billing_date)
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "SubscriptionPayment" (id, "userId", "subscriptionId", "billingDate", "journalEntryId")
           VALUES ($1, $2, $3, '2026-12-15', $4)`,
          [randomUUID(), userA.user.id, subAId, subEntry2Id],
        ),
      "23505",
    );

    // Reversing occurrence allows recording again cleanly
    const subRevRes = await request(ctx.app)
      .post(`/api/v1/transactions/${subEntry1Id}/reverse`)
      .set("Authorization", `Bearer ${userA.accessToken}`)
      .send({ reason: "Re-record test" });
    expect(subRevRes.status).toBe(201);
    const subRevEntryId = subRevRes.body.data.id as string;

    await ctx.db.pool.query(
      `UPDATE "SubscriptionPayment" SET "reversedByEntryId" = $1::uuid WHERE id = $2::uuid`,
      [subRevEntryId, subPay1Id],
    );
    await ctx.db.pool.query(
      `INSERT INTO "SubscriptionPayment" (id, "userId", "subscriptionId", "billingDate", "journalEntryId")
       VALUES ($1, $2, $3, '2026-12-15', $4)`,
      [randomUUID(), userA.user.id, subAId, subEntry2Id],
    );

    // 5. Reminder polymorphic CHECK constraint
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Reminder" (id, "userId", type, title, "relatedEntityType", "relatedId", "dueDate", "remindAt", "updatedAt")
           VALUES ($1, $2, 'CUSTOM', 'Half pair', 'Subscription', NULL, '2026-12-20', '2026-12-20T09:00:00Z', NOW())`,
          [randomUUID(), userA.user.id],
        ),
      "23514",
    );
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "Reminder" (id, "userId", type, title, "relatedEntityType", "relatedId", "dueDate", "remindAt", "updatedAt")
           VALUES ($1, $2, 'CUSTOM', 'Invalid entity type', 'User', $3, '2026-12-20', '2026-12-20T09:00:00Z', NOW())`,
          [randomUUID(), userA.user.id, userA.user.id],
        ),
      "23514",
    );

    // 6. NetWorthSnapshot CHECK constraint & uniqueness
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "NetWorthSnapshot" (id, "userId", "snapshotDate", "totalAssetsPaise", "totalLiabilitiesPaise", "netWorthPaise", "breakdownJson", "updatedAt")
           VALUES ($1, $2, '2026-12-13', 100000, 40000, 99999, '{}'::jsonb, NOW())`,
          [randomUUID(), userA.user.id],
        ),
      "23514",
    );
    await ctx.db.pool.query(
      `INSERT INTO "NetWorthSnapshot" (id, "userId", "snapshotDate", "totalAssetsPaise", "totalLiabilitiesPaise", "netWorthPaise", "breakdownJson", "updatedAt")
       VALUES ($1, $2, '2026-12-13', 100000, 40000, 60000, '{}'::jsonb, NOW())`,
      [randomUUID(), userA.user.id],
    );
    await expectPgErrorCode(
      () =>
        ctx.db.pool.query(
          `INSERT INTO "NetWorthSnapshot" (id, "userId", "snapshotDate", "totalAssetsPaise", "totalLiabilitiesPaise", "netWorthPaise", "breakdownJson", "updatedAt")
           VALUES ($1, $2, '2026-12-13', 100000, 40000, 60000, '{}'::jsonb, NOW())`,
          [randomUUID(), userA.user.id],
        ),
      "23505",
    );
  });
});
