-- CreateEnum
CREATE TYPE "CardNetwork" AS ENUM ('VISA', 'MASTERCARD', 'RUPAY', 'AMEX', 'DINERS', 'OTHER');

-- CreateEnum
CREATE TYPE "StatementStatus" AS ENUM ('GENERATED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE');

-- CreateEnum
CREATE TYPE "StatementAllocationKind" AS ENUM ('DIRECT', 'ROLLOVER_SETTLEMENT');

-- AlterEnum
ALTER TYPE "TransactionKind" ADD VALUE 'CC_PAYMENT';

-- CreateTable
CREATE TABLE "CreditCard" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "ledgerAccountId" UUID NOT NULL,
    "issuerBank" VARCHAR(100) NOT NULL,
    "cardName" VARCHAR(100) NOT NULL,
    "last4" VARCHAR(4) NOT NULL,
    "network" "CardNetwork" NOT NULL DEFAULT 'VISA',
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "colorHex" VARCHAR(7),
    "creditLimitPaise" BIGINT NOT NULL,
    "statementCycleDay" INTEGER NOT NULL,
    "gracePeriodDays" INTEGER NOT NULL DEFAULT 20,
    "minDuePercentBps" INTEGER NOT NULL DEFAULT 500,
    "minDueFloorPaise" BIGINT NOT NULL DEFAULT 20000,
    "openingDate" DATE NOT NULL,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CreditCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreditCardStatement" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "creditCardId" UUID NOT NULL,
    "cycleStartDate" DATE NOT NULL,
    "cycleEndDate" DATE NOT NULL,
    "dueDate" DATE NOT NULL,
    "openingBalancePaise" BIGINT NOT NULL DEFAULT 0,
    "debitsPaise" BIGINT NOT NULL DEFAULT 0,
    "creditsPaise" BIGINT NOT NULL DEFAULT 0,
    "paymentsWithinCyclePaise" BIGINT NOT NULL DEFAULT 0,
    "closingBalancePaise" BIGINT NOT NULL DEFAULT 0,
    "minimumDuePaise" BIGINT NOT NULL DEFAULT 0,
    "paymentsAppliedPaise" BIGINT NOT NULL DEFAULT 0,
    "creditsAppliedPaise" BIGINT NOT NULL DEFAULT 0,
    "status" "StatementStatus" NOT NULL DEFAULT 'GENERATED',
    "generatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CreditCardStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreditCardStatementLine" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "statementId" UUID NOT NULL,
    "journalLineId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditCardStatementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatementPaymentAllocation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "statementId" UUID NOT NULL,
    "journalEntryId" UUID NOT NULL,
    "allocationKind" "StatementAllocationKind" NOT NULL DEFAULT 'DIRECT',
    "amountPaise" BIGINT NOT NULL,
    "reversedByEntryId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatementPaymentAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatementCreditAllocation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "statementId" UUID NOT NULL,
    "journalEntryId" UUID NOT NULL,
    "allocationKind" "StatementAllocationKind" NOT NULL DEFAULT 'DIRECT',
    "amountPaise" BIGINT NOT NULL,
    "reversedByEntryId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatementCreditAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CreditCard_ledgerAccountId_key" ON "CreditCard"("ledgerAccountId");

-- CreateIndex
CREATE INDEX "CreditCard_userId_isArchived_idx" ON "CreditCard"("userId", "isArchived");

-- CreateIndex
CREATE UNIQUE INDEX "CreditCard_userId_id_key" ON "CreditCard"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CreditCard_userId_ledgerAccountId_key" ON "CreditCard"("userId", "ledgerAccountId");

-- CreateIndex
CREATE INDEX "CreditCardStatement_userId_creditCardId_cycleEndDate_idx" ON "CreditCardStatement"("userId", "creditCardId", "cycleEndDate" DESC);

-- CreateIndex
CREATE INDEX "CreditCardStatement_userId_status_dueDate_idx" ON "CreditCardStatement"("userId", "status", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "CreditCardStatement_userId_id_key" ON "CreditCardStatement"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CreditCardStatement_creditCardId_cycleEndDate_key" ON "CreditCardStatement"("creditCardId", "cycleEndDate");

-- CreateIndex
CREATE UNIQUE INDEX "CreditCardStatementLine_journalLineId_key" ON "CreditCardStatementLine"("journalLineId");

-- CreateIndex
CREATE INDEX "CreditCardStatementLine_userId_statementId_idx" ON "CreditCardStatementLine"("userId", "statementId");

-- CreateIndex
CREATE UNIQUE INDEX "CreditCardStatementLine_userId_id_key" ON "CreditCardStatementLine"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CreditCardStatementLine_userId_journalLineId_key" ON "CreditCardStatementLine"("userId", "journalLineId");

-- CreateIndex
CREATE INDEX "StatementPaymentAllocation_userId_statementId_idx" ON "StatementPaymentAllocation"("userId", "statementId");

-- CreateIndex
CREATE INDEX "StatementPaymentAllocation_userId_journalEntryId_idx" ON "StatementPaymentAllocation"("userId", "journalEntryId");

-- CreateIndex
CREATE INDEX "StatementPaymentAllocation_userId_reversedByEntryId_idx" ON "StatementPaymentAllocation"("userId", "reversedByEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "StatementPaymentAllocation_userId_id_key" ON "StatementPaymentAllocation"("userId", "id");

-- CreateIndex
CREATE INDEX "StatementCreditAllocation_userId_statementId_idx" ON "StatementCreditAllocation"("userId", "statementId");

-- CreateIndex
CREATE INDEX "StatementCreditAllocation_userId_journalEntryId_idx" ON "StatementCreditAllocation"("userId", "journalEntryId");

-- CreateIndex
CREATE INDEX "StatementCreditAllocation_userId_reversedByEntryId_idx" ON "StatementCreditAllocation"("userId", "reversedByEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "StatementCreditAllocation_userId_id_key" ON "StatementCreditAllocation"("userId", "id");

-- AddForeignKey
ALTER TABLE "CreditCard" ADD CONSTRAINT "CreditCard_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditCard" ADD CONSTRAINT "CreditCard_userId_ledgerAccountId_fkey" FOREIGN KEY ("userId", "ledgerAccountId") REFERENCES "LedgerAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditCardStatement" ADD CONSTRAINT "CreditCardStatement_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditCardStatement" ADD CONSTRAINT "CreditCardStatement_userId_creditCardId_fkey" FOREIGN KEY ("userId", "creditCardId") REFERENCES "CreditCard"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditCardStatementLine" ADD CONSTRAINT "CreditCardStatementLine_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditCardStatementLine" ADD CONSTRAINT "CreditCardStatementLine_userId_statementId_fkey" FOREIGN KEY ("userId", "statementId") REFERENCES "CreditCardStatement"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditCardStatementLine" ADD CONSTRAINT "CreditCardStatementLine_userId_journalLineId_fkey" FOREIGN KEY ("userId", "journalLineId") REFERENCES "JournalLine"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementPaymentAllocation" ADD CONSTRAINT "StatementPaymentAllocation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementPaymentAllocation" ADD CONSTRAINT "StatementPaymentAllocation_userId_statementId_fkey" FOREIGN KEY ("userId", "statementId") REFERENCES "CreditCardStatement"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementPaymentAllocation" ADD CONSTRAINT "StatementPaymentAllocation_userId_journalEntryId_fkey" FOREIGN KEY ("userId", "journalEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementPaymentAllocation" ADD CONSTRAINT "StatementPaymentAllocation_userId_reversedByEntryId_fkey" FOREIGN KEY ("userId", "reversedByEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementCreditAllocation" ADD CONSTRAINT "StatementCreditAllocation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementCreditAllocation" ADD CONSTRAINT "StatementCreditAllocation_userId_statementId_fkey" FOREIGN KEY ("userId", "statementId") REFERENCES "CreditCardStatement"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementCreditAllocation" ADD CONSTRAINT "StatementCreditAllocation_userId_journalEntryId_fkey" FOREIGN KEY ("userId", "journalEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementCreditAllocation" ADD CONSTRAINT "StatementCreditAllocation_userId_reversedByEntryId_fkey" FOREIGN KEY ("userId", "reversedByEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ==========================================
-- PHASE 2 DATABASE-LEVEL CONSTRAINTS & IMMUTABILITY TRIGGERS
-- ==========================================

-- 1. CreditCard validation constraints
ALTER TABLE "CreditCard"
  ADD CONSTRAINT "chk_credit_card_currency_inr" CHECK ("currency" = 'INR'),
  ADD CONSTRAINT "chk_credit_card_positive_limit" CHECK ("creditLimitPaise" > 0),
  ADD CONSTRAINT "chk_credit_card_cycle_day" CHECK ("statementCycleDay" BETWEEN 1 AND 31 OR "statementCycleDay" = 99),
  ADD CONSTRAINT "chk_credit_card_grace_days" CHECK ("gracePeriodDays" BETWEEN 1 AND 60),
  ADD CONSTRAINT "chk_credit_card_min_due_bps" CHECK ("minDuePercentBps" BETWEEN 0 AND 10000),
  ADD CONSTRAINT "chk_credit_card_min_due_floor" CHECK ("minDueFloorPaise" >= 0),
  ADD CONSTRAINT "chk_credit_card_last4_digits" CHECK ("last4" ~ '^\d{4}$');

-- 2. CreditCardStatement validation constraints
ALTER TABLE "CreditCardStatement"
  ADD CONSTRAINT "chk_cc_statement_dates" CHECK ("cycleEndDate" >= "cycleStartDate" AND "dueDate" >= "cycleEndDate"),
  ADD CONSTRAINT "chk_cc_statement_non_negative_balances" CHECK (
    "debitsPaise" >= 0
    AND "creditsPaise" >= 0
    AND "paymentsWithinCyclePaise" >= 0
    AND "closingBalancePaise" >= 0
    AND "minimumDuePaise" >= 0
    AND "paymentsAppliedPaise" >= 0
    AND "creditsAppliedPaise" >= 0
  );

-- 3. Allocation positive amount constraints
ALTER TABLE "StatementPaymentAllocation"
  ADD CONSTRAINT "chk_statement_payment_alloc_positive" CHECK ("amountPaise" > 0);

ALTER TABLE "StatementCreditAllocation"
  ADD CONSTRAINT "chk_statement_credit_alloc_positive" CHECK ("amountPaise" > 0);

-- 4. History-delete protection for CreditCard (reuses fn_prevent_delete_account_with_history)
CREATE TRIGGER trg_credit_card_prevent_delete_with_history
  BEFORE DELETE ON "CreditCard"
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_delete_account_with_history();

-- 5. Historical statement snapshot immutability trigger
CREATE OR REPLACE FUNCTION fn_protect_credit_card_statement_snapshot()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CreditCardStatement records are immutable and cannot be deleted.'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."userId" IS DISTINCT FROM OLD."userId"
     OR NEW."creditCardId" IS DISTINCT FROM OLD."creditCardId"
     OR NEW."cycleStartDate" IS DISTINCT FROM OLD."cycleStartDate"
     OR NEW."cycleEndDate" IS DISTINCT FROM OLD."cycleEndDate"
     OR NEW."dueDate" IS DISTINCT FROM OLD."dueDate"
     OR NEW."openingBalancePaise" IS DISTINCT FROM OLD."openingBalancePaise"
     OR NEW."debitsPaise" IS DISTINCT FROM OLD."debitsPaise"
     OR NEW."creditsPaise" IS DISTINCT FROM OLD."creditsPaise"
     OR NEW."paymentsWithinCyclePaise" IS DISTINCT FROM OLD."paymentsWithinCyclePaise"
     OR NEW."closingBalancePaise" IS DISTINCT FROM OLD."closingBalancePaise"
     OR NEW."minimumDuePaise" IS DISTINCT FROM OLD."minimumDuePaise"
     OR NEW."generatedAt" IS DISTINCT FROM OLD."generatedAt"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
  THEN
    RAISE EXCEPTION 'Historical CreditCardStatement snapshot fields are immutable.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_credit_card_statement_snapshot_immutable
  BEFORE UPDATE OR DELETE ON "CreditCardStatement"
  FOR EACH ROW
  EXECUTE FUNCTION fn_protect_credit_card_statement_snapshot();

-- 6. Statement snapshot line items are append-only
CREATE TRIGGER trg_credit_card_statement_line_immutable
  BEFORE UPDATE OR DELETE ON "CreditCardStatementLine"
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_posted_ledger_mutation();
