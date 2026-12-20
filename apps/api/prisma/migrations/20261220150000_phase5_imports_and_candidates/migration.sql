-- Phase 5.2: Backend Imports Module (SMS & CSV ingestion, candidate review, 3-layer deduplication)
-- Zero raw SMS body columns exist by design. Never modifies any existing applied migration.

CREATE TYPE "ImportSourceType" AS ENUM ('ANDROID_SMS', 'SHARE_TEXT', 'CSV_BANK', 'CSV_CREDIT_CARD');
CREATE TYPE "ImportBatchStatus" AS ENUM ('PREVIEWED', 'PROCESSING', 'COMPLETED', 'PARTIAL_FAILED', 'FAILED');
CREATE TYPE "ImportCandidateStatus" AS ENUM (
    'PENDING',
    'NEEDS_REVIEW',
    'POSSIBLE_DUPLICATE',
    'DUPLICATE_EXACT',
    'POSTED',
    'MERGED',
    'REJECTED'
);

CREATE TABLE "ImportBatch" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sourceType" "ImportSourceType" NOT NULL,
    "status" "ImportBatchStatus" NOT NULL DEFAULT 'COMPLETED',
    "fileName" VARCHAR(255),
    "bankPreset" VARCHAR(64),
    "totalRows" INTEGER NOT NULL,
    "stagedCount" INTEGER NOT NULL DEFAULT 0,
    "duplicateCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "errorSummaryJson" JSONB,
    "idempotencyKey" VARCHAR(128),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ImportBatch_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "chk_import_batch_counts_non_negative"
        CHECK ("totalRows" >= 0 AND "stagedCount" >= 0 AND "duplicateCount" >= 0 AND "failedCount" >= 0)
);

CREATE UNIQUE INDEX "ImportBatch_userId_id_key" ON "ImportBatch"("userId", "id");
CREATE UNIQUE INDEX "ImportBatch_userId_idempotencyKey_key" ON "ImportBatch"("userId", "idempotencyKey");
CREATE INDEX "ImportBatch_userId_createdAt_idx" ON "ImportBatch"("userId", "createdAt" DESC);

CREATE TABLE "ImportCandidate" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "sourceType" "ImportSourceType" NOT NULL,
    "status" "ImportCandidateStatus" NOT NULL DEFAULT 'PENDING',
    "detectedKind" "TransactionKind" NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "accountLast4" VARCHAR(4),
    "matchedBankAccountId" UUID,
    "matchedCreditCardId" UUID,
    "suggestedCategoryId" UUID,
    "senderId" VARCHAR(32),
    "merchant" VARCHAR(120),
    "referenceNumber" VARCHAR(64),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "confidenceScore" INTEGER NOT NULL,
    "dedupHash" VARCHAR(64) NOT NULL,
    "suspectedDuplicateOfId" UUID,
    "postedEntryId" UUID,
    "rawError" VARCHAR(255),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ImportCandidate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ImportCandidate_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ImportCandidate_userId_batchId_fkey"
        FOREIGN KEY ("userId", "batchId") REFERENCES "ImportBatch"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ImportCandidate_userId_matchedBankAccountId_fkey"
        FOREIGN KEY ("userId", "matchedBankAccountId") REFERENCES "BankAccount"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ImportCandidate_userId_matchedCreditCardId_fkey"
        FOREIGN KEY ("userId", "matchedCreditCardId") REFERENCES "CreditCard"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ImportCandidate_userId_suggestedCategoryId_fkey"
        FOREIGN KEY ("userId", "suggestedCategoryId") REFERENCES "Category"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ImportCandidate_userId_suspectedDuplicateOfId_fkey"
        FOREIGN KEY ("userId", "suspectedDuplicateOfId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ImportCandidate_userId_postedEntryId_fkey"
        FOREIGN KEY ("userId", "postedEntryId") REFERENCES "JournalEntry"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "chk_import_candidate_amount_positive" CHECK ("amountPaise" > 0),
    CONSTRAINT "chk_import_candidate_confidence_range" CHECK ("confidenceScore" >= 0 AND "confidenceScore" <= 100),
    CONSTRAINT "chk_import_candidate_posted_entry_consistency" CHECK (
        ("status" = 'POSTED' AND "postedEntryId" IS NOT NULL)
        OR ("status" <> 'POSTED' AND "postedEntryId" IS NULL)
    ),
    CONSTRAINT "chk_import_candidate_instrument_xor" CHECK (
        NOT ("matchedBankAccountId" IS NOT NULL AND "matchedCreditCardId" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "ImportCandidate_postedEntryId_key" ON "ImportCandidate"("postedEntryId");
CREATE UNIQUE INDEX "ImportCandidate_userId_id_key" ON "ImportCandidate"("userId", "id");
CREATE UNIQUE INDEX "ImportCandidate_userId_dedupHash_key" ON "ImportCandidate"("userId", "dedupHash");
CREATE UNIQUE INDEX "ImportCandidate_userId_postedEntryId_key" ON "ImportCandidate"("userId", "postedEntryId");
CREATE INDEX "ImportCandidate_userId_status_occurredAt_idx" ON "ImportCandidate"("userId", "status", "occurredAt" DESC);
CREATE INDEX "ImportCandidate_userId_referenceNumber_idx" ON "ImportCandidate"("userId", "referenceNumber");
CREATE INDEX "ImportCandidate_userId_batchId_idx" ON "ImportCandidate"("userId", "batchId");

-- Fast Layer-1 UTR/reference lookup & Layer-3 ±48h fuzzy matching on JournalEntry
CREATE INDEX "JournalEntry_userId_referenceNumber_idx" ON "JournalEntry"("userId", "referenceNumber");
CREATE INDEX "JournalEntry_userId_occurredAt_idx" ON "JournalEntry"("userId", "occurredAt");
