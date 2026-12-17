# Database Design & Initial Prisma Schema — RupeeLedger

## 1. Design Principles

1. **PostgreSQL 16+ Native Guarantees**: ACID transactions, `BIGINT` 64-bit signed integers for exact paise storage, partial unique indexes, and explicit SQL `CHECK` constraints added in migrations.
2. **Strict Multi-Tenant Isolation (`userId` on every table)**: Every user-owned table carries `userId` with cascading/restrictive foreign keys and composite indexes starting with `(userId, ...)` so queries never leak across accounts and remain fast at scale.
3. **Double-Entry Ledger Core**:
   - Real accounts (`BankAccount`, `CreditCard`, `EmiPlan`) and nominal buckets (`Category` / System Equity) each link 1-to-1 to a `LedgerAccount`.
   - Every monetary movement creates an immutable `JournalEntry` + 2 or more `JournalLine` rows where `SUM(DEBIT) == SUM(CREDIT)`.
4. **Paise-Based Money (`BigInt`)**: `₹1.00 = 100 paise`. PostgreSQL `BIGINT` handles up to `±9.22 × 10^18` paise (`±₹9.22 × 10^16`), completely eliminating IEEE-754 floating-point drift.
5. **Prisma 7 Compatibility**: Uses `prisma.config.ts` for `DATABASE_URL` and `@prisma/adapter-pg` driver adapter in Node.js 24 LTS.

---

## 2. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    User ||--o{ Session : "has"
    User ||--o{ LedgerAccount : "owns"
    User ||--o{ BankAccount : "owns"
    User ||--o{ SharedLimitGroup : "defines"
    User ||--o{ CreditCard : "owns"
    User ||--o{ Category : "owns"
    User ||--o{ JournalEntry : "records"
    User ||--o{ Budget : "sets"
    User ||--o{ EmiPlan : "tracks"
    User ||--o{ Subscription : "tracks"
    User ||--o{ Reminder : "receives"
    User ||--o{ ImportBatch : "uploads"
    User ||--o{ ImportCandidate : "reviews"
    User ||--o{ NetWorthSnapshot : "archives"

    LedgerAccount ||--o| BankAccount : "backs"
    LedgerAccount ||--o| CreditCard : "backs"
    LedgerAccount ||--o| Category : "backs"
    LedgerAccount ||--o| EmiPlan : "backs_principal"
    LedgerAccount ||--o{ JournalLine : "posted_to"

    SharedLimitGroup ||--o{ CreditCard : "caps"
    CreditCard ||--o{ CreditCardStatement : "generates"
    CreditCard ||--o{ EmiPlan : "blocks_limit_for"

    JournalEntry ||--|{ JournalLine : "contains"
    JournalEntry ||--o| JournalEntry : "reverses"
    JournalEntry ||--o{ StatementPaymentAllocation : "allocated_to"
    CreditCardStatement ||--o{ StatementPaymentAllocation : "settled_by"

    EmiPlan ||--|{ EmiInstallment : "schedules"
    EmiInstallment ||--o| JournalEntry : "posted_by"

    ImportBatch ||--o{ ImportCandidate : "produces"
    ImportCandidate ||--o| JournalEntry : "confirmed_as"
    Category ||--o{ Budget : "scoped_by"
    Category ||--o{ Subscription : "classified_as"
```

---

## 3. Initial Prisma 7 Schema (`apps/api/prisma/schema.prisma`)

> **Note for Prisma 7**: `url` is intentionally omitted from `datasource db` in `schema.prisma` and configured in `apps/api/prisma.config.ts`.

### `apps/api/prisma.config.ts`
```typescript
import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
```

### `apps/api/prisma/schema.prisma`
```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
}

// ==========================================
// ENUMS
// ==========================================

enum LedgerAccountType {
  ASSET      // Bank accounts, Cash, Wallets, Savings Goals
  LIABILITY  // Credit Cards, EMI/Loan Principal Liabilities
  INCOME     // Salary, Interest, Cashback, Other Income
  EXPENSE    // Food, Rent, Shopping, Interest Charges, Fees
  EQUITY     // Opening Balance Equity, Reconciliation Adjustments
}

enum BankAccountType {
  SAVINGS
  SALARY
  CURRENT
  CASH
  WALLET
  SAVINGS_GOAL
}

enum CardNetwork {
  VISA
  MASTERCARD
  RUPAY
  AMEX
  DINERS
  OTHER
}

enum CategoryKind {
  INCOME
  EXPENSE
  SYSTEM
}

enum TransactionKind {
  INCOME
  EXPENSE
  TRANSFER
  CC_PAYMENT
  REFUND
  EMI_CONVERSION
  EMI_INSTALLMENT
  OPENING_BALANCE
  ADJUSTMENT
  REVERSAL
}

enum EntryStatus {
  POSTED
  VOIDED
}

enum LineDirection {
  DEBIT
  CREDIT
}

enum StatementStatus {
  OPEN
  GENERATED
  PARTIALLY_PAID
  PAID
  OVERDUE
}

enum EmiSourceType {
  CREDIT_CARD
  BANK_LOAN
}

enum EmiStatus {
  ACTIVE
  COMPLETED
  FORECLOSED
  CANCELLED
}

enum InstallmentStatus {
  SCHEDULED
  POSTED
  PAID
  FORECLOSED
}

enum RecurrenceCadence {
  WEEKLY
  MONTHLY
  QUARTERLY
  YEARLY
  CUSTOM_DAYS
}

enum SubscriptionStatus {
  ACTIVE
  PAUSED
  CANCELLED
}

enum ReminderType {
  CC_BILL_DUE
  EMI_DUE
  SUBSCRIPTION_RENEWAL
  SALARY_CHECKIN
  CUSTOM
}

enum ReminderStatus {
  PENDING
  SENT
  DISMISSED
  COMPLETED
}

enum ImportSourceType {
  ANDROID_SMS
  SHARE_TEXT
  CSV_BANK
  CSV_CREDIT_CARD
}

enum CandidateStatus {
  PENDING
  CONFIRMED
  MERGED_DUPLICATE
  IGNORED
}

// ==========================================
// 1. IDENTITY & SESSIONS
// ==========================================

model User {
  id                  String   @id @default(uuid()) @db.Uuid
  email               String   @unique @db.VarChar(255)
  passwordHash        String   @db.VarChar(255)
  fullName            String   @db.VarChar(120)
  currency            String   @default("INR") @db.VarChar(3)
  timezone            String   @default("Asia/Kolkata") @db.VarChar(64)
  monthStartDay       Int      @default(1) // 1..28
  biometricLockHint   Boolean  @default(false)
  createdAt           DateTime @default(now())
  updatedAt           DateTime @updatedAt
  deletedAt           DateTime?

  sessions            Session[]
  ledgerAccounts      LedgerAccount[]
  bankAccounts        BankAccount[]
  sharedLimitGroups   SharedLimitGroup[]
  creditCards         CreditCard[]
  categories          Category[]
  journalEntries      JournalEntry[]
  statements          CreditCardStatement[]
  budgets             Budget[]
  emiPlans            EmiPlan[]
  subscriptions       Subscription[]
  reminders           Reminder[]
  importBatches       ImportBatch[]
  importCandidates    ImportCandidate[]
  netWorthSnapshots   NetWorthSnapshot[]
  auditLogs           AuditLog[]

  @@index([email])
}

model Session {
  id               String    @id @default(uuid()) @db.Uuid
  userId           String    @db.Uuid
  refreshTokenHash String    @unique @db.VarChar(128)
  deviceName       String?   @db.VarChar(120)
  devicePlatform   String?   @db.VarChar(32)
  expoPushToken    String?   @db.VarChar(255)
  lastUsedAt       DateTime  @default(now())
  expiresAt        DateTime
  revokedAt        DateTime?
  createdAt        DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, revokedAt])
  @@index([expiresAt])
}

// ==========================================
// 2. CORE DOUBLE-ENTRY LEDGER
// ==========================================

model LedgerAccount {
  id                 String            @id @default(uuid()) @db.Uuid
  userId             String            @db.Uuid
  name               String            @db.VarChar(120)
  type               LedgerAccountType
  isSystem           Boolean           @default(false)
  isArchived         Boolean           @default(false)
  // Cached net balance in paise using natural sign:
  // ASSET/EXPENSE: DEBIT - CREDIT
  // LIABILITY/INCOME/EQUITY: CREDIT - DEBIT
  cachedBalancePaise BigInt            @default(0)
  createdAt          DateTime          @default(now())
  updatedAt          DateTime          @updatedAt

  user         User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  bankAccount  BankAccount?
  creditCard   CreditCard?
  category     Category?
  emiPlan      EmiPlan?
  journalLines JournalLine[]

  @@index([userId, type, isArchived])
}

model JournalEntry {
  id                String          @id @default(uuid()) @db.Uuid
  userId            String          @db.Uuid
  kind              TransactionKind
  status            EntryStatus     @default(POSTED)
  occurredAt        DateTime        // Canonical transaction timestamp (UTC)
  postedDateIst     DateTime        @db.Date // IST calendar date (YYYY-MM-DD) for billing cycle & monthly analytics
  description       String          @db.VarChar(255)
  merchant          String?         @db.VarChar(120)
  notes             String?         @db.Text
  referenceNumber   String?         @db.VarChar(64) // UTR / RRN / Cheque No
  idempotencyKey    String?         @db.VarChar(128)
  sourceType        String          @default("MANUAL") @db.VarChar(32) // MANUAL, SMS, CSV, SYSTEM_EMI
  reversesEntryId   String?         @unique @db.Uuid
  linkedRefundForId String?         @db.Uuid
  createdAt         DateTime        @default(now())
  updatedAt         DateTime        @updatedAt

  user              User           @relation(fields: [userId], references: [id], onDelete: Cascade)
  reversesEntry     JournalEntry?  @relation("EntryReversal", fields: [reversesEntryId], references: [id])
  reversedBy        JournalEntry?  @relation("EntryReversal")
  linkedRefundFor   JournalEntry?  @relation("RefundLink", fields: [linkedRefundForId], references: [id])
  refunds           JournalEntry[] @relation("RefundLink")
  lines             JournalLine[]
  paymentAllocations StatementPaymentAllocation[]
  emiInstallment    EmiInstallment?
  importCandidate   ImportCandidate?

  @@unique([userId, idempotencyKey])
  @@index([userId, postedDateIst(sort: Desc)])
  @@index([userId, kind, status])
  @@index([userId, referenceNumber])
}

model JournalLine {
  id              String        @id @default(uuid()) @db.Uuid
  userId          String        @db.Uuid
  journalEntryId  String        @db.Uuid
  ledgerAccountId String        @db.Uuid
  direction       LineDirection
  amountPaise     BigInt        // Always > 0 (enforced by SQL CHECK constraint)
  statementId     String?       @db.Uuid // Tagged when line hits a CreditCard LedgerAccount
  createdAt       DateTime      @default(now())

  journalEntry  JournalEntry         @relation(fields: [journalEntryId], references: [id], onDelete: Cascade)
  ledgerAccount LedgerAccount        @relation(fields: [ledgerAccountId], references: [id], onDelete: Restrict)
  statement     CreditCardStatement? @relation(fields: [statementId], references: [id], onDelete: SetNull)

  @@index([userId, ledgerAccountId, createdAt])
  @@index([journalEntryId])
  @@index([statementId])
}

// ==========================================
// 3. ACCOUNTS, CARDS & BILLING STATEMENTS
// ==========================================

model BankAccount {
  id                  String          @id @default(uuid()) @db.Uuid
  userId              String          @db.Uuid
  ledgerAccountId     String          @unique @db.Uuid
  accountType         BankAccountType
  bankName            String          @db.VarChar(100)
  nickname            String          @db.VarChar(100)
  last4               String?         @db.VarChar(4)
  ifscPrefix          String?         @db.VarChar(11)
  goalTargetPaise     BigInt?         // Used when accountType == SAVINGS_GOAL
  goalTargetDate      DateTime?       @db.Date
  isDefault           Boolean         @default(false)
  includeInNetWorth   Boolean         @default(true)
  isArchived          Boolean         @default(false)
  createdAt           DateTime        @default(now())
  updatedAt           DateTime        @updatedAt

  user          User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  ledgerAccount LedgerAccount @relation(fields: [ledgerAccountId], references: [id], onDelete: Restrict)
  subscriptions Subscription[]
  emiPlans      EmiPlan[]

  @@index([userId, isArchived])
  @@index([userId, last4])
}

model SharedLimitGroup {
  id               String   @id @default(uuid()) @db.Uuid
  userId           String   @db.Uuid
  name             String   @db.VarChar(100)
  sharedLimitPaise BigInt
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt

  user  User         @relation(fields: [userId], references: [id], onDelete: Cascade)
  cards CreditCard[]

  @@index([userId])
}

model CreditCard {
  id                 String      @id @default(uuid()) @db.Uuid
  userId             String      @db.Uuid
  ledgerAccountId    String      @unique @db.Uuid
  sharedLimitGroupId String?     @db.Uuid
  issuerBank         String      @db.VarChar(100)
  cardName           String      @db.VarChar(100)
  last4              String      @db.VarChar(4)
  network            CardNetwork @default(VISA)
  creditLimitPaise   BigInt
  statementCycleDay  Int         // 1..28, or 99 = last day of month
  gracePeriodDays    Int         @default(20) // Due date = statementDate + gracePeriodDays
  minDuePercentBps   Int         @default(500) // 500 bps = 5.00%
  minDueFloorPaise   BigInt      @default(20000) // ₹200.00
  colorHex           String?     @db.VarChar(7)
  isArchived         Boolean     @default(false)
  createdAt          DateTime    @default(now())
  updatedAt          DateTime    @updatedAt

  user             User                  @relation(fields: [userId], references: [id], onDelete: Cascade)
  ledgerAccount    LedgerAccount         @relation(fields: [ledgerAccountId], references: [id], onDelete: Restrict)
  sharedLimitGroup SharedLimitGroup?     @relation(fields: [sharedLimitGroupId], references: [id], onDelete: SetNull)
  statements       CreditCardStatement[]
  emiPlans         EmiPlan[]
  subscriptions    Subscription[]

  @@index([userId, isArchived])
  @@index([userId, last4])
}

model CreditCardStatement {
  id                 String          @id @default(uuid()) @db.Uuid
  userId             String          @db.Uuid
  creditCardId       String          @db.Uuid
  cycleStartDate     DateTime        @db.Date
  cycleEndDate       DateTime        @db.Date // Statement generation date (IST)
  dueDate            DateTime        @db.Date
  openingBalancePaise BigInt         @default(0)
  debitsPaise        BigInt          @default(0) // Purchases + EMI installments + Fees/Interest
  creditsPaise       BigInt          @default(0) // Refunds / reversals in cycle
  paymentsAppliedPaise BigInt        @default(0) // Payments allocated to this statement
  closingBalancePaise BigInt         @default(0) // Net amount due on statement date
  minimumDuePaise    BigInt          @default(0)
  status             StatementStatus @default(OPEN)
  generatedAt        DateTime?
  paidAt             DateTime?
  createdAt          DateTime        @default(now())
  updatedAt          DateTime        @updatedAt

  user               User                         @relation(fields: [userId], references: [id], onDelete: Cascade)
  creditCard         CreditCard                   @relation(fields: [creditCardId], references: [id], onDelete: Cascade)
  lines              JournalLine[]
  paymentAllocations StatementPaymentAllocation[]

  @@unique([creditCardId, cycleEndDate])
  @@index([userId, status, dueDate])
}

model StatementPaymentAllocation {
  id             String   @id @default(uuid()) @db.Uuid
  userId         String   @db.Uuid
  statementId    String   @db.Uuid
  journalEntryId String   @db.Uuid
  amountPaise    BigInt
  createdAt      DateTime @default(now())

  statement    CreditCardStatement @relation(fields: [statementId], references: [id], onDelete: Cascade)
  journalEntry JournalEntry        @relation(fields: [journalEntryId], references: [id], onDelete: Cascade)

  @@index([statementId])
  @@index([journalEntryId])
}

// ==========================================
// 4. CATEGORIES & BUDGETS
// ==========================================

model Category {
  id              String       @id @default(uuid()) @db.Uuid
  userId          String       @db.Uuid
  ledgerAccountId String       @unique @db.Uuid
  name            String       @db.VarChar(80)
  kind            CategoryKind
  icon            String?      @db.VarChar(40)
  colorHex        String?      @db.VarChar(7)
  parentId        String?      @db.Uuid
  isSystem        Boolean      @default(false)
  isArchived      Boolean      @default(false)
  createdAt       DateTime     @default(now())
  updatedAt       DateTime     @updatedAt

  user          User           @relation(fields: [userId], references: [id], onDelete: Cascade)
  ledgerAccount LedgerAccount  @relation(fields: [ledgerAccountId], references: [id], onDelete: Restrict)
  parent        Category?      @relation("CategoryTree", fields: [parentId], references: [id])
  children      Category[]     @relation("CategoryTree")
  budgets       Budget[]
  subscriptions Subscription[]

  @@unique([userId, name, kind])
  @@index([userId, kind, isArchived])
}

model Budget {
  id              String   @id @default(uuid()) @db.Uuid
  userId          String   @db.Uuid
  categoryId      String?  @db.Uuid // NULL = overall monthly spend budget
  monthKey        String   @db.VarChar(7) // "YYYY-MM"
  limitPaise      BigInt
  alertAtPercent  Int      @default(80)
  rolloverEnabled Boolean  @default(false)
  carryoverPaise  BigInt   @default(0)
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  user     User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  category Category? @relation(fields: [categoryId], references: [id], onDelete: Cascade)

  @@unique([userId, categoryId, monthKey])
  @@index([userId, monthKey])
}

// ==========================================
// 5. EMIs, SUBSCRIPTIONS & REMINDERS
// ==========================================

model EmiPlan {
  id                     String        @id @default(uuid()) @db.Uuid
  userId                 String        @db.Uuid
  principalLedgerAcctId  String        @unique @db.Uuid
  sourceType             EmiSourceType
  creditCardId           String?       @db.Uuid
  bankAccountId          String?       @db.Uuid
  title                  String        @db.VarChar(120)
  merchant               String?       @db.VarChar(120)
  principalPaise         BigInt
  annualInterestBps      Int           // e.g. 1500 = 15.00% p.a.
  gstRateBps             Int           @default(1800) // 18.00% GST on interest for CC EMIs
  processingFeePaise     BigInt        @default(0)
  tenureMonths           Int
  startDate              DateTime      @db.Date
  emiDayOfMonth          Int           // 1..28
  remainingPrincipalPaise BigInt
  status                 EmiStatus     @default(ACTIVE)
  createdAt              DateTime      @default(now())
  updatedAt              DateTime      @updatedAt

  user                User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  principalLedgerAcct LedgerAccount    @relation(fields: [principalLedgerAcctId], references: [id], onDelete: Restrict)
  creditCard          CreditCard?      @relation(fields: [creditCardId], references: [id], onDelete: SetNull)
  bankAccount         BankAccount?     @relation(fields: [bankAccountId], references: [id], onDelete: SetNull)
  installments        EmiInstallment[]

  @@index([userId, status])
  @@index([creditCardId, status])
}

model EmiInstallment {
  id              String            @id @default(uuid()) @db.Uuid
  userId          String            @db.Uuid
  emiPlanId       String            @db.Uuid
  installmentNo   Int
  dueDate         DateTime          @db.Date
  principalPaise  BigInt
  interestPaise   BigInt
  gstPaise        BigInt            @default(0)
  totalPaise      BigInt
  status          InstallmentStatus @default(SCHEDULED)
  journalEntryId  String?           @unique @db.Uuid
  postedAt        DateTime?

  emiPlan      EmiPlan       @relation(fields: [emiPlanId], references: [id], onDelete: Cascade)
  journalEntry JournalEntry? @relation(fields: [journalEntryId], references: [id], onDelete: SetNull)

  @@unique([emiPlanId, installmentNo])
  @@index([userId, status, dueDate])
}

model Subscription {
  id            String             @id @default(uuid()) @db.Uuid
  userId        String             @db.Uuid
  name          String             @db.VarChar(120)
  amountPaise   BigInt
  cadence       RecurrenceCadence
  customDays    Int?
  nextDueDate   DateTime           @db.Date
  categoryId    String             @db.Uuid
  bankAccountId String?            @db.Uuid
  creditCardId  String?            @db.Uuid
  autoCreateDraft Boolean          @default(true)
  status        SubscriptionStatus @default(ACTIVE)
  createdAt     DateTime           @default(now())
  updatedAt     DateTime           @updatedAt

  user        User         @relation(fields: [userId], references: [id], onDelete: Cascade)
  category    Category     @relation(fields: [categoryId], references: [id], onDelete: Restrict)
  bankAccount BankAccount? @relation(fields: [bankAccountId], references: [id], onDelete: SetNull)
  creditCard  CreditCard?  @relation(fields: [creditCardId], references: [id], onDelete: SetNull)

  @@index([userId, status, nextDueDate])
}

model Reminder {
  id            String         @id @default(uuid()) @db.Uuid
  userId        String         @db.Uuid
  type          ReminderType
  title         String         @db.VarChar(140)
  body          String?        @db.VarChar(255)
  relatedId     String?        @db.Uuid // statementId / emiInstallmentId / subscriptionId
  dueAt         DateTime
  remindAt      DateTime
  status        ReminderStatus @default(PENDING)
  sentAt        DateTime?
  createdAt     DateTime       @default(now())
  updatedAt     DateTime       @updatedAt

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, status, remindAt])
}

// ==========================================
// 6. SMS / CSV INGESTION & DEDUPLICATION
// ==========================================

model ImportBatch {
  id             String           @id @default(uuid()) @db.Uuid
  userId         String           @db.Uuid
  sourceType     ImportSourceType
  fileName       String?          @db.VarChar(255)
  totalRows      Int              @default(0)
  importedCount  Int              @default(0)
  duplicateCount Int              @default(0)
  failedCount    Int              @default(0)
  createdAt      DateTime         @default(now())

  user       User              @relation(fields: [userId], references: [id], onDelete: Cascade)
  candidates ImportCandidate[]

  @@index([userId, createdAt(sort: Desc)])
}

model ImportCandidate {
  id                    String           @id @default(uuid()) @db.Uuid
  userId                String           @db.Uuid
  batchId               String?          @db.Uuid
  sourceType            ImportSourceType
  dedupHash             String           @db.VarChar(64) // SHA-256 hex
  status                CandidateStatus  @default(PENDING)
  confidenceScore       Int              // 0..100
  detectedKind          TransactionKind
  amountPaise           BigInt
  occurredAt            DateTime
  accountLast4          String?          @db.VarChar(4)
  senderId              String?          @db.VarChar(32)
  merchant              String?          @db.VarChar(120)
  referenceNumber       String?          @db.VarChar(64)
  matchedBankAccountId  String?          @db.Uuid
  matchedCreditCardId   String?          @db.Uuid
  suggestedCategoryId   String?          @db.Uuid
  suspectedDuplicateOfId String?         @db.Uuid
  journalEntryId        String?          @unique @db.Uuid
  rawMetadataJson       Json?            // Redacted structured fields (raw SMS body excluded by default)
  createdAt             DateTime         @default(now())
  updatedAt             DateTime         @updatedAt

  user         User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  batch        ImportBatch?  @relation(fields: [batchId], references: [id], onDelete: SetNull)
  journalEntry JournalEntry? @relation(fields: [journalEntryId], references: [id], onDelete: SetNull)

  @@unique([userId, dedupHash])
  @@index([userId, status, occurredAt(sort: Desc)])
  @@index([userId, referenceNumber])
}

// ==========================================
// 7. ANALYTICS SNAPSHOTS & AUDIT LOG
// ==========================================

model NetWorthSnapshot {
  id                    String   @id @default(uuid()) @db.Uuid
  userId                String   @db.Uuid
  snapshotDate          DateTime @db.Date
  totalAssetsPaise      BigInt
  totalLiabilitiesPaise BigInt
  netWorthPaise         BigInt
  breakdownJson         Json
  createdAt             DateTime @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, snapshotDate])
}

model AuditLog {
  id         String   @id @default(uuid()) @db.Uuid
  userId     String   @db.Uuid
  action     String   @db.VarChar(64)
  entityType String   @db.VarChar(64)
  entityId   String?  @db.Uuid
  metadata   Json?
  createdAt  DateTime @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, createdAt(sort: Desc)])
}
```

---

## 4. Mandatory Custom SQL Migration Constraints

Prisma does not natively express `CHECK` constraints or conditional partial indexes in `schema.prisma`, so the initial Prisma migration (`0001_init/migration.sql`) MUST append:

```sql
-- 1. Enforce strictly positive paise on every journal line
ALTER TABLE "JournalLine"
  ADD CONSTRAINT chk_journal_line_positive_amount CHECK ("amountPaise" > 0);

-- 2. Enforce valid credit card cycle day (1..28 or 99 for last-day-of-month)
ALTER TABLE "CreditCard"
  ADD CONSTRAINT chk_cc_cycle_day CHECK ("statementCycleDay" BETWEEN 1 AND 28 OR "statementCycleDay" = 99);

-- 3. Enforce unique overall monthly budget when categoryId IS NULL
CREATE UNIQUE INDEX uq_budget_overall_month
  ON "Budget" ("userId", "monthKey")
  WHERE "categoryId" IS NULL;

-- 4. Enforce non-negative EMI principal and positive tenure
ALTER TABLE "EmiPlan"
  ADD CONSTRAINT chk_emi_positive_principal CHECK ("principalPaise" > 0 AND "tenureMonths" > 0);
```

---

## 5. Indexing & Free-Tier Storage Budget

- Neon Free Tier gives **1 GB storage**; Supabase Free Tier gives **500 MB**.
- A typical active user logging ~150 transactions/month (~350 `JournalLine` rows/month) consumes roughly **< 1.5 MB/year** including indexes.
- To stay comfortably under 500 MB–1 GB even with 100+ users:
  - Raw SMS text bodies are **not persisted** on the server by default (only parsed metadata + 64-char SHA-256 `dedupHash`).
  - Expired `Session` and old `AuditLog` rows (> 180 days) are pruned by a periodic cleanup job.


---

## 6. Phase 1 Implemented Schema & Database Protections (Updated Post-Phase 1)

The implemented Phase 1 schema in [apps/api/prisma/schema.prisma](file:///d:/My%20Projects/Finance%20tracker/apps/api/prisma/schema.prisma) and migration `20261206092419_init_phase1` introduces critical hardening over the initial draft:

1. **Composite Tenant Foreign Keys (`@@unique([userId, id])`)**:
   - All Phase 1 user-owned entities (`Session`, `RefreshTokenHistory`, `LedgerAccount`, `JournalEntry`, `JournalLine`, `BankAccount`, `SavingsGoal`, `SavingsGoalAllocation`, `Category`, `IdempotencyRecord`) carry `@@unique([userId, id])` and reference `[userId, relatedId]` with `ON DELETE RESTRICT` on financial tables.
   - Prevents cross-user links even under direct SQL operations.
2. **Virtual Savings Goals (`SavingsGoal` + `SavingsGoalAllocation`)**:
   - Savings goals are modeled as virtual envelope records rather than `BankAccountType.SAVINGS_GOAL` `ASSET` ledger accounts, preventing net-worth double-counting.
3. **Immutable `JournalEntry` & `JournalLine`**:
   - Removed `EntryStatus.VOIDED`; original `JournalEntry` rows remain immutable and reversals are tracked via the unique `reversesEntryId` (`reversedBy`) self-relation.
4. **Timestamps (`@db.Timestamptz(3)` vs `@db.Date`)**:
   - All instants (`occurredAt`, `expiresAt`, `createdAt`, `updatedAt`) use PostgreSQL `TIMESTAMPTZ(3)`; calendar dates (`openingDate`, `postedDateIst`, `targetDate`) use `DATE`.
5. **Refresh Token History & Atomic Idempotency**:
   - Added `RefreshTokenHistory` for deterministic replay detection across rotated refresh tokens.
   - Added `IdempotencyRecord` (`@@unique([userId, key])`, `requestHash`, `status`, `responseStatus`, `responseBodyJson`).
6. **Applied PostgreSQL Triggers & CHECK Constraints (`20261206092419_init_phase1/migration.sql`)**:
   - `CHECK ("amountPaise" > 0)` on `JournalLine` & `SavingsGoalAllocation`, `CHECK ("targetAmountPaise" > 0)` on `SavingsGoal`, `CHECK ("currency" = 'INR')` on `User` & `BankAccount`.
   - `trg_journal_entry_immutable` and `trg_journal_line_immutable` (`BEFORE UPDATE OR DELETE`, raising `ERRCODE = 'P0001'`).
   - Deferred constraint triggers `trg_journal_entry_balanced_on_entry` and `trg_journal_entry_balanced_on_line` (`DEFERRABLE INITIALLY DEFERRED`) enforcing `>= 2` lines, same `userId`, positive amounts, and `SUM(DEBIT) = SUM(CREDIT)` at `COMMIT`.


---

## 7. Phase 2 Implemented Schema & Triggers (Updated Post-Phase 2)

Implemented in [apps/api/prisma/schema.prisma](file:///d:/My%20Projects/Finance%20tracker/apps/api/prisma/schema.prisma) and incremental migration `20261213123536_phase2_credit_cards_and_statements`:
- Added `TransactionKind.CC_PAYMENT`, `CardNetwork`, `StatementStatus` (`GENERATED`, `PARTIALLY_PAID`, `PAID`, `OVERDUE`), and `StatementAllocationKind` (`DIRECT`, `ROLLOVER_SETTLEMENT`).
- Added `CreditCard`, `CreditCardStatement`, `CreditCardStatementLine`, `StatementPaymentAllocation`, and `StatementCreditAllocation`, all with composite `[userId, relatedId]` foreign keys (`ON DELETE RESTRICT`) and `@db.Timestamptz(3)` / `@db.Date` separation.
- Statement-to-line snapshots live in `CreditCardStatementLine` (`@@unique([userId, journalLineId])`) so `JournalLine` remains 100% immutable (`trg_journal_line_immutable` untouched).
- Added `trg_credit_card_prevent_delete_with_history`, `trg_credit_card_statement_snapshot_immutable`, `trg_credit_card_statement_line_immutable`, and `CreditCard` / `CreditCardStatement` `CHECK` constraints.


---

## 8. Phase 3 Planned Schema & Constraints (Not Yet Implemented — `DESIGN APPROVED — READY FOR PHASE 3 IMPLEMENTATION`)

To be added via a new incremental migration in Phase 3 without modifying Phase 1 or Phase 2 migrations (see [PHASE_3_ARCHITECTURE.md](file:///d:/My%20Projects/Finance%20tracker/docs/PHASE_3_ARCHITECTURE.md) for full field-by-field definitions):
- **Enums**:
  - Extend `TransactionKind` with `EMI_CONVERSION`, `EMI_INSTALLMENT`, `EMI_FORECLOSURE`.
  - Add `EmiSourceType`, `EmiCreationMode`, `EmiStatus`, `InstallmentStatus`, `RecurrenceCadence`, `SubscriptionStatus`, `ReminderType`, `ReminderStatus` (including `CANCELLED` for stale reminder retirement).
- **Proposed Tables (all with `userId`, `@@unique([userId, id])`, composite `[userId, relatedId]` FKs with `ON DELETE RESTRICT`, `@db.Timestamptz(3)` instants, and `@db.Date` calendar dates)**:
  - `Budget`: composite FK `[userId, categoryId]` -> `Category([userId, id])`, partial unique index `uq_budget_overall_month` on `("userId", "monthKey") WHERE "categoryId" IS NULL`, `CHECK ("limitPaise" > 0 AND "carryoverPaise" >= 0)`.
  - `EmiPlan`: composite FKs to `LedgerAccount([userId, id])` (`principalLedgerAcctId`), `CreditCard([userId, id])`, `BankAccount([userId, id])`, and `JournalEntry([userId, id])` (`convertedFromEntryId`, `initialEntryId`, `foreclosureEntryId`). Enforces `CHECK ("principalPaise" >= "tenureMonths")` as a database lower bound (complemented by complete service-layer schedule simulation rejecting `0`-principal/negative-amortization/balloon schedules with `422 INVALID_EMI_SCHEDULE`), source-instrument XOR check, creation-mode check, partial unique index `uq_emi_active_converted_entry`, and `BEFORE DELETE` history trigger. When `CONVERT_CARD_PURCHASE` converts an already-billed purchase, `StatementCreditAllocation` (`DIRECT`/`ROLLOVER_SETTLEMENT`) settles unpaid closed statements while keeping immutable `CreditCardStatement` and `CreditCardStatementLine` snapshots intact.
  - `EmiInstallment`: composite FKs to `EmiPlan([userId, id])` and `JournalEntry([userId, id])`, `CHECK ("totalPaise" = "principalPaise" + "interestPaise" + "gstPaise" AND "totalPaise" > 0)`, and `BEFORE DELETE` protection trigger.
  - `Subscription` & `SubscriptionPayment`: `Subscription` enforces mutually exclusive `bankAccountId` / `creditCardId`; `SubscriptionPayment` enforces partial unique index `uq_subscription_active_billing_date` on `("userId", "subscriptionId", "billingDate") WHERE "reversedByEntryId" IS NULL` to prevent duplicate billing occurrences across both scheduled and explicit retroactive `billingDate` catch-up payments (`nextDueDate` advances only when `billingDate >= nextDueDate`).
  - `Reminder`: `@@unique([userId, dedupKey])` for idempotent `ON CONFLICT DO NOTHING` sync, plus transactional service-layer validation for polymorphic `(relatedEntityType, relatedId)` pairs enforcing entity existence, `userId` ownership (`FOR SHARE`), and active lifecycle status (`CreditCardStatement` unpaid + unarchived card; `EmiInstallment` `SCHEDULED` + `ACTIVE` plan; `Subscription` `ACTIVE`).
  - `NetWorthSnapshot`: `@@unique([userId, snapshotDate])`, `CHECK ("netWorthPaise" = "totalAssetsPaise" - "totalLiabilitiesPaise")`.
- **Alignment Note**: Phase 1 & Phase 2 implemented models do *not* contain pre-Phase-1 draft fields `User.monthStartDay`, `Category.parentId`, or `CreditCard.sharedLimitGroupId`; Phase 3 integrates strictly with actual implemented fields (`User.timezone`, `BankAccount.includeInNetWorth`, `CreditCard.creditLimitPaise`, `JournalEntry.postedDateIst`, `CreditCardStatement`).
