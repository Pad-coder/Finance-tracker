# RupeeLedger — Master Implementation Plan (Phases 4–6)

**Status**: `ARCHITECTURE SPECIFICATION — AWAITING APPROVAL`
**Repository**: `https://github.com/Pad-coder/Finance-tracker`
**Working Branch**: `work/phases-4-6-delivery` (branched from `main` commit `03beb86`)
**Baseline**: Phases 0–3 implemented and verified (`79/79` tests passing across `packages/shared` and `apps/api`; 8 Prisma migrations applied on PostgreSQL 16.16).

> **Scope Rule**: This document and its siblings under `docs/phase-4-6/` are architecture and delivery specifications only. No source code, Prisma schema, migration, or configuration changes are made until explicit approval.

---

## 1. Confirmed Baseline (Phases 0–3) vs Proposed Work (Phases 4–6)

### Confirmed Existing Implementation
| Package / Module | Location | Key Status |
| :--- | :--- | :--- |
| Monorepo root | `package.json`, `pnpm-workspace.yaml` | Node `>=22.18.0`, pnpm `>=10.0.0`, TypeScript `^5.7.3`, Prettier `^3.4.2` |
| Shared library | `packages/shared` (`@rupee-ledger/shared`) | `money/paise.ts`, `money/schemas.ts`, `constants/finance.ts`, `types/date.ts`, `credit-cards/billing-cycle.ts`, `emis/amortization.ts`, `subscriptions/recurrence.ts` (25 tests passing) |
| API runtime | `apps/api` (`@rupee-ledger/api`) | Express 5.1, Prisma 7 + `@prisma/adapter-pg`, `pg` 8.14 (`options: "-c TimeZone=UTC"`), `argon2`, `jose` (HS256), `helmet`, `cors`, `express-rate-limit`, `pino`, `zod` |
| Implemented API modules | `apps/api/src/modules/*` | `auth`, `accounts`, `categories`, `savings-goals`, `ledger` (`/transactions` + `/ledger`), `credit-cards`, `budgets`, `emis` (incl. partial payments & F1 foreclosure), `subscriptions`, `reminders` (incl. `ReminderDeviceCursor` + `cancellationSeq`), `analytics` (dashboard, income, expenses, cash-flow, categories, budgets, net-worth, history, advisory-locked snapshots) |
| Database schema | `apps/api/prisma/schema.prisma` | 26 models across 8 migrations (`User`, `Session`, `RefreshTokenHistory`, `LedgerAccount`, `JournalEntry`, `JournalLine`, `BankAccount`, `CreditCard`, `CreditCardStatement`, `CreditCardStatementLine`, `StatementPaymentAllocation`, `StatementCreditAllocation`, `SavingsGoal`, `SavingsGoalAllocation`, `Category`, `IdempotencyRecord`, `AuditLog`, `Budget`, `EmiPlan`, `EmiInstallment`, `EmiInstallmentPayment`, `Subscription`, `SubscriptionPayment`, `Reminder`, `ReminderDeviceCursor`, `NetWorthSnapshot`) |
| Test suite | `packages/shared/tests/`, `apps/api/tests/` | 20 test files, 79/79 passing (25 shared + 54 API integration) |

### Proposed New Work (Phases 4–6)
| Phase | Focus | Primary New Packages / Modules |
| :--- | :--- | :--- |
| **Phase 4** | Mobile App MVP & Offline-First Synchronization | `apps/mobile` (Expo RN + TypeScript + Expo Router + TanStack Query + Zustand + `expo-sqlite` + `expo-secure-store`), backend `apps/api/src/modules/sync/` (`/api/v1/sync/pull`, `/api/v1/sync/push` or outbox replay) |
| **Phase 5** | SMS Integration, Share Sheet & CSV Import | `packages/shared/src/sms-parser/`, `packages/shared/src/csv/`, `apps/api/src/modules/imports/`, mobile flavor-gated Android SMS listener (`APP_VARIANT=sideload`), Share Sheet & CSV picker (`playstore` + `sideload` + iOS alternatives) |
| **Phase 6** | Security Hardening, Testing & Deployment Prep | `apps/api/src/modules/users/` (`GET /users/me/export`, `DELETE /users/me`), API-wide rate limiting & audit log review, mobile/sync/E2E test suites, `Dockerfile`, backup/restore scripts, free-tier & local/Tailscale deployment runbooks |

---

## 2. Document Map

| # | Document | Purpose |
| :--- | :--- | :--- |
| 1 | [MASTER_IMPLEMENTATION_PLAN.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/MASTER_IMPLEMENTATION_PLAN.md) | Overall scope, sequence, risks, exit criteria |
| 2 | [MOBILE_ARCHITECTURE.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/MOBILE_ARCHITECTURE.md) | Expo app structure, navigation, state, screens, theming |
| 3 | [OFFLINE_SYNC_SPECIFICATION.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/OFFLINE_SYNC_SPECIFICATION.md) | SQLite cache, `sync_outbox`, pull/push contracts, conflict safety |
| 4 | [SMS_AND_IMPORT_ARCHITECTURE.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/SMS_AND_IMPORT_ARCHITECTURE.md) | On-device SMS parser, bank rules, OTP filter, CSV, Share Sheet, Play policies |
| 5 | [SECURITY_HARDENING_PLAN.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/SECURITY_HARDENING_PLAN.md) | Auth, tenant isolation, rate limits, secure storage, audit, export/delete |
| 6 | [TESTING_AND_QA_PLAN.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/TESTING_AND_QA_PLAN.md) | API, mobile, sync, SMS corpus, Maestro E2E, performance & index review |
| 7 | [DEPLOYMENT_PLAN.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/DEPLOYMENT_PLAN.md) | Local/Tailscale primary, free-tier cloud evaluation, backups, Dockerfile |
| 8 | [API_CHANGE_SPECIFICATION.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/API_CHANGE_SPECIFICATION.md) | Proposed additive endpoints (`/sync`, `/imports`, `/users/me`, etc.) |
| 9 | [DATABASE_CHANGE_SPECIFICATION.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/DATABASE_CHANGE_SPECIFICATION.md) | Proposed Prisma models, enums, composite FKs, constraints & indexes |
| 10 | [IMPLEMENTATION_CHECKLIST.md](file:///d:/My%20Projects/Finance%20tracker/docs/phase-4-6/IMPLEMENTATION_CHECKLIST.md) | Step-by-step execution checklist with verification gates |

---

## 3. Recommended Implementation Sequence

```mermaid
flowchart LR
    P4A["4.1 Backend Sync\n(/sync/pull + audit)"] --> P4B["4.2 Expo App Scaffold\n(Auth + SecureStore + Router)"]
    P4B --> P4C["4.3 SQLite Cache &\nsync_outbox Engine"]
    P4C --> P4D["4.4 Core MVP Screens\n(Dashboard, Tx, Accounts, Cards)"]
    P4D --> P4E["4.5 Secondary Screens\n(Budgets, Analytics, EMIs, Subs, Reminders, Settings)"]
    P4E --> P5A["5.1 Shared SMS Parser\n& CSV Validator"]
    P5A --> P5B["5.2 Backend Imports Module\n(ImportCandidate + Batch/CSV)"]
    P5B --> P5C["5.3 Mobile Share Sheet,\nPaste SMS & CSV Import"]
    P5C --> P5D["5.4 Sideload Native SMS\nConfig Plugin (Android)"]
    P5D --> P6A["6.1 Security Hardening,\nExport & Account Deletion"]
    P6A --> P6B["6.2 Full Test Suites &\nMaestro Android E2E"]
    P6B --> P6C["6.3 Docker, Backups &\nDeployment Runbooks"]
```

### Strict Ordering Dependencies
1. **Backend `/sync/pull` before mobile offline cache**: Mobile needs canonical incremental cursor semantics (`updatedAt` + `id` tie-breaker) and `ReminderDeviceCursor` integration before building `expo-sqlite` reconciliation.
2. **Idempotency key support audit before `sync_outbox` push**: Every existing financial write endpoint must accept/verify `Idempotency-Key` header (or body `idempotencyKey`) consistently before offline mutations replay against it.
3. **Shared SMS/CSV parser before backend `imports` module**: Ensures identical `dedupHash` calculation on device and server.
4. **Tier 1 ingestion (Share Sheet + Paste + CSV) before Tier 2 (native SMS `sideload` plugin)**: Guarantees Play Store compliance and iOS parity first.
5. **Account deletion & data export (`Phase 6.1`) after `ImportCandidate` & `ImportBatch` tables exist (`Phase 5.2`)**: So `DELETE /users/me` and `GET /users/me/export` cover all tables cleanly in one pass.

---

## 4. Measurable Exit Criteria

### Phase 4 Exit Criteria
- Mobile app builds and runs in an Android emulator/device dev client with TypeScript strict mode, ESLint, and Prettier passing.
- Auth persists across app restarts via `expo-secure-store`; silent refresh rotation works under concurrent requests (single-flight lock); logout wipes local SQLite tables and SecureStore keys.
- All core screens (Dashboard, Transactions, Accounts, Credit Cards & Statements, Budgets, Analytics & Net Worth, EMIs, Subscriptions, Reminders, Profile & Settings) load from local SQLite when offline.
- Offline transactions queue in `sync_outbox`, survive app kill/restart, replay sequentially with `Idempotency-Key` on reconnect, and produce **zero duplicate** `JournalEntry` rows even under forced retry/timeout.
- `ReminderDeviceCursor` acknowledgements keep local `expo-notifications` reconciled across >500 inactive reminders.
- Automated tests pass: backend sync tests + mobile unit/sync tests + existing 79/79 baseline.

### Phase 5 Exit Criteria
- `packages/shared/src/sms-parser/` passes >= 50 Indian bank/UPI/card SMS fixtures (including OTP rejection, declined tx filtering, decimal paise accuracy without `parseFloat`, and DLT sender matching).
- Backend `imports` module passes 3-stage deduplication tests (exact UTR, `dedupHash` uniqueness, ±48h fuzzy duplicate staging) and multi-tenant isolation tests.
- No raw SMS inbox contents are uploaded to the backend; only minimal structured fields leave the device.
- Share Sheet, Paste SMS, and CSV preview/commit work in both `playstore` and `sideload` Android variants (plus CSV/Share/Manual on iOS).
- `playstore` APK `AndroidManifest.xml` inspection confirms **zero** `READ_SMS` / `RECEIVE_SMS` permissions.

### Phase 6 Exit Criteria
- Global/per-route rate limits, payload limits (100 KB JSON, 2 MB CSV), log redaction, and CSV formula-injection escaping are verified by automated tests.
- `GET /api/v1/users/me/export` exports complete portable JSON/CSV covering every user-owned table (with BigInt serialized as strings); `DELETE /api/v1/users/me` cleanly deletes all user data despite `ON DELETE RESTRICT` financial history triggers (documented controlled deletion path or soft-tombstone/admin purge).
- PostgreSQL `EXPLAIN ANALYZE` review confirms indexed lookups for sync, imports, ledger history, and analytics.
- Production `Dockerfile`, `docker-compose.yml`, automated `pg_dump` backup + restore drill, and local/Tailscale + optional free-tier deployment guides are verified end-to-end.
- Zero critical/high findings in security review; all API, mobile, sync, and Android E2E smoke tests pass.

---

## 5. Key Risks & Architectural Decisions Required Before Coding

| Risk / Decision | Impact | Recommendation |
| :--- | :--- | :--- |
| **`ON DELETE RESTRICT` on financial tables vs `DELETE /users/me`** | `User` deletion cannot simply `CASCADE` because `JournalEntry`/`BankAccount`/etc. use `ON DELETE RESTRICT` and immutability triggers block `DELETE` on posted journal entries. | Decide between (a) controlled `SECURITY DEFINER` / session-flagged deletion procedure for user-initiated GDPR/privacy erase inside a single transaction, or (b) account anonymization + credential wipe + hard deletion of non-ledger staging/session rows. Detailed in `SECURITY_HARDENING_PLAN.md` and `DATABASE_CHANGE_SPECIFICATION.md`. |
| **Idempotency key acceptance on all write endpoints** | Offline replay requires deterministic idempotency across `transactions`, `credit-cards`, `emis`, `subscriptions`, `budgets`, `accounts`, `reminders`. | Audit each existing controller/schema before Phase 4.3; add uniform `Idempotency-Key` header support where missing (additive, non-breaking). |
| **`apps/mobile` Node/React Native version compatibility** | Workspace root uses pnpm `>=10.0.0`, TypeScript `^5.7.3`, Zod `^3.24.2`; Expo SDK versions update frequently and have strict React/RN/pnpm hoisting rules (`node-linker=hoisted` or `.npmrc` settings). | Verify current Expo SDK compatibility with pnpm workspaces before scaffolding `apps/mobile` so Metro resolves `@rupee-ledger/shared` cleanly. |
| **Unencrypted `expo-sqlite` on device** | Standard `expo-sqlite` is plaintext inside app sandbox (protected by Android FBE, not SQLCipher). | Enforce wipe-on-logout, optional biometric/PIN lock (`expo-local-authentication` + `expo-secure-store`), and document SQLCipher trade-offs (native build requirement). |
| **Free-tier PaaS cold starts & DB limits** | Render sleeps after 15m (30–50s wake-up); Neon Free limits CU-hours/storage; Supabase pauses after 7 days idle. | Primary recommendation remains local/self-hosted + Tailscale. Mobile app uses offline-first SQLite + 60s retry timeout with cold-start UX indicator. |
