# Architecture & Technology Decisions (ADRs) — RupeeLedger

> All dependency versions and free-tier constraints below were verified as of December 2026. No proprietary paid services are required; local-first Docker development works 100% independently of any cloud provider.

---

## ADR-01: Modular Monolith (Node.js 24 LTS + Express 5) vs Microservices / Serverless
- **Decision**: **Modular Monolith** using **Node.js 24 LTS** + **Express 5** + **TypeScript**.
- **Rationale**:
  - Express 5 natively handles async route errors cleanly without wrapper boilerplate.
  - Double-entry ledger postings, statement allocations, and EMI updates require single-DB ACID transactions.
  - Fits inside a 512 MB RAM free-tier container (Render/Koyeb) or a lightweight local Docker container with minimal memory footprint.
- **Rejected**: Microservices (unnecessary network/infra cost), Pure Serverless Functions (cold-start + DB connection pool exhaustion + Express portability loss).

## ADR-02: PostgreSQL 16+ with Prisma 7 (`@prisma/adapter-pg`)
- **Decision**: **PostgreSQL 16+** via **Prisma ORM 7** (`prisma.config.ts` + `@prisma/adapter-pg` + `pg.Pool`).
- **Compatibility Note**: Prisma 7 moved datasource URLs out of `schema.prisma` into `prisma.config.ts` and requires explicit driver adapters (`@prisma/adapter-pg`) for PostgreSQL. Requires Node.js 22.18+ or 24.11+ LTS. *(Prisma 8 is currently in Release Candidate; staying on stable Prisma 7 avoids RC churn during initial build).*
- **Rejected**: SQLite as primary backend DB (poor multi-user concurrency and missing native `BIGINT` / `FOR UPDATE` row locking semantics), MongoDB (weak multi-document financial transaction ergonomics).

## ADR-03: Paise Integer (`BigInt`) Storage & String Wire Format
- **Decision**: Store all amounts in PostgreSQL `BIGINT` (`BigInt` in TypeScript) representing **paise** (`₹1 = 100 paise`). Serialize monetary fields in JSON APIs as base-10 integer strings (e.g., `"125050"`).
- **Rationale**: Eliminates floating-point rounding bugs (`0.1 + 0.2 !== 0.3`) and prevents `JSON.stringify(BigInt)` crashes or precision loss above `Number.MAX_SAFE_INTEGER`.

## ADR-04: Double-Entry Ledger Core Instead of Mutable Account Balances
- **Decision**: Every balance change is recorded as an immutable `JournalEntry` + $\ge 2$ `JournalLine` rows (`DEBIT`/`CREDIT`), updating `cachedBalancePaise` atomically inside a row-locked DB transaction.
- **Rationale**: Prevents balance drift, makes reversals auditable, and structurally guarantees that `TRANSFER` and `CC_PAYMENT` never inflate expenses or budgets.

## ADR-05: Android-First Mobile Stack (Expo SDK 58 + React Native 0.88 + Custom Dev Client)
- **Decision**: **Expo SDK 58** (React Native `0.88.1`, React `19.3.0`), **Expo Router**, **`expo-sqlite`**, **`expo-secure-store`**, and **`expo-notifications`**.
- **Compatibility & Build Constraint**:
  - Standard **Expo Go cannot** load native Android SMS BroadcastReceivers or custom Share Intent native configs; therefore we use **Expo Prebuild / Custom Development Builds**.
  - **EAS Build Free Tier** provides **15 Android builds/month** (45-min timeout, low-priority queue, zero overages). To avoid hitting the 15-build cap, JS/TS iteration happens via Hot Reload on a single Dev Client build, and release APKs can be built unlimited times **locally via Android Gradle** (`npx expo run:android --variant release`).

## ADR-06: Dual-Flavor Android SMS Ingestion (`playstore` vs `sideload`)
- **Decision**: Separate `playstore` (zero SMS permissions; Share Sheet + Paste + CSV + Manual) and `sideload` (opt-in `RECEIVE_SMS` / `READ_SMS` on-device parser) build variants via `app.config.ts`.
- **Rationale**: Google Play enforces strict restrictions on `READ_SMS` (and scrutinizes `NotificationListenerService` scraping as a policy circumvention), resulting in frequent rejections for indie finance apps. Dual-flavor builds guarantee Play Store compliance while giving personal/self-hosted Android users full automated SMS convenience.

## ADR-07: Free-Tier Hosting & Database Strategy (No Invented Guarantees)
- **Primary Recommended Mode (Zero Limits, Zero Expiry)**: Local/Self-hosted via **Docker Compose** (PostgreSQL 16 + Node API) accessed over LAN or free **Tailscale** private mesh.
- **Optional Free Cloud Mode (Verified Free-Tier Constraints)**:
  - **Database**: **Neon Free Tier** (1 GB storage/project, 100 CU-hours/month, scales to zero after 5 min idle, does *not* expire after 30 days). *Backup option*: **Supabase Free Tier** (500 MB DB, pauses after 7 days of zero requests). *Explicitly avoided*: Render Free Postgres (deleted after 30 days).
  - **Backend API**: **Render Free Web Service** (750 hrs/mo, 512 MB RAM, sleeps after 15 min idle with 30–50s cold start) OR **Koyeb Free** (512 MB RAM, may require card verification) OR **Oracle Cloud Always Free** (up to 2 ARM OCPUs / 12 GB RAM always-on VPS, subject to card verification).
  - **Push Notifications**: **Expo Push Service + FCM** (₹0, unlimited messages, 600 notifications/sec/project limit).
- **Important Caveat**: Free cloud tiers can change terms, throttle cold starts, or pause on quota exhaustion. RupeeLedger's offline-first `expo-sqlite` outbox and portable Docker setup ensure zero vendor lock-in.

---

## Summary of Design Gaps & Open Questions for Review

1. **Credit Card Cycle Cutoff Edge Case**: Some Indian banks cut off statement cycles by *transaction settlement date* (T+1/T+2) rather than *transaction authorization date*. Currently, statements assign by `postedDateIst` and allow manual "Move to next/previous statement" override—confirm if an explicit `settledAtIst` override field should be added to `JournalEntry` in Phase 2.
2. **Existing Loan EMI vs New Purchase EMI**: When tracking a pre-existing car/home loan added mid-tenure, users have no initial `Expense` entry. Confirm whether monthly Bank Loan EMI principal repayments should optionally appear in a separate "Cash Outflow Commitments" budget view while keeping Net Worth strictly double-entry accurate.
3. **Neon 100 CU-Hours Conservation**: Running background cron jobs every minute would burn Neon's 100 CU-hours/month free quota. Our design runs statement/reminder jobs **on-demand during user sync** plus at most **once daily** (via GitHub Actions cron or local scheduler) when hosted on Neon.
4. **Sideload Distribution Security**: Self-hosted/sideloaded APKs must be signed with a persistent release keystore; users should verify SHA-256 checksums if downloading builds from GitHub Releases.
