# RupeeLedger — Phase 1 Independent Verification & Audit Report

**Audit Date**: 2026-12-06  
**Scope**: Phase 1 Backend (`apps/api`, `packages/shared`, PostgreSQL 16.16 schema & migrations)  
**Final Phase 1 Recommendation**: **PASS**

---

## 1. Environment Verification — **PASS**

| Check | Observed Result |
| :--- | :--- |
| **PostgreSQL Version** | `PostgreSQL 16.16, compiled by Visual C++ build 1944, 64-bit` (running locally on port `5432`) |
| **Active Databases** | `rupee_ledger` (dev) and `rupee_ledger_test` (test), both owned by `rupee` with `UTF8` encoding |
| **Prisma Version & Adapter** | Prisma `7.10.1` configured via [prisma.config.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/prisma.config.ts) and `@prisma/adapter-pg` + `pg.Pool` |
| **Migrations Applied** | `20261206092419_init_phase1` and `20261206100500_protect_account_category_history_delete` applied on **both** `rupee_ledger` and `rupee_ledger_test` (`Database schema is up to date!`) |
| **Test DB Separation** | `TEST_DATABASE_URL` points to separate `rupee_ledger_test` database (`test-db.ts`), isolated from `rupee_ledger` |
| **Secret Handling** | Secrets live in `.env` (excluded via `.gitignore`), template in `.env.example`, validated by Zod (`JWT_ACCESS_SECRET` min 32 chars) in [env.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/src/config/env.ts) |
| **Docker Availability** | Docker Engine is not installed on this host; [docker-compose.yml](file:///d:/My%20Projects/Finance%20tracker/docker-compose.yml) was inspected, while runtime verification used local PostgreSQL 16.16 |

---

## 2. Authentication Audit — **PASS**

| Control | Verification Evidence |
| :--- | :--- |
| **Argon2id Hashing** | `hashPassword` uses `argon2id` (`memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`); verified `$argon2id$` prefix in DB (`auth.test.ts`) |
| **Timing-Safe Unknown Email** | `AuthService.login` verifies against a precomputed dummy Argon2id hash when email is not found and returns generic `401 INVALID_CREDENTIALS` |
| **JWT Validation** | `createRequireAuth` verifies HS256 signature, expiration, `sub`, and `sid`; tampered, expired, and `sid`-missing JWTs all returned `401 INVALID_TOKEN` (`audit-verification.test.ts`) |
| **Refresh Token Rotation & Storage** | Raw opaque 32-byte tokens are never persisted; `Session.refreshTokenHash` stores 64-char SHA-256 hex digest and rotates atomically via `FOR UPDATE` (`auth.repository.ts`) |
| **Reuse Detection** | `RefreshTokenHistory` detects replay of rotated refresh tokens, revokes the affected `Session` (`REFRESH_TOKEN_REUSE_DETECTED`), logs to `AuditLog`, and invalidates bound access tokens (`auth.test.ts`) |
| **Logout & Logout-All** | `POST /auth/logout` and `POST /auth/logout-all` revoke DB sessions; `requireAuth` checks `revokedAt IS NULL` so access tokens fail immediately with `401 SESSION_REVOKED` (`auth.test.ts`) |
| **Rate Limiting** | `express-rate-limit` enforced on `/register`, `/login`, `/refresh`; verified `429 RATE_LIMIT_EXCEEDED` on excess login attempts (`audit-verification.test.ts`) |
| **Log Redaction** | Pino logger configured in [logger.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/src/config/logger.ts) verified to redact both top-level and nested `password`, `passwordHash`, `refreshToken`, `accessToken`, `refreshTokenHash`, `authorization`, and `cookie` |

---

## 3. Multi-Tenant Security Audit — **PASS**

- **API Isolation (`isolation.test.ts`)**: Verified with User A and User B across `BankAccount`, `Category`, `SavingsGoal`, `SavingsGoalAllocation`, `LedgerAccount`, `JournalEntry` (`income`, `expense`, `transfer`, `refund`, `reverse`), and `ledger/accounts/:id/balance`. Cross-tenant requests consistently returned `404 NOT_FOUND` without mutating or leaking User B's data.
- **Database Composite Foreign Keys (`isolation.test.ts`, `audit-verification.test.ts`, live `pg_constraint` inspection)**:
  - Verified composite FKs (`("userId", "<fk>") REFERENCES ...("userId", id)`) exist in PostgreSQL for `BankAccount`, `Category`, `JournalEntry` (`reversesEntryId`, `linkedRefundForId`), `JournalLine` (`journalEntryId`, `ledgerAccountId`), `SavingsGoal` (`linkedAccountId`), `SavingsGoalAllocation` (`savingsGoalId`, `bankAccountId`), `IdempotencyRecord` (`journalEntryId`), and `RefreshTokenHistory` (`sessionId`).
  - Direct raw SQL attempts to link User A and User B records across `JournalLine`, `BankAccount`, `SavingsGoal`, `JournalEntry` (`reversesEntryId` & `linkedRefundForId`), and `IdempotencyRecord` were all rejected by PostgreSQL with error code `23503`.

---

## 4. Double-Entry Ledger Audit — **PASS**

Verified via real PostgreSQL integration tests ([ledger-and-accounts.test.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/tests/ledger-and-accounts.test.ts) and [audit-verification.test.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/tests/audit-verification.test.ts)):
- **Verified Postings**: `OPENING_BALANCE` (₹50,000), `INCOME` (₹85,000), `EXPENSE` (₹450), `TRANSFER` (₹20,000), partial/full `REFUND` (₹200 + ₹250, plus over-refund rejection `409 REFUND_EXCEEDS_ORIGINAL`), positive/negative `ADJUSTMENT` (with mandatory reason + `AuditLog`), and `REVERSAL`.
- **Accounting Invariants**:
  - Every `JournalEntry` has $\ge 2$ positive lines with $\sum \text{DEBIT} = \sum \text{CREDIT}$.
  - Natural balance rules verified (`ASSET`/`EXPENSE` = `DEBIT - CREDIT`; `INCOME`/`EQUITY` = `CREDIT - DEBIT`).
  - Transfers do not affect income/expense; refunds net against the original expense category; opening balances do not count as income; virtual `SavingsGoal` allocations do not fabricate `ASSET` balances or double-count net worth.
  - Reversals leave original entries intact and included in calculations, cancel them to zero, and block double reversal (`409 ALREADY_REVERSED`).
  - `POST /api/v1/ledger/reconcile` accurately detects injected `cachedBalancePaise` corruption without silently overwriting it.

---

## 5. Database Integrity Audit — **PASS**

Verified via `pg_constraint`, `pg_trigger`, and raw SQL tests in PostgreSQL 16.16:
- **Positive Amount & Currency Constraints**: `chk_journal_line_positive_amount` (`"amountPaise" > 0`), `chk_savings_goal_positive_target`, `chk_savings_allocation_positive_amount`, `chk_user_currency_inr`, and `chk_bank_account_currency_inr` reject invalid values with `23514`.
- **Posted Ledger Immutability**: `trg_journal_entry_immutable` and `trg_journal_line_immutable` (`BEFORE UPDATE OR DELETE`) reject raw SQL `UPDATE`/`DELETE` with `P0001`.
- **Deferred Balance Validation**: `trg_journal_entry_balanced_on_entry` and `trg_journal_entry_balanced_on_line` (`DEFERRABLE INITIALLY DEFERRED`) allow inserting `JournalEntry` followed by `JournalLine` rows inside a transaction and reject unbalanced or single-line entries at `COMMIT` with `P0001`.
- **Duplicate Reversal & Idempotency Uniqueness**: `JournalEntry_reversesEntryId_key` and `IdempotencyRecord_userId_key_key` reject duplicate reversals and duplicate keys (`23505`).
- **History Deletion Protection**:
  - `ON DELETE RESTRICT` blocks deleting `User`, `LedgerAccount` with history, and `BankAccount` referenced by `SavingsGoal` / `SavingsGoalAllocation` (`23503`).
  - `trg_bank_account_prevent_delete_with_history` and `trg_category_prevent_delete_with_history` block deleting `BankAccount` or `Category` rows that have `JournalLine` history (`P0001`).
  - Root-cause investigation of the initial `DELETE FROM "BankAccount"` failure confirmed that `BankAccount` and `Category` hold FKs pointing *to* `LedgerAccount`, so `JournalLine -> LedgerAccount` `ON DELETE RESTRICT` did not automatically block deleting `BankAccount`/`Category` when no `SavingsGoal` referenced the account; the new incremental migration `20261206100500_protect_account_category_history_delete` closes that gap without weakening archival (`DELETE /api/v1/accounts/:id` verified passing).

---

## 6. Concurrency Audit — **PASS**

Verified with parallel HTTP requests backed by multiple `pg.Pool` PostgreSQL connections ([concurrency-and-idempotency.test.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/tests/concurrency-and-idempotency.test.ts), [audit-verification.test.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/tests/audit-verification.test.ts)):
- **Sorted Row Locking**: `LedgerRepository.lockLedgerAccounts` acquires `FOR UPDATE` locks in ascending UUID order (`ORDER BY id ASC`).
- **Opposite-Direction Transfers**: 12 simultaneous `A->B` and `B->A` transfers completed with 0 deadlocks and exact balance conservation.
- **Concurrent Expenses Against Balance Cap**: 8 simultaneous ₹100 expenses against ₹500 balance resulted in exactly 5 `201` postings and 3 `422 INSUFFICIENT_BALANCE` rejections.
- **Simultaneous Refunds**: 2 concurrent ₹600 refunds against a ₹1,000 expense serialized on `JournalEntry ... FOR UPDATE` (`1` succeeded, `1` rejected `409 REFUND_EXCEEDS_ORIGINAL`).
- **Simultaneous Reversals**: 4 concurrent reversals for 1 entry resulted in `1` `201` and `3` `409` rejections.
- **Concurrent Idempotency**: 5 concurrent identical requests with the same `Idempotency-Key` created 1 entry and returned identical IDs; conflicting payloads returned `409 IDEMPOTENCY_CONFLICT`.

---

## 7. Money Precision Audit — **PASS**

- Recursive scan of `apps/api/src` and `packages/shared/src` confirmed zero `parseFloat` or floating-point arithmetic in financial calculations.
- Unit & end-to-end PostgreSQL tests verified exact `BigInt` handling for `₹0.01` (`1n`), `₹1.00` (`100n`), `₹1,250.75` (`125075n`), `₹99,999.99` (`9999999n`), and `9007199254740993123` paise (`> Number.MAX_SAFE_INTEGER`), plus rejection of decimal strings, `"0"`, negative strings, and non-numeric strings (`400 VALIDATION_ERROR`).
- API responses serialize all monetary amounts as base-10 integer strings (`amountPaise`, `balancePaise`, `cachedBalancePaise`).

---

## 8. Actual Test & Quality Execution Results

Executed after the final edit on 2026-12-06:

| Check | Result | Counts |
| :--- | :--- | :--- |
| `pnpm format:check` | **PASS** | 0 formatting issues |
| `pnpm lint` | **PASS** | 0 ESLint errors across `packages/shared` & `apps/api` |
| `pnpm typecheck` | **PASS** | 0 TypeScript errors |
| `pnpm build` | **PASS** | Clean build of `packages/shared` & `apps/api` |
| `pnpm test` (`packages/shared`) | **PASS** | 1 file: **7 passed**, 0 failed, 0 skipped (unit tests) |
| `pnpm test` (`apps/api`) | **PASS** | 5 files: **18 passed**, 0 failed, 0 skipped (real PostgreSQL integration, security, invariant & concurrency tests) |
| **Total Tests** | **PASS** | **25 passed, 0 failed, 0 skipped** (7 unit + 18 PostgreSQL integration tests; includes 5 concurrency scenarios and 5 security/isolation/auth-hardening test suites) |

---

## 9. Discovered Bugs & 10. Fixes Applied

1. **Bug: Direct SQL deletion of `BankAccount` / `Category` with ledger history succeeded**  
   - *Cause*: Foreign keys ran from `BankAccount`/`Category` to `LedgerAccount`, so `ON DELETE RESTRICT` on `JournalLine -> LedgerAccount` did not block `DELETE FROM "BankAccount"` or `DELETE FROM "Category"`.  
   - *Fix*: Added incremental migration [20261206100500_protect_account_category_history_delete/migration.sql](file:///d:/My%20Projects/Finance%20tracker/apps/api/prisma/migrations/20261206100500_protect_account_category_history_delete/migration.sql) adding `BEFORE DELETE` triggers (`trg_bank_account_prevent_delete_with_history`, `trg_category_prevent_delete_with_history`) that raise `P0001` when `JournalLine` history exists.
2. **Bug: Pino logger redaction missed top-level secret fields**  
   - *Cause*: `*.password`, `*.refreshToken`, and `*.accessToken` in Pino only matched nested keys, leaving top-level `{ password, refreshToken, accessToken }` unredacted.  
   - *Fix*: Updated [logger.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/src/config/logger.ts) to include both top-level and `*.` wildcard paths; verified via live Pino stream test.
3. **Bug: `SavingsGoalsService.serializeGoal` converted `BigInt` ratio to `Number` before clamping**  
   - *Cause*: Very large `allocatedPaise` compared to a small `targetAmountPaise` could overflow `Number.MAX_SAFE_INTEGER` prior to `Math.min(100, ...)`.  
   - *Fix*: Clamped `allocatedPaise >= goal.targetAmountPaise ? 10_000 : ...` in `BigInt` before `Number(...)` in [savings-goals.service.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/src/modules/savings-goals/savings-goals.service.ts).
4. **Hardening: HTTP-retry idempotency on `POST /api/v1/accounts`**  
   - *Fix*: Wired `Idempotency-Key` support through [accounts.controller.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/src/modules/accounts/accounts.controller.ts) and [accounts.service.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/src/modules/accounts/accounts.service.ts) so account + opening balance creation is idempotent on network retries.

---

## 11. Remaining Risks

1. **Same-Transaction `JournalLine` Append Gap via Raw SQL**: `BEFORE UPDATE OR DELETE` prevents modifying or deleting existing `JournalLine` rows, and deferred triggers enforce balance parity on commit, though a raw SQL superuser/DB client could theoretically append a *balanced pair* of lines to an older committed `JournalEntry` in a new transaction. Application services never do this; adding an `xmin` guard can be evaluated if untrusted direct DB access is ever granted.
2. **In-Memory Rate Limiter Store**: `express-rate-limit` uses default in-memory storage, which resets on container restart/scale-to-zero (acceptable for ₹0 single-instance Phase 1; PostgreSQL-backed store can be added in Phase 6 if multi-instance scaling is introduced).
3. **Docker Compose Runtime Not Executed Locally**: Docker Engine was unavailable on the audit host, so `docker compose up -d` remains unverified locally despite PostgreSQL 16.16 running natively.

---

## 12. Final Phase 1 Approval Recommendation

**PASS** — All 7 audit domains (Environment, Authentication, Multi-Tenant Isolation, Double-Entry Ledger, Database Integrity, Concurrency, and Money Precision) passed independent verification against PostgreSQL 16.16 with **25/25 automated tests passing**, zero lint/typecheck/build/formatting errors, and all discovered defects fixed and re-verified. Phase 1 is ready for sign-off to proceed to **Phase 2**.
