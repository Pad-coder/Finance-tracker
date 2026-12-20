# RupeeLedger — Offline-First Synchronization Specification (Phase 4)

**Status**: `ARCHITECTURE SPECIFICATION — AWAITING APPROVAL`
**Depends On**: Existing `IdempotencyRecord`, `JournalEntry.idempotencyKey`, `ReminderDeviceCursor`, and PostgreSQL composite tenant FKs.

---

## 1. Core Principles

1. **Local-First Reads**: All core screens read from `expo-sqlite` immediately and never block on network.
2. **At-Least-Once Delivery, Exactly-Once Effect**: Mutations enter `sync_outbox` with a client-generated UUIDv4 `clientMutationId`, sent as `Idempotency-Key` header on every retry. Server deduplicates atomically via `IdempotencyRecord` + `JournalEntry.idempotencyKey`.
3. **Never Silently Overwrite Confirmed Financial Records**: Posted `JournalEntry` rows and `CreditCardStatement` snapshots are immutable. Conflicts on mutable records (e.g., account nickname, budget limit) or invalid financial mutations (e.g., insufficient credit limit after another device spent) are surfaced in a **Sync Conflict / Needs Attention** UI instead of silently discarded or overwritten.
4. **Strict Tenant Isolation**: Every SQLite table stores `user_id`; switching users or logging out wipes all local tables completely. Backend sync endpoints derive `userId` strictly from the verified JWT `sub`.
5. **Paise-as-Text in SQLite**: SQLite `INTEGER` is 64-bit signed, **but JS SQLite drivers may convert integers to IEEE-754 floats above `2^53 - 1`**. Therefore store every monetary column as `TEXT` containing exact integer paise strings (e.g., `"900000000000001"`).

---

## 2. Local SQLite Schema (`expo-sqlite`)

Enable `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;`.

### Metadata & Outbox Tables
```sql
CREATE TABLE IF NOT EXISTS sync_state (
  user_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,        -- 'accounts' | 'credit_cards' | 'statements' | 'categories' | 'transactions' | 'budgets' | 'emis' | 'subscriptions' | 'reminders' | 'savings_goals'
  cursor_updated_at TEXT,           -- ISO-8601 UTC timestamp
  cursor_id TEXT,                   -- UUID tie-breaker for stable pagination
  last_synced_at TEXT,
  PRIMARY KEY (user_id, entity_type)
);

CREATE TABLE IF NOT EXISTS sync_outbox (
  client_mutation_id TEXT PRIMARY KEY,  -- UUIDv4 used as Idempotency-Key
  user_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,            -- e.g. 'transaction', 'cc_payment', 'emi_payment', 'budget'
  operation TEXT NOT NULL,              -- 'CREATE' | 'UPDATE' | 'ARCHIVE' | 'ACTION'
  http_method TEXT NOT NULL,            -- 'POST' | 'PATCH' | 'DELETE'
  endpoint TEXT NOT NULL,               -- e.g. '/api/v1/transactions/expense'
  payload_json TEXT NOT NULL,           -- canonical JSON body (money as paise strings)
  optimistic_local_id TEXT,             -- temp UUID in local read cache
  status TEXT NOT NULL DEFAULT 'PENDING', -- 'PENDING' | 'IN_FLIGHT' | 'SYNCED' | 'FAILED_RETRYABLE' | 'CONFLICT'
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,                   -- ISO-8601 UTC exponential backoff timestamp
  last_error_code TEXT,
  last_error_message TEXT,
  depends_on_mutation_id TEXT,          -- optional ordering dependency (e.g. create account -> add tx)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_pending
  ON sync_outbox (user_id, status, next_retry_at, created_at);
```

### Local Read Cache Tables (Summary)
All entity cache tables store:
- `id TEXT PRIMARY KEY`
- `user_id TEXT NOT NULL`
- Domain fields (all money fields as `*_paise TEXT NOT NULL`)
- `sync_status TEXT NOT NULL DEFAULT 'SYNCED'` (`'SYNCED' | 'OPTIMISTIC' | 'CONFLICT'`)
- `server_updated_at TEXT`
- `raw_json TEXT` (optional full DTO snapshot to avoid schema drift for nested read-only objects like `CreditCardStatementLine` or `EmiInstallment` arrays)

Tables:
- `cached_accounts`
- `cached_credit_cards`
- `cached_credit_card_statements`
- `cached_categories`
- `cached_transactions` (default rolling window: last 6 months + all pending optimistic rows; older pages fetched on demand)
- `cached_savings_goals`
- `cached_budgets`
- `cached_emi_plans` (+ `cached_emi_installments`)
- `cached_subscriptions`
- `cached_reminders`
- `cached_analytics_snapshots` (keyed by `(user_id, endpoint_key)`)

---

## 3. Pull Synchronization Contract (`GET /api/v1/sync/pull`) — Proposed

> **Existing Status**: Not yet implemented in `apps/api`. Full request/response contract is documented in [API_CHANGE_SPECIFICATION.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/API_CHANGE_SPECIFICATION.md).

### Design
- Cursor-based per entity or combined payload using `(updatedAt, id)` deterministic ordering (`WHERE "userId" = $1 AND ("updatedAt", id) > ($2, $3) ORDER BY "updatedAt" ASC, id ASC LIMIT $4`).
- For append-only immutable tables (`JournalEntry`), cursor uses `(createdAt, id)`.
- **Tombstones / Archivals**: Existing RupeeLedger modules use `isArchived = true` (accounts, cards, categories, budgets, savings goals) or terminal statuses (`CANCELLED`, `FORECLOSED`, `COMPLETED`) instead of hard deletes. Pull responses naturally include archived/cancelled rows with updated `updatedAt`, so mobile updates its cache without losing history.
- **No Unbounded Payloads**: Each entity slice caps at `limit` (default `200`, max `500`) and returns `hasMore: boolean` + `nextCursor: { updatedAt, id }`.
- **Reminders Cancellation Reconciliation**: Continues using existing `GET /api/v1/reminders/cancellations` + `POST /api/v1/reminders/cancellations/ack` with `ReminderDeviceCursor` (do not duplicate or replace).

```mermaid
sequenceDiagram
    participant App as Mobile Sync Engine
    participant SQL as expo-sqlite
    participant API as Express API (/api/v1)
    participant PG as PostgreSQL

    App->>SQL: Load PENDING/FAILED_RETRYABLE outbox (FIFO)
    loop Each mutation where next_retry_at <= now
        App->>SQL: Mark IN_FLIGHT
        App->>API: <method> <endpoint> + Header Idempotency-Key: client_mutation_id
        alt 2xx Success (or idempotent replay)
            API-->>App: Canonical Server Record
            App->>SQL: Tx: Replace optimistic row with canonical ID, mark SYNCED
        else 408 / 429 / 5xx / Network Timeout
            App->>SQL: Mark FAILED_RETRYABLE, increment attempt_count, set backoff
            Note over App: Stop FIFO loop to preserve causality
        else 400 / 403 / 404 / 409 / 422
            API-->>App: Domain Error (e.g. CREDIT_LIMIT_EXCEEDED, IDEMPOTENCY_CONFLICT)
            App->>SQL: Mark CONFLICT, surface to user in Sync Queue UI
        end
    end

    App->>API: GET /api/v1/sync/pull?cursors=<json>
    API->>PG: Tenant-scoped indexed cursor queries
    PG-->>API: Changed rows + nextCursors + serverTime
    API-->>App: Sync pull delta
    App->>SQL: Upsert synced rows (never overwrite OPTIMISTIC/CONFLICT rows!), update sync_state

    App->>API: GET /api/v1/reminders/cancellations?afterSeq=...
    App->>App: Cancel OS expo-notifications
    App->>API: POST /api/v1/reminders/cancellations/ack
```

---

## 4. Push Synchronization Strategy

**Decision: Sequential Outbox Replay Against Existing REST Endpoints (No Bulk Custom Write DSL in Phase 4).**
- **Why?** Every Phase 1–3 module (`ledger`, `credit-cards`, `emis`, `subscriptions`, `budgets`, `accounts`, `reminders`) already has strict Zod validation, row locking, advisory locks, and side-effect hooks inside PostgreSQL ACID transactions. Reusing those endpoints guarantees **zero duplicated accounting logic** and **zero risk of bypassing ledger invariants**.
- **Prerequisite Audit**: Before Phase 4.3, verify every write endpoint reads `req.header("Idempotency-Key")` (or body `idempotencyKey`) and maps it to `IdempotencyRecord`. Any endpoint missing it gets a small additive wrapper in Phase 4.1.

---

## 5. Retry, Backoff & Edge-Case Handling

| Scenario | Behavior |
| :--- | :--- |
| Network drop mid-request | Client leaves row `IN_FLIGHT` -> on next startup, stale `IN_FLIGHT` rows (> 2 min old) reset to `PENDING` and retry with the **exact same `clientMutationId`**. Server replays stored response or executes once. |
| Free-tier cold start (30–50s) | HTTP timeout is `60s`. Timeout increments backoff gently (`5s, 15s, 30s, 60s, 5m, 15m` cap). |
| Dependent mutations (e.g. new Account -> Expense on that Account) | Account mutation runs first; `depends_on_mutation_id` holds dependent tx until parent returns canonical server ID (payload ID remapped before send if client used temp ID). |
| Same-account conflicting edits on 2 devices | Immutable ledger entries: both post independently (unless credit limit exceeded -> `422` surfaced as `CONFLICT`). Mutable metadata (`name`, `alertAtPercent`): server-wins or prompt user with diff; never silently discard offline edits. |
| Credit card bill paid on Device A, another payment queued on Device B | Server locks card/statement rows; Device B succeeds if valid or returns clear `409`/`422` conflict if overpaying/invalid state. |
| Refresh token expired while offline | Sync pauses, prompts silent refresh on reconnect using single-flight mutex; outbox rows remain untouched until auth resumes. |
| User logs out with unsynced outbox items | Warn user clearly: *"You have N unsynced transactions. Logging out will discard them."* Require explicit confirmation before wiping SQLite. |
| Clock skew on Android device | Outbox ordering uses local monotonic sequence + `created_at`; server always derives `postedDateIst` via `Asia/Kolkata` and uses server UTC for `sync_state` cursors. |
| Re-opening app after reinstall | Local cache is empty; `/sync/pull` with null cursors performs initial paginated full hydration cleanly. |

