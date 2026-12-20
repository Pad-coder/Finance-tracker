# RupeeLedger — Phase 3 Step 7: Analytics & Net Worth API Specification

> **Status**: `ARCHITECTURE APPROVED — READY FOR STEP 7 IMPLEMENTATION`  
> **Base Prefix**: `/api/v1/analytics`  
> **Authentication**: All endpoints require `Authorization: Bearer <accessToken>` (`requireAuth` middleware). User identity is derived strictly from `getAuthPrincipal(req).userId`.

---

## 1. Conventions & Common Validation Rules

- **Success Envelope**: `{ "success": true, "data": ..., "meta"?: ... }` (`sendSuccess`)
- **Error Envelope**: `{ "success": false, "error": { "code": "...", "message": "...", "details"?: ... } }`
- **Money Format**: All monetary fields are serialized as decimal integer paise strings (`"125075"`) with `"currency": "INR"`.
- **Calendar Dates**: `YYYY-MM-DD` evaluated in IST (`Asia/Kolkata`, UTC+05:30). Month keys use `YYYY-MM`.
- **Error Codes**:
  - `400 VALIDATION_ERROR`: Invalid date, inverted `from > to`, future `snapshotDate > todayIst`, excessive date window (`> 731` days daily/weekly or `> 120` months), invalid granularity/pagination.
  - `401 UNAUTHORIZED` / `INVALID_TOKEN` / `SESSION_REVOKED`: Missing/invalid/revoked JWT.

---

## 2. Endpoints Overview

| Method | Endpoint | Capability |
| :--- | :--- | :--- |
| `GET` | `/api/v1/analytics/dashboard` | Dashboard P&L, cash flow, live balances, MoM delta, budget summary |
| `GET` | `/api/v1/analytics/income` | Income analytics (month/year/custom range, System `Salary` vs Other, trends) |
| `GET` | `/api/v1/analytics/expenses` | Expense analytics, trends, top categories, largest expenses, MoM |
| `GET` | `/api/v1/analytics/cash-flow` | Liquid cash movement (`received`, `spent`, `transfers`, reversals aligned to original kind) |
| `GET` | `/api/v1/analytics/categories` | Paginated category breakdown (`INCOME` or `EXPENSE`) for any range |
| `GET` | `/api/v1/analytics/budgets` | Budget vs actual, over-budget categories & historical budget performance |
| `GET` | `/api/v1/analytics/net-worth` | User-configured Net Worth + Full Ledger-Reconciled Position breakdown |
| `GET` | `/api/v1/analytics/net-worth/history` | Exact daily / completed month-end `NetWorthSnapshot` + computed series & split staleness |
| `POST` | `/api/v1/analytics/net-worth/snapshots` | Idempotent session-locked `REPEATABLE READ` IST-date snapshot upsert |

---

## 3. Updated Endpoint Contracts

### 3.1 `GET /api/v1/analytics/dashboard`

- **Query**: `month` (`YYYY-MM`, optional, defaults to current IST month).
- **Response (`200 OK`)**: Exposes `income` (`salaryIncomePaise` using seeded system category `Salary` vs `otherIncomePaise`), `expenses`, `savings`, `cashFlow` (with `REVERSAL` inheriting original entry kind and `OPENING_BALANCE`/`ADJUSTMENT` + their reversals excluded), `balances` (`bankAccountsPaise`, `cashAndWalletsPaise`, `creditCardOutstandingPaise`, `creditCardSurplusAssetsPaise`, `activeEmiPrincipalPaise`, `creditUtilizationBps`, `userConfiguredNetWorth`, `fullLedgerPosition`), and `budgets`.

---

### 3.2 `GET /api/v1/analytics/income`

- **Query**: `month` | `year` | `from` & `to` (`YYYY-MM-DD`), `granularity` (`"day" | "week" | "month"`).
- **Classification**: `salaryIncomePaise` aggregates strictly over `Category(kind = 'INCOME', isSystem = true, name = 'Salary')`; custom user categories (including custom categories named `"Salary"`) aggregate under `otherIncomePaise` and appear in `byCategory`.

---

### 3.3 `GET /api/v1/analytics/expenses`

- **Query**: `month` | `year` | `from` & `to`, `granularity` (`"day" | "week" | "month"`), `topCategoriesLimit` (`1..50`, default `5`), `largestTransactionsLimit` (`1..50`, default `10`), `includeReversed` (`"true" | "false"`, default `"false"`), `includeFullyRefunded` (`"true" | "false"`, default `"false"`).
- **Largest Expense Entry Schema (`largestTransactions`)**:
```json
{
  "journalEntryId": "44444444-4444-4444-4444-444444444444",
  "kind": "EXPENSE",
  "postedDateIst": "2026-12-10",
  "occurredAt": "2026-12-10T11:30:00.000Z",
  "description": "Laptop Purchase",
  "merchant": "Flipkart",
  "categoryId": "55555555-5555-5555-5555-555555555555",
  "categoryName": "Electronics",
  "originalAmountPaise": "5000000",
  "refundedAmountPaise": "1500000",
  "reversedAmountPaise": "0",
  "netExpensePaise": "3500000",
  "isReversed": false,
  "currency": "INR"
}
```

---

### 3.4 `GET /api/v1/analytics/cash-flow`

- **Query**: `month` | `year` | `from` & `to`, `granularity` (`"day" | "week" | "month"`).
- **Cash Flow Reversal & Transfer Semantics**:
  - Uses `effectiveKind = COALESCE(orig.kind, je.kind)` via `LEFT JOIN "JournalEntry" orig ON orig.id = je."reversesEntryId"`.
  - Both `OPENING_BALANCE` / `ADJUSTMENT` and their `REVERSAL`s route strictly to `openingAndAdjustmentsDeltaPaise` (excluded from `totalMoneyReceivedPaise`, `totalMoneySpentPaise`, and `netCashFlowPaise`).
  - Reversals of `INCOME`, `EXPENSE`, `CC_PAYMENT`, `REFUND`, `TRANSFER`, `EMI_INSTALLMENT`, and `EMI_FORECLOSURE` adjust their original inflow/outflow bucket cleanly.

---

### 3.5 `GET /api/v1/analytics/categories` & `GET /api/v1/analytics/budgets`

- `GET /analytics/categories`: Paginated category breakdown (`kind = EXPENSE | INCOME`, `page >= 1`, `limit 1..100`) with `grossAmountPaise`, `refundsAndCreditsPaise`, `netAmountPaise`.
- `GET /analytics/budgets`: Reuses `BudgetsService.getMonthlySummary()` cleanly for `currentMonth`, `overBudgetCategories`, `warningCategories`, and `historicalComparison` (`1..24` months).

---

### 3.6 `GET /api/v1/analytics/net-worth`

- **Response (`200 OK`)** — explicitly separates **User-Configured Net Worth** from **Full Ledger-Reconciled Position**:
```json
{
  "success": true,
  "data": {
    "asOfDateIst": "2026-12-17",
    "currency": "INR",
    "userConfiguredNetWorth": {
      "totalAssetsPaise": "8000000",
      "totalLiabilitiesPaise": "1000000",
      "netWorthPaise": "7000000",
      "bankAssetsPaise": "8000000",
      "cashAndWalletAssetsPaise": "0",
      "creditCardSurplusAssetsPaise": "0",
      "creditCardLiabilitiesPaise": "1000000",
      "emiLiabilitiesPaise": "0",
      "bankOverdraftLiabilitiesPaise": "0"
    },
    "excludedFromNetWorth": {
      "excludedPositiveAssetsPaise": "0",
      "excludedBankOverdraftsPaise": "500000",
      "excludedNetPaise": "-500000",
      "excludedAccountsCount": 1
    },
    "fullLedgerPosition": {
      "totalAssetsPaise": "8000000",
      "totalLiabilitiesPaise": "1500000",
      "netPositionPaise": "6500000",
      "unclassifiedBalancePaise": "0",
      "ledgerVerified": true
    },
    "creditUtilization": {
      "usedCreditPaise": "1000000",
      "totalLimitPaise": "20000000",
      "utilizationBps": 500,
      "utilizationPercent": 5.0
    },
    "informational": {
      "virtualSavingsGoalAllocatedPaise": "2000000",
      "archivedNonZeroAccountsCount": 0
    },
    "breakdown": {
      "accounts": [],
      "creditCards": [],
      "emiPlans": []
    }
  }
}
```

---

### 3.7 `GET /api/v1/analytics/net-worth/history`

- **Query Schema**:
  - `granularity`: `"daily" | "monthly"` (default `"monthly"`).
  - `from`, `to` (`YYYY-MM-DD`; defaults: last 30 days through `todayIst` for `"daily"`, last 6 completed calendar months through the last day of the latest completed month for `"monthly"`).
  - `includeLedgerComputed`: `"true" | "false"` (default `"true"` — computes exact `JournalLine` position on any date/month-end lacking an exact snapshot).
- **Window Validation Bounds**:
  - Reject invalid dates, `from > to`, `to > todayIst` (when `granularity = "daily"`), `granularity = "daily"` span `> 366` days, or `granularity = "monthly"` span `> 120` calendar months (`3,653` days) with `400 VALIDATION_ERROR`.
- **Exact Completed Month-End Contract (`granularity = "monthly"`)**:
  - Monthly history contains **completed calendar months only** (months whose exact final calendar day `monthEndDate = YYYY-MM-${daysInMonth(Y, M)} <= todayIst`). An unclosed current month is never truncated or substituted with a mid-month snapshot; current live balances use `GET /api/v1/analytics/net-worth` and intraday/current-month trends use `granularity = "daily"`.
  - Looks up `NetWorthSnapshot` matching `snapshotDate = monthEndDate` **exactly** (`=`). If missing (and `includeLedgerComputed = true`), computes the exact `JournalLine` balance for `postedDateIst <= monthEndDate` (`source: "LEDGER_COMPUTED"`).
- **Point Schema**:
```json
{
  "snapshotDate": "2026-11-30",
  "totalAssetsPaise": "10000000",
  "totalLiabilitiesPaise": "2000000",
  "netWorthPaise": "8000000",
  "excludedNetPaise": "0",
  "fullLedgerNetPositionPaise": "8000000",
  "source": "SNAPSHOT",
  "isLedgerStale": false,
  "isConfigStale": false,
  "isStale": false,
  "configPolicy": "PERSISTED_AT_SNAPSHOT_TIME",
  "snapshotUpdatedAt": "2026-11-30T18:20:00.000Z"
}
```
*(Note: `isConfigStale` detects changes via `BankAccount.updatedAt`, `CreditCard.updatedAt`, and `EmiPlan.updatedAt`. For `"LEDGER_COMPUTED"` points, `configPolicy` is `"CURRENT_INCLUDE_IN_NET_WORTH"` because `AccountsService` does not store prior `includeInNetWorth` history.)*

---

### 3.8 `POST /api/v1/analytics/net-worth/snapshots`

- **Body Schema**:
```ts
const createSnapshotSchema = z.object({
  snapshotDate: dateStringSchema.optional(), // must be <= todayIst (400 if future)
  fromDate: dateStringSchema.optional(),     // max 31 dates, toDate <= todayIst
  toDate: dateStringSchema.optional(),
});
```
- **Execution, Connection Locking & Concurrency Semantics**:
  - Rejects any `snapshotDate > todayIst` or `toDate > todayIst` with `400 VALIDATION_ERROR`.
  - Acquires a **session-level PostgreSQL advisory lock** (`pg_advisory_lock`) on a dedicated `pg.PoolClient` **before** issuing `BEGIN ISOLATION LEVEL REPEATABLE READ` (ensuring any waiting caller acquires a fresh MVCC snapshot strictly after the prior snapshot commit).
  - Performs idempotent `INSERT ... ON CONFLICT ("userId", "snapshotDate") DO UPDATE` with bounded retries (up to 3 attempts) for SQLSTATE `40001`, guaranteed `ROLLBACK` on error, and guaranteed `pg_advisory_unlock` + `client.release()` in `finally`.
  - Upserts exact `User-Configured Net Worth` into `NetWorthSnapshot` (`totalAssetsPaise`, `totalLiabilitiesPaise`, `netWorthPaise`) and embeds `excludedNetPaise` + `fullLedgerNetPositionPaise` inside `breakdownJson`.
