# System Architecture — RupeeLedger

## 1. Architectural Style: Modular Monolith + Offline-Capable Mobile Client

RupeeLedger adopts a **Modular Monolith** backend paired with an **Android-first Offline-Capable Expo Mobile App**, connected via a strict JSON REST API and sharing TypeScript validation/parsing packages in a pnpm workspace monorepo.

### Why Modular Monolith (instead of Microservices)?
- **Zero-Cost Hosting Compatibility**: Free hosting tiers (Render 512 MB RAM, Koyeb 512 MB RAM, Neon 1 GB DB, or local Docker) cannot afford multi-service memory overhead, inter-service brokers (Kafka/RabbitMQ), or distributed tracing infrastructure.
- **ACID Financial Correctness**: Double-entry ledger postings, credit card statement allocations, and EMI schedule updates happen inside a **single PostgreSQL ACID transaction**, eliminating distributed saga failure modes.
- **Clean Module Boundaries**: Each domain module (`ledger`, `credit-cards`, `statements`, `imports`, `analytics`, etc.) owns its services and repositories behind explicit module facades, making future extraction straightforward if ever needed.

---

## 2. High-Level System Diagram

```mermaid
flowchart TB
    subgraph Device["Android Device (Expo SDK 58 / RN 0.88)"]
        UI["Expo Router UI (Screens & Charts)"]
        LocalDB["expo-sqlite (Read Cache + Offline Outbox)"]
        SecStore["expo-secure-store (JWT + Refresh Token + PIN Hash)"]
        SMSMod["SMS / Share / CSV Ingestion (Flavor-Gated)"]
        SharedClient["packages/shared (Zod + Paise Math + SMS Parser)"]
        Notif["expo-notifications (Local Scheduled Reminders)"]
    end

    subgraph Hosting["Backend Runtime (Local Docker OR Free PaaS/OCI)"]
        API["Node.js 24 LTS + Express 5 Modular Monolith"]
        Cron["In-Process / Cron Job Runner (Statements, Reminders, Cleanup)"]
        subgraph Modules["Domain Modules"]
            AuthM["Auth & Sessions"]
            LedgerM["Ledger Engine"]
            CardM["Cards & Statements"]
            BudgetM["Budgets & Analytics"]
            EmiM["EMI & Subscriptions"]
            ImportM["Import & Dedup"]
        end
    end

    subgraph Data["Persistence & Push (Free Tiers / Local)"]
        PG[("PostgreSQL 16+ (Local Docker OR Neon Free 1GB)")]
        FCM["Expo Push Service + FCM (Optional Free Push)"]
    end

    UI <--> LocalDB
    UI <--> SecStore
    SMSMod --> SharedClient
    SharedClient --> LocalDB
    LocalDB <-->|"HTTPS / JSON + Idempotency-Key"| API
    API --> Modules
    Modules --> PG
    Cron --> Modules
    Cron -.->|"Optional Reminders"| FCM
    FCM -.-> Notif
```

---

## 3. Monorepo Layout

```text
finance-tracker/
├── apps/
│   ├── api/                        # Node.js 24 + Express 5 + Prisma 7 Modular Monolith
│   │   ├── prisma/
│   │   │   ├── schema.prisma       # PostgreSQL schema (no inline URL in Prisma 7)
│   │   │   └── migrations/
│   │   ├── prisma.config.ts        # Prisma 7 config (datasource URL & migrations path)
│   │   └── src/
│   │       ├── config/             # Env validation (Zod), logger, constants
│   │       ├── common/             # Auth middleware, error handler, BigInt JSON serializer, idempotency
│   │       ├── db/                 # pg.Pool + PrismaPg adapter singleton
│   │       ├── jobs/               # Scheduled/on-demand statement & reminder runners
│   │       └── modules/
│   │           ├── auth/
│   │           ├── users/
│   │           ├── accounts/
│   │           ├── credit-cards/
│   │           ├── categories/
│   │           ├── ledger/
│   │           ├── statements/
│   │           ├── budgets/
│   │           ├── emis/
│   │           ├── subscriptions/
│   │           ├── reminders/
│   │           ├── imports/
│   │           └── analytics/
│   └── mobile/                     # Expo SDK 58 (React Native 0.88) Android-first App
│       ├── app/                    # Expo Router file-based routes
│       ├── src/
│       │   ├── api/                # Typed HTTP client + token refresh interceptor
│       │   ├── db/                 # expo-sqlite schema, local cache, offline outbox queue
│       │   ├── features/           # Feature slices (accounts, cards, tx, sms, budgets, analytics)
│       │   ├── native/             # Flavor-gated SMS listener & Share Intent bridge
│       │   └── notifications/      # Local reminder scheduler
│       ├── plugins/                # Custom Expo Config Plugin (conditional SMS permissions)
│       ├── app.config.ts           # Dynamic config for 'playstore' vs 'sideload' variants
│       └── eas.json                # EAS Build profiles (15 free Android builds/month)
├── packages/
│   └── shared/                     # Pure TypeScript shared library (zero Node/RN-only deps)
│       ├── src/
│       │   ├── money/              # BigInt paise arithmetic, INR formatting, bps interest helpers
│       │   ├── schemas/            # Zod request/response schemas
│       │   └── sms-parser/         # Bank/UPI/Card SMS parser rules + dedup hash builder
├── docs/                           # Architecture & engineering specifications
├── docker-compose.yml              # Local PostgreSQL 16 + API dev environment
└── pnpm-workspace.yaml
```

---

## 4. Backend Module Dependency Architecture

To keep the modular monolith clean and prevent circular dependencies:

```mermaid
flowchart LR
    Auth["auth / users"] --> DB["Prisma + PostgreSQL"]
    Accounts["accounts"] --> Ledger["ledger (Core Posting Engine)"]
    Cards["credit-cards"] --> Ledger
    Statements["statements"] --> Cards
    Statements --> Ledger
    EMIs["emis"] --> Ledger
    EMIs --> Cards
    Subs["subscriptions"] --> Reminders["reminders"]
    Subs --> Ledger
    Budgets["budgets"] --> Ledger
    Analytics["analytics"] --> Ledger
    Analytics --> Cards
    Analytics --> EMIs
    Imports["imports"] --> Ledger
    Imports --> Cards
    Imports --> Accounts
```

### Architectural Rules for Modules
1. **Only `ledger` writes to `JournalEntry`, `JournalLine`, and `LedgerAccount.cachedBalancePaise`**. Other modules (`imports`, `statements`, `emis`, `accounts`) call `LedgerService.postEntry(...)` or `LedgerService.voidEntry(...)`.
2. **Every database query MUST include `userId` scoping** (enforced at repository method signatures and verified via integration tests).
3. **No long-lived in-memory state**: Free PaaS instances sleep after 5–15 minutes of inactivity. All idempotency keys, refresh tokens, statement schedules, and sync cursors live in PostgreSQL.

---

## 5. Mobile Architecture & Offline-First Sync Model

Mobile connectivity in India (metro/elevators/travel) and free-tier API cold starts (up to 30–50s on Render free tier) require the app to feel instant and never lose a logged transaction.

### Mobile Layering
1. **Presentation Layer**: Expo Router screens + lightweight state (`Zustand` or `TanStack Query` persisted to SQLite).
2. **Local Store (`expo-sqlite`)**:
   - **Read Cache**: Mirrors user accounts, cards, categories, recent 6 months of transactions, budgets, and latest analytics summary.
   - **Offline Outbox (`sync_outbox`)**: Every user-created transaction, confirmation of an SMS candidate, or card payment is written locally first with a client-generated `UUIDv4` (`clientMutationId`) and queued in `sync_outbox`.
   - **Local SMS Staging (`sms_raw_queue`)**: Parsed SMS candidates awaiting user review or sync.
3. **Sync Engine**:
   - Triggers on app foreground, network recovery (`@react-native-community/netinfo`), or pull-to-refresh.
   - Sends outbox mutations sequentially with `Idempotency-Key: <clientMutationId>`.
   - Server stores `idempotencyKey` per user for 30 days (or permanently on `JournalEntry.idempotencyKey`), guaranteeing retries after timeouts or cold starts never duplicate financial entries.
   - Pulls incremental updates using `updatedAfter` timestamp cursor (`GET /api/v1/sync/pull?since=...`).

```mermaid
sequenceDiagram
    participant U as User
    participant UI as Mobile UI
    participant SQL as expo-sqlite Outbox
    participant API as Express API
    participant PG as PostgreSQL

    U->>UI: Log ₹450 Coffee (HDFC Card)
    UI->>SQL: Insert optimistic tx + outbox item (clientMutationId=uuid)
    UI-->>U: Instant UI feedback + updated local card balance
    SQL->>API: POST /api/v1/transactions (Idempotency-Key: uuid)
    API->>PG: Check JournalEntry.idempotencyKey -> Create balanced entry
    PG-->>API: 201 Created (canonical server record)
    API-->>SQL: 201 Created
    SQL->>SQL: Mark outbox synced, replace optimistic row with canonical ID
```

---

## 6. Deployment Topologies (All ₹0 Cost)

### Option A: Local-First / Self-Hosted on PC or Home Server (Recommended Primary)
- **Database**: PostgreSQL 16 in Docker (`docker-compose.yml`) with automated `pg_dump` backups to local disk/Google Drive.
- **API**: Node.js 24 Express server running on LAN (`http://192.168.x.x:4000`) or exposed privately via **Tailscale** (free personal plan, up to 100 devices, zero open router ports, encrypted WireGuard tunnel).
- **Advantages**: Zero cold starts, 100% data ownership, zero storage/compute caps, no 30-day DB expiry.

### Option B: Free Cloud Deployment (Optional, Zero Card / Free Tier)
- **Database**: **Neon Free Tier** (1 GB PostgreSQL storage per project, 100 CU-hours/month, no 30-day deletion, scales to zero after 5 min idle).
  - *Alternative*: **Supabase Free Tier** (500 MB DB, pauses after 7 days of zero traffic unless pinged).
  - *Avoid for persistent data*: Render Free Postgres (deleted after 30 days).
- **Backend API**: **Render Free Web Service** (750 hrs/mo, 512 MB RAM, sleeps after 15 min idle with 30–50s wake-up) OR **Koyeb Free** (1 service, 512 MB RAM, may require card verification) OR **Oracle Cloud Always Free** (up to 2 ARM OCPUs / 12 GB RAM always-on VPS, if card verification passes).
- **Mobile Builds**: **EAS Build Free Plan** (15 Android builds/month, 45-min timeout) OR **local Android Gradle builds** (`npx expo run:android` / `./gradlew assembleRelease`) for unlimited ₹0 builds!
- **Push Notifications**: **Expo Push + Firebase Cloud Messaging (FCM)** (unlimited free messages; rate cap 600/sec/project).

---

## 7. Architectural Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| Free PaaS API sleeps (Render 15m idle -> 30–50s cold start) | Perceived app hang on sync | Mobile offline-first UI reads/writes `expo-sqlite` immediately; background sync retries with 60s timeout + cold-start banner. |
| Neon 100 CU-hours/mo exhaustion | DB paused until month reset | Keep queries indexed, batch sync endpoints, cache analytics on mobile, avoid aggressive polling/cron loops (run background jobs only on user trigger or daily). |
| EAS 15 Android builds/month cap | Blocked APK releases | Use Expo Dev Client for JS hot reload (zero native rebuilds for JS changes) and local Gradle builds on Windows/Linux for unlimited APKs. |
| Clock skew between Android device and server | Misordered billing cycles / timestamps | Store `occurredAt` (user/SMS local IST timestamp normalized to UTC) and `createdAt` (server UTC) separately; cycle assignment uses IST (`Asia/Kolkata`) date rules explicitly. |
