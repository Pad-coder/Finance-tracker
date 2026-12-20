# Phased Implementation Roadmap — RupeeLedger

> **Execution Rule**: No phase begins coding until architecture docs are approved. Each phase ends with a verifiable working milestone at ₹0 cost.

---

## Phase 0: Workspace & Infrastructure Foundation — **COMPLETED (Bootstrapped with Phase 1)**
- **Deliverables**:
  - Initialized `pnpm` monorepo (`apps/api`, `packages/shared`, `docker-compose.yml`).
  - Configured TypeScript strict mode, ESLint, Prettier, and Vitest.
  - Set up Prisma 7 (`prisma.config.ts`, `@prisma/adapter-pg`).
  - Implemented `packages/shared` (`BigInt` paise helpers, `en-IN` formatter, Zod paise schemas, IST date helpers) + 7 unit tests.
- **Exit Gate**: Verified (`pnpm --filter @rupee-ledger/shared test` — 7/7 passed).

## Phase 1: Identity, Isolation & Core Ledger Engine — **COMPLETED**
- **Deliverables**:
  - `auth` module: register, Argon2id login, HS256 JWT + rotating SHA-256 refresh tokens with `RefreshTokenHistory` reuse detection, `logout` / `logout-all` / `me`, atomic default category (20) & system equity (2) seeding.
  - `accounts`, `savings-goals`, `categories` modules: unlimited INR bank/cash/wallet accounts with ledger-verified balances & safe archival, virtual `SavingsGoal` + `SavingsGoalAllocation` envelopes, custom & protected system categories.
  - `ledger` module: atomic `postEntry`, `voidEntry` (immutable reversal), sorted `FOR UPDATE` locking, `IdempotencyRecord` conflict detection, `reconcileUserLedger` audit report, PostgreSQL composite tenant FKs, immutability triggers, and deferred balance constraint triggers.
  - Endpoints for `income`, `expense`, `transfer`, `refund`, `adjustment`, `reverse`, `accounts`, `savings-goals`, `categories`, and `ledger`.
- **Exit Gate**: Verified against real PostgreSQL 16.16 (`pnpm test` — 22/22 tests passed; `lint`, `typecheck`, `build`, `format:check` passed).

## Phase 2: Credit Cards, Billing Cycles & Statements — **COMPLETED**
- **Deliverables**:
  - `packages/shared/credit-cards`: leap-year/Feb/month-end (`1..31` & `99`) IST billing cycle calculator and `BigInt` half-up minimum due engine.
  - `credit-cards` module (`apps/api/src/modules/credit-cards/`): unlimited cards backed by `LIABILITY` `LedgerAccount`, credit limit enforcement, purchases, refunds (pre- & post-statement), adjustments, `CC_PAYMENT` FIFO + rollover settlement, overdue status tracking, and `CC_PAYMENT` reversal handling.
  - Incremental PostgreSQL migration (`20261213123536_phase2_credit_cards_and_statements`) with composite tenant FKs, `CHECK` constraints, `CreditCard` history-delete protection, and `CreditCardStatement` snapshot immutability triggers.
- **Exit Gate**: Verified against real PostgreSQL 16.16 (`pnpm test` — 37/37 tests passed across `packages/shared` and `apps/api`; `lint`, `typecheck`, `build`, `format:check` passed; audited in [PHASE_2_VERIFICATION_REPORT.md](file:///d:/My%20Projects/Finance%20tracker/docs/PHASE_2_VERIFICATION_REPORT.md)).

## Phase 3: Budgets, EMIs, Subscriptions, Reminders & Analytics — **COMPLETED (STEPS 1–7 IMPLEMENTED & VERIFIED)**
- **Architecture Specs**: [PHASE_3_ARCHITECTURE.md](file:///d:/My%20Projects/Finance%20tracker/docs/PHASE_3_ARCHITECTURE.md), [PHASE_3_STEP_7_ARCHITECTURE.md](file:///d:/My%20Projects/Finance%20tracker/docs/PHASE_3_STEP_7_ARCHITECTURE.md)
- **Step Progress**:
  - **Step 1 (Database Foundation)**: **COMPLETED** (`20261213165108_phase3_database_foundation` — 7 models, 8 enums, composite tenant FKs, SQL `CHECK` constraints, triggers).
  - **Step 2 (`shared/emis` Amortization Engine)**: **COMPLETED** (Pure `BigInt` `10^24` fixed-point reducing-balance math, exact `M_proof` & `M_rel` schedule validation, 8 unit/precision tests).
  - **Step 3 (`budgets` Module)**: **COMPLETED** (Monthly overall & category budgets, refund-netted consumption, negative spend safety, rollover carryover chains, alerts).
  - **Step 4 & 4.1 (`emis` Module + Partial Installment Payments)**: **COMPLETED** (All 4 creation modes, billed statement conversion allocations, GST->Interest->Principal waterfall partial payments, Policy F1 foreclosure & reversal, LIFO reversals).
  - **Step 5 (`subscriptions` Module)**: **COMPLETED** (All 5 cadences with month-end clamping & leap dates, retroactive & scheduled payments, `uq_subscription_active_billing_date`, pause/resume/cancel).
  - **Step 6 (`reminders` Module & Notification Reconciliation)**: **COMPLETED** (IST scheduling, `pg_advisory_xact_lock`, stale cleanup across cycles/EMIs/subscriptions, reversal hooks, Expo local payload & monotonic `cancellationSeq` + per-session `ReminderDeviceCursor` paginated ack).
  - **Step 7 (`analytics` Module — Analytics & Net Worth)**: **COMPLETED** ([PHASE_3_STEP_7_VERIFICATION_REPORT.md](file:///d:/My%20Projects/Finance%20tracker/docs/PHASE_3_STEP_7_VERIFICATION_REPORT.md) — Dashboard, Income, Expense + Largest Transactions, Cash Flow, Category, Budget reuse, Live Net Worth, Historical Net Worth with exact completed month-ends, and session-level advisory-locked Snapshot Generation).
- **Exit Gate**: Verified zero double-counting across EMIs, fees, transfers, savings goals, and CC payments in analytics and net worth tests, plus full PostgreSQL concurrency & isolation verification.

## Phase 4: Mobile App MVP & Offline-First Sync (Weeks 8–10)
- **Deliverables**:
  - Expo SDK 58 app (`apps/mobile`) with Expo Router navigation, `expo-secure-store` auth, optional biometric lock.
  - `expo-sqlite` local read cache + `sync_outbox` + `/sync/pull` incremental sync.
  - Core screens: Dashboard (Net Worth + Accounts + Upcoming Dues), Quick Add Transaction (Expense/Income/Transfer/CC Pay), Accounts & Cards Detail (Cycles/Statements), Budgets & Analytics Charts (SVG/Skia OSS charting), EMIs & Subscriptions.
  - Local scheduled notifications via `expo-notifications`.
- **Exit Gate**: Mobile app runs offline on Android emulator/device, queues transactions, and syncs cleanly without duplicates on reconnect.

## Phase 5: SMS Integration, Share Sheet & CSV Importer (Weeks 11–12)
- **Deliverables**:
  - `packages/shared/sms-parser`: Indian bank/UPI/card SMS regex engine + OTP filter + `dedupHash`.
  - `imports` module: `/imports/sms/batch`, `/imports/parse-text`, `/imports/csv/preview`, `/imports/csv/commit`, staging review queue (`ImportCandidate`) with merge/link workflow.
  - Mobile Tier 1: Android Share Sheet intent handler, Paste-SMS sheet, CSV file picker (`expo-document-picker`).
  - Mobile Tier 2 (`sideload` build flavor): Conditional Expo Config Plugin + native Android SMS listener & inbox backfill gated by `APP_VARIANT=sideload`.
- **Exit Gate**: Tested with `adb emu sms send` (50+ corpus templates), real bank CSV samples, and Play-compliant `playstore` APK manifest inspection (zero SMS permissions).

## Phase 6: Hardening, Optional Free Cloud Deploy & Release Prep (Week 13)
- **Deliverables**:
  - User JSON data export & account deletion verification.
  - Production Dockerfile + deployment guides for Local/Tailscale and Neon + Render Free Tier.
  - Performance check (query indexes, Neon CU-hour efficiency), Maestro E2E smoke tests, final security audit.
- **Exit Gate**: End-to-end verification on physical Android device against both local Docker API and free cloud staging.
