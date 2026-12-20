-- Phase 5.4: SMS Card Intelligence, DiscoveredCardCandidate, MerchantCategoryRule & UNKNOWN Review Support

CREATE TYPE "ImportEventType" AS ENUM (
    'EXPENSE',
    'INCOME',
    'ACCOUNT_TRANSFER',
    'CREDIT_CARD_PURCHASE',
    'CREDIT_CARD_REPAYMENT',
    'REFUND',
    'REVERSAL',
    'UNKNOWN'
);

CREATE TYPE "DiscoveredCardStatus" AS ENUM ('PENDING', 'APPROVED', 'IGNORED', 'MERGED');

ALTER TABLE "CreditCard"
    ADD COLUMN "displayName" VARCHAR(100);

ALTER TABLE "ImportCandidate"
    ALTER COLUMN "detectedKind" DROP NOT NULL,
    ADD COLUMN "detectedEventType" "ImportEventType" NOT NULL DEFAULT 'EXPENSE',
    ADD COLUMN "editedEventType" "ImportEventType",
    ADD COLUMN "possibleEventTypesJson" JSONB,
    ADD COLUMN "sourceAccountLast4" VARCHAR(4),
    ADD COLUMN "destinationAccountLast4" VARCHAR(4),
    ADD COLUMN "ambiguousCardSuffixesJson" JSONB,
    ADD COLUMN "bankCode" VARCHAR(24),
    ADD COLUMN "bankName" VARCHAR(100),
    ADD COLUMN "cardProductName" VARCHAR(100),
    ADD COLUMN "discoveredCardId" UUID,
    ADD COLUMN "suggestedCategoryReason" VARCHAR(160),
    ADD COLUMN "normalizedMerchant" VARCHAR(160),
    ADD COLUMN "merchantKind" VARCHAR(24),
    ADD COLUMN "isOpaqueMerchant" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "reviewReason" VARCHAR(64);

-- Backfill detectedEventType cleanly for existing historical ImportCandidate rows
UPDATE "ImportCandidate"
SET "detectedEventType" = CASE
    WHEN "detectedKind" = 'EXPENSE' AND "matchedCreditCardId" IS NOT NULL THEN 'CREDIT_CARD_PURCHASE'::"ImportEventType"
    WHEN "detectedKind" = 'EXPENSE' THEN 'EXPENSE'::"ImportEventType"
    WHEN "detectedKind" = 'INCOME' THEN 'INCOME'::"ImportEventType"
    WHEN "detectedKind" = 'TRANSFER' THEN 'ACCOUNT_TRANSFER'::"ImportEventType"
    WHEN "detectedKind" = 'CC_PAYMENT' THEN 'CREDIT_CARD_REPAYMENT'::"ImportEventType"
    WHEN "detectedKind" = 'REFUND' THEN 'REFUND'::"ImportEventType"
    WHEN "detectedKind" = 'REVERSAL' THEN 'REVERSAL'::"ImportEventType"
    ELSE 'UNKNOWN'::"ImportEventType"
END;

CREATE TABLE "DiscoveredCardCandidate" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "bankCode" VARCHAR(24),
    "issuerBank" VARCHAR(100) NOT NULL,
    "cardProductName" VARCHAR(100),
    "productKey" VARCHAR(100) NOT NULL DEFAULT '',
    "last4" VARCHAR(4) NOT NULL,
    "status" "DiscoveredCardStatus" NOT NULL DEFAULT 'PENDING',
    "matchedCreditCardId" UUID,
    "sourceCandidateId" UUID,
    "sampleSenderId" VARCHAR(32),
    "detectionCount" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "DiscoveredCardCandidate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DiscoveredCardCandidate_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DiscoveredCardCandidate_userId_matchedCreditCardId_fkey"
        FOREIGN KEY ("userId", "matchedCreditCardId") REFERENCES "CreditCard"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DiscoveredCardCandidate_userId_sourceCandidateId_fkey"
        FOREIGN KEY ("userId", "sourceCandidateId") REFERENCES "ImportCandidate"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "chk_discovered_card_last4_digits" CHECK ("last4" ~ '^[0-9]{4}$'),
    CONSTRAINT "chk_discovered_card_detection_count" CHECK ("detectionCount" >= 1)
);

CREATE UNIQUE INDEX "DiscoveredCardCandidate_userId_id_key" ON "DiscoveredCardCandidate"("userId", "id");
CREATE UNIQUE INDEX "DiscoveredCardCandidate_userId_issuerBank_productKey_last4_key"
    ON "DiscoveredCardCandidate"("userId", "issuerBank", "productKey", "last4");
CREATE INDEX "DiscoveredCardCandidate_userId_status_lastSeenAt_idx"
    ON "DiscoveredCardCandidate"("userId", "status", "lastSeenAt" DESC);

ALTER TABLE "ImportCandidate"
    ADD CONSTRAINT "ImportCandidate_userId_discoveredCardId_fkey"
        FOREIGN KEY ("userId", "discoveredCardId") REFERENCES "DiscoveredCardCandidate"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ImportCandidate"
    ADD CONSTRAINT "chk_import_candidate_confirmable_kind"
        CHECK ("status" <> 'POSTED' OR COALESCE("editedKind", "detectedKind") IS NOT NULL);

ALTER TABLE "ImportCandidate" DROP CONSTRAINT "chk_import_candidate_instrument_xor";
ALTER TABLE "ImportCandidate"
    ADD CONSTRAINT "chk_import_candidate_instrument_xor"
        CHECK (
            COALESCE("editedKind", "detectedKind")::text IN ('CC_PAYMENT', 'TRANSFER')
            OR "detectedEventType" = 'UNKNOWN'
            OR NOT ("matchedBankAccountId" IS NOT NULL AND "matchedCreditCardId" IS NOT NULL)
        );

CREATE TABLE "MerchantCategoryRule" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "normalizedMerchant" VARCHAR(160) NOT NULL,
    "categoryKind" "CategoryKind" NOT NULL,
    "categoryId" UUID NOT NULL,
    "originalMerchantExample" VARCHAR(120),
    "matchCount" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MerchantCategoryRule_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MerchantCategoryRule_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MerchantCategoryRule_userId_categoryId_fkey"
        FOREIGN KEY ("userId", "categoryId") REFERENCES "Category"("userId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "chk_merchant_rule_kind" CHECK ("categoryKind" IN ('INCOME', 'EXPENSE')),
    CONSTRAINT "chk_merchant_rule_non_empty" CHECK ("normalizedMerchant" <> '' AND "normalizedMerchant" <> 'UNKNOWN'),
    CONSTRAINT "chk_merchant_rule_match_count" CHECK ("matchCount" >= 1)
);

CREATE UNIQUE INDEX "MerchantCategoryRule_userId_id_key" ON "MerchantCategoryRule"("userId", "id");
CREATE UNIQUE INDEX "MerchantCategoryRule_userId_normalizedMerchant_categoryKind_key"
    ON "MerchantCategoryRule"("userId", "normalizedMerchant", "categoryKind");
CREATE INDEX "MerchantCategoryRule_userId_isActive_categoryKind_idx"
    ON "MerchantCategoryRule"("userId", "isActive", "categoryKind");
