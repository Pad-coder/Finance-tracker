-- CreateEnum
CREATE TYPE "LedgerAccountType" AS ENUM ('ASSET', 'LIABILITY', 'INCOME', 'EXPENSE', 'EQUITY');

-- CreateEnum
CREATE TYPE "BankAccountType" AS ENUM ('SAVINGS', 'SALARY', 'CURRENT', 'CASH', 'WALLET');

-- CreateEnum
CREATE TYPE "CategoryKind" AS ENUM ('INCOME', 'EXPENSE', 'SYSTEM');

-- CreateEnum
CREATE TYPE "TransactionKind" AS ENUM ('INCOME', 'EXPENSE', 'TRANSFER', 'REFUND', 'OPENING_BALANCE', 'ADJUSTMENT', 'REVERSAL');

-- CreateEnum
CREATE TYPE "LineDirection" AS ENUM ('DEBIT', 'CREDIT');

-- CreateEnum
CREATE TYPE "SavingsAllocationDirection" AS ENUM ('ALLOCATE', 'RELEASE');

-- CreateEnum
CREATE TYPE "IdempotencyStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "passwordHash" VARCHAR(255) NOT NULL,
    "fullName" VARCHAR(120) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "refreshTokenHash" VARCHAR(128) NOT NULL,
    "deviceName" VARCHAR(120),
    "devicePlatform" VARCHAR(32),
    "userAgent" VARCHAR(255),
    "lastUsedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "revokedReason" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshTokenHistory" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "tokenHash" VARCHAR(128) NOT NULL,
    "rotatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshTokenHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerAccount" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "type" "LedgerAccountType" NOT NULL,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "systemCode" VARCHAR(64),
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "cachedBalancePaise" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LedgerAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalEntry" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" "TransactionKind" NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "postedDateIst" DATE NOT NULL,
    "description" VARCHAR(255) NOT NULL,
    "merchant" VARCHAR(120),
    "notes" TEXT,
    "referenceNumber" VARCHAR(64),
    "adjustmentReason" VARCHAR(255),
    "idempotencyKey" VARCHAR(128),
    "reversesEntryId" UUID,
    "linkedRefundForId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JournalEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalLine" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "journalEntryId" UUID NOT NULL,
    "ledgerAccountId" UUID NOT NULL,
    "direction" "LineDirection" NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JournalLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankAccount" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "ledgerAccountId" UUID NOT NULL,
    "accountType" "BankAccountType" NOT NULL,
    "bankName" VARCHAR(100) NOT NULL,
    "nickname" VARCHAR(100) NOT NULL,
    "last4" VARCHAR(4),
    "openingDate" DATE NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "includeInNetWorth" BOOLEAN NOT NULL DEFAULT true,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "BankAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavingsGoal" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "targetAmountPaise" BIGINT NOT NULL,
    "targetDate" DATE,
    "description" VARCHAR(255),
    "linkedAccountId" UUID,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SavingsGoal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavingsGoalAllocation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "savingsGoalId" UUID NOT NULL,
    "bankAccountId" UUID,
    "direction" "SavingsAllocationDirection" NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "note" VARCHAR(255),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavingsGoalAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Category" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "ledgerAccountId" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "kind" "CategoryKind" NOT NULL,
    "icon" VARCHAR(40),
    "colorHex" VARCHAR(7),
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "key" VARCHAR(128) NOT NULL,
    "method" VARCHAR(10) NOT NULL,
    "path" VARCHAR(160) NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "status" "IdempotencyStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "responseStatus" INTEGER,
    "responseBodyJson" JSONB,
    "journalEntryId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "action" VARCHAR(64) NOT NULL,
    "entityType" VARCHAR(64) NOT NULL,
    "entityId" UUID,
    "reason" VARCHAR(255),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Session_refreshTokenHash_key" ON "Session"("refreshTokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_revokedAt_idx" ON "Session"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Session_userId_id_key" ON "Session"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshTokenHistory_tokenHash_key" ON "RefreshTokenHistory"("tokenHash");

-- CreateIndex
CREATE INDEX "RefreshTokenHistory_sessionId_idx" ON "RefreshTokenHistory"("sessionId");

-- CreateIndex
CREATE INDEX "RefreshTokenHistory_userId_rotatedAt_idx" ON "RefreshTokenHistory"("userId", "rotatedAt");

-- CreateIndex
CREATE INDEX "LedgerAccount_userId_type_isArchived_idx" ON "LedgerAccount"("userId", "type", "isArchived");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerAccount_userId_id_key" ON "LedgerAccount"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerAccount_userId_systemCode_key" ON "LedgerAccount"("userId", "systemCode");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_reversesEntryId_key" ON "JournalEntry"("reversesEntryId");

-- CreateIndex
CREATE INDEX "JournalEntry_userId_postedDateIst_createdAt_idx" ON "JournalEntry"("userId", "postedDateIst" DESC, "createdAt" DESC);

-- CreateIndex
CREATE INDEX "JournalEntry_userId_kind_idx" ON "JournalEntry"("userId", "kind");

-- CreateIndex
CREATE INDEX "JournalEntry_userId_linkedRefundForId_idx" ON "JournalEntry"("userId", "linkedRefundForId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_userId_id_key" ON "JournalEntry"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_userId_idempotencyKey_key" ON "JournalEntry"("userId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_userId_reversesEntryId_key" ON "JournalEntry"("userId", "reversesEntryId");

-- CreateIndex
CREATE INDEX "JournalLine_userId_ledgerAccountId_createdAt_idx" ON "JournalLine"("userId", "ledgerAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "JournalLine_userId_journalEntryId_idx" ON "JournalLine"("userId", "journalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalLine_userId_id_key" ON "JournalLine"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "BankAccount_ledgerAccountId_key" ON "BankAccount"("ledgerAccountId");

-- CreateIndex
CREATE INDEX "BankAccount_userId_isArchived_idx" ON "BankAccount"("userId", "isArchived");

-- CreateIndex
CREATE UNIQUE INDEX "BankAccount_userId_id_key" ON "BankAccount"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "BankAccount_userId_ledgerAccountId_key" ON "BankAccount"("userId", "ledgerAccountId");

-- CreateIndex
CREATE INDEX "SavingsGoal_userId_isArchived_idx" ON "SavingsGoal"("userId", "isArchived");

-- CreateIndex
CREATE UNIQUE INDEX "SavingsGoal_userId_id_key" ON "SavingsGoal"("userId", "id");

-- CreateIndex
CREATE INDEX "SavingsGoalAllocation_userId_savingsGoalId_createdAt_idx" ON "SavingsGoalAllocation"("userId", "savingsGoalId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SavingsGoalAllocation_userId_id_key" ON "SavingsGoalAllocation"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Category_ledgerAccountId_key" ON "Category"("ledgerAccountId");

-- CreateIndex
CREATE INDEX "Category_userId_kind_isArchived_idx" ON "Category"("userId", "kind", "isArchived");

-- CreateIndex
CREATE UNIQUE INDEX "Category_userId_id_key" ON "Category"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Category_userId_ledgerAccountId_key" ON "Category"("userId", "ledgerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Category_userId_name_kind_key" ON "Category"("userId", "name", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_journalEntryId_key" ON "IdempotencyRecord"("journalEntryId");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_expiresAt_idx" ON "IdempotencyRecord"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_userId_key_key" ON "IdempotencyRecord"("userId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_userId_journalEntryId_key" ON "IdempotencyRecord"("userId", "journalEntryId");

-- CreateIndex
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshTokenHistory" ADD CONSTRAINT "RefreshTokenHistory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshTokenHistory" ADD CONSTRAINT "RefreshTokenHistory_userId_sessionId_fkey" FOREIGN KEY ("userId", "sessionId") REFERENCES "Session"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerAccount" ADD CONSTRAINT "LedgerAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_userId_reversesEntryId_fkey" FOREIGN KEY ("userId", "reversesEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_userId_linkedRefundForId_fkey" FOREIGN KEY ("userId", "linkedRefundForId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_userId_journalEntryId_fkey" FOREIGN KEY ("userId", "journalEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_userId_ledgerAccountId_fkey" FOREIGN KEY ("userId", "ledgerAccountId") REFERENCES "LedgerAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankAccount" ADD CONSTRAINT "BankAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankAccount" ADD CONSTRAINT "BankAccount_userId_ledgerAccountId_fkey" FOREIGN KEY ("userId", "ledgerAccountId") REFERENCES "LedgerAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavingsGoal" ADD CONSTRAINT "SavingsGoal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavingsGoal" ADD CONSTRAINT "SavingsGoal_userId_linkedAccountId_fkey" FOREIGN KEY ("userId", "linkedAccountId") REFERENCES "BankAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavingsGoalAllocation" ADD CONSTRAINT "SavingsGoalAllocation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavingsGoalAllocation" ADD CONSTRAINT "SavingsGoalAllocation_userId_savingsGoalId_fkey" FOREIGN KEY ("userId", "savingsGoalId") REFERENCES "SavingsGoal"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavingsGoalAllocation" ADD CONSTRAINT "SavingsGoalAllocation_userId_bankAccountId_fkey" FOREIGN KEY ("userId", "bankAccountId") REFERENCES "BankAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_userId_ledgerAccountId_fkey" FOREIGN KEY ("userId", "ledgerAccountId") REFERENCES "LedgerAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_userId_journalEntryId_fkey" FOREIGN KEY ("userId", "journalEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ==========================================
-- PHASE 1 DATABASE-LEVEL LEDGER INVARIANTS
-- ==========================================

-- 1. Strictly positive monetary amounts and INR currency enforcement
ALTER TABLE "User"
  ADD CONSTRAINT "chk_user_currency_inr" CHECK ("currency" = 'INR');

ALTER TABLE "BankAccount"
  ADD CONSTRAINT "chk_bank_account_currency_inr" CHECK ("currency" = 'INR');

ALTER TABLE "JournalLine"
  ADD CONSTRAINT "chk_journal_line_positive_amount" CHECK ("amountPaise" > 0);

ALTER TABLE "SavingsGoal"
  ADD CONSTRAINT "chk_savings_goal_positive_target" CHECK ("targetAmountPaise" > 0);

ALTER TABLE "SavingsGoalAllocation"
  ADD CONSTRAINT "chk_savings_allocation_positive_amount" CHECK ("amountPaise" > 0);

-- 2. Immutability protection on posted JournalEntry and JournalLine records
CREATE OR REPLACE FUNCTION fn_prevent_posted_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Posted % records are immutable and cannot be updated or deleted.', TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_journal_entry_immutable
  BEFORE UPDATE OR DELETE ON "JournalEntry"
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_posted_ledger_mutation();

CREATE TRIGGER trg_journal_line_immutable
  BEFORE UPDATE OR DELETE ON "JournalLine"
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_posted_ledger_mutation();

-- 3. Deferred constraint trigger validating double-entry balance parity at COMMIT
CREATE OR REPLACE FUNCTION fn_validate_journal_entry_balanced()
RETURNS TRIGGER AS $$
DECLARE
  v_entry_id UUID;
  v_entry_user_id UUID;
  v_line_count INTEGER;
  v_debit_sum BIGINT;
  v_credit_sum BIGINT;
  v_mismatch_count INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'JournalEntry' THEN
    v_entry_id := NEW."id";
  ELSE
    v_entry_id := NEW."journalEntryId";
  END IF;

  SELECT "userId" INTO v_entry_user_id
  FROM "JournalEntry"
  WHERE "id" = v_entry_id;

  IF v_entry_user_id IS NULL THEN
    RAISE EXCEPTION 'Referenced JournalEntry % does not exist.', v_entry_id
      USING ERRCODE = 'P0001';
  END IF;

  SELECT
    COUNT(*)::INTEGER,
    COALESCE(SUM(CASE WHEN "direction" = 'DEBIT' THEN "amountPaise" ELSE 0 END), 0)::BIGINT,
    COALESCE(SUM(CASE WHEN "direction" = 'CREDIT' THEN "amountPaise" ELSE 0 END), 0)::BIGINT,
    COALESCE(SUM(CASE WHEN "userId" <> v_entry_user_id OR "amountPaise" <= 0 THEN 1 ELSE 0 END), 0)::INTEGER
  INTO v_line_count, v_debit_sum, v_credit_sum, v_mismatch_count
  FROM "JournalLine"
  WHERE "journalEntryId" = v_entry_id;

  IF v_line_count < 2 THEN
    RAISE EXCEPTION 'JournalEntry % must have at least 2 journal lines (found %).', v_entry_id, v_line_count
      USING ERRCODE = 'P0001';
  END IF;

  IF v_mismatch_count > 0 THEN
    RAISE EXCEPTION 'JournalEntry % has invalid line ownership or non-positive amount.', v_entry_id
      USING ERRCODE = 'P0001';
  END IF;

  IF v_debit_sum <> v_credit_sum OR v_debit_sum <= 0 THEN
    RAISE EXCEPTION 'JournalEntry % is unbalanced: debits=% credits=%.', v_entry_id, v_debit_sum, v_credit_sum
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_journal_entry_balanced_on_entry
  AFTER INSERT ON "JournalEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION fn_validate_journal_entry_balanced();

CREATE CONSTRAINT TRIGGER trg_journal_entry_balanced_on_line
  AFTER INSERT ON "JournalLine"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION fn_validate_journal_entry_balanced();
