# Security & Privacy Architecture — RupeeLedger

## 1. Threat Model & Security Goals

RupeeLedger handles sensitive personal financial ledgers (bank balances, credit card limits, transaction histories, and optionally SMS-derived alerts). Even at ₹0 hosting cost, it enforces production-grade security boundaries:

1. **Strict Multi-User Isolation (Zero Cross-Tenant Leakage)**: User A must never read, infer, mutate, or collide with User B's accounts, transactions, or import candidates—even under IDOR (Insecure Direct Object Reference) attempts.
2. **Credential & Token Safety**: Passwords hashed with Argon2id; tokens stored in Android Keystore via `expo-secure-store`; short-lived access tokens with refresh token rotation & reuse detection.
3. **SMS & OTP Privacy-by-Design**: OTPs and personal chat SMS must be filtered out **before** any parsing or persistence; raw SMS bodies stay on the Android device by default.
4. **Zero Cost, Zero Third-Party Trackers**: No analytics SDKs, crash-dump PII leaks, or ad networks.

---

## 2. Authentication & Session Security

```mermaid
sequenceDiagram
    participant M as Mobile App (SecureStore)
    participant A as Auth Module (Express)
    participant DB as PostgreSQL (Session)

    M->>A: POST /auth/login (email, password)
    A->>A: Verify Argon2id hash (constant-time)
    A->>DB: Store SHA-256(refreshToken), expiresAt (+30d)
    A-->>M: accessToken (15m JWT) + refreshToken (opaque 256-bit)
    M->>M: Save tokens in expo-secure-store (Android Keystore)

    Note over M,A: Access token expires after 15 minutes
    M->>A: POST /auth/refresh (refreshToken)
    A->>DB: Lookup SHA-256(refreshToken)
    alt Token valid & not revoked
        A->>DB: Revoke old token, issue new rotated refreshToken
        A-->>M: New accessToken + new refreshToken
    else Token already revoked (Reuse Attack!)
        A->>DB: Revoke ALL sessions for this userId
        A-->>M: 401 TOKEN_REUSE_DETECTED
    end
```

### Key Controls
- **Password Hashing**: `argon2` (Argon2id, `memoryCost: 19456` KiB / 19 MB, `timeCost: 2`, `parallelism: 1` — tuned to OWASP minimum recommendations while fitting comfortably inside 512 MB free-tier API containers!).
- **Access Tokens**: JWT signed with `HS256` (256-bit random `JWT_SECRET` from env) with `exp: 15m`, `sub: userId`, `sid: sessionId`.
- **Refresh Tokens**: Cryptographically random 32-byte base64url strings (`crypto.randomBytes(32)`). Only the `SHA-256` digest is stored in `Session.refreshTokenHash`.
- **Local App Lock (Mobile)**: Optional biometric (`expo-local-authentication`) or 6-digit app PIN (hashed locally in `expo-secure-store`) before unlocking the dashboard.

---

## 3. Multi-User Data Isolation (Defense in Depth)

1. **Identity Derivation**: `req.userId` is derived **exclusively** from the verified JWT `sub` claim in `requireAuth` middleware. Request bodies, query params, and path params are never trusted for ownership.
2. **Scoped Repository Pattern**: Every Prisma repository method accepts `userId: string` as its mandatory first argument and injects `where: { userId, ... }` on every `findMany`, `findFirst`, `updateMany`, and `deleteMany`.
   - For single-record lookups by `:id`, queries use `findFirst({ where: { id, userId } })` and return `404 NOT_FOUND` (not `403`, preventing resource ID enumeration).
3. **Cross-Entity Foreign Key Validation**: When posting a transaction referencing `bankAccountId`, `creditCardId`, and `categoryId`, the service verifies inside the DB transaction that **all referenced IDs belong to `req.userId`**.
4. **PostgreSQL Row-Level Security (RLS) Consideration**:
   - In a standard Prisma + `pg.Pool` connection setup, RLS requires setting `SET LOCAL app.current_user_id = ...` per transaction. This adds boilerplate with PgBouncer/Neon transaction pooling.
   - **Decision**: Enforce isolation strictly in the typed Repository + Service layer and validate with automated cross-tenant IDOR integration tests on every endpoint; optionally layer PostgreSQL RLS in a future hardening phase if direct DB access is ever exposed.

---

## 4. API & Input Hardening

- **HTTP Security Headers**: `helmet()` configured with strict defaults; API serves JSON only (`X-Content-Type-Options: nosniff`).
- **Payload & Memory Caps**:
  - `express.json({ limit: '100kb' })` prevents memory exhaustion on 512 MB free-tier instances.
  - CSV upload (`POST /imports/csv/preview`) capped at `2 MB`, parsed in-memory via streaming parser (`csv-parse`), and sanitized against **CSV Formula Injection** (`=`, `+`, `-`, `@` prefixes stripped/escaped on export).
- **Rate Limiting** (`express-rate-limit` — zero-cost):
  - `/auth/login`, `/auth/register`, `/auth/refresh`: max 10 requests / 15 min per IP + email key.
  - `/imports/csv/*`, `/imports/sms/batch`: max 30 requests / min per `userId`.
  - General API: max 120 requests / min per `userId`.
- **SQL Injection Prevention**: 100% parameterized Prisma ORM queries; any raw `FOR UPDATE` locking query uses tagged template `Prisma.sql` with bound `$1`/`$2` parameters only—never string interpolation.
- **No Sensitive Data in Logs**: Structured JSON logger (`pino`) redacts `authorization`, `password`, `refreshToken`, `accountNumber`, and `rawSmsBody`.

---

## 5. Transport & Mobile Storage Security

- **Transport (TLS)**:
  - Cloud deployment (Neon + Render/Koyeb): Mandatory HTTPS/TLS 1.2+ and `sslmode=require` on PostgreSQL connections.
  - Self-hosted LAN: Use **Tailscale** (free WireGuard encrypted mesh) or local reverse proxy (Caddy with internal/Let's Encrypt TLS) rather than cleartext HTTP over public Wi-Fi.
  - Cleartext HTTP (`http://10.0.2.2` or `http://192.168.x.x`) allowed **only** in `__DEV__` builds via conditional Android network security config.
- **Mobile Storage**:
  - `expo-secure-store` (backed by Android Keystore AES encryption) stores `accessToken`, `refreshToken`, and local PIN hash.
  - `expo-sqlite` stores cached balances and transaction summaries. *Note*: Standard `expo-sqlite` is not SQLCipher-encrypted by default; if device-level encryption beyond Android's default File-Based Encryption (FBE) is required, users enable Android device lock + RupeeLedger biometric lock, and clear SQLite cache on logout (`logout()` wipes all local SQLite tables + SecureStore keys).

---

## 6. SMS & Financial Privacy Safeguards

1. **Strict OTP / Auth Filter**: Before any regex matches an amount, any SMS containing OTP keywords (`otp`, `one time password`, `verification code`, `cvv`, `mpin`, `upi pin`, `do not share`) is **immediately discarded** in memory on-device.
2. **Zero Raw SMS Cloud Upload**: Only parsed structured fields (`amountPaise`, `last4`, `merchant`, `referenceNumber`, `occurredAt`, `senderId`, `dedupHash`) are synced to the backend.
3. **Right to Export & Delete**: `GET /users/me/export` generates a complete portable JSON archive; `DELETE /users/me` cascades deletion across all PostgreSQL tables and revokes all sessions.


---

## 7. Phase 1 Implemented Security Controls

- **Refresh Token Rotation & Replay Detection (`RefreshTokenHistory`)**: `AuthRepository.rotateRefreshToken` locks the active `Session` row `FOR UPDATE`, archives the presented SHA-256 hash in `RefreshTokenHistory`, and atomically writes the new hash. Replaying any previously rotated token immediately revokes the `Session` (`revokedReason = 'REFRESH_TOKEN_REUSE_DETECTED'`) and writes an `AuditLog` record.
- **Immediate Session Revocation Enforcement**: JWT access tokens carry `sid` (`sessionId`) alongside `sub` (`userId`). `createRequireAuth` verifies both the HS256 signature and that the `Session` row in PostgreSQL has `revokedAt IS NULL` and `expiresAt > NOW()`.
- **Database-Enforced Multi-Tenant Isolation**: Composite foreign keys (`@@unique([userId, id])` and `[userId, relatedId]` references) block cross-user references in PostgreSQL in addition to `userId`-scoped service/repository queries.
- **Atomic Idempotency (`IdempotencyRecord`)**: `INSERT ... ON CONFLICT ("userId", key) DO NOTHING` paired with `canonicalRequestHash` (`409 IDEMPOTENCY_CONFLICT` on payload mismatch) ensures network retries never double-post financial entries.
- **HTTP & Logging Hardening**: `helmet()`, allowlist `cors`, `express.json({ limit: '100kb' })`, `express-rate-limit` on auth routes, `pino` log redaction of authorization/password/token fields, and sanitized error responses without stack/SQL leaks.
