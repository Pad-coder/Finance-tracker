-- AlterEnum
ALTER TYPE "InstallmentStatus" ADD VALUE 'PARTIALLY_PAID';

-- AlterTable
ALTER TABLE "EmiInstallment" ADD COLUMN     "paidGstPaise" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "paidInterestPaise" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "paidPrincipalPaise" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "paidTotalPaise" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "EmiPlan" ADD COLUMN     "foreclosedGstPaise" BIGINT,
ADD COLUMN     "foreclosedInterestPaise" BIGINT;

-- CreateTable
CREATE TABLE "EmiInstallmentPayment" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "emiPlanId" UUID NOT NULL,
    "emiInstallmentId" UUID NOT NULL,
    "paymentSequence" INTEGER NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "gstAllocatedPaise" BIGINT NOT NULL,
    "interestAllocatedPaise" BIGINT NOT NULL,
    "principalAllocatedPaise" BIGINT NOT NULL,
    "bankAccountId" UUID,
    "creditCardId" UUID,
    "journalEntryId" UUID NOT NULL,
    "reversedByEntryId" UUID,
    "paidAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmiInstallmentPayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmiInstallmentPayment_journalEntryId_key" ON "EmiInstallmentPayment"("journalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "EmiInstallmentPayment_reversedByEntryId_key" ON "EmiInstallmentPayment"("reversedByEntryId");

-- CreateIndex
CREATE INDEX "EmiInstallmentPayment_userId_emiPlanId_paidAt_idx" ON "EmiInstallmentPayment"("userId", "emiPlanId", "paidAt" DESC);

-- CreateIndex
CREATE INDEX "EmiInstallmentPayment_userId_emiInstallmentId_paymentSequen_idx" ON "EmiInstallmentPayment"("userId", "emiInstallmentId", "paymentSequence");

-- CreateIndex
CREATE UNIQUE INDEX "EmiInstallmentPayment_userId_id_key" ON "EmiInstallmentPayment"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "EmiInstallmentPayment_emiInstallmentId_paymentSequence_key" ON "EmiInstallmentPayment"("emiInstallmentId", "paymentSequence");

-- CreateIndex
CREATE UNIQUE INDEX "EmiInstallmentPayment_userId_journalEntryId_key" ON "EmiInstallmentPayment"("userId", "journalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "EmiInstallmentPayment_userId_reversedByEntryId_key" ON "EmiInstallmentPayment"("userId", "reversedByEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_userId_id_bankAccountId_key" ON "EmiPlan"("userId", "id", "bankAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "EmiPlan_userId_id_creditCardId_key" ON "EmiPlan"("userId", "id", "creditCardId");

-- AddForeignKey
ALTER TABLE "EmiInstallmentPayment" ADD CONSTRAINT "EmiInstallmentPayment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallmentPayment" ADD CONSTRAINT "EmiInstallmentPayment_userId_emiPlanId_fkey" FOREIGN KEY ("userId", "emiPlanId") REFERENCES "EmiPlan"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallmentPayment" ADD CONSTRAINT "EmiInstallmentPayment_userId_emiPlanId_bankAccountId_fkey" FOREIGN KEY ("userId", "emiPlanId", "bankAccountId") REFERENCES "EmiPlan"("userId", "id", "bankAccountId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallmentPayment" ADD CONSTRAINT "EmiInstallmentPayment_userId_emiPlanId_creditCardId_fkey" FOREIGN KEY ("userId", "emiPlanId", "creditCardId") REFERENCES "EmiPlan"("userId", "id", "creditCardId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallmentPayment" ADD CONSTRAINT "EmiInstallmentPayment_userId_emiInstallmentId_fkey" FOREIGN KEY ("userId", "emiInstallmentId") REFERENCES "EmiInstallment"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallmentPayment" ADD CONSTRAINT "EmiInstallmentPayment_userId_bankAccountId_fkey" FOREIGN KEY ("userId", "bankAccountId") REFERENCES "BankAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallmentPayment" ADD CONSTRAINT "EmiInstallmentPayment_userId_creditCardId_fkey" FOREIGN KEY ("userId", "creditCardId") REFERENCES "CreditCard"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallmentPayment" ADD CONSTRAINT "EmiInstallmentPayment_userId_journalEntryId_fkey" FOREIGN KEY ("userId", "journalEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmiInstallmentPayment" ADD CONSTRAINT "EmiInstallmentPayment_userId_reversedByEntryId_fkey" FOREIGN KEY ("userId", "reversedByEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ==========================================
-- HISTORICAL BACKFILL (ZERO NEW JOURNAL ENTRIES)
-- ==========================================

UPDATE "EmiInstallment"
SET "paidPrincipalPaise" = "principalPaise",
    "paidInterestPaise"  = "interestPaise",
    "paidGstPaise"       = "gstPaise",
    "paidTotalPaise"     = "totalPaise"
WHERE "status"::text = 'POSTED';

UPDATE "EmiPlan"
SET "foreclosedPrincipalPaise" = COALESCE(NULLIF("foreclosedPrincipalPaise", 0), "principalPaise"),
    "foreclosedInterestPaise"  = COALESCE("foreclosedInterestPaise", 0),
    "foreclosedGstPaise"       = COALESCE("foreclosedGstPaise", 0),
    "foreclosureFeePaise"      = COALESCE("foreclosureFeePaise", 0)
WHERE "status"::text = 'FORECLOSED';

INSERT INTO "EmiInstallmentPayment" (
  "id",
  "userId",
  "emiPlanId",
  "emiInstallmentId",
  "paymentSequence",
  "amountPaise",
  "gstAllocatedPaise",
  "interestAllocatedPaise",
  "principalAllocatedPaise",
  "bankAccountId",
  "creditCardId",
  "journalEntryId",
  "reversedByEntryId",
  "paidAt",
  "createdAt"
)
SELECT
  gen_random_uuid(),
  ei."userId",
  ei."emiPlanId",
  ei."id",
  1,
  ei."totalPaise",
  ei."gstPaise",
  ei."interestPaise",
  ei."principalPaise",
  ep."bankAccountId",
  ep."creditCardId",
  ei."journalEntryId",
  rev."id",
  COALESCE(ei."postedAt", je."occurredAt"),
  COALESCE(ei."postedAt", je."occurredAt")
FROM "EmiInstallment" ei
INNER JOIN "EmiPlan" ep
  ON ep."id" = ei."emiPlanId" AND ep."userId" = ei."userId"
INNER JOIN "JournalEntry" je
  ON je."id" = ei."journalEntryId" AND je."userId" = ei."userId"
LEFT JOIN "JournalEntry" rev
  ON rev."reversesEntryId" = je."id" AND rev."userId" = je."userId"
WHERE ei."status"::text = 'POSTED'
  AND ei."journalEntryId" IS NOT NULL;

-- ==========================================
-- CHECK CONSTRAINTS & IMMUTABILITY TRIGGERS
-- ==========================================

ALTER TABLE "EmiPlan"
  ADD CONSTRAINT "chk_emi_plan_foreclosed_charges" CHECK (
    ("foreclosedInterestPaise" IS NULL OR "foreclosedInterestPaise" >= 0)
    AND ("foreclosedGstPaise" IS NULL OR "foreclosedGstPaise" >= 0)
  ),
  ADD CONSTRAINT "chk_emi_plan_foreclosure_snapshots" CHECK (
    (
      "status"::text = 'FORECLOSED'
      AND "foreclosedPrincipalPaise" IS NOT NULL
      AND "foreclosedPrincipalPaise" > 0
      AND "foreclosedInterestPaise" IS NOT NULL
      AND "foreclosedGstPaise" IS NOT NULL
      AND "foreclosureFeePaise" IS NOT NULL
      AND "foreclosureEntryId" IS NOT NULL
      AND "foreclosedAt" IS NOT NULL
      AND "remainingPrincipalPaise" = 0
    )
    OR (
      "status"::text <> 'FORECLOSED'
      AND "foreclosedPrincipalPaise" IS NULL
      AND "foreclosedInterestPaise" IS NULL
      AND "foreclosedGstPaise" IS NULL
      AND "foreclosureFeePaise" IS NULL
      AND "foreclosureEntryId" IS NULL
      AND "foreclosedAt" IS NULL
    )
  );

ALTER TABLE "EmiInstallment"
  ADD CONSTRAINT "chk_emi_installment_paid_bounds" CHECK (
    "paidPrincipalPaise" BETWEEN 0 AND "principalPaise"
    AND "paidInterestPaise" BETWEEN 0 AND "interestPaise"
    AND "paidGstPaise" BETWEEN 0 AND "gstPaise"
    AND "paidTotalPaise" = "paidPrincipalPaise" + "paidInterestPaise" + "paidGstPaise"
    AND "paidTotalPaise" BETWEEN 0 AND "totalPaise"
  ),
  ADD CONSTRAINT "chk_emi_installment_status_consistency" CHECK (
    (
      "status"::text = 'SCHEDULED'
      AND "paidPrincipalPaise" = 0
      AND "paidInterestPaise" = 0
      AND "paidGstPaise" = 0
      AND "paidTotalPaise" = 0
      AND "journalEntryId" IS NULL
    )
    OR (
      "status"::text = 'PARTIALLY_PAID'
      AND "paidTotalPaise" > 0
      AND "paidTotalPaise" < "totalPaise"
      AND "journalEntryId" IS NULL
    )
    OR (
      "status"::text = 'POSTED'
      AND "paidPrincipalPaise" = "principalPaise"
      AND "paidInterestPaise" = "interestPaise"
      AND "paidGstPaise" = "gstPaise"
      AND "paidTotalPaise" = "totalPaise"
      AND "journalEntryId" IS NOT NULL
    )
    OR (
      "status"::text = 'FORECLOSED'
      AND "paidTotalPaise" >= 0
      AND "paidTotalPaise" < "totalPaise"
      AND "journalEntryId" IS NULL
    )
    OR (
      "status"::text = 'CANCELLED'
      AND "paidPrincipalPaise" = 0
      AND "paidInterestPaise" = 0
      AND "paidGstPaise" = 0
      AND "paidTotalPaise" = 0
      AND "journalEntryId" IS NULL
    )
  );

ALTER TABLE "EmiInstallmentPayment"
  ADD CONSTRAINT "chk_emi_payment_values" CHECK (
    "paymentSequence" >= 1
    AND "amountPaise" > 0
    AND "gstAllocatedPaise" >= 0
    AND "interestAllocatedPaise" >= 0
    AND "principalAllocatedPaise" >= 0
    AND "amountPaise" = "gstAllocatedPaise" + "interestAllocatedPaise" + "principalAllocatedPaise"
  ),
  ADD CONSTRAINT "chk_emi_payment_instrument_xor" CHECK (
    ("bankAccountId" IS NOT NULL AND "creditCardId" IS NULL)
    OR ("creditCardId" IS NOT NULL AND "bankAccountId" IS NULL)
  );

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
      AND "status"::text IN ('POSTED', 'PARTIALLY_PAID', 'FORECLOSED')
  ) OR EXISTS (
    SELECT 1 FROM "EmiInstallmentPayment"
    WHERE "userId" = OLD."userId"
      AND "emiPlanId" = OLD."id"
  ) THEN
    RAISE EXCEPTION 'Cannot physically delete EmiPlan with posted journal, installment, or payment history; cancel or foreclose it instead.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION fn_prevent_delete_emi_payment()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'EmiInstallmentPayment records cannot be physically deleted; post a REVERSAL journal entry instead.'
    USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_emi_payment_prevent_delete
  BEFORE DELETE ON "EmiInstallmentPayment"
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_delete_emi_payment();

CREATE OR REPLACE FUNCTION fn_prevent_mutate_emi_payment()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD."id" IS DISTINCT FROM NEW."id"
    OR OLD."userId" IS DISTINCT FROM NEW."userId"
    OR OLD."emiPlanId" IS DISTINCT FROM NEW."emiPlanId"
    OR OLD."emiInstallmentId" IS DISTINCT FROM NEW."emiInstallmentId"
    OR OLD."paymentSequence" IS DISTINCT FROM NEW."paymentSequence"
    OR OLD."amountPaise" IS DISTINCT FROM NEW."amountPaise"
    OR OLD."gstAllocatedPaise" IS DISTINCT FROM NEW."gstAllocatedPaise"
    OR OLD."interestAllocatedPaise" IS DISTINCT FROM NEW."interestAllocatedPaise"
    OR OLD."principalAllocatedPaise" IS DISTINCT FROM NEW."principalAllocatedPaise"
    OR OLD."bankAccountId" IS DISTINCT FROM NEW."bankAccountId"
    OR OLD."creditCardId" IS DISTINCT FROM NEW."creditCardId"
    OR OLD."journalEntryId" IS DISTINCT FROM NEW."journalEntryId"
    OR OLD."paidAt" IS DISTINCT FROM NEW."paidAt"
    OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt"
  THEN
    RAISE EXCEPTION 'EmiInstallmentPayment ledger allocation fields are immutable; post a REVERSAL journal entry instead.'
      USING ERRCODE = 'P0001';
  END IF;

  IF OLD."reversedByEntryId" IS NOT NULL THEN
    RAISE EXCEPTION 'EmiInstallmentPayment reversedByEntryId cannot be modified or cleared once reversed.'
      USING ERRCODE = 'P0001';
  END IF;
  IF NEW."reversedByEntryId" IS NULL THEN
    RAISE EXCEPTION 'EmiInstallmentPayment update must set reversedByEntryId.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_emi_payment_immutable
  BEFORE UPDATE ON "EmiInstallmentPayment"
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_mutate_emi_payment();
