-- Phase 4.1: Backend Sync Readiness
-- Additive cursor pagination indexes + singleton SyncMetadata restore-generation guard.
-- Never modifies any existing migration or financial constraint.

CREATE TABLE "SyncMetadata" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "generationId" UUID NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncMetadata_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_sync_metadata_singleton" CHECK ("id" = 1)
);

-- Seed singleton restore-generation identifier
INSERT INTO "SyncMetadata" ("id", "generationId", "updatedAt")
VALUES (1, gen_random_uuid(), CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

-- Mutable entity deterministic cursor pagination indexes: (userId, updatedAt, id)
CREATE INDEX "BankAccount_userId_updatedAt_id_idx"
    ON "BankAccount"("userId", "updatedAt", "id");

CREATE INDEX "CreditCard_userId_updatedAt_id_idx"
    ON "CreditCard"("userId", "updatedAt", "id");

CREATE INDEX "CreditCardStatement_userId_updatedAt_id_idx"
    ON "CreditCardStatement"("userId", "updatedAt", "id");

CREATE INDEX "Category_userId_updatedAt_id_idx"
    ON "Category"("userId", "updatedAt", "id");

CREATE INDEX "SavingsGoal_userId_updatedAt_id_idx"
    ON "SavingsGoal"("userId", "updatedAt", "id");

CREATE INDEX "Budget_userId_updatedAt_id_idx"
    ON "Budget"("userId", "updatedAt", "id");

CREATE INDEX "EmiPlan_userId_updatedAt_id_idx"
    ON "EmiPlan"("userId", "updatedAt", "id");

CREATE INDEX "Subscription_userId_updatedAt_id_idx"
    ON "Subscription"("userId", "updatedAt", "id");

CREATE INDEX "Reminder_userId_updatedAt_id_idx"
    ON "Reminder"("userId", "updatedAt", "id");

-- Immutable append-only ledger cursor pagination index: (userId, createdAt, id)
CREATE INDEX "JournalEntry_userId_createdAt_id_idx"
    ON "JournalEntry"("userId", "createdAt", "id");

