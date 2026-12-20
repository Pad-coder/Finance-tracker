# RupeeLedger — Deployment & Hosting Plan (Phase 6)

**Status**: `ARCHITECTURE SPECIFICATION — AWAITING APPROVAL`
**Policy**: Zero-cost-first (`₹0` development and personal hosting). **No free hosting tier is guaranteed permanent**; vendors may change quotas, sleep policies, pricing, or card-verification requirements at any time.

---

## 1. Deployment Option Comparison (No Permanently Free Guarantees)

### Option A — Local / Self-Hosted + Tailscale (Recommended Primary)
| Component | Setup | Cost | Limitations / Operational Risks |
| :--- | :--- | :--- | :--- |
| PostgreSQL 16+ | Native Windows/Linux install (current dev uses native PG 16.16) OR Docker Compose | `₹0` | Host PC must stay powered on for remote sync; user owns disk health & backups. |
| Express API | Node 24 LTS (`apps/api/dist/server.js`) or Docker container | `₹0` | No cloud HA/SLA; restarts handled by OS service/Docker `restart: unless-stopped`. |
| Private Remote Access | **Tailscale** Personal Free plan (WireGuard encrypted mesh) or LAN IP | `₹0` (subject to Tailscale free plan terms) | Requires Tailscale app installed on Android device; avoid exposing PostgreSQL port `5432` to the public internet. |
| **Pros** | Zero cold starts, zero storage/CU-hour caps, full privacy, works offline-first seamlessly. | | |

### Option B — Optional Free-Tier Cloud Hosting
*(Verify current vendor pricing, quotas, and card requirements immediately before provisioning.)*

| Layer | Candidate Vendor | Known Free-Tier Constraints & Risks | Possible Hidden Costs / Triggers |
| :--- | :--- | :--- | :--- |
| **PostgreSQL** | **Neon Free** | Storage cap, monthly CU-hour compute cap, scales to zero after ~5 min idle (brief wake latency). | Exceeding CU-hours suspends DB until next month or requires paid upgrade; PITR retention window is short on free tier. |
| **PostgreSQL** | **Supabase Free** | ~500 MB DB cap; **pauses after ~7 days of zero traffic**; limited free projects. | Unpausing manually required if idle > 7 days; paid tier required for always-on/larger backups. |
| **PostgreSQL** | **Render Free Postgres** | **Expires/deleted after ~30 days** — **NOT recommended** for persistent personal finance data. | Data loss if not migrated/upgraded. |
| **API Runtime** | **Render Free Web Service** | ~512 MB RAM, sleeps after ~15 min idle (**30–50s cold start**), shared CPU, ephemeral filesystem. | Exceeding monthly instance hours or needing always-on/disk requires paid plan. |
| **API Runtime** | **Koyeb Free** | Small memory footprint (~512 MB), single free service limits, may require card verification. | Account/region availability varies; plan terms change frequently. |
| **VPS** | **Oracle Cloud Always Free** | Strong resources (ARM Ampere), always-on, full Docker control — **but** requires credit/debit card verification, strict signup checks, and idle reclamation risk. | Accidental non-free resource selection can incur billing; capacity shortages in some regions. |
| **Android Builds** | **EAS Build Free** | Monthly free Android build cap (e.g., 15/mo historically — verify live quota) + queue wait times. | Exceeding cap requires waiting for reset or paying. **Workaround**: Local Android Gradle builds (`./gradlew assembleRelease`) are `₹0` and unlimited. |

---

## 2. Production Docker & Build Artifacts (Proposed for Phase 6)

1. **`apps/api/Dockerfile`** (multi-stage, non-root `node` user):
   - Stage 1 (`deps` + `build`): `node:24-slim` + `pnpm`, installs workspace deps (`--frozen-lockfile`), builds `@rupee-ledger/shared`, generates Prisma Client (`prisma generate`), builds `@rupee-ledger/api`.
   - Stage 2 (`runner`): copies production artifacts, runs `node dist/server.js` as non-root user.
   - Startup does **not** run destructive migrations; run `pnpm --filter @rupee-ledger/api prisma:migrate:deploy` explicitly as a release step.
2. **Updated `docker-compose.yml` (production profile / local self-host)**:
   - Services: `postgres:16-alpine` (named persistent volume + healthcheck) + `api` (depends on healthy DB, port bound to `127.0.0.1` or Tailscale interface).
   - Note: Native Windows PostgreSQL 16.16 remains fully supported without Docker for development.
3. **Environment Variables (`apps/api/.env.example` check)**:
   - Required by existing `apps/api/src/config/env.ts`: `NODE_ENV`, `PORT`, `DATABASE_URL`, `JWT_ACCESS_SECRET` (min 32 chars, cryptographically random), `JWT_ACCESS_TTL_SECONDS`, `REFRESH_TOKEN_TTL_DAYS`, `CORS_ALLOWED_ORIGINS`.
   - Verify `DATABASE_URL` includes `?sslmode=require` on cloud PostgreSQL.

---

## 3. Backup & Disaster Recovery Plan (Zero Cost)

1. **Automated Logical Backups (`pg_dump`)**:
   - Daily compressed backup: `pg_dump -Fc -f rupee_ledger_YYYY-MM-DD.dump "$DATABASE_URL"`.
   - Retention: 7 daily + 4 weekly + 3 monthly local backups; optional encrypted copy (`gpg` / `age`) to personal cloud storage (e.g., Google Drive).
2. **Backup Integrity Verification**:
   - Monthly automated/manual restore test into a temporary database (`pg_restore --clean --if-exists -d rupee_ledger_restore_test`).
   - Run `prisma migrate status` and `POST /api/v1/ledger/reconcile` for test user(s) to confirm zero ledger drift.
3. **Recovery Procedure**:
   - Provision fresh PostgreSQL 16+.
   - Restore `.dump` via `pg_restore`.
   - Verify `prisma migrate status` matches current `apps/api/prisma/migrations/`.
   - Start API, verify `GET /health`, and verify mobile sync reconnects seamlessly (existing `sync_state` cursors remain valid).
   - Document RPO (up to 24h with daily dumps) and RTO (< 30 min on local/cloud).

---

## 4. Operational Monitoring (Zero Cost)
- Structured JSON logs via `pino` to stdout/journal/Docker logs (zero paid APM).
- `GET /health` already verifies PostgreSQL connectivity (`SELECT 1`).
- Optional free uptime ping (e.g., external HTTP monitor) **only** if keeping a service warm does not violate vendor free-tier rules or burn Neon CU-hours.
- For free-tier cloud with Neon/Supabase, **avoid aggressive keep-alive pings** so you do not exhaust monthly CU-hours.

