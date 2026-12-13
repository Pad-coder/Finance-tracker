# Testing & Verification Strategy — RupeeLedger

## 1. Testing Pyramid & Zero-Cost Tooling

| Layer | Tooling (100% FOSS) | Target Scope | Execution Speed |
| :--- | :--- | :--- | :--- |
| **Unit Tests** | **Vitest** (`packages/shared`, `apps/api`) | Paise math, EMI schedules, cycle boundary math, SMS regex corpus, Zod schemas | < 2s |
| **API Integration Tests** | **Vitest + Supertest** + Real **PostgreSQL 16** | Ledger ACID postings, reversals, FIFO statement allocation, IDOR isolation, dedup | < 15s |
| **Concurrency & Invariant Tests** | **Vitest** (`Promise.all` stress) | Parallel transfers, double-submit idempotency keys, ledger parity check | < 10s |
| **Mobile Unit & Outbox Tests** | **Jest (`jest-expo`) + RNTL** | UI forms, INR formatting, `expo-sqlite` outbox retry & conflict resolution | < 10s |
| **Android Device & E2E Tests** | **Maestro** (OSS) + `adb emu sms send` | Core flows (login, log expense, CC payment, Share/SMS detection, offline sync) | Manual / Nightly |

---

## 2. Critical Financial & Security Test Cases (Mandatory Gate)

### 2.1 Ledger & Money Math (`packages/shared` + `ledger` module)
- **Zero-Float Exactness**: Adding/splitting amounts like `₹100.00 / 3` distributes remainder paise (`3334 + 3333 + 3333 === 10000n`) with zero lost paise.
- **Double-Entry Parity**: Every `JournalEntry` created through any service satisfies `SUM(DEBIT) === SUM(CREDIT)` and `all lines > 0n`.
- **Balance Integrity Check**: Across 1,000 randomized transactions (income, expense, transfer, refund, CC payment, void), `LedgerAccount.cachedBalancePaise` equals recalculated `SUM(JournalLine)` for every account.
- **Reversal / Void**: Voiding a ₹2,500 expense restores the bank/card balance and removes it from monthly expense & budget consumption while leaving an immutable audit trail.

### 2.2 Credit Card Billing Cycles & Statements
- **Cycle Day 31 / `LAST_DAY` Edge Case**: Leap year (`2028-02-29`) vs non-leap year (`2026-02-28`) vs 30-day months (`Apr`, `Jun`).
- **IST Midnight Cutoff**: Transaction at `2026-12-15T18:35:00Z` (`2026-12-16 00:05 IST`) assigns to the **next** billing cycle, not the Dec 15 cycle.
- **FIFO Payment Allocation**: Card has ₹5,000 Jan statement (unpaid) + ₹3,000 Feb statement (unpaid) + ₹2,000 unbilled. Paying ₹6,500 marks Jan `PAID` (₹5,000), Feb `PARTIALLY_PAID` (₹1,500 remaining), and leaves ₹2,000 unbilled untouched.
- **Post-Cycle Refund**: Refund arriving after statement generation reduces remaining payable amount without corrupting historical `debitsPaise`.
- **Shared Limit Group**: Two cards sharing a ₹2,00,000 limit—Card A spends ₹40,000 + Card B has ₹60,000 EMI remaining → both cards show `availableLimit = ₹1,00,000`.

### 2.3 EMI Amortization
- **No-Cost & Standard EMI**: Verify `SUM(installment.principalPaise) === emiPlan.principalPaise` across tenures `3, 6, 9, 12, 18, 24, 36` months and uneven principals (e.g., `₹19,999.00`).
- **No Double-Counting**: Posting all installments of a ₹24,000 CC EMI only increases total Expense by `SUM(interest + GST)` (not `₹24,000 + ₹24,000`).

### 2.4 Multi-User Isolation (Security Regression Suite)
- For every resource (`BankAccount`, `CreditCard`, `Transaction`, `Statement`, `Budget`, `EmiPlan`, `ImportCandidate`):
  - User B attempting `GET`, `PATCH`, `DELETE`, `POST /void`, or referencing User A's `bankAccountId`/`categoryId` inside `POST /transactions` MUST return `404` or `400` and leave User A's balances unchanged.
- Refresh token reuse attack test: Replaying an already-rotated refresh token revokes the entire session family.

### 2.5 SMS Parser & Duplicate-Safe Import
- **Golden SMS Corpus (50+ real-format anonymized Indian templates)**:
  - HDFC, ICICI, SBI, Axis, Kotak, IDFC First, Amex, UPI (GPay/PhonePe/Paytm bank alerts), NEFT/IMPS salary, refunds, bill payment confirmations, declined transactions, and OTPs.
  - Assert OTPs and failed/declined alerts produce `null` (0 false positives).
- **Idempotency & Dedup**:
  - Re-submitting the same `/imports/sms/batch` payload 3 times produces `created: N` on call 1 and `duplicates: N` on calls 2 & 3.
  - CSV import containing a transaction already logged manually within `±48h` flags `POSSIBLE_DUPLICATE` instead of creating a duplicate `JournalEntry`.

---

## 3. Continuous Integration (₹0 GitHub Actions)

- GitHub Actions runs on push/PR (2,000 free minutes/month on private repos, unlimited on public repos):
  1. `pnpm install --frozen-lockfile`
  2. `pnpm typecheck` & `pnpm lint`
  3. Spin up ephemeral `postgres:16` service container in workflow
  4. `npx prisma migrate deploy`
  5. `pnpm test` (Vitest unit + integration + Jest mobile tests)


---

## 4. Phase 1 Executed Test Suites (`vitest`)

Phase 1 verification runs directly against a real **PostgreSQL 16.16** database (`rupee_ledger_test`) with zero Prisma mocking:
- `packages/shared/tests/paise.test.ts` (7 tests): INR parsing, large `BigInt` handling (`> Number.MAX_SAFE_INTEGER`), Indian lakh/crore formatting, malformed/zero/negative rejections, equal remainder allocation, and IST calendar date normalization.
- `apps/api/tests/auth.test.ts` (5 tests): Registration & default seeding (20 categories + 2 equity accounts), duplicate/weak password rejection, Argon2id login & generic error parity, refresh token rotation & replay-detection revocation, and `logout` / `logout-all` immediate access-token invalidation.
- `apps/api/tests/isolation.test.ts` (2 tests): Cross-user API IDOR checks across all Phase 1 endpoints + direct PostgreSQL composite FK rejection (`23503`) tests.
- `apps/api/tests/ledger-and-accounts.test.ts` (4 tests): Double-entry parity across opening balance, income, expense, transfer, partial/over-refunds, adjustments, reversals, virtual savings goals, archival semantics, PostgreSQL `CHECK` & trigger invariants (`P0001` / `23514`), and reconciliation discrepancy reporting.
- `apps/api/tests/concurrency-and-idempotency.test.ts` (4 tests): Concurrent expenses against balance cap, concurrent opposite transfers (deadlock-free), concurrent idempotent retries & payload conflict detection, and concurrent partial refunds & simultaneous reversals.
