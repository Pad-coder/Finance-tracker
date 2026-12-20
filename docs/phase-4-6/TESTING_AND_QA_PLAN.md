# RupeeLedger — Testing & QA Plan (Phases 4–6)

**Status**: `ARCHITECTURE SPECIFICATION — AWAITING APPROVAL`
**Current Verified Baseline**: 20 test files, **79/79 passing** (`packages/shared`: 25, `apps/api`: 54) against native PostgreSQL 16.16.

---

## 1. Test Pyramid (Zero-Cost Tooling Only)

| Layer | Tooling | Target Scope |
| :--- | :--- | :--- |
| Shared Unit Tests | Vitest (`packages/shared`) | Money/paise math, billing cycles, EMI amortization, recurrence, **new SMS parser corpus (50+ fixtures)**, **CSV parser & formula sanitizer**, `dedupHash` canonicalizer |
| Backend Integration Tests | Vitest + Supertest + PostgreSQL 16 (`rupee_ledger_test`) | Existing 54 tests + **Phase 4 `/sync/pull`**, **Phase 5 `imports` (3-stage dedup, CSV, isolation)**, **Phase 6 `users` (export, controlled delete, global rate limits)** |
| Mobile Unit & Sync Tests | Jest (`jest-expo`) + React Native Testing Library (RNTL) | Single-flight auth refresh mutex, `sync_outbox` FIFO/retry/backoff/conflict/dependency remapping, SQLite wipe-on-logout, `MoneyText` formatting, screen state transitions |
| Android E2E Smoke Tests | Maestro (free OSS CLI) on Android Emulator / Device | Login → Offline quick-add expense → Reconnect sync (zero dupes) → Card purchase/bill pay → Budget/Analytics view → Paste SMS / CSV import → Logout wipe |
| Static & Build Gates | Prettier, ESLint, `tsc --noEmit`, `tsc` build, `pnpm audit` | Every workspace package (`shared`, `api`, `mobile`) |

---

## 2. Phase 4 Test Matrix

### Backend Sync Tests (`apps/api/tests/sync.test.ts`)
- Initial full pull (`cursors = null`) returns all tenant-scoped entities with consistent `nextCursor`.
- Incremental pull with `(updatedAt, id)` tie-breaker handles multiple rows sharing the exact same millisecond without skipping or duplicating rows.
- Archived accounts/cards/categories/budgets appear in delta pull with `isArchived: true`.
- Pagination (`limit`, `hasMore`) across > 200 entries.
- Multi-tenant isolation: User A never receives User B's rows in any entity slice.
- `Idempotency-Key` header replay across every outbox-eligible write endpoint returns identical response with zero duplicate `JournalEntry`.

### Mobile & Offline Sync Tests (`apps/mobile/tests/`)
- **Single-flight refresh**: 5 parallel `401` responses trigger **exactly 1** `POST /auth/refresh` call and all 5 retry with the new token (zero false `TOKEN_REUSE_DETECTED`).
- **Offline outbox survival**: Queued mutation persists in SQLite across simulated app restart and replays once on reconnect.
- **Retry/timeout safety**: Simulated timeout after server commit retries with same `clientMutationId` → single ledger posting.
- **Conflict surfacing**: `422 CREDIT_LIMIT_EXCEEDED` marks row `CONFLICT` without blocking unrelated later sync reads or silently dropping the row.
- **Dependent mutation remapping**: Offline Create Account → Offline Expense on temp account ID remaps to canonical server ID on push.
- **BigInt paise precision**: `"900000000000001"` round-trips through SQLite `TEXT` → React render with zero float rounding.
- **Logout wipe**: Unsynced warning shown; confirming wipes all SQLite tables & SecureStore keys.
- **Reminders reconciliation**: Syncs > 500 inactive reminders via `ReminderDeviceCursor` and only sends ack after local cancellation succeeds.

---

## 3. Phase 5 Test Matrix

### Shared SMS Parser Corpus (`packages/shared/tests/sms-parser.test.ts`)
Minimum **50 realistic Indian fixtures** covering:
- **Banks**: HDFC, ICICI, SBI, Axis, Kotak, Amex, generic UPI.
- **Transaction types**: debit/UPI, credit/salary, credit-card spend, refund/reversal, card bill payment (`CC_PAYMENT`), EMI/statement informational alerts.
- **Negative / filter cases**: OTPs (`OTP`, `one time password`, `do not share`), login alerts, CVV/MPIN, promotional limit offers, declined/failed payments, personal phone numbers.
- **Money precision**: `Rs. 1,24,500.50` → `12450050n`, `INR 0.01` → `1n`, `₹999` → `99900n`, no `parseFloat`.
- **Determinism**: Repeated parsing yields identical `buildDedupCanonicalString` output.

### Backend Imports Tests (`apps/api/tests/imports.test.ts`)
- Exact UTR match skipped as `DUPLICATE_EXACT`.
- Identical `dedupHash` batch retry is 100% idempotent (DB unique constraint).
- Cross-source ±48h fuzzy match staged as `POSSIBLE_DUPLICATE` with `suspectedDuplicateOfId`.
- Confirming a candidate posts atomically via `LedgerService` / `CreditCardsService` and sets `status = POSTED`.
- Confirming a `POSSIBLE_DUPLICATE` via Merge/Link attaches `referenceNumber` without double-posting.
- CSV preview validates > 2 MB rejection, malformed rows, Indian decimal strings, bank presets, and formula-injection neutralization.
- Cross-user isolation: User A cannot view, confirm, link, or reject User B's `ImportCandidate` or `ImportBatch`.
- Payload guard: Reject unexpected `rawSmsBody` fields in SMS batch requests.

### Android Sideload Verification (Manual / Emulator)
- `adb emu sms send` test script covering 10+ bank templates on `sideload` debug APK.
- Gradle merged `AndroidManifest.xml` check on `playstore` variant confirming zero `READ_SMS` / `RECEIVE_SMS` / `NotificationListenerService`.

---

## 4. Phase 6 Performance, Index & QA Checks

### PostgreSQL `EXPLAIN ANALYZE` Index Review
Run against a seeded dataset (10,000+ `JournalEntry` rows, 2,000+ `ImportCandidate` rows):
1. Sync pull cursor queries: verify index scans on `(userId, updatedAt, id)` / `(userId, createdAt, id)` (add composite indexes if sequential scans dominate).
2. Import dedup lookups: verify index scans on `(userId, referenceNumber)`, `(userId, dedupHash)`, and fuzzy `(userId, occurredAt)` window.
3. Analytics & Net Worth queries (existing baseline verified < 5,000 ms for 5,000 tx).
4. `DELETE /users/me` purge timing and foreign-key safety.

### Backup & Restore Drill
- Run `pg_dump` (custom compressed format) → restore into a clean scratch DB → run `prisma migrate status` + `POST /api/v1/ledger/reconcile` for every seeded user and verify `0` discrepancies.

### Existing Warning Cleanup Opportunity
- Investigate the non-blocking `pg` deprecation warning observed in `apps/api` tests (`Calling client.query() when the client is already executing a query is deprecated`) before production release.

