# RupeeLedger — Implementation Checklist (Phases 4–6)

**Status**: `ARCHITECTURE SPECIFICATION — AWAITING APPROVAL`
**Branch**: `work/phases-4-6-delivery` (never commit directly to `main`)

> Do **not** begin checking off implementation items until architecture approval is granted.

---

## Phase 4: Mobile App MVP & Offline-First Sync

### 4.1 Backend Sync Readiness — **COMPLETED (Awaiting Review)**
- [x] Audit every write endpoint for uniform `Idempotency-Key` header support (`transactions`, `credit-cards`, `emis`, `subscriptions`, `budgets`, `accounts`, `reminders`, `categories`, `savings-goals`).
- [x] Create incremental migration `20261220140000_phase4_sync_indexes` (cursor pagination indexes on `updatedAt`/`createdAt` + `id` and `SyncMetadata` singleton restore-generation row).
- [x] Implement `apps/api/src/modules/sync/` (`GET /api/v1/sync/pull` with Zod strict validation, `(updatedAt, id)` / `(createdAt, id)` tie-breaker, `snapshotAt` consistency/expiry, `restoreGenerationId` guard, tenant isolation).
- [x] Mount `/api/v1/sync` in `apps/api/src/app.ts`.
- [x] Add `apps/api/tests/sync.test.ts` (full pull, incremental pull, identical timestamps, snapshot consistency, concurrent writes, archived rows, entity filter, invalid/expired cursor, `limit > 500`, restore-generation mismatch, multi-tenant isolation, `Idempotency-Key` replay/conflict/concurrency).
- [x] Pass `format:check`, `lint`, `typecheck`, `build`, `test` (verified in Phase 4.1 completion report).

### 4.2 Expo App Scaffold & Auth — **COMPLETED (Awaiting Review)**
- [x] Verify current Expo SDK / RN / pnpm workspace compatibility before initializing `apps/mobile` (Expo SDK `58.1.4`, RN `0.88.2`, React `19.3.1`, pnpm `10.18.0`, Node `v24.6.0`).
- [x] Scaffold `apps/mobile` with TypeScript strict, Expo Router, `metro.config.js` wired to `@rupee-ledger/shared`.
- [x] Add `expo-secure-store`, `expo-local-authentication`, `@tanstack/react-query`, `zustand`, `expo-sqlite`, `@react-native-community/netinfo`, `expo-notifications`.
- [x] Implement `api/client.ts` (60s cold-start timeout, structured error mapping) and `api/auth-interceptor.ts` (single-flight refresh mutex).
- [x] Build `(auth)/login.tsx`, `(auth)/register.tsx`, and optional biometric unlock helper (`src/auth/biometrics.ts`; custom PIN intentionally deferred).
- [x] Unit test single-flight refresh under 5 concurrent `401` calls and full auth/SecureStore/rotation lifecycle (`apps/mobile/tests/auth.test.ts`).

### 4.3 Local SQLite Cache & Offline Sync Engine — **COMPLETED (Awaiting Review)**
- [x] Implement `src/db/client.ts` (WAL mode, FKs ON, concurrency-safe singleton), `src/db/schema/v1.ts` (composite `(user_id, id)` PKs, all money as `TEXT` paise strings, zero tokens), `src/db/migrations.ts` (transactional versioned runner), and `src/db/wipe.ts` (unsynced confirmation guard + user-scoped wipe + cache-clear-keeping-outbox).
- [x] Implement tenant-safe repositories (`sync-state.repo.ts`, `entities.repo.ts`, `outbox.repo.ts`).
- [x] Implement `src/sync/outbox.ts` (FIFO queue, lease claiming, exponential backoff with jitter, `429 Retry-After`, stale `IN_FLIGHT` recovery, explicit mutation-type ID remapping, transitive parent failure blocking).
- [x] Implement `src/sync/engine.ts` (push → pull with atomic page+cursor SQLite transactions → `SYNC_CURSOR_EXPIRED` & `SYNC_GENERATION_MISMATCH` recovery keeping pending outbox → `ReminderDeviceCursor` cancellation ack).
- [x] Implement `src/sync/conflict.ts` (structured error classifier distinguishing retryable vs permanent `409` codes, `400/403/404/422` conflicts without silent drops).
- [x] Add real SQLite 3.50.4 integration tests via Node 24 `node:sqlite` (`apps/mobile/tests/sqlite-and-sync.test.ts` — native Android dev-client SQLite runtime verification pending device build).

### 4.4 Core & Secondary MVP Screens — **COMPLETED (Awaiting Review)**
- [x] Theme tokens (light/dark), `MoneyText` (`en-IN` paise + privacy mask), `SectionCard`, `MetricRow`, `StatusBanner`, `BarChart` (`BigInt`-safe).
- [x] Dashboard (`(tabs)/index.tsx`) with Net Worth, liquid assets, card due, active EMI principal, monthly summary, privacy mask toggle, upcoming reminders, and pull-to-refresh sync.
- [x] Transactions list (`(tabs)/transactions.tsx`) + Quick Add modal (`add-transaction.tsx`: `Expense`, `Income`, `Transfer`, `Card Spend`, `Card Pay` using `parseInrStringToPaise` + durable offline `sync_outbox`).
- [x] Accounts, Credit Cards (available credit via `BigInt`), Recent Statements & Virtual Savings Goals (`(tabs)/accounts.tsx`).
- [x] Planning Hub (`(tabs)/planning.tsx`: Budgets, EMIs, Subscriptions).
- [x] Analytics & Net Worth History (`analytics.tsx`).
- [x] Reminders (`reminders.tsx`: Complete/Snooze/Dismiss + `expo-notifications` permission & cancellation hook).
- [x] Profile & Settings (`settings.tsx`: API URL, optional biometric check, sync queue/conflict inspector, safe Sign Out with unsynced confirmation guard).

---

## Phase 5: SMS Integration, Share Sheet & CSV Import

### 5.1 Shared SMS Parser & CSV Helpers — **COMPLETED (Awaiting Review)**
- [x] Implement `packages/shared/src/sms-parser/` (`SMS_PARSER_VERSION`, `otp-filter`, `amount-parser` with zero `parseFloat`, `buildDedupCanonicalString`, bank rules: HDFC/ICICI/SBI/Axis/Kotak/Amex/generic UPI, confidence scorer with explicit reasons).
- [x] Implement `packages/shared/src/csv/` (header normalization, 6 Indian bank presets, RFC-4180 line parser, Indian date/amount parsing, formula-injection sanitizer & export escaper, byte/row limits).
- [x] Add `packages/shared/tests/sms-parser.test.ts` (59 anonymized Indian SMS fixtures) and `packages/shared/tests/csv-utils.test.ts`.

### 5.2 Backend Imports Module — **COMPLETED (Awaiting Review)**
- [x] Create incremental migration `phase5_imports_and_candidates` (`ImportBatch`, `ImportCandidate`, enums, composite FKs, `CHECK` constraints, `JournalEntry` UTR/`occurredAt` indexes).
- [x] Update `apps/api/tests/helpers/test-db.ts` cleanup order.
- [x] Implement `apps/api/src/modules/imports/` (`sms/batch`, `csv/preview`, `csv/commit`, `batches`, `candidates`, `confirm`, `link`, `reject`).
- [x] Enforce strict Zod schema rejecting `rawSmsBody` and 2 MB CSV cap on `/csv/preview` (and `/csv/commit`) only.
- [x] Mount `/api/v1/imports` with `30 req/min` per-user rate limiter.
- [x] Add `apps/api/tests/imports.test.ts` (3-layer dedup, CSV validation, formula escaping, tenant isolation).

### 5.3 Tier 1 Ingestion (Play Store Safe & iOS Compatible) — **COMPLETED (Awaiting Review)**
- [x] Implement `more/imports.tsx` (review queue, batch history, status/source filters, bulk confirm/reject with partial failure summary, Merge/Link duplicate dialog).
- [x] Implement Paste-to-Parse SMS modal (`PasteSmsModal.tsx`: local `@rupee-ledger/shared` parsing, OTP/promo/declined/pending/informational filtering, warnings, zero raw SMS submission, state cleared on submit/close).
- [x] Implement CSV picker (`expo-document-picker`) + 2 MB size check + bank preset / custom mapping + preview/commit UI (`CsvImportModal.tsx`).
- [x] Implement Tier 1 Share Sheet / deep-link intake (`share-intent.ts` for `rupeeledger://import?...`; zero `READ_SMS` / `RECEIVE_SMS` permissions; native Android Dev Build `ACTION_SEND` & iOS Share Extension limitations documented).

### 5.4 Tier 2 Sideload Native SMS Module (Android Only)
- [ ] Configure `APP_VARIANT=playstore|sideload` in `apps/mobile/app.config.ts`.
- [ ] Create Expo Config Plugin adding `RECEIVE_SMS` / `READ_SMS` + Kotlin `SmsReceiver` & `SmsInboxScanner` **only** when `APP_VARIANT=sideload`.
- [ ] Build opt-in permission & privacy disclosure wizard + inbox backfill UI.
- [ ] Verify with `adb emu sms send` corpus on `sideload` APK.
- [ ] Verify merged `AndroidManifest.xml` of `playstore` APK contains **zero** SMS/Notification permissions.

---

## Phase 6: Security Hardening, Testing & Deployment Prep

### 6.1 Security Hardening, Export & Account Deletion
- [ ] Add global API rate limiter (`120 req/min` per userId/IP) and tighten auth defaults (preserving test override).
- [ ] Configure `trust proxy` guidance + `pino` redaction audit + production error response check.
- [ ] Implement `apps/api/src/modules/users/` (`GET /api/v1/users/me/export` JSON/CSV, `DELETE /api/v1/users/me`).
- [ ] Create incremental migration `phase6_controlled_user_purge_guard` (if hard purge approved).
- [ ] Add optional `GET /api/v1/auth/sessions` & `DELETE /api/v1/auth/sessions/:id` device management.
- [ ] Wire export, account deletion, and device management into mobile Settings.
- [ ] Add security/export/delete/rate-limit integration tests; run `pnpm audit --prod`.

### 6.2 QA, Performance & E2E
- [ ] Run PostgreSQL `EXPLAIN ANALYZE` review across sync, imports, ledger, and analytics on 10k+ entries.
- [ ] Investigate/resolve the non-blocking `pg` deprecation warning in `apps/api` tests.
- [ ] Execute Maestro Android E2E smoke tests (login, offline add, reconnect sync, card pay, CSV/paste SMS, logout wipe).
- [ ] Verify 100% pass rate across all workspace checks (`format:check`, `lint`, `typecheck`, `build`, `test`).

### 6.3 Deployment & Backup Readiness
- [ ] Create `apps/api/Dockerfile` (multi-stage, non-root user) and finalize production `docker-compose.yml`.
- [ ] Verify `apps/api/.env.example` documents every env var (no secrets committed).
- [ ] Add `pg_dump` backup script + restore verification script.
- [ ] Perform full backup → restore → `prisma migrate status` → `POST /api/v1/ledger/reconcile` drill.
- [ ] Finalize deployment guides (Local/Tailscale primary + optional free cloud caveats).

