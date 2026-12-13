# RupeeLedger — Phase 1 Implementation Report

**Status**: Complete (Phase 1 Scope Only — Phase 2+ Not Started)  
**Stack**: Node.js 24.6.0, Express 5, TypeScript 5.9, Prisma 7.10.1 (`@prisma/adapter-pg`), PostgreSQL 16.16, pnpm 10.18.0, Vitest 3.2.7

---

## 1. Preflight Findings & Design Corrections Applied

During preflight inspection, the following gaps/conflicts were identified and resolved before implementation:
1. **Phase 0 Not Previously Executed**: Only `docs/` existed in the repository, and no Docker Engine or running PostgreSQL instance was active locally. Phase 0 workspace config (`pnpm-workspace.yaml`, `tsconfig.base.json`, `docker-compose.yml`, `packages/shared`) and a local PostgreSQL 16.16 cluster were bootstrapped cleanly.
2. **Composite Tenant Foreign Keys**: Upgraded all user-owned relations in `apps/api/prisma/schema.prisma` to composite `[userId, relatedId]` foreign keys referencing `@@unique([userId, id])` with `ON DELETE RESTRICT` on financial tables.
3. **Immutable Original Entry on Reversal**: Replaced `EntryStatus.VOIDED` with immutable `JournalEntry` rows + unique `reversesEntryId` (`reversedBy`) self-relation so both original and reversal lines always remain included in ledger sums and net to zero.
4. **Virtual Savings Goals**: Modeled `SavingsGoal` and `SavingsGoalAllocation` as virtual envelopes independent of physical `ASSET` `LedgerAccount` balances, preventing net-worth double-counting.
5. **Timestamp Precision**: Explicitly typed all instants as `@db.Timestamptz(3)` and calendar-only fields (`openingDate`, `postedDateIst`, `targetDate`) as `@db.Date`.
6. **Database-Level Invariants & Atomic Idempotency**: Added `IdempotencyRecord` table, SQL `CHECK` constraints, `BEFORE UPDATE OR DELETE` immutability triggers, and `DEFERRABLE INITIALLY DEFERRED` balance parity triggers in migration `20261206092419_init_phase1`.

---

## 2. Implemented Features & Modules

### `packages/shared` (`@rupee-ledger/shared`)
- Exact `BigInt` paise parser/serializer/formatter (`parseInrStringToPaise`, `parsePaiseString`, `parsePositivePaiseString`, `paiseToString`, `formatPaiseToInr`, `allocatePaiseEqually`).
- Zod schemas (`positivePaiseStringSchema`, `signedPaiseStringSchema`, `nonNegativePaiseStringSchema`).
- IST (`Asia/Kolkata`) calendar date utilities (`toIstCalendarDate`, `formatIstDateString`, `parseCalendarDateString`).
- Canonical finance constants & default category seeds (14 Expense + 6 Income).

### `apps/api` (`@rupee-ledger/api`)
- **Auth (`src/modules/auth/`)**: Register (atomic default seeding), Argon2id login with dummy-hash timing protection, HS256 JWT (15m) + rotating SHA-256 refresh tokens (`RefreshTokenHistory` reuse detection), `logout`, `logout-all`, `me`, and active-session verification in `requireAuth`.
- **Accounts (`src/modules/accounts/`)**: Bank (`SAVINGS`, `SALARY`, `CURRENT`), `CASH`, and `WALLET` CRUD backed 1-to-1 by `ASSET` `LedgerAccount`, atomic opening balances, ledger-derived balance verification, and safe archival (`DELETE`).
- **Savings Goals (`src/modules/savings-goals/`)**: Virtual goal CRUD + `ALLOCATE`/`RELEASE` tracking with linked bank account balance checks and zero physical asset fabrication.
- **Categories (`src/modules/categories/`)**: Custom `INCOME`/`EXPENSE` category CRUD backed by `INCOME`/`EXPENSE` `LedgerAccount`, system category deletion protection, and safe archival.
- **Ledger & Transactions (`src/modules/ledger/`)**: Centralized `LedgerService.postEntry()` / `postEntryInTx()`, `LedgerService.voidEntry()`, sorted `FOR UPDATE` account row locking, `INCOME`, `EXPENSE`, `TRANSFER`, `REFUND` (with concurrent over-refund locking), `OPENING_BALANCE`, `ADJUSTMENT` (with mandatory reason + `AuditLog`), atomic `IdempotencyRecord` handling, and `reconcileUserLedger()`.

---

## 3. Database Migration Applied

- Migration: `apps/api/prisma/migrations/20261206092419_init_phase1/migration.sql`
- Applied cleanly to both `rupee_ledger` and `rupee_ledger_test` databases on PostgreSQL 16.16.
- Includes `CHECK` constraints (`amountPaise > 0`, `targetAmountPaise > 0`, `currency = 'INR'`), immutability triggers (`trg_journal_entry_immutable`, `trg_journal_line_immutable`), and deferred constraint triggers (`trg_journal_entry_balanced_on_entry`, `trg_journal_entry_balanced_on_line`).

---

## 4. API Endpoints Available

- `GET /health`
- `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `POST /api/v1/auth/logout-all`, `GET /api/v1/auth/me`
- `GET /api/v1/accounts`, `GET /api/v1/accounts/:id`, `POST /api/v1/accounts`, `PATCH /api/v1/accounts/:id`, `DELETE /api/v1/accounts/:id`
- `GET /api/v1/savings-goals`, `GET /api/v1/savings-goals/:id`, `POST /api/v1/savings-goals`, `PATCH /api/v1/savings-goals/:id`, `DELETE /api/v1/savings-goals/:id`, `POST /api/v1/savings-goals/:id/allocations`
- `GET /api/v1/categories`, `GET /api/v1/categories/:id`, `POST /api/v1/categories`, `PATCH /api/v1/categories/:id`, `DELETE /api/v1/categories/:id`
- `POST /api/v1/transactions/income`, `POST /api/v1/transactions/expense`, `POST /api/v1/transactions/transfer`, `POST /api/v1/transactions/refund`, `POST /api/v1/transactions/adjustment`
- `GET /api/v1/transactions`, `GET /api/v1/transactions/:id`, `POST /api/v1/transactions/:id/reverse`
- `GET /api/v1/ledger/accounts/:id/balance`, `GET /api/v1/ledger/accounts/:id/entries`, `POST /api/v1/ledger/reconcile`

---

## 5. Verification & Commands to Run Locally

```bash
# 1. Start PostgreSQL (via Docker Compose or local PostgreSQL 16 on port 5432)
docker compose up -d

# 2. Install & generate Prisma client + apply migrations
pnpm install
pnpm --filter @rupee-ledger/api exec prisma generate
pnpm --filter @rupee-ledger/api exec prisma migrate deploy

# 3. Run API locally
pnpm dev:api

# 4. Run full quality & test suite
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

### Known Limitations (By Design for Phase 1)
- Phase 2+ modules (`credit-cards`, `statements`, `emis`, `budgets`, `subscriptions`, `reminders`, `imports`, `analytics`, and `apps/mobile`) are intentionally excluded from Phase 1.
- `docker-compose.yml` was authored and validated syntactically, while live testing ran against the local PostgreSQL 16.16 instance because Docker Engine is not installed on this host.
- `apps/api/.env` holds local development credentials (`DATABASE_URL`, `TEST_DATABASE_URL`, `JWT_ACCESS_SECRET`) and is excluded from git via `.gitignore`.
