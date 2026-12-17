-- CreateEnum
CREATE TYPE "EmiSourceType" AS ENUM ('CREDIT_CARD', 'BANK_LOAN');

-- CreateEnum
CREATE TYPE "EmiCreationMode" AS ENUM ('NEW_PURCHASE', 'CONVERT_CARD_PURCHASE', 'NEW_LOAN_DISBURSEMENT', 'OPENING_EXISTING');

-- CreateEnum
CREATE TYPE "EmiStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'FORECLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InstallmentStatus" AS ENUM ('SCHEDULED', 'POSTED', 'FORECLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RecurrenceCadence" AS ENUM ('WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY', 'CUSTOM_DAYS');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('ACTIVE', 'PAUSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReminderType" AS ENUM ('CC_BILL_DUE', 'EMI_DUE', 'SUBSCRIPTION_RENEWAL', 'SALARY_CHECKIN', 'CUSTOM');

-- CreateEnum
CREATE TYPE "ReminderStatus" AS ENUM ('PENDING', 'SENT', 'DISMISSED', 'COMPLETED', 'CANCELLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "TransactionKind" ADD VALUE 'EMI_CONVERSION';
ALTER TYPE "TransactionKind" ADD VALUE 'EMI_INSTALLMENT';
ALTER TYPE "TransactionKind" ADD VALUE 'EMI_FORECLOSURE';

-- CreateTable
CREATE TABLE "Budget" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "categoryId" UUID,
    "monthKey" VARCHAR(7) NOT NULL,
    "limitPaise" BIGINT NOT NULL,
    "alertAtPercent" INTEGER NOT NULL DEFAULT 80,
    "rolloverEnabled" BOOLEAN NOT NULL DEFAULT false,
    "carryoverPaise" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Budget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmiPlan" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "principalLedgerAcctId" UUID NOT NULL,
    "sourceType" "EmiSourceType" NOT NULL,
    "creationMode" "EmiCreationMode" NOT NULL,
    "creditCardId" UUID,
    "bankAccountId" UUID,
    "convertedFromEntryId" UUID,
    "initialEntryId" UUID,
    "foreclosureEntryId" UUID,
    "title" VARCHAR(120) NOT NULL,
    "merchant" VARCHAR(120),
    "principalPaise" BIGINT NOT NULL,
    "remainingPrincipalPaise" BIGINT NOT NULL,
    "foreclosedPrincipalPaise" BIGINT,
    "annualInterestBps" INTEGER NOT NULL,
    "gstRateBps" INTEGER NOT NULL DEFAULT 1800,
    "processingFeePaise" BIGINT NOT NULL DEFAULT 0,
    "foreclosureFeePaise" BIGINT,
    "tenureMonths" INTEGER NOT NULL,
    "startDate" DATE NOT NULL,
    "emiDayOfMonth" INTEGER NOT NULL,
    "status" "EmiStatus" NOT NULL DEFAULT 'ACTIVE',
    "foreclosedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EmiPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmiInstallment" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "emiPlanId" UUID NOT NULL,
    "installmentNo" INTEGER NOT NULL,
    "dueDate" DATE NOT NULL,
    "principalPaise" BIGINT NOT NULL,
    "interestPaise" BIGINT NOT NULL,
    "gstPaise" BIGINT NOT NULL,
    "totalPaise" BIGINT NOT NULL,
    "status" "InstallmentStatus" NOT NULL DEFAULT 'SCHEDULED',
    "journalEntryId" UUID,
    "postedAt" TIMESTAMPTZ(3),

    CONSTRAINT "EmiInstallment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "cadence" "RecurrenceCadence" NOT NULL,
    "customDays" INTEGER,
    "anchorDay" INTEGER NOT NULL,
    "nextDueDate" DATE NOT NULL,
    "categoryId" UUID NOT NULL,
    "bankAccountId" UUID,
    "creditCardId" UUID,
    "reminderLeadDays" INTEGER NOT NULL DEFAULT 3,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubscriptionPayment" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "billingDate" DATE NOT NULL,
    "journalEntryId" UUID NOT NULL,
    "reversedByEntryId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Reminder" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "type" "ReminderType" NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "body" VARCHAR(500),
    "relatedEntityType" VARCHAR(40),
    "relatedId" UUID,
    "dueDate" DATE NOT NULL,
    "remindAt" TIMESTAMPTZ(3) NOT NULL,
    "dedupKey" VARCHAR(160),
    "status" "ReminderStatus" NOT NULL DEFAULT 'PENDING',
    "completedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Reminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NetWorthSnapshot" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "snapshotDate" DATE NOT NULL,
    "totalAssetsPaise" BIGINT NOT NULL,
    "totalLiabilitiesPaise" BIGINT NOT NULL,
    "netWorthPaise" BIGINT NOT NULL,
    "breakdownJson" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "NetWorthSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Budget_userId_monthKey_idx" ON "Budget"("userId", "monthKey");

-- CreateIndex
CREATE UNIQUE INDEX "Budget_userId_id_key" ON "Budget"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Budget_userId_categoryId_monthKey_key" ON "Budget"("userId", "categoryId", "monthKey");

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_principalLedgerAcctId_key" ON "EmiPlan"("principalLedgerAcctId");

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_initialEntryId_key" ON "EmiPlan"("initialEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_foreclosureEntryId_key" ON "EmiPlan"("foreclosureEntryId");

-- CreateIndex
CREATE INDEX "EmiPlan_userId_status_idx" ON "EmiPlan"("userId", "status");

-- CreateIndex
CREATE INDEX "EmiPlan_userId_creditCardId_status_idx" ON "EmiPlan"("userId", "creditCardId", "status");

-- CreateIndex
CREATE INDEX "EmiPlan_userId_convertedFromEntryId_idx" ON "EmiPlan"("userId", "convertedFromEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_userId_id_key" ON "EmiPlan"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_userId_principalLedgerAcctId_key" ON "EmiPlan"("userId", "principalLedgerAcctId");

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_userId_initialEntryId_key" ON "EmiPlan"("userId", "initialEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_userId_foreclosureEntryId_key" ON "EmiPlan"("userId", "foreclosureEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "EmiInstallment_journalEntryId_key" ON "EmiInstallment"("journalEntryId");

-- CreateIndex
CREATE INDEX "EmiInstallment_userId_status_dueDate_idx" ON "EmiInstallment"("userId", "status", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "EmiInstallment_userId_id_key" ON "EmiInstallment"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "EmiInstallment_emiPlanId_installmentNo_key" ON "EmiInstallment"("emiPlanId", "installmentNo");

-- CreateIndex
CREATE UNIQUE INDEX "EmiInstallment_userId_journalEntryId_key" ON "EmiInstallment"("userId", "journalEntryId");

-- CreateIndex
CREATE INDEX "Subscription_userId_status_nextDueDate_idx" ON "Subscription"("userId", "status", "nextDueDate");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_userId_id_key" ON "Subscription"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionPayment_journalEntryId_key" ON "SubscriptionPayment"("journalEntryId");

-- CreateIndex
CREATE INDEX "SubscriptionPayment_userId_subscriptionId_billingDate_idx" ON "SubscriptionPayment"("userId", "subscriptionId", "billingDate");

-- CreateIndex
CREATE INDEX "SubscriptionPayment_userId_reversedByEntryId_idx" ON "SubscriptionPayment"("userId", "reversedByEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionPayment_userId_id_key" ON "SubscriptionPayment"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionPayment_userId_journalEntryId_key" ON "SubscriptionPayment"("userId", "journalEntryId");

-- CreateIndex
CREATE INDEX "Reminder_userId_status_remindAt_idx" ON "Reminder"("userId", "status", "remindAt");

-- CreateIndex
CREATE UNIQUE INDEX "Reminder_userId_id_key" ON "Reminder"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Reminder_userId_dedupKey_key" ON "Reminder"("userId", "dedupKey");

-- CreateIndex
CREATE UNIQUE INDEX "NetWorthSnapshot_userId_id_key" ON "NetWorthSnapshot"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "NetWorthSnapshot_userId_snapshotDate_key" ON "NetWorthSnapshot"("userId", "snapshotDate");

-- AddForeignKey
ALTER TABLE "Budget" ADD CONSTRAINT "Budget_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Budget" ADD CONSTRAINT "Budget_userId_categoryId_fkey" FOREIGN KEY ("userId", "categoryId") REFERENCES "Category"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_userId_principalLedgerAcctId_fkey" FOREIGN KEY ("userId", "principalLedgerAcctId") REFERENCES "LedgerAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_userId_creditCardId_fkey" FOREIGN KEY ("userId", "creditCardId") REFERENCES "CreditCard"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_userId_bankAccountId_fkey" FOREIGN KEY ("userId", "bankAccountId") REFERENCES "BankAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_userId_convertedFromEntryId_fkey" FOREIGN KEY ("userId", "convertedFromEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_userId_initialEntryId_fkey" FOREIGN KEY ("userId", "initialEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiPlan" ADD CONSTRAINT "EmiPlan_userId_foreclosureEntryId_fkey" FOREIGN KEY ("userId", "foreclosureEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallment" ADD CONSTRAINT "EmiInstallment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallment" ADD CONSTRAINT "EmiInstallment_userId_emiPlanId_fkey" FOREIGN KEY ("userId", "emiPlanId") REFERENCES "EmiPlan"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallment" ADD CONSTRAINT "EmiInstallment_userId_journalEntryId_fkey" FOREIGN KEY ("userId", "journalEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_userId_categoryId_fkey" FOREIGN KEY ("userId", "categoryId") REFERENCES "Category"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_userId_bankAccountId_fkey" FOREIGN KEY ("userId", "bankAccountId") REFERENCES "BankAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_userId_creditCardId_fkey" FOREIGN KEY ("userId", "creditCardId") REFERENCES "CreditCard"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionPayment" ADD CONSTRAINT "SubscriptionPayment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionPayment" ADD CONSTRAINT "SubscriptionPayment_userId_subscriptionId_fkey" FOREIGN KEY ("userId", "subscriptionId") REFERENCES "Subscription"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionPayment" ADD CONSTRAINT "SubscriptionPayment_userId_journalEntryId_fkey" FOREIGN KEY ("userId", "journalEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionPayment" ADD CONSTRAINT "SubscriptionPayment_userId_reversedByEntryId_fkey" FOREIGN KEY ("userId", "reversedByEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetWorthSnapshot" ADD CONSTRAINT "NetWorthSnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ==========================================
-- PHASE 3 PARTIAL UNIQUE INDEXES, CHECK CONSTRAINTS & TRIGGERS
-- ==========================================

-- 1. Partial Unique Indexes
CREATE UNIQUE INDEX "uq_budget_overall_month"
  ON "Budget" ("userId", "monthKey")
  WHERE "categoryId" IS NULL;

CREATE UNIQUE INDEX "uq_emi_active_converted_entry"
  ON "EmiPlan" ("userId", "convertedFromEntryId")
  WHERE "convertedFromEntryId" IS NOT NULL
    AND "status" <> 'CANCELLED';

CREATE UNIQUE INDEX "uq_subscription_active_billing_date"
  ON "SubscriptionPayment" ("userId", "subscriptionId", "billingDate")
  WHERE "reversedByEntryId" IS NULL;

-- 2. Budget CHECK Constraints
ALTER TABLE "Budget"
  ADD CONSTRAINT "chk_budget_positive_limit" CHECK ("limitPaise" > 0),
  ADD CONSTRAINT "chk_budget_non_negative_carryover" CHECK ("carryoverPaise" >= 0),
  ADD CONSTRAINT "chk_budget_alert_percent" CHECK ("alertAtPercent" BETWEEN 1 AND 100),
  ADD CONSTRAINT "chk_budget_month_key" CHECK ("monthKey" ~ '^\d{4}-(0[1-9]|1[0-2])$');

-- 3. EmiPlan CHECK Constraints
ALTER TABLE "EmiPlan"
  ADD CONSTRAINT "chk_emi_plan_principal_tenure" CHECK ("principalPaise" >= "tenureMonths" AND "tenureMonths" BETWEEN 1 AND 360),
  ADD CONSTRAINT "chk_emi_plan_remaining_principal" CHECK ("remainingPrincipalPaise" >= 0 AND "remainingPrincipalPaise" <= "principalPaise"),
  ADD CONSTRAINT "chk_emi_plan_foreclosed_principal" CHECK ("foreclosedPrincipalPaise" IS NULL OR ("foreclosedPrincipalPaise" > 0 AND "foreclosedPrincipalPaise" <= "principalPaise")),
  ADD CONSTRAINT "chk_emi_plan_rates" CHECK ("annualInterestBps" BETWEEN 0 AND 10000 AND "gstRateBps" BETWEEN 0 AND 5000),
  ADD CONSTRAINT "chk_emi_plan_fees" CHECK ("processingFeePaise" >= 0 AND ("foreclosureFeePaise" IS NULL OR "foreclosureFeePaise" >= 0)),
  ADD CONSTRAINT "chk_emi_plan_day" CHECK ("emiDayOfMonth" BETWEEN 1 AND 28),
  ADD CONSTRAINT "chk_emi_plan_instrument_xor" CHECK (
    ("sourceType" = 'CREDIT_CARD' AND "creditCardId" IS NOT NULL AND "bankAccountId" IS NULL)
    OR ("sourceType" = 'BANK_LOAN' AND "bankAccountId" IS NOT NULL AND "creditCardId" IS NULL)
  ),
  ADD CONSTRAINT "chk_emi_plan_creation_mode" CHECK (
    ("creationMode" = 'CONVERT_CARD_PURCHASE' AND "sourceType" = 'CREDIT_CARD' AND "convertedFromEntryId" IS NOT NULL)
    OR ("creationMode" = 'NEW_PURCHASE' AND "sourceType" = 'CREDIT_CARD' AND "convertedFromEntryId" IS NULL)
    OR ("creationMode" = 'NEW_LOAN_DISBURSEMENT' AND "sourceType" = 'BANK_LOAN' AND "convertedFromEntryId" IS NULL)
    OR ("creationMode" = 'OPENING_EXISTING' AND "convertedFromEntryId" IS NULL)
  );

-- 4. EmiInstallment CHECK Constraints
ALTER TABLE "EmiInstallment"
  ADD CONSTRAINT "chk_emi_installment_values" CHECK (
    "installmentNo" >= 1
    AND "principalPaise" >= 0
    AND "interestPaise" >= 0
    AND "gstPaise" >= 0
    AND "totalPaise" = "principalPaise" + "interestPaise" + "gstPaise"
    AND "totalPaise" > 0
  );

-- 5. Subscription CHECK Constraints
ALTER TABLE "Subscription"
  ADD CONSTRAINT "chk_subscription_positive_amount" CHECK ("amountPaise" > 0),
  ADD CONSTRAINT "chk_subscription_lead_days" CHECK ("reminderLeadDays" BETWEEN 0 AND 30),
  ADD CONSTRAINT "chk_subscription_anchor_day" CHECK ("anchorDay" BETWEEN 1 AND 31),
  ADD CONSTRAINT "chk_subscription_instrument_excl" CHECK (NOT ("bankAccountId" IS NOT NULL AND "creditCardId" IS NOT NULL)),
  ADD CONSTRAINT "chk_subscription_cadence" CHECK ("cadence" <> 'CUSTOM_DAYS' OR ("customDays" IS NOT NULL AND "customDays" BETWEEN 1 AND 365));

-- 6. Reminder Polymorphic Pair & Type Allowlist Constraint
ALTER TABLE "Reminder"
  ADD CONSTRAINT "chk_reminder_polymorphic_pair" CHECK (
    ("relatedEntityType" IS NULL AND "relatedId" IS NULL)
    OR (
      "relatedEntityType" IS NOT NULL
      AND "relatedId" IS NOT NULL
      AND "relatedEntityType" IN ('CreditCardStatement', 'EmiInstallment', 'Subscription')
    )
  );

-- 7. NetWorthSnapshot CHECK Constraints
ALTER TABLE "NetWorthSnapshot"
  ADD CONSTRAINT "chk_net_worth_snapshot_totals" CHECK (
    "totalAssetsPaise" >= 0
    AND "totalLiabilitiesPaise" >= 0
    AND "netWorthPaise" = "totalAssetsPaise" - "totalLiabilitiesPaise"
  );

-- 8. History Protection Triggers for EmiPlan and EmiInstallment
CREATE OR REPLACE FUNCTION fn_prevent_delete_emi_plan_with_history()
RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "JournalLine"
    WHERE "userId" = OLD."userId"
      AND "ledgerAccountId" = OLD."principalLedgerAcctId"
  ) OR EXISTS (
    SELECT 1 FROM "EmiInstallment"
    WHERE "userId" = OLD."userId"
      AND "emiPlanId" = OLD."id"
      AND "status" IN ('POSTED', 'FORECLOSED')
  ) THEN
    RAISE EXCEPTION 'Cannot physically delete EmiPlan with posted journal or installment history; cancel or foreclose it instead.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_emi_plan_prevent_delete_with_history
  BEFORE DELETE ON "EmiPlan"
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_delete_emi_plan_with_history();

CREATE OR REPLACE FUNCTION fn_prevent_delete_emi_installment()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'EmiInstallment history records cannot be physically deleted; mark CANCELLED or FORECLOSED instead.'
    USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_emi_installment_prevent_delete
  BEFORE DELETE ON "EmiInstallment"
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_delete_emi_installment();
