# RupeeLedger — Security Hardening Plan (Phase 6)

**Status**: `ARCHITECTURE SPECIFICATION — AWAITING APPROVAL`
**Builds On**: Existing `docs/SECURITY.md` and Phase 1–3 implemented controls.

---

## 1. Confirmed Existing Security Controls (Phases 0–3)

| Area | Implemented Control | Location |
| :--- | :--- | :--- |
| Password hashing | `argon2` (Argon2id) | `apps/api/src/modules/auth/` |
| Access tokens | HS256 JWT (`jose`) with `sub` (`userId`), `sid` (`sessionId`), 15m default TTL | `auth.service.ts`, `middleware/auth.ts` |
| Session revocation | `requireAuth` checks `Session.revokedAt IS NULL` and `expiresAt > NOW()` in PostgreSQL | `apps/api/src/middleware/auth.ts` |
| Refresh rotation & replay detection | `RefreshTokenHistory` + `FOR UPDATE` lock; replay revokes session (`REFRESH_TOKEN_REUSE_DETECTED`) + writes `AuditLog` | `auth.repository.ts` |
| Auth rate limit | `express-rate-limit` on `/register`, `/login`, `/refresh` (default 30 req / 15 min) | `apps/api/src/modules/auth/auth.routes.ts` |
| HTTP headers & CORS | `helmet()`, `x-powered-by` disabled, allowlist CORS (`origin: !origin` allowed for native mobile) | `apps/api/src/app.ts` |
| Payload size | `express.json({ limit: "100kb" })` | `apps/api/src/app.ts` |
| Tenant isolation | `userId` derived strictly from JWT + PostgreSQL composite FKs `@@unique([userId, id])` on all tenant tables | `apps/api/prisma/schema.prisma` |
| Idempotency | `IdempotencyRecord` (`IN_PROGRESS`/`COMPLETED`) + `canonicalRequestHash` (`409` mismatch) | `ledger.service.ts` |
| Logging | `pino` structured logger | `apps/api/src/config/logger.ts` |
| Input validation | Zod schemas on body/params/query for all endpoints | `middleware/validate.ts`, `*.schema.ts` |

---

## 2. Hardening Gaps & Proposed Phase 6 Enhancements

| # | Gap / Risk | Proposed Hardening Action | Affected Files |
| :--- | :--- | :--- | :--- |
| 1 | Rate limiting exists **only** on `/auth/{register,login,refresh}` | Add global API rate limiter (`120 req/min` per authenticated `userId`, fallback IP) and stricter import limiter (`30 req/min` per `userId` on `/imports/*`). Tighten `/auth/login` & `/auth/register` default to `10–15 req / 15 min` keyed by IP + normalized email (when behind proxy, configure `app.set("trust proxy", 1)`). | `apps/api/src/app.ts`, `auth.routes.ts`, `imports.routes.ts` |
| 2 | No `GET /api/v1/users/me/export` | Implement streaming/structured JSON export covering all user tables (`BigInt` → string, exclude `passwordHash`, `refreshTokenHash`, `tokenHistory`). Add optional CSV transaction export with formula-injection neutralization (`=`, `+`, `-`, `@` prefixed with `'`). | `apps/api/src/modules/users/` (new) |
| 3 | No `DELETE /api/v1/users/me` | Because financial history uses `ON DELETE RESTRICT` and immutability triggers (`JournalEntry`, `JournalLine`, `CreditCardStatement`, `EmiInstallmentPayment`), resolve account deletion explicitly via password re-verification + controlled atomic deletion procedure (see §3 below). | `apps/api/src/modules/users/` + migration |
| 4 | Mobile `expo-secure-store` & SQLite lifecycle | Enforce full wipe of `expo-sqlite` + `expo-secure-store` on logout, `logout-all`, `TOKEN_REUSE_DETECTED`, and account deletion. Store local PIN hash only in SecureStore (never AsyncStorage or SQLite). | `apps/mobile/src/db/wipe.ts`, `auth-interceptor.ts` |
| 5 | Sensitive-data redaction audit | Verify `pino` redacts `req.headers.authorization`, `password`, `currentPassword`, `refreshToken`, `accessToken`, `rawSmsBody`, `csvContent`, `DATABASE_URL`, and `JWT_ACCESS_SECRET`. Verify error handler never leaks SQL/stack traces in `NODE_ENV=production`. | `apps/api/src/config/logger.ts`, `middleware/error-handler.ts` |
| 6 | Audit logging coverage | Extend `AuditLog` writes for Phase 4–6 sensitive events: `ACCOUNT_EXPORT_REQUESTED`, `ACCOUNT_DELETION_INITIATED`, `IMPORT_BATCH_COMMITTED`, `SMS_BATCH_STAGED`, `DEVICE_SESSION_REVOKED`. Ensure `AuditLog` contains metadata only (no secrets/raw SMS). | `users.service.ts`, `imports.service.ts` |
| 7 | Production TLS & secret validation | Ensure `env.ts` enforces HTTPS-only `CORS_ALLOWED_ORIGINS` warnings and non-default secrets in `production`. Document `sslmode=require` for Neon/Supabase PostgreSQL connections. Add Android `network_security_config.xml` permitting cleartext **only** for `__DEV__` builds. | `apps/api/src/config/env.ts`, `apps/mobile/app.config.ts` |
| 8 | Idempotency coverage on replayable endpoints | Audit every write endpoint used by mobile `sync_outbox` so missing `Idempotency-Key` support cannot cause duplicates during flaky networks. | Existing controllers/services (audit in Phase 4.1) |

---

## 3. Account Deletion Strategy (`DELETE /api/v1/users/me`)

Because RupeeLedger enforces **database-level immutability triggers** on `JournalEntry`, `JournalLine`, `CreditCardStatement`, and `EmiInstallmentPayment` plus **`ON DELETE RESTRICT`** on user-owned financial history, `DELETE FROM "User"` fails by design.

### Recommended Controlled Option (Requires Approval)
**Hard Purge via Transaction-Scoped Session Flag (Recommended for Personal Finance Privacy)**
1. Require authenticated JWT + **current password confirmation** (Argon2id verify) + explicit confirmation phrase (`"DELETE MY ACCOUNT"`).
2. Inside a single PostgreSQL transaction:
   - Write final anonymized audit marker (or external stdout log without PII).
   - Set a transaction-local flag `SET LOCAL rupee_ledger.allow_user_purge = 'on'` (checked by immutability triggers **only** when purging a verified `userId`).
   - Delete child tables in strict dependency order scoped strictly to `WHERE "userId" = $1::uuid` (`ReminderDeviceCursor`, `Reminder`, `ImportCandidate`, `ImportBatch`, `SubscriptionPayment`, `Subscription`, `EmiInstallmentPayment`, `EmiInstallment`, `EmiPlan`, `Budget`, `NetWorthSnapshot`, `StatementCreditAllocation`, `StatementPaymentAllocation`, `CreditCardStatementLine`, `CreditCardStatement`, `SavingsGoalAllocation`, `SavingsGoal`, `JournalLine`, `JournalEntry`, `BankAccount`, `CreditCard`, `Category`, `LedgerAccount`, `IdempotencyRecord`, `AuditLog`, `RefreshTokenHistory`, `Session`, `User`).
   - Commit (automatically resets `SET LOCAL`).
3. Preserves full immutability protection for **every** normal API request and accidental SQL `DELETE`, while still delivering genuine right-to-be-forgotten deletion.

*(Alternative: Anonymization — replace email/name/password, revoke all sessions, delete non-ledger rows, retain orphaned ledger rows. Less ideal for privacy/zero-cost DB storage cleanup.)*

---

## 4. Security Verification Checklist
- [ ] Cross-tenant IDOR tests on every new endpoint (`/sync/*`, `/imports/*`, `/users/me/*`).
- [ ] Auth brute-force / rate-limit tests (`429 RATE_LIMIT_EXCEEDED`).
- [ ] CSV upload > 2 MB rejected (`413`), malformed CSV rejected (`400`), formula-injection characters escaped on export.
- [ ] Zero raw SMS bodies accepted or logged by backend schemas (`zod` `.strict()` where appropriate on SMS batch payloads).
- [ ] `playstore` APK manifest inspected with `aapt` / Gradle merged manifest for zero SMS/notification permissions.
- [ ] Dependency vulnerability scan (`pnpm audit --prod`) reviewed prior to release.
- [ ] Production error response audit (zero stack traces, zero SQL strings).

