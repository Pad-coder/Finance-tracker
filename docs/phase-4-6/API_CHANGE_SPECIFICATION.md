# RupeeLedger — API Change Specification (Phases 4–6)

**Status**: `ARCHITECTURE SPECIFICATION — AWAITING APPROVAL`
**Versioning & Envelope**: Preserves existing `/api/v1/*` prefix and `{ success: true, data }` / `{ success: false, error: { code, message, details? } }` response envelope. **Zero breaking changes** to Phases 0–3 endpoints.

---

## 1. Summary of Confirmed Existing Routes (Do Not Break)
Mounted in [app.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/src/app.ts#L177-L188):
- `/health` (public)
- `/api/v1/auth` (`register`, `login`, `refresh`, `logout`, `logout-all`, `me`)
- `/api/v1/accounts` (`GET/POST /`, `GET/PATCH/DELETE /:id`)
- `/api/v1/credit-cards` (CRUD, `purchases`, `refunds`, `adjustments`, `payments`, `transactions`, `statements`, `statements/generate`)
- `/api/v1/emis` (CRUD, `payments`, `installments/:installmentNo/post`, `installments/:installmentNo/payments`, `foreclose`)
- `/api/v1/subscriptions` (CRUD, `pause`, `cancel`, `record-payment`)
- `/api/v1/reminders` (`sync`, `cancellations`, `cancellations/ack`, CRUD, `complete`, `dismiss`, `cancel`, `snooze`)
- `/api/v1/analytics` (`dashboard`, `income`, `expenses`, `cash-flow`, `categories`, `budgets`, `net-worth`, `net-worth/history`, `net-worth/snapshots`)
- `/api/v1/categories`, `/api/v1/budgets`, `/api/v1/savings-goals`
- `/api/v1/transactions` (`income`, `expense`, `transfer`, `refund`, `adjustment`, `GET /`, `GET /:id`, `POST /:id/reverse`)
- `/api/v1/ledger` (`accounts/:id/balance`, `accounts/:id/entries`, `reconcile`)

---

## 2. Phase 4 — Proposed Additive Sync & Idempotency Endpoints

### 2.1 `GET /api/v1/sync/pull` (Authenticated)
Fetches incremental tenant-scoped changes since per-entity cursors for `expo-sqlite` hydration.

- **Query Parameters** (Zod validated):
  - `limit`: optional integer `1..500` (default `200`, applied per entity slice).
  - `entities`: optional comma-separated subset (`accounts,creditCards,statements,categories,savingsGoals,transactions,budgets,emis,subscriptions,reminders`). Defaults to all.
  - `cursors`: optional URL-encoded JSON map `{ [entity]: { updatedAt: string, id: string } | null }`. *(Note: `transactions` cursor uses `createdAt` since `JournalEntry` is immutable.)*
  - `txSinceDate`: optional `YYYY-MM-DD` (default 180 days ago in IST for initial full sync).
- **Response (`200 OK`)**:
```json
{
  "success": true,
  "data": {
    "serverTime": "2026-12-20T08:00:00.000Z",
    "slices": {
      "accounts": {
        "items": [],
        "nextCursor": { "updatedAt": "2026-12-20T07:55:00.000Z", "id": "..." },
        "hasMore": false
      },
      "transactions": {
        "items": [],
        "nextCursor": { "updatedAt": "2026-12-20T07:55:00.000Z", "id": "..." },
        "hasMore": false
      }
    }
  }
}
```
- **Security**: Always filters by JWT `userId`. Never accepts `userId` query param.

### 2.2 Uniform `Idempotency-Key` Header Support (Audit + Additive Fix)
- Ensure every `POST`/`PATCH`/`DELETE` endpoint targeted by `sync_outbox` accepts `Idempotency-Key` header (fallback to existing body `idempotencyKey` where already present).
- Reuses existing `IdempotencyRecord` table; returns stored response on identical payload hash or `409 IDEMPOTENCY_CONFLICT` on hash mismatch.

---

## 3. Phase 5 — Proposed Additive Imports Endpoints (`/api/v1/imports`)

All routes require `requireAuth` and stricter rate limit (`30 req/min` per `userId`).

### 3.1 `POST /api/v1/imports/sms/batch`
Stages structured SMS candidates parsed **on-device**.
- **Strict Privacy Schema**: Uses Zod `.strict()` — rejects unexpected `rawSmsBody` or `smsText` fields (`400 VALIDATION_ERROR`).
- **Request**: `{ deviceId?: string, candidates: Array<{ sourceType: "ANDROID_SMS" | "SHARE_TEXT", senderId?: string, detectedKind, amountPaise, accountLast4?, merchant?, referenceNumber?, occurredAt, confidenceScore, dedupHash }> }` (max 50 candidates per batch).
- **Response (`201 Created`)**: `{ batchId, summary: { total, staged, duplicateExact, possibleDuplicate, failed }, results: [...] }`.

### 3.2 `POST /api/v1/imports/csv/preview`
Accepts CSV content (max **2 MB**, max **5,000 rows** via streaming `csv-parse`).
- **Request**: `multipart/form-data` or dedicated route body limit (`2mb` strictly on this endpoint, keeping global JSON cap at `100kb`) with `{ file, bankPreset?, columnMapping?, targetAccountId?, targetCreditCardId? }`.
- **Response (`200 OK`)**: `{ previewToken?, totalRows, readyCount, duplicateExactCount, possibleDuplicateCount, invalidCount, rows: [...] }`.
- Does **not** mutate ledger balances.

### 3.3 `POST /api/v1/imports/csv/commit`
Persists validated preview rows into `ImportBatch` + `ImportCandidate` (idempotent via `Idempotency-Key` + `@@unique([userId, dedupHash])`).

### 3.4 Candidate Review & History Endpoints
- `GET /api/v1/imports/batches` — Paginated import history (`status`, `sourceType`, counts, error summary).
- `GET /api/v1/imports/batches/:id` — Batch detail & failed row summary.
- `GET /api/v1/imports/candidates` — Filterable by `status` (`PENDING`, `NEEDS_REVIEW`, `POSSIBLE_DUPLICATE`, `POSTED`, `MERGED`, `REJECTED`, `DUPLICATE_EXACT`), `sourceType`, pagination.
- `POST /api/v1/imports/candidates/:id/confirm` — Confirms candidate with user-selected overrides (`categoryId`, `bankAccountId`/`creditCardId`, `description`, `notes`, `detectedKind`), posting atomically via `LedgerService` / `CreditCardsService` and marking `status = POSTED`, `postedEntryId`.
- `POST /api/v1/imports/candidates/:id/link` — Resolves `POSSIBLE_DUPLICATE` by linking `referenceNumber` (if missing) to `existingEntryId` and marking `status = MERGED` (zero new journal entry).
- `POST /api/v1/imports/candidates/:id/reject` — Marks `status = REJECTED` (never deletes ledger data).

---

## 4. Phase 6 — Proposed Additive User Data Endpoints (`/api/v1/users`)

### 4.1 `GET /api/v1/users/me/export`
- **Query**: `format=json` (default) or `format=csv` (transactions only, formula-injection neutralized).
- **Security**: Excludes `passwordHash`, `refreshTokenHash`, `tokenHistory`. All `BigInt` fields serialized as decimal strings. Logs `ACCOUNT_EXPORT_REQUESTED` in `AuditLog`.

### 4.2 `DELETE /api/v1/users/me`
- **Request Body**: `{ currentPassword: string, confirmation: "DELETE MY ACCOUNT" }`.
- **Behavior**: Verifies Argon2id password, executes controlled atomic purge inside one PostgreSQL transaction (`SET LOCAL rupee_ledger.allow_user_purge = 'on'`), revokes all sessions, returns `200 OK` `{ deleted: true }`.
- Mobile client wipes local SQLite + SecureStore immediately upon success.

### 4.3 `GET /api/v1/auth/sessions` & `DELETE /api/v1/auth/sessions/:id` (Optional Recommended)
- Lists active device sessions (`id`, `deviceName`, `devicePlatform`, `lastUsedAt`, `isCurrent`) so users can revoke a lost phone from Settings.

---

## 5. Breaking-Change Assessment
- **Existing Phase 0–3 endpoints**: **0 breaking changes**.
- All new endpoints are strictly additive under `/api/v1/sync`, `/api/v1/imports`, and `/api/v1/users`.
- One middleware change to note: global/per-user rate limiting (`120 req/min`) and stricter auth default (`10–15 req/15 min`) must keep `authRateLimitMax` override in `AppOptions` so existing integration tests remain green.

