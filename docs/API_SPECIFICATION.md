# API Specification — RupeeLedger REST API v1

## 1. API Conventions

- **Base URL**: `/api/v1`
- **Content-Type**: `application/json; charset=utf-8`
- **Money Wire Format (`PaiseAmount`)**: All monetary fields end with `Paise` and are serialized as **base-10 integer strings** (e.g., `"150050"` = ₹1,500.50, `"-20000"` = -₹200.00). This avoids JavaScript `Number.MAX_SAFE_INTEGER` precision risks and matches PostgreSQL `BIGINT` / TypeScript `BigInt` losslessly.
- **Timestamps**: ISO-8601 UTC (`"2026-12-06T08:07:57.000Z"`). Calendar dates (e.g., statement cycle dates, `postedDateIst`) use `YYYY-MM-DD`.
- **Idempotency**: Mutating endpoints (`POST /transactions`, `POST /credit-cards/:id/payments`, `POST /imports/sms/batch`) accept `Idempotency-Key: <uuid-v4>` header.
- **Standard Envelope**:
```json
{
  "data": { },
  "meta": { "requestId": "req_01J...", "serverTime": "2026-12-06T08:07:57.000Z" }
}
```
- **Standard Error Envelope**:
```json
{
  "error": {
    "code": "INSUFFICIENT_VALIDATION | UNAUTHORIZED | FORBIDDEN | NOT_FOUND | CONFLICT | LEDGER_IMBALANCE",
    "message": "Human-readable summary",
    "details": [ { "field": "amountPaise", "issue": "Must be a positive integer string" } ],
    "requestId": "req_01J..."
  }
}
```

---

## 2. Endpoint Reference

### 2.1 Auth & Sessions (`/api/v1/auth`)
| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/register` | Public | Create private user account + seed default INR categories & Opening Equity ledger account |
| `POST` | `/auth/login` | Public | Verify email/password (Argon2id), issue 15m JWT access token + 30d rotating refresh token |
| `POST` | `/auth/refresh` | Public | Rotate refresh token (reuse detection revokes entire session family) |
| `POST` | `/auth/logout` | Bearer | Revoke current session |
| `GET` | `/auth/sessions` | Bearer | List active device sessions |
| `DELETE` | `/auth/sessions/:sessionId` | Bearer | Revoke specific device session |

### 2.2 User & Sync (`/api/v1/users`, `/api/v1/sync`)
| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/users/me` | Bearer | Get profile & preferences (`monthStartDay`, `timezone`) |
| `PATCH` | `/users/me` | Bearer | Update profile, preferences, or Expo push token |
| `GET` | `/users/me/export` | Bearer | Export complete user financial dataset (JSON) |
| `DELETE` | `/users/me` | Bearer | Hard-delete user & all isolated financial data (password re-confirmation) |
| `GET` | `/sync/pull?since=ISO` | Bearer | Incremental delta pull for offline `expo-sqlite` cache |

### 2.3 Bank Accounts & Savings Goals (`/api/v1/accounts`)
| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/accounts` | Bearer | List user bank/cash/savings goal accounts with live `balancePaise` |
| `POST` | `/accounts` | Bearer | Create account (optional `openingBalancePaise` posts against Opening Equity) |
| `PATCH` | `/accounts/:id` | Bearer | Rename, update `last4`, `goalTargetPaise`, `includeInNetWorth`, or archive |
| `GET` | `/accounts/:id/ledger` | Bearer | Paginated ledger lines & running balance for account |

### 2.4 Credit Cards & Statements (`/api/v1/credit-cards`)
| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/credit-cards` | Bearer | List cards with unbilled balance, billed due, blocked EMI principal, & available limit |
| `POST` | `/credit-cards` | Bearer | Create credit card + optional opening balance + optional `sharedLimitGroupId` |
| `PATCH` | `/credit-cards/:id` | Bearer | Update limit, cycle day, grace days, min-due rule, or archive |
| `GET` | `/credit-cards/shared-groups` | Bearer | List shared limit groups |
| `POST` | `/credit-cards/shared-groups` | Bearer | Create shared credit limit group |
| `GET` | `/credit-cards/:id/statements` | Bearer | List historical & current open statements |
| `POST` | `/credit-cards/:id/statements/generate` | Bearer | Idempotently generate/close statements up to today |
| `POST` | `/credit-cards/:id/payments` | Bearer | Record CC payment from `bankAccountId` (FIFO allocation across unpaid statements) |

### 2.5 Transactions & Ledger (`/api/v1/transactions`)
| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/transactions` | Bearer | Filter by `from`, `to`, `accountId`, `creditCardId`, `categoryId`, `kind`, `search`, cursor pagination |
| `POST` | `/transactions` | Bearer | Post `INCOME`, `EXPENSE`, `TRANSFER`, `REFUND`, or `ADJUSTMENT` atomically |
| `GET` | `/transactions/:id` | Bearer | Get full `JournalEntry` + `JournalLine` breakdown |
| `PATCH` | `/transactions/:id` | Bearer | Edit metadata (`categoryId`, `notes`, `merchant`) or perform atomic void+replace if amount/account changes |
| `POST` | `/transactions/:id/void` | Bearer | Create reversing `JournalEntry` and mark entry `VOIDED` |

#### Sample Request: `POST /api/v1/transactions` (Credit Card Expense)
```json
{
  "kind": "EXPENSE",
  "amountPaise": "249900",
  "occurredAt": "2026-12-06T08:00:00.000Z",
  "creditCardId": "6b8b4567-e89b-12d3-a456-426614174000",
  "categoryId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "merchant": "Amazon India",
  "description": "Wireless Keyboard",
  "referenceNumber": "CC-982311"
}
```

### 2.6 Categories & Budgets (`/api/v1/categories`, `/api/v1/budgets`)
| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/categories` | Bearer | List user categories (`INCOME`, `EXPENSE`) |
| `POST` | `/categories` | Bearer | Create custom category + backing `LedgerAccount` |
| `PATCH` | `/categories/:id` | Bearer | Rename, recolor, or archive category |
| `GET` | `/budgets?month=YYYY-MM` | Bearer | Get budgets with live refund-netted consumption & `%` used |
| `PUT` | `/budgets` | Bearer | Upsert monthly overall or category budget |
| `DELETE` | `/budgets/:id` | Bearer | Remove budget |

### 2.7 EMIs, Subscriptions & Reminders
| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/emis` | Bearer | List active/completed EMI plans with remaining principal |
| `POST` | `/emis` | Bearer | Create CC EMI or Bank Loan EMI + generate full integer amortization schedule |
| `POST` | `/emis/:id/installments/:no/post` | Bearer | Post due EMI installment to card/bank ledger |
| `POST` | `/emis/:id/foreclose` | Bearer | Foreclose remaining EMI principal |
| `GET` | `/subscriptions` | Bearer | List recurring subscriptions |
| `POST` | `/subscriptions` | Bearer | Create subscription + auto-schedule reminder |
| `PATCH` | `/subscriptions/:id` | Bearer | Pause, resume, cancel, or update amount/cadence |
| `GET` | `/reminders` | Bearer | List upcoming/pending reminders |
| `PATCH` | `/reminders/:id` | Bearer | Dismiss or mark reminder completed |

### 2.8 Imports (SMS, Share Text, CSV) (`/api/v1/imports`)
| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/imports/sms/batch` | Bearer | Submit parsed SMS candidates (`dedupHash`, amount, last4, ref, timestamp); returns `{ created, duplicates, possibleDuplicates }` |
| `POST` | `/imports/parse-text` | Bearer | Parse pasted/shared SMS or UPI alert text on-demand and return candidate preview |
| `POST` | `/imports/csv/preview` | Bearer | Upload CSV (multipart, max 2 MB, memory-parsed) + column mapping -> returns deduplicated preview |
| `POST` | `/imports/csv/commit` | Bearer | Commit selected preview rows into `ImportCandidate` / `JournalEntry` |
| `GET` | `/imports/candidates?status=PENDING` | Bearer | List staged import candidates awaiting user confirmation |
| `POST` | `/imports/candidates/:id/confirm` | Bearer | Confirm candidate (creates `JournalEntry` or merges with existing entry) |
| `POST` | `/imports/candidates/:id/ignore` | Bearer | Mark candidate ignored (`dedupHash` remains so it won't re-import) |

### 2.9 Analytics & Health (`/api/v1/analytics`, `/health`)
| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/analytics/monthly?month=YYYY-MM` | Bearer | Income, expense, savings rate, category breakdown, card utilization |
| `GET` | `/analytics/trends?months=6` | Bearer | Monthly cashflow & savings series |
| `GET` | `/analytics/net-worth` | Bearer | Live assets vs liabilities + historical `NetWorthSnapshot` series |
| `GET` | `/health` | Public | Liveness + PostgreSQL connectivity check (`SELECT 1`) |


---

## 3. Phase 1 Implemented Endpoints & Envelopes (Active)

In Phase 1, all implemented routes use the canonical response envelope:
- Success: `{ "success": true, "data": ..., "meta": { ... } }`
- Error: `{ "success": false, "error": { "code": "...", "message": "...", "details"?: ... } }`
- Monetary values: decimal integer strings in paise (`"125075"` = ₹1,250.75, `"currency": "INR"`).

### Implemented Phase 1 Routes
- **Health**: `GET /health`
- **Auth**: `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `POST /api/v1/auth/logout-all`, `GET /api/v1/auth/me`
- **Accounts**: `GET /api/v1/accounts`, `GET /api/v1/accounts/:id`, `POST /api/v1/accounts`, `PATCH /api/v1/accounts/:id`, `DELETE /api/v1/accounts/:id` (archives account)
- **Savings Goals**: `GET /api/v1/savings-goals`, `GET /api/v1/savings-goals/:id`, `POST /api/v1/savings-goals`, `PATCH /api/v1/savings-goals/:id`, `DELETE /api/v1/savings-goals/:id`, `POST /api/v1/savings-goals/:id/allocations`
- **Categories**: `GET /api/v1/categories`, `GET /api/v1/categories/:id`, `POST /api/v1/categories`, `PATCH /api/v1/categories/:id`, `DELETE /api/v1/categories/:id` (archives custom categories; protects system categories)
- **Transactions**: `POST /api/v1/transactions/income`, `POST /api/v1/transactions/expense`, `POST /api/v1/transactions/transfer`, `POST /api/v1/transactions/refund`, `POST /api/v1/transactions/adjustment`, `GET /api/v1/transactions`, `GET /api/v1/transactions/:id`, `POST /api/v1/transactions/:id/reverse`
- **Ledger**: `GET /api/v1/ledger/accounts/:id/balance`, `GET /api/v1/ledger/accounts/:id/entries`, `POST /api/v1/ledger/reconcile`

*(Credit cards, statements, EMIs, budgets, subscriptions, imports, and analytics remain scheduled for Phases 2–5.)*


---

## 4. Phase 2 Implemented Endpoints (Active)

- **Credit Cards CRUD**: `GET /api/v1/credit-cards`, `GET /api/v1/credit-cards/:id`, `POST /api/v1/credit-cards` (`Idempotency-Key` supported), `PATCH /api/v1/credit-cards/:id`, `DELETE /api/v1/credit-cards/:id` (archives card)
- **Card Transactions**: `POST /api/v1/credit-cards/:id/purchases`, `POST /api/v1/credit-cards/:id/refunds`, `POST /api/v1/credit-cards/:id/adjustments`, `POST /api/v1/credit-cards/:id/payments`, `GET /api/v1/credit-cards/:id/transactions`
- **Statements**: `POST /api/v1/credit-cards/:id/statements/generate`, `GET /api/v1/credit-cards/:id/statements`, `GET /api/v1/credit-cards/:id/statements/:statementId`
- **Transactions Query Extension**: `GET /api/v1/transactions?creditCardId=<uuid>&kind=CC_PAYMENT`


---

## 5. Phase 3 Planned Endpoints (Not Yet Implemented — `DESIGN APPROVED — READY FOR PHASE 3 IMPLEMENTATION`)

All Phase 3 endpoints below use the Phase 1/2 canonical response envelope (`{ "success": true, "data": ..., "meta"?: ... }` / `{ "success": false, "error": { "code", "message", "details"? } }`) and base-10 paise integer strings (`"currency": "INR"`).

- **Budgets**:
  - `GET /api/v1/budgets?month=YYYY-MM` — Returns `{ spentPaise, effectiveLimitPaise, remainingPaise, utilizationPercent, alertState }` (negative `spentPaise` preserved; `utilizationPercent` floored at `0`).
  - `PUT /api/v1/budgets` — Upsert overall (`categoryId: null`) or `EXPENSE` category monthly budget.
  - `DELETE /api/v1/budgets/:id` — Delete budget rule (ledger history untouched).
- **EMIs**:
  - `GET /api/v1/emis`, `GET /api/v1/emis/:id`
  - `POST /api/v1/emis` (`NEW_PURCHASE` | `CONVERT_CARD_PURCHASE` | `NEW_LOAN_DISBURSEMENT` | `OPENING_EXISTING`, `Idempotency-Key` supported; runs full schedule simulation returning `422 INVALID_EMI_SCHEDULE` if any installment violates positive principal / anti-balloon invariants; billed `CONVERT_CARD_PURCHASE` automatically emits `StatementCreditAllocation` against unpaid closed statements)
  - `POST /api/v1/emis/:id/installments/:installmentNo/post` (`Idempotency-Key` supported; sequential posting enforced)
  - `POST /api/v1/emis/:id/foreclose` (`Idempotency-Key` supported; optional `foreclosureFeePaise` & `bankAccountId`)
- **Subscriptions**:
  - `GET /api/v1/subscriptions`, `GET /api/v1/subscriptions/:id`, `POST /api/v1/subscriptions`, `PATCH /api/v1/subscriptions/:id`
  - `POST /api/v1/subscriptions/:id/record-payment` (`Idempotency-Key` + occurrence `billingDate` uniqueness enforced via `SubscriptionPayment` under `Subscription ... FOR UPDATE`; optional `billingDate` defaults to `nextDueDate` and supports historical catch-up, advancing `nextDueDate` only when `billingDate >= nextDueDate`)
- **Reminders**:
  - `GET /api/v1/reminders`, `POST /api/v1/reminders`, `POST /api/v1/reminders/sync`, `PATCH /api/v1/reminders/:id` (all polymorphic `(relatedEntityType, relatedId)` links validated transactionally for paired completeness, allowlisted type, entity existence + `userId` ownership, and active lifecycle status)
- **Analytics & Net Worth**:
  - `GET /api/v1/analytics/monthly?month=YYYY-MM`
  - `GET /api/v1/analytics/trends?months=6`
  - `GET /api/v1/analytics/net-worth`
  - `POST /api/v1/analytics/net-worth/snapshots` (idempotent IST-date `ON CONFLICT DO UPDATE` snapshot)

### Sample Request/Response: `POST /api/v1/emis` (`CONVERT_CARD_PURCHASE` — Not Yet Implemented)
```json
{
  "sourceType": "CREDIT_CARD",
  "creationMode": "CONVERT_CARD_PURCHASE",
  "creditCardId": "6b8b4567-e89b-12d3-a456-426614174000",
  "originalTransactionId": "8f14e45f-ea9b-42d3-a456-426614174111",
  "title": "Laptop 6M EMI",
  "annualInterestBps": 1500,
  "gstRateBps": 1800,
  "tenureMonths": 6,
  "startDate": "2026-12-15",
  "emiDayOfMonth": 15
}
```
Response (`201 Created`):
```json
{
  "success": true,
  "data": {
    "id": "9a2c1111-e89b-12d3-a456-426614174222",
    "sourceType": "CREDIT_CARD",
    "creationMode": "CONVERT_CARD_PURCHASE",
    "status": "ACTIVE",
    "principalPaise": "2400000",
    "remainingPrincipalPaise": "2400000",
    "annualInterestBps": 1500,
    "gstRateBps": 1800,
    "tenureMonths": 6,
    "currency": "INR",
    "installments": [
      {
        "installmentNo": 1,
        "dueDate": "2026-12-15",
        "principalPaise": "387643",
        "interestPaise": "30000",
        "gstPaise": "5400",
        "totalPaise": "423043",
        "status": "SCHEDULED"
      }
    ]
  }
}
```

### Sample Request/Response: `POST /api/v1/emis/:id/foreclose` (Not Yet Implemented)
```json
{
  "foreclosureFeePaise": "25000",
  "occurredAt": "2027-01-10T10:00:00.000Z",
  "reason": "Early closure"
}
```
Response (`200 OK`):
```json
{
  "success": true,
  "data": {
    "id": "9a2c1111-e89b-12d3-a456-426614174222",
    "status": "FORECLOSED",
    "remainingPrincipalPaise": "0",
    "foreclosedPrincipalPaise": "2012357",
    "foreclosureFeePaise": "25000",
    "foreclosureEntryId": "4d11f222-ea9b-42d3-a456-426614174333"
  }
}
```
