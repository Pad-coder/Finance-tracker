# RupeeLedger — Database Change Specification (Phases 4–6)

**Status**: `ARCHITECTURE SPECIFICATION — AWAITING APPROVAL`
**Baseline**: 8 applied migrations, 26 Prisma models on PostgreSQL 16.16 (`rupee_ledger` and `rupee_ledger_test`).
**Migration Rule**: **Never modify any already-applied migration.** All changes below are incremental new migrations only.

---

## 1. Phase 4 — Database Impact

### New Models Required?
**NO.** Existing schema already provides:
- `IdempotencyRecord` (offline outbox replay dedup).
- `JournalEntry.idempotencyKey` (`@@unique([userId, idempotencyKey])`).
- `ReminderDeviceCursor` + `Reminder.cancellationSeq` (offline notification ack).
- `updatedAt` timestamps on mutable tables (`BankAccount`, `CreditCard`, `Category`, `SavingsGoal`, `Budget`, `EmiPlan`, `Subscription`, `Reminder`, `NetWorthSnapshot`).

### Proposed Incremental Migration: `phase4_sync_indexes` (Additive Indexes Only)
For fast `(updatedAt, id)` / `(createdAt, id)` cursor pagination on `/api/v1/sync/pull`:
- `BankAccount`: `@@index([userId, updatedAt, id])`
- `CreditCard`: `@@index([userId, updatedAt, id])`
- `CreditCardStatement`: `@@index([userId, updatedAt, id])` *(verify column existence; use `createdAt` if immutable without `updatedAt`)*
- `Category`: `@@index([userId, updatedAt, id])`
- `SavingsGoal`: `@@index([userId, updatedAt, id])`
- `Budget`: `@@index([userId, updatedAt, id])`
- `EmiPlan`: `@@index([userId, updatedAt, id])`
- `Subscription`: `@@index([userId, updatedAt, id])`
- `Reminder`: `@@index([userId, updatedAt, id])` *(already has `[userId, status, updatedAt, id]` — verify via `EXPLAIN ANALYZE` whether separate index helps)*
- `JournalEntry`: `@@index([userId, createdAt, id])` *(append-only immutable ledger sync cursor)*

*(Before writing the migration, inspect `CreditCardStatement` in `schema.prisma` to confirm exact timestamp columns.)*

---

## 2. Phase 5 — Proposed Incremental Migration: `phase5_imports_and_candidates`

### New Enums
```prisma
enum ImportSourceType {
  ANDROID_SMS
  SHARE_TEXT
  CSV_BANK
  CSV_CREDIT_CARD
}

enum ImportBatchStatus {
  PREVIEWED
  PROCESSING
  COMPLETED
  PARTIAL_FAILED
  FAILED
}

enum ImportCandidateStatus {
  PENDING
  NEEDS_REVIEW
  POSSIBLE_DUPLICATE
  DUPLICATE_EXACT
  POSTED
  MERGED
  REJECTED
}
```

### New Models (Strict Multi-Tenant Composite FKs)
```prisma
model ImportBatch {
  id               String            @id @default(uuid()) @db.Uuid
  userId           String            @db.Uuid
  sourceType       ImportSourceType
  status           ImportBatchStatus @default(COMPLETED)
  fileName         String?           @db.VarChar(255)
  bankPreset       String?           @db.VarChar(64)
  totalRows        Int
  stagedCount      Int               @default(0)
  duplicateCount   Int               @default(0)
  failedCount      Int               @default(0)
  errorSummaryJson Json?
  idempotencyKey   String?           @db.VarChar(128)
  createdAt        DateTime          @default(now()) @db.Timestamptz(3)
  updatedAt        DateTime          @updatedAt @db.Timestamptz(3)

  user       User              @relation(fields: [userId], references: [id], onDelete: Restrict)
  candidates ImportCandidate[]

  @@unique([userId, id])
  @@unique([userId, idempotencyKey])
  @@index([userId, createdAt(sort: Desc)])
}

model ImportCandidate {
  id                     String                @id @default(uuid()) @db.Uuid
  userId                 String                @db.Uuid
  batchId                String                @db.Uuid
  sourceType             ImportSourceType
  status                 ImportCandidateStatus @default(PENDING)
  detectedKind           TransactionKind
  amountPaise            BigInt
  accountLast4           String?               @db.VarChar(4)
  matchedBankAccountId   String?               @db.Uuid
  matchedCreditCardId    String?               @db.Uuid
  suggestedCategoryId    String?               @db.Uuid
  senderId               String?               @db.VarChar(32)
  merchant               String?               @db.VarChar(120)
  referenceNumber        String?               @db.VarChar(64)
  occurredAt             DateTime              @db.Timestamptz(3)
  confidenceScore        Int
  dedupHash              String                @db.VarChar(64)
  suspectedDuplicateOfId String?               @db.Uuid
  postedEntryId          String?               @unique @db.Uuid
  rawError               String?               @db.VarChar(255)
  createdAt              DateTime              @default(now()) @db.Timestamptz(3)
  updatedAt              DateTime              @updatedAt @db.Timestamptz(3)

  user               User          @relation(fields: [userId], references: [id], onDelete: Restrict)
  batch              ImportBatch   @relation(fields: [userId, batchId], references: [userId, id], onDelete: Restrict)
  matchedBankAccount BankAccount?  @relation(fields: [userId, matchedBankAccountId], references: [userId, id], onDelete: Restrict)
  matchedCreditCard  CreditCard?   @relation(fields: [userId, matchedCreditCardId], references: [userId, id], onDelete: Restrict)
  suggestedCategory  Category?     @relation(fields: [userId, suggestedCategoryId], references: [userId, id], onDelete: Restrict)
  suspectedDuplicate JournalEntry? @relation("CandidateSuspectedDup", fields: [userId, suspectedDuplicateOfId], references: [userId, id], onDelete: Restrict)
  postedEntry        JournalEntry? @relation("CandidatePostedEntry", fields: [userId, postedEntryId], references: [userId, id], onDelete: Restrict)

  @@unique([userId, id])
  @@unique([userId, dedupHash])
  @@unique([userId, postedEntryId])
  @@index([userId, status, occurredAt(sort: Desc)])
  @@index([userId, referenceNumber])
  @@index([userId, batchId])
}
```
*(Note: No `rawSmsBody` column exists in `ImportCandidate` — enforces zero raw SMS persistence at the schema layer!)*

### SQL `CHECK` Constraints
- `chk_import_candidate_amount_positive`: `"amountPaise" > 0`
- `chk_import_candidate_confidence_range`: `"confidenceScore" >= 0 AND "confidenceScore" <= 100`
- `chk_import_batch_counts_non_negative`: `"totalRows" >= 0 AND "stagedCount" >= 0 AND "duplicateCount" >= 0 AND "failedCount" >= 0`
- `chk_import_candidate_posted_entry_consistency`: `(status = 'POSTED' AND "postedEntryId" IS NOT NULL) OR (status <> 'POSTED' AND "postedEntryId" IS NULL)`
- `chk_import_candidate_instrument_xor`: `NOT ("matchedBankAccountId" IS NOT NULL AND "matchedCreditCardId" IS NOT NULL)`

### Existing Index Check for Fuzzy Dedup (±48h)
- Add `@@index([userId, occurredAt])` on `JournalEntry` if `EXPLAIN ANALYZE` shows sequential scan for ±48h matching; also consider `@@index([userId, referenceNumber])` on `JournalEntry` for fast Layer-1 UTR lookup.

---

## 3. Phase 6 — Proposed Incremental Migration: `phase6_controlled_user_purge_guard`

If hard-purge `DELETE /api/v1/users/me` is approved (per `SECURITY_HARDENING_PLAN.md` §3):
- Update existing immutability trigger functions (`CREATE OR REPLACE FUNCTION ...`) on `JournalEntry`, `JournalLine`, `CreditCardStatement`, and `EmiInstallmentPayment` so **only** `DELETE` is bypassed when `current_setting('rupee_ledger.allow_user_purge', true) = 'on'`.
- `UPDATE` immutability remains unconditionally blocked.
- Normal transactions never set this local GUC; only `UsersService.deleteAccount` sets `SET LOCAL rupee_ledger.allow_user_purge = 'on'` inside a password-verified transaction.
- **Zero existing migrations modified**; delivered as a new incremental migration with dedicated PostgreSQL trigger tests.

---

## 4. Compatibility With Existing Data
- All new tables, indexes, and constraints are strictly additive or backward-compatible.
- Existing `rupee_ledger` and `rupee_ledger_test` rows require zero destructive backfills.
- Test database cleanup helper (`apps/api/tests/helpers/test-db.ts`) must be updated to truncate `ImportCandidate` and `ImportBatch` when Phase 5 migration lands.

