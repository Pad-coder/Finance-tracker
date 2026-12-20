# RupeeLedger — Mobile Architecture (Phase 4)

**Status**: `ARCHITECTURE SPECIFICATION — AWAITING APPROVAL`
**Platform Priority**: Android-first (with iOS compatibility via manual/CSV/Share Sheet; no iOS inbox SMS access)
**Target App Location**: `apps/mobile/` (`@rupee-ledger/mobile`)

---

## 1. Technology Stack & Justification (₹0 Cost)

| Concern | Choice | Confirmed / Proposed | Rationale |
| :--- | :--- | :--- | :--- |
| Framework | Expo (React Native) + TypeScript strict | Proposed | Zero-cost OSS, matches `docs/SYSTEM_ARCHITECTURE.md`, supports `app.config.ts` build variants (`playstore` vs `sideload`). |
| Navigation | Expo Router (file-based) | Proposed | Deep linking for notification tap routing (`type`, `relatedEntityType`, `relatedId` from `reminders` module). |
| Server State | TanStack Query v5 | Proposed | Caching, background refetch, mutation state, clean integration with `expo-sqlite` read cache. |
| Local UI State | Zustand | Proposed | Minimal boilerplate for auth lock state, active filters, sync banner, theme, draft sheets. |
| Offline DB | `expo-sqlite` | Proposed | Local read cache + persistent `sync_outbox` + local SMS staging queue (zero cost, works offline). |
| Secret Storage | `expo-secure-store` | Proposed | Android Keystore / iOS Keychain for `accessToken`, `refreshToken`, `sessionId`, and local PIN hash. |
| Biometric Lock | `expo-local-authentication` | Proposed | Optional app unlock gate before showing financial balances. |
| Connectivity | `@react-native-community/netinfo` | Proposed | Triggers `sync_outbox` flush on reconnect. |
| Notifications | `expo-notifications` | Proposed | Local scheduled notifications synced with backend `/api/v1/reminders` & `ReminderDeviceCursor`. |
| File Picker | `expo-document-picker` + `expo-file-system` | Proposed | CSV bank/card statement import (Phase 5). |
| Shared Logic | `@rupee-ledger/shared` (`workspace:*`) | **Confirmed Existing** | Reuses `paise.ts`, `schemas.ts`, `date.ts`, `billing-cycle.ts`, `amortization.ts`, `recurrence.ts`. |
| Charts | OSS SVG charting (e.g. `react-native-svg` + `victory-native` or custom SVG) | Proposed | Free/OSS, no paid charting SDKs; compatible with Android & iOS. |

> **Compatibility Check Required Before Scaffold**: Confirm exact Expo SDK + React Native version supported at implementation time, and configure Metro (`metro.config.js`) for pnpm monorepo symlink resolution and `@rupee-ledger/shared` transpilation. Keep `zod` version aligned (`^3.24.2` in `packages/shared`) to avoid duplicate-instance schema issues.

---

## 2. Proposed `apps/mobile/` Directory Structure

```text
apps/mobile/
├── app/
│   ├── _layout.tsx                 # Root providers: QueryClient, AuthGate, BiometricGate, SyncRunner, Theme
│   ├── (auth)/
│   │   ├── _layout.tsx
│   │   ├── login.tsx
│   │   └── register.tsx
│   ├── (tabs)/
│   │   ├── _layout.tsx             # Bottom tabs: Dashboard, Transactions, Accounts, Planning, More
│   │   ├── index.tsx               # Dashboard (Net Worth, Quick Stats, Upcoming Dues, Alerts)
│   │   ├── transactions/
│   │   │   ├── index.tsx           # Ledger timeline + search/filter + offline badge
│   │   │   └── [id].tsx            # Transaction detail + refund / reverse actions
│   │   ├── accounts/
│   │   │   ├── index.tsx           # Bank, Cash, Wallet + Credit Cards overview
│   │   │   ├── [id].tsx            # Account detail + balance reconciliation + edit/archive
│   │   │   └── cards/
│   │   │       ├── [id].tsx        # Card detail, utilization, billing cycle, statements list
│   │   │       └── statements/
│   │   │           └── [statementId].tsx  # Immutable statement snapshot + pay bill
│   │   ├── planning/
│   │   │   ├── index.tsx           # Segmented hub: Budgets | EMIs | Subscriptions
│   │   │   ├── budgets/
│   │   │   │   └── [id].tsx        # Budget detail, rollover, spend breakdown
│   │   │   ├── emis/
│   │   │   │   └── [id].tsx        # EMI schedule, partial payment (waterfall), foreclosure
│   │   │   └── subscriptions/
│   │   │       └── [id].tsx        # Subscription detail, record/retroactive payment, pause/cancel
│   │   └── more/
│   │       ├── index.tsx           # Analytics, Reminders, Import Queue, Profile & Settings
│   │       ├── analytics.tsx       # Income, Expense, Cash Flow, Category, Net Worth History charts
│   │       ├── reminders.tsx       # Reminders list, snooze/complete/dismiss, local notif sync status
│   │       ├── imports.tsx         # (Phase 5) Pending candidates, CSV import, Share/Paste SMS
│   │       └── settings.tsx        # API URL, biometric lock, export, account deletion, logout/logout-all
│   └── modals/
│       ├── add-transaction.tsx     # Quick Add: Expense | Income | Transfer | Card Purchase | Card Pay | Refund
│       ├── add-account.tsx         # Bank/Cash/Wallet/Credit Card creation
│       ├── add-budget.tsx
│       ├── add-emi.tsx             # 4 creation modes using shared amortization preview
│       ├── add-subscription.tsx
│       └── lock.tsx                # Biometric / PIN unlock overlay
├── src/
│   ├── api/
│   │   ├── client.ts               # Typed fetch wrapper, base URL, 60s cold-start timeout, error mapping
│   │   ├── auth-interceptor.ts     # Single-flight refresh lock + reuse detection logout
│   │   └── endpoints/              # Thin typed wrappers mirroring apps/api/src/modules/*
│   ├── db/
│   │   ├── client.ts               # expo-sqlite initialization & WAL mode
│   │   ├── migrations.ts           # Versioned local SQLite schema migrations
│   │   ├── repositories/           # Local read/write DAOs scoped by userId
│   │   └── wipe.ts                 # Full local cache wipe on logout / session revoke / delete
│   ├── sync/
│   │   ├── outbox.ts               # Persistent queue enqueue/dequeue/retry/backoff
│   │   ├── engine.ts               # Orchestrates push -> pull -> reminder cursor ack
│   │   └── conflict.ts             # Safe conflict surfacing (never silently overwrite ledger)
│   ├── store/
│   │   ├── useAuthStore.ts         # Session state, lock state, bootstrap hydration
│   │   ├── useSyncStore.ts         # Online/offline, pending count, lastSyncedAt, cold-start banner
│   │   └── useUiStore.ts           # Selected month (IST), privacy mask (hide balances), theme
│   ├── notifications/
│   │   └── scheduler.ts            # Maps backend Reminder payloads to expo-notifications + acks cursor
│   ├── components/                 # MoneyText (en-IN paise), AccountPicker, CategoryPicker, ChartCard, Banner
│   ├── theme/                      # Color tokens, typography, spacing (light + dark mode)
│   └── utils/                      # IST helpers, safe decimal input -> BigInt paise string
├── plugins/                        # (Phase 5) Conditional Android SMS Config Plugin
├── app.config.ts                   # APP_VARIANT = 'playstore' | 'sideload'
├── eas.json                        # Dev client, preview, production profiles
└── package.json
```

---

## 3. Navigation & Screen Map to Existing Backend APIs

| Screen / Flow | Primary Backend Endpoints (Confirmed Existing) | Local Offline Support |
| :--- | :--- | :--- |
| Login / Register | `POST /api/v1/auth/login`, `POST /api/v1/auth/register`, `GET /api/v1/auth/me` | Requires network; session persists via `expo-secure-store`. |
| Dashboard | `GET /api/v1/analytics/dashboard`, `GET /api/v1/reminders` | Reads cached summary + accounts + pending outbox delta. |
| Transactions List / Detail | `GET /api/v1/transactions`, `GET /api/v1/transactions/:id`, `POST /api/v1/transactions/:id/reverse` | Reads cached SQLite ledger rows; reversals queue with idempotency or require online confirm. |
| Quick Add Transaction | `POST /api/v1/transactions/{income,expense,transfer,refund,adjustment}`, `POST /api/v1/credit-cards/:id/{purchases,refunds,payments}` | Optimistic local record + `sync_outbox` enqueue with `clientMutationId`. |
| Accounts | `GET/POST /api/v1/accounts`, `GET/PATCH/DELETE /api/v1/accounts/:id` | Reads cached accounts; create/update/archive queued. |
| Credit Cards & Statements | `GET/POST /api/v1/credit-cards`, `GET/PATCH/DELETE /api/v1/credit-cards/:id`, `GET /api/v1/credit-cards/:id/statements`, `GET /api/v1/credit-cards/:id/statements/:statementId`, `POST /api/v1/credit-cards/:id/statements/generate` | Cached card limits/utilization & immutable statement snapshots; statement generation online-preferred (or queued). |
| Budgets | `GET/POST /api/v1/budgets`, `GET /api/v1/budgets/summary`, `GET/PATCH/DELETE /api/v1/budgets/:id` | Cached budgets; spend computed locally or refreshed from server summary. |
| Analytics & Net Worth | `GET /api/v1/analytics/{income,expenses,cash-flow,categories,budgets,net-worth,net-worth/history}`, `POST /api/v1/analytics/net-worth/snapshots` | Cached last-fetched analytics payloads; snapshot rebuild requires online. |
| EMIs | `GET/POST /api/v1/emis`, `GET /api/v1/emis/:id`, `POST /api/v1/emis/:id/installments/:installmentNo/{post,payments}`, `POST /api/v1/emis/:id/foreclose` | Schedule preview computed offline using `@rupee-ledger/shared` amortization engine; financial postings queued safely or online-confirmed. |
| Subscriptions | `GET/POST /api/v1/subscriptions`, `GET/PATCH /api/v1/subscriptions/:id`, `POST /api/v1/subscriptions/:id/{pause,cancel,record-payment}` | Cached subscriptions; payment recording queued with `billingDate` idempotency. |
| Reminders | `GET/POST /api/v1/reminders`, `POST /api/v1/reminders/sync`, `GET /api/v1/reminders/cancellations`, `POST /api/v1/reminders/cancellations/ack`, `POST /api/v1/reminders/:id/{complete,dismiss,cancel,snooze}` | Local `expo-notifications` scheduled from synced reminders; ack only after OS cancel succeeds. |
| Profile & Settings | `POST /api/v1/auth/logout`, `POST /api/v1/auth/logout-all`, *(Phase 6)* `GET /api/v1/users/me/export`, `DELETE /api/v1/users/me` | Logout always wipes local SQLite + SecureStore even if offline. |

---

## 4. State Management Boundaries

- **TanStack Query**: Owns async server state (`accounts`, `creditCards`, `statements`, `transactions`, `budgets`, `emis`, `subscriptions`, `reminders`, `analytics`). Hydrated from `expo-sqlite` on cold start (`initialData` / persisted cache) so screens render immediately without waiting for free-tier cold starts.
- **Zustand**: Owns synchronous UI/app state only (`isLocked`, `privacyMaskEnabled`, `selectedMonthKey`, `syncStatus`, `pendingOutboxCount`, `coldStartWarning`, `apiBaseUrl`). Never duplicates financial lists in Zustand.
- **`expo-sqlite`**: Single source of truth for offline reads, optimistic pending transactions, and `sync_outbox`.
- **Money Rule (Non-Negotiable)**: All monetary values in React props, TanStack Query caches, Zustand, JSON, and SQLite are **integer paise strings** (e.g., `"125075"`) or `BigInt` inside pure helpers. Display formatting always uses `@rupee-ledger/shared` `formatInr` (`en-IN`). Never use `parseFloat` or `Number` for financial math.

---

## 5. Authentication & Single-Flight Token Refresh

Because `apps/api` enforces **refresh token rotation with replay detection (`RefreshTokenHistory`)**, two parallel mobile requests receiving `401` and both calling `POST /api/v1/auth/refresh` with the old token would trigger `TOKEN_REUSE_DETECTED` and revoke the user's session!

### Required Client Design
1. `auth-interceptor.ts` maintains a module-level `refreshPromise: Promise<TokenPair | null> | null`.
2. When any request receives `401`:
   - If `refreshPromise` is already in flight, await that single promise and retry the request with the new access token.
   - Otherwise, start `POST /api/v1/auth/refresh`, persist **both** new tokens atomically to `expo-secure-store` before resolving, then retry queued requests.
   - If refresh returns `401` (`TOKEN_REUSE_DETECTED` / `SESSION_REVOKED`), wipe `expo-secure-store` + `expo-sqlite` and redirect to `(auth)/login`.
3. Never call refresh inside concurrent background workers without going through this mutex.

---

## 6. Expo Go vs Development Build Limitations

| Capability | Expo Go | Expo Development Build (`expo-dev-client` / Prebuild) |
| :--- | :--- | :--- |
| Basic UI, Router, Query, Zustand, REST API | Works | Works |
| `expo-secure-store`, `expo-local-authentication`, `expo-sqlite` | Works | Works |
| `expo-notifications` (local scheduled notifications) | Limited on newer Android SDKs | Full support |
| Custom Android Share Sheet Intent Filter | **Not supported** | Full support |
| Native Android `RECEIVE_SMS` / `READ_SMS` (`sideload`) | **Not supported** | Full support |
| Custom `network_security_config.xml` (cleartext dev only) | Limited | Full support |

**Decision**: Use **Expo Development Build** for all real Android testing from Phase 4 onward. Use EAS Build free tier (up to 15 Android builds/month; check current quota before relying) or local Gradle builds (`./gradlew assembleDebug`) for unlimited ₹0 native builds.

---

## 7. Security & UX Details
- **Privacy Mask Toggle**: One-tap eye icon hides balances on Dashboard/Accounts (`₹•••••`).
- **Biometric Lock**: Optional lock triggered when app returns from background after configurable grace window (e.g., 60s).
- **Cold-Start UX**: If API request takes > 4s, show subtle non-blocking banner (*"Waking server… viewing offline data"*); use 60s timeout for initial sync requests.
- **API URL Configuration**: Read from `EXPO_PUBLIC_API_URL` at build time; allow override in Settings for `__DEV__` / self-hosted LAN/Tailscale users (validated HTTPS in production builds).

