# RupeeLedger — Phase 3 Step 7: Analytics & Net Worth Architecture

> **Status**: `ARCHITECTURE APPROVED — READY FOR STEP 7 IMPLEMENTATION`  
> **Scope**: Phase 3 Step 7 (Backend Analytics & Net Worth Engine) — Architecture & Technical Design Only  
> **Constraint Policy**: ₹0-cost, PostgreSQL-only, zero new paid workers/Redis, `BigInt` paise precision, strict tenant isolation

---

## 1. Repository Inspection Summary

An end-to-end inspection of the implemented Phase 1, Phase 2, and Phase 3 (Steps 1–6) codebase establishes the exact foundation that the Analytics & Net Worth module must build on:

### 1.1 Existing Modules, Schema Relations & Reusable Assets

| Module | Actual Implementation & Schema Verified in Repository | Analytics Integration Pattern |
| :--- | :--- | :--- |
| **Shared Utilities** (`packages/shared`) | `paiseToString`, `parsePaiseString`, `formatPaiseToInr` (`BigInt` only); `toIstCalendarDate`, `formatIstDateString`, `parseCalendarDateString`, `istDateAtTimeToUtc`, `daysInMonth` (`Asia/Kolkata`, UTC+05:30). `DEFAULT_INCOME_CATEGORIES` seeds `"Salary"` first. | Reuse all IST calendar & `BigInt` paise helpers; zero `Number` / float currency math. |
| **Core Ledger** (`apps/api/src/modules/ledger/`) | `JournalEntry` + `JournalLine` + `LedgerAccount` (`ASSET`, `LIABILITY`, `INCOME`, `EXPENSE`, `EQUITY`) with `cachedBalancePaise` maintained atomically via `computeNaturalDelta`. Entries store `occurredAt` (`Timestamptz(3)`), `postedDateIst` (`Date`), self-relations `reversesEntryId` (`EntryReversal`) and `linkedRefundForId` (`RefundLink`), and **no `status` column**. `voidEntry` creates immutable `REVERSAL` entries with `postedDateIst = toIstCalendarDate(new Date())` and rejects reversing another `REVERSAL`. | Read-only SQL aggregation over `JournalEntry` (joined with `reversesEntry` original entry when `kind = 'REVERSAL'`), `JournalLine`, and `LedgerAccount` scoped by `userId` and `postedDateIst`. |
| **Bank / Cash / Wallets** (`accounts/`) | `BankAccount` (`SAVINGS`, `SALARY`, `CURRENT`, `CASH`, `WALLET`) linked 1:1 to `LedgerAccount(type = 'ASSET')`. Includes `includeInNetWorth` (`Boolean @default(true)`), `isArchived` (archiving does **not** require `0` balance), `createdAt`, `updatedAt`, and `openingDate`. `updateAccount` updates `BankAccount` **without** writing an `AuditLog`; `archiveAccount` logs `ACCOUNT_ARCHIVED`. | User-configured Net Worth honors `includeInNetWorth`; Full Ledger Reconciliation includes all `BankAccount`s regardless of `includeInNetWorth` or `isArchived`. |
| **Virtual Savings Goals** (`savings-goals/`) | `SavingsGoal` + `SavingsGoalAllocation` (`ALLOCATE` / `RELEASE`) with **zero** `LedgerAccount` rows or `JournalEntry` postings. | **Never** add savings goals to `totalAssetsPaise`; expose optionally only as earmarked envelope metadata. |
| **Categories** (`categories/`, `auth.repository.ts`) | Registration seeds `DEFAULT_INCOME_CATEGORIES` (`isSystem: true`, `kind: 'INCOME'`) including `name: "Salary"`, plus `DEFAULT_EXPENSE_CATEGORIES` (`isSystem: true`, `kind: 'EXPENSE'`) including `"EMI Interest"` and `"Bank Charges"`. Custom categories always have `isSystem: false`. | Group income/expense analytics via `Category`. Identify primary Salary strictly by `kind = 'INCOME' AND isSystem = true AND name = 'Salary'`. |
| **Credit Cards & Statements** (`credit-cards/`) | `CreditCard` linked 1:1 to `LedgerAccount(type = 'LIABILITY')`. `EXPENSE` purchases credit card liability (`+outstanding`); `REFUND` debits card liability (`-outstanding`) and credits `EXPENSE`; `CC_PAYMENT` debits card liability and credits `BankAccount` `ASSET` (zero `EXPENSE`); `ADJUSTMENT` posts vs `RECONCILIATION_ADJUSTMENT_EQUITY`. Refunds/overpayments can make `cachedBalancePaise < 0`. `archiveCard` logs `CREDIT_CARD_ARCHIVED`; `updateCard` logs `CREDIT_CARD_SETTINGS_UPDATED` only on cycle-day/limit changes. | Exclude `CC_PAYMENT` from expense totals via `LedgerAccount.type = 'EXPENSE'`. Reclassify negative card balances (`< 0`) as `creditCardSurplusAssetsPaise` in Net Worth and clamp to `0` in Credit Utilization. |
| **EMIs** (`emis/`) | Every `EmiPlan` owns a dedicated `principalLedgerAcctId` (`LedgerAccount(type = 'LIABILITY')`) initialized across `NEW_PURCHASE` (`EXPENSE`), `CONVERT_CARD_PURCHASE` (`EMI_CONVERSION` card->EMI shift), `NEW_LOAN_DISBURSEMENT` (`TRANSFER` EMI->Bank), and `OPENING_EXISTING` (`OPENING_BALANCE`). Partial/full `EMI_INSTALLMENT` and `EMI_FORECLOSURE` entries DEBIT `principalLedgerAcctId`, DEBIT `EXPENSE` only for `interest + gst + fees`, and CREDIT `BankAccount` or `CreditCard`. | Read active EMI principal from `EmiPlan` / `principalLedgerAcctId`, clamped `>= 0`. Include only active (`status = 'ACTIVE'`) credit-card-linked EMIs on non-archived cards in Credit Utilization. |
| **Budgets** (`budgets/`) | `BudgetsService` + `BudgetsRepository` already aggregate refund-netted `EXPENSE` consumption (`DEBIT - CREDIT`) by `postedDateIst` month in pure `BigInt`, preserve negative spend, floor utilization at `0`, compute 24-month contiguous rollover chains, and evaluate `OK`/`WARNING`/`EXCEEDED`. | **Reuse** `BudgetsService.getMonthlySummary()` directly inside Budget Analytics & Dashboard summaries rather than duplicating SQL/rollover logic. |
| **Subscriptions** (`subscriptions/`) | `SubscriptionPayment` posts standard `EXPENSE` entries on `BankAccount` (`CREDIT ASSET`) or `CreditCard` (`CREDIT LIABILITY`). | Automatically included in category/monthly expenses and cash flow through ledger entries. |
| **Net Worth Snapshot Model** (`schema.prisma`) | `NetWorthSnapshot` already exists with `(userId, snapshotDate)` unique key (`@db.Date`), `totalAssetsPaise`, `totalLiabilitiesPaise`, `netWorthPaise`, `breakdownJson`, `createdAt`, `updatedAt`, and PostgreSQL CHECK `chk_net_worth_snapshot_totals` enforcing `totalAssetsPaise >= 0`, `totalLiabilitiesPaise >= 0`, and `netWorthPaise = totalAssetsPaise - totalLiabilitiesPaise`. | Support exact daily IST snapshots and exact month-end historical points (`SNAPSHOT` or `LEDGER_COMPUTED`), with explicit staleness metadata. |

---

### 1.2 Supported Asset & Liability Ledger Account Coverage Verification

Across the Phase 1–3 schema (`LedgerAccount.type`), all supported balance-sheet ledger accounts belong 1:1 to a typed domain record:
- **`ASSET` accounts**: `BankAccount` (`SAVINGS`, `SALARY`, `CURRENT`, `CASH`, `WALLET`). Every `BankAccount` has `@unique ledgerAccountId`.
- **`LIABILITY` accounts**:
  1. `CreditCard` (`@unique ledgerAccountId`).
  2. `EmiPlan` (`@unique principalLedgerAcctId`).
- **Verification Invariant**: Both live Net Worth and Full Ledger Reconciliation assert that zero unlinked active balances (`unclassifiedAssetOrLiabilityBalancePaise === 0n`) exist outside `BankAccount ∪ CreditCard ∪ EmiPlan`, surfacing any anomaly explicitly if ever encountered.

---

### 1.3 Critical Architectural Corrections Applied in Revision

1. **Cash Flow Reversal Classification (`reversesEntryId`)**:
   - `OPENING_BALANCE` and `ADJUSTMENT` entries are excluded from operational cash flow, so a `REVERSAL` (`je.reversesEntryId = orig.id`) **must inherit `orig.kind`** (`effectiveKind = COALESCE(orig.kind, je.kind)`).
   - Thus reversing an `OPENING_BALANCE` or `ADJUSTMENT` stays excluded from operational cash flow (routed to `openingAndAdjustmentsDeltaPaise`), while reversing `INCOME`, `EXPENSE`, `REFUND`, `CC_PAYMENT`, `TRANSFER`, `EMI_INSTALLMENT`, or `EMI_FORECLOSURE` adjusts its original operational cash-flow bucket rather than flipping inflow/outflow categories.

2. **Monthly Net Worth History Exact Month-End Rule (Completed Months Only)**:
   - Monthly history (`granularity = "monthly"`) contains **completed calendar months only** (where `monthEndDate = YYYY-MM-${daysInMonth(Y, M)} <= todayIst`).
   - Every monthly point represents the **exact final calendar day of that month in IST** (handling Feb 28/29 leap years and 30/31-day months).
   - For each month-end target date $M_{\text{end}}$: look up `NetWorthSnapshot` where `snapshotDate = M_end` **exactly**. If absent (or stale when ledger recomputation is enabled), calculate the exact position from `JournalLine` where `postedDateIst <= M_end`. **Never substitute an earlier mid-month date for a month-end.**
   - Current-month movement is queried via daily history (`granularity = "daily"`), and current live balances come from `GET /api/v1/analytics/net-worth`.

3. **Two Distinct Balance-Sheet Views: User-Configured Net Worth vs Full Ledger-Reconciled Position**:
   - **A. User-Configured Net Worth**: Applies `BankAccount.includeInNetWorth = true`, reclassifies negative assets/liabilities to honor `chk_net_worth_snapshot_totals` (`>= 0`), and reports `excludedFromNetWorth` balances (`excludedAssetsPaise`, `excludedBankOverdraftsPaise`, `excludedNetPaise`) transparently.
   - **B. Full Ledger-Reconciled Position**: Aggregates **every** `ASSET` (`BankAccount` regardless of `includeInNetWorth` or `isArchived`) and **every** `LIABILITY` (`CreditCard` + `EmiPlan`) ledger account for trial-balance completeness, preserving the exact identity:
     $$\text{FullLedgerNetPosition} \equiv \text{UserConfiguredNetWorth} + \text{excludedNetPaise}$$

4. **Snapshot Staleness & Explicit Historical Configuration Policy**:
   - Separately detects **ledger staleness** (`isLedgerStale`: late-posted or reversal `JournalEntry` rows with `postedDateIst <= snapshotDate` and `createdAt > snapshot.updatedAt`) and **account-configuration staleness** (`isConfigStale`: `BankAccount`, `CreditCard`, or `EmiPlan` records created or modified after `snapshot.updatedAt`).
   - Explicitly acknowledges that the current schema has **no historical SCD2/audit log of `BankAccount.includeInNetWorth`** (`updateAccount` does not log `includeInNetWorth` changes). Historical snapshots preserve the values saved when generated; newly computed/rebuilt historical positions apply the **current** `includeInNetWorth` flags and provide **Full Ledger-Reconciled Position** alongside it so excluded accounts are never silently hidden.

5. **Independent Largest-Expense Fields & Exact Self-Relation Queries**:
   - Uses `JournalEntry.linkedRefundForId` (`RefundLink`) and `JournalEntry.reversesEntryId` (`EntryReversal`) to compute and expose `originalAmountPaise`, `refundedAmountPaise`, `reversedAmountPaise`, and `netExpensePaise` cleanly without inventing nonexistent `JournalEntry.status` columns.

---

## 2. Module Architecture & Component Diagram

```text
apps/api/src/modules/analytics/
  analytics.routes.ts
  analytics.controller.ts
  analytics.service.ts
  analytics.repository.ts
  analytics.schema.ts
  analytics.types.ts
```

```mermaid
flowchart TD
    Mobile["Client / API Consumer (JWT Bearer)"] --> Router["analytics.routes.ts (requireAuth + Zod)"]
    Router --> Controller["AnalyticsController (thin HTTP adapter)"]
    Controller --> Service["AnalyticsService (BigInt orchestration)"]

    Service --> Repo["AnalyticsRepository (batched SQL aggregations)"]
    Service --> BudgetsSvc["BudgetsService (reused budget/rollover engine)"]

    Repo --> DB[(PostgreSQL 16.16)]
    DB --> Journal["JournalEntry + EntryReversal + RefundLink + JournalLine + LedgerAccount"]
    DB --> Domains["BankAccount + CreditCard + EmiPlan + Category"]
    DB --> Snapshots["NetWorthSnapshot"]

    Service -. Session Lock -> REPEATABLE READ .-> Snapshots
    Service -. NEVER mutates .-> Journal
```

---

## 3. Analytics Capabilities Summary

### A. Dashboard Summary (`GET /api/v1/analytics/dashboard`)
- Monthly Income, Expenses, Net Savings & Savings Rate (with MoM comparison deltas), Monthly Operational Cash Flow (`received`, `spent`, `net`, `internalTransfers`), Live Balance-Sheet Positions (`bank`, `cashAndWallet`, `creditCards`, `activeEmiPrincipal`, **User-Configured Net Worth** + **Full Ledger-Reconciled Position**), and reused `BudgetsService` summary.

### B. Income Analytics (`GET /api/v1/analytics/income`)
- Monthly, Yearly, and Custom IST Date-Range Income (`CREDIT - DEBIT` on `LedgerAccount.type = 'INCOME'`).
- Splits **System Salary** (`Category.kind = 'INCOME' AND Category.isSystem = true AND Category.name = 'Salary'`) vs **Other Income** (`totalIncomePaise - salaryIncomePaise`, so custom categories named `"Salary"` never collide with the seeded system Salary category).

### C. Expense Analytics (`GET /api/v1/analytics/expenses`)
- Monthly, Yearly, and Custom IST Date-Range Expenses (`DEBIT - CREDIT` on `LedgerAccount.type = 'EXPENSE'`), category breakdown, daily/weekly/monthly trends, top categories, period-over-period comparison, and largest expenses (`originalAmountPaise`, `refundedAmountPaise`, `reversedAmountPaise`, `netExpensePaise`).

### D. Cash Flow Analytics (`GET /api/v1/analytics/cash-flow`)
- Aggregates real liquid `BankAccount` (`ASSET`) movement per `JournalEntry`, classifying reversals strictly by `effectiveKind = COALESCE(orig.kind, je.kind)` and transaction leg account types so `ASSET <-> ASSET` internal transfers, `NEW_LOAN_DISBURSEMENT` (`LIABILITY -> ASSET`), `OPENING_BALANCE`, and `ADJUSTMENT` (plus reversals of each!) are never misclassified.

### E. Budget Analytics (`GET /api/v1/analytics/budgets`)
- Reuses `BudgetsService.getMonthlySummary()` cleanly for current-month budget performance, over-budget/warning category lists, and multi-month historical comparisons.

---

## 4. Net Worth Engine, Snapshots & Transaction Isolation

### 4.1 Current-Day vs Historical Snapshot Semantics

- **`snapshotDate > todayIst`**: Rejected with `400 VALIDATION_ERROR` (future snapshots cannot be persisted).
- **`snapshotDate === todayIst` (Current-Day Snapshot)**: Captures live balances as of the transaction's isolated `REPEATABLE READ` MVCC database snapshot (reflecting all transactions posted up to `now`), verifying `LedgerAccount.cachedBalancePaise === SUM(JournalLine)` for every asset/liability account.
- **`snapshotDate < todayIst` (Historical Point-in-Time Snapshot)**: Computes deterministic end-of-day IST balances strictly from `JournalLine` joined to `JournalEntry` where `je."postedDateIst" <= snapshotDate`, independent of later transactions.

### 4.2 Database Transaction Isolation, Session Advisory Locking & Retry Handling

- `POST /api/v1/analytics/net-worth/snapshots` acquires a **session-level PostgreSQL advisory lock before starting the `REPEATABLE READ` transaction**, ensuring a waiting caller never establishes an early MVCC snapshot before the previous writer commits:
  1. **Connection Ownership**: Check out one dedicated `pg.PoolClient` from the application's `DatabaseHandle.pool` (`apps/api/src/database/prisma.ts`) so lock acquisition, transaction execution, and unlock all run on the exact same PostgreSQL backend session.
  2. **Acquire Lock Before Transaction**: Run `SELECT pg_advisory_lock(hashtext('net_worth_snapshot:' || $1))` with `userId` in autocommit mode **prior** to `BEGIN`.
  3. **Start `REPEATABLE READ` Transaction**: Only after acquiring the session lock, run `BEGIN ISOLATION LEVEL REPEATABLE READ`. Its MVCC snapshot is therefore taken strictly **after** any concurrent earlier snapshot writer for `userId` has committed, while protecting all multi-query reads (`BankAccount`, `CreditCard`, `EmiPlan`, `LedgerAccount`, `JournalLine`) against concurrent mid-execution ledger writes (`INCOME`, `EXPENSE`, `TRANSFER`).
  4. **Upsert & Commit**: Verify balance parity, apply asset/liability reclassification, execute `INSERT INTO "NetWorthSnapshot" ... ON CONFLICT ("userId", "snapshotDate") DO UPDATE`, and `COMMIT`.
  5. **Guaranteed Lock Release & Rollback Safety**: If an error occurs inside the transaction, execute `ROLLBACK` on the same `PoolClient`; always run `SELECT pg_advisory_unlock(hashtext('net_worth_snapshot:' || $1))` followed by `client.release()` inside a guaranteed `finally` block (if a backend connection terminates abnormally before unlock, PostgreSQL automatically releases session-level advisory locks on session close).
  6. **Bounded Serialization Retries**: Retain bounded retries (up to 3 attempts with brief jitter) specifically for transient SQLSTATE `40001` serialization failures inside `REPEATABLE READ` (rolling back cleanly between attempts while retaining or cleanly re-acquiring the session lock).

### 4.3 Snapshot Staleness Detection & Audit-Trail Decision (`AccountsService` Unchanged)

For each persisted `NetWorthSnapshot` row (`updatedAt`, `snapshotDate`):
1. **Ledger Staleness (`isLedgerStale`)**:
   - True iff there exists a `JournalEntry` for `userId` with `postedDateIst <= snapshot.snapshotDate` and `createdAt > snapshot.updatedAt` (captures late-posted backdated entries, same-day post-snapshot transactions on `todayIst`, and reversals posted on/before `snapshotDate`).
2. **Configuration Staleness (`isConfigStale`)**:
   - True iff any `BankAccount`, `CreditCard`, or `EmiPlan` belonging to `userId` was created or modified after `snapshot.updatedAt` (`GREATEST(MAX(ba.updatedAt), MAX(cc.updatedAt), MAX(ep.updatedAt)) > snapshot.updatedAt` for records relevant up to `snapshotDate`). This relies directly on `BankAccount.updatedAt` (as well as `CreditCard.updatedAt` and `EmiPlan.updatedAt`) to detect `includeInNetWorth` toggles, account/card creation, archival (`isArchived`), or metadata updates.
3. **Explicit Audit-Trail & Historical Configuration Policy**:
   - **`AccountsService` remains unchanged in Step 7**: No `ACCOUNT_SETTINGS_UPDATED` audit event, SCD2 table, or new audit mechanism is introduced in Phase 3.
   - Because `BankAccount.updatedAt` only indicates when an account changed and no prior `includeInNetWorth` history is stored, **historical `includeInNetWorth` values cannot be reconstructed after changes**.
   - Accordingly:
     - Existing persisted `NetWorthSnapshot` rows preserve the exact balances & `breakdownJson` stored at snapshot creation time (flagged `isConfigStale: true` if `BankAccount.updatedAt` later advances).
     - On-demand `LEDGER_COMPUTED` historical points and rebuilt snapshots (`POST /snapshots`) apply the **current** `BankAccount.includeInNetWorth` settings, while `fullLedgerPosition` surfaces all accounts transparently alongside `userConfiguredNetWorth`.

---

## 5. Performance, Indexing & Security

- Existing indexes cover `JournalEntry(userId, postedDateIst DESC, createdAt DESC)`, `JournalLine(userId, ledgerAccountId, createdAt)`, `JournalLine(userId, journalEntryId)`, `LedgerAccount(userId, type, isArchived)`, and `NetWorthSnapshot(userId, snapshotDate)`.
- `GET /analytics/net-worth/history` validates `[from, to]` consistently across layers: max `366` days when `granularity = "daily"` and max `120` calendar months (`3,653` days) when `granularity = "monthly"` (returning `400 VALIDATION_ERROR` on invalid dates, `from > to`, or oversized ranges). Monthly mode resolves all completed `YYYY-MM-lastDay` points in **one batched PostgreSQL query**.
- Strict tenant isolation via JWT `getAuthPrincipal(req).userId`, `::uuid` casts on every raw parameter, and `<= 31` dates per batch snapshot rebuild.
- 100% ₹0-cost PostgreSQL 16.16 + Express 5 + Prisma 7 implementation (zero Redis, zero paid workers).

---

## 6. Approved Design Decisions Summary

1. **Snapshot Locking**: Session-level `pg_advisory_lock` on a checked-out `pg.PoolClient` **before** `BEGIN ISOLATION LEVEL REPEATABLE READ`, guaranteed `ROLLBACK` on failure, guaranteed `pg_advisory_unlock` + `client.release()` in `finally`, and bounded retries on `40001`.
2. **Monthly History Scope**: Completed calendar months only (`YYYY-MM-lastDay <= todayIst`); current-month tracking via `GET /analytics/net-worth` and `granularity = "daily"`.
3. **Configuration History Scope**: `AccountsService` remains untouched in Step 7; `BankAccount.updatedAt` drives `isConfigStale`, and historical `includeInNetWorth` states are explicitly non-reconstructible once mutated.
4. **Largest Expenses**: Default `includeReversed = false` & `includeFullyRefunded = false`, ranked by `netExpensePaise DESC` with `originalAmountPaise`, `refundedAmountPaise`, `reversedAmountPaise`, and `netExpensePaise` exposed independently.
