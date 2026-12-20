-- Phase 5 Candidate Edit & Audit Trail (preserves original parser output & source dedupHash)

ALTER TABLE "ImportCandidate"
  ADD COLUMN "toBankAccountId" UUID,
  ADD COLUMN "originalTransactionId" UUID,
  ADD COLUMN "editedKind" "TransactionKind",
  ADD COLUMN "editedAmountPaise" BIGINT,
  ADD COLUMN "editedOccurredAt" TIMESTAMPTZ(3),
  ADD COLUMN "editedDescription" VARCHAR(255),
  ADD COLUMN "editedMerchant" VARCHAR(120),
  ADD COLUMN "editedNotes" TEXT,
  ADD COLUMN "userCorrected" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "editedAt" TIMESTAMPTZ(3);

ALTER TABLE "ImportCandidate"
  ADD CONSTRAINT "ImportCandidate_userId_toBankAccountId_fkey"
    FOREIGN KEY ("userId", "toBankAccountId") REFERENCES "BankAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ImportCandidate_userId_originalTransactionId_fkey"
    FOREIGN KEY ("userId", "originalTransactionId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ImportCandidate"
  ADD CONSTRAINT "chk_import_candidate_edited_amount_positive"
    CHECK ("editedAmountPaise" IS NULL OR "editedAmountPaise" > 0),
  ADD CONSTRAINT "chk_import_candidate_transfer_distinct"
    CHECK ("toBankAccountId" IS NULL OR "matchedBankAccountId" IS NULL OR "toBankAccountId" <> "matchedBankAccountId");

ALTER TABLE "ImportCandidate" DROP CONSTRAINT "chk_import_candidate_instrument_xor";
ALTER TABLE "ImportCandidate"
  ADD CONSTRAINT "chk_import_candidate_instrument_xor"
    CHECK (
      COALESCE("editedKind", "detectedKind")::text = 'CC_PAYMENT'
      OR NOT ("matchedBankAccountId" IS NOT NULL AND "matchedCreditCardId" IS NOT NULL)
    );
