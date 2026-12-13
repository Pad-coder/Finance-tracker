# Product Requirements Document (PRD) — RupeeLedger

> **Project Status**: Architecture & Specification Phase (Pre-Implementation)  
> **Target Cost**: ₹0/month (100% open-source stack, local-first dev, optional free-tier deployment)  
> **Primary Platform**: Android-first Mobile App (React Native + Expo) + Node.js/PostgreSQL Backend  
> **Currency**: INR (`₹`), stored internally in integer **paise** (`1 INR = 100 paise`)

---

## 1. Vision & Problem Statement

Indian retail users commonly juggle multiple bank accounts (salary, savings, UPI-linked accounts), multiple credit cards with staggered billing cycles, recurring OTT/utility subscriptions, and no-cost/standard EMIs. Existing free apps either:
- Monetize user financial SMS data via lending/upsell funnels,
- Break accounting invariants on self-transfers, credit card bill payments, refunds, and EMIs (causing inflated spend and broken net worth), or
- Require paid subscriptions or proprietary bank-aggregator credentials.

**RupeeLedger** solves this as a **privacy-first, multi-user, zero-cost personal finance and credit ledger** with strict user isolation, double-entry ledger correctness, per-card billing cycle accuracy, and Google Play policy–aware SMS/CSV ingestion.

---

## 2. Target Users & Personas

1. **Primary Persona — Salaried Professional (India)**:
   - 2–4 bank accounts (Salary + Savings + Joint/Emergency), 2–6 credit cards with different statement dates (e.g., 12th, 18th, 25th).
   - Tracks monthly salary, UPI micro-spends, credit card bill due dates, EMIs, and savings rate.
2. **Secondary Persona — Privacy-Conscious Household / Self-Hoster**:
   - Wants independent private accounts (self + partner/family members on the same self-hosted or free-tier instance) with zero cross-user visibility.
   - Prefers local-first mobile operation + LAN/free-cloud backup, or sideloaded APK with local SMS auto-detection.

---

## 3. Functional Requirements

### FR-1: Multi-User Authentication & Isolation
- Independent user registration & login (`email` + strong password, optional biometric unlock on device).
- Strict tenant/user isolation: every financial record belongs to exactly one `userId`; no cross-user queries or shared data unless explicitly exported by the user.
- Device session management (view active sessions, revoke/logout all devices).

### FR-2: Unlimited Bank Accounts & Savings Buckets
- Users can create, edit, and archive unlimited bank/cash accounts:
  - `SAVINGS`, `SALARY`, `CURRENT`, `CASH`, `WALLET`, `SAVINGS_GOAL` (earmarked savings bucket).
- Opening balance supported without polluting monthly income analytics (posted against Opening Balance Equity).
- Savings Goals: track target amount, target date, linked bank/savings account or virtual allocation transfers, and progress percentage.

### FR-3: Unlimited Credit Cards & Individual Billing Cycles
- Users can add unlimited credit cards with:
  - Card name, issuer bank, last 4 digits, network (`VISA`, `MASTERCARD`, `RUPAY`, `AMEX`), color/icon.
  - `creditLimitPaise` (and optional `sharedLimitGroupId` if two cards from the same bank share one limit, e.g., HDFC co-branded cards).
  - `statementCycleDay` (1–28, or `LAST_DAY` / clamping rule for 29–31).
  - `gracePeriodDays` (e.g., 15–20 days after statement generation) to compute exact `dueDate` per cycle.
  - `minDueRule` (e.g., 5% of statement balance or ₹200 floor, customizable).
- Track **Unbilled Balance** vs **Billed Statement Balance** vs **Blocked EMI Principal** vs **Available Credit Limit**.

### FR-4: Double-Entry Ledger & Core Transactions
- Supported user-facing transaction types:
  1. `INCOME` (Salary, Bonus, Freelance, Interest, Dividend, Cashback)
  2. `EXPENSE` (Categorized spend from Bank, Cash, or Credit Card)
  3. `TRANSFER` (Bank ↔ Bank, Bank ↔ Cash, Bank → Savings Goal — net zero expense/income)
  4. `CC_PAYMENT` (Bank → Credit Card bill payment — reduces bank asset & card liability, zero expense impact)
  5. `REFUND` (Merchant refund back to Bank or Credit Card — reduces net category spend & updates statement/unbilled balance)
  6. `EMI_CONVERSION` / `EMI_INSTALLMENT` (Principal + interest + GST split; prevents double counting)
  7. `ADJUSTMENT` (Explicit balance reconciliation entry against Equity)
- Support editing metadata (category, notes, tags) without mutating historical amounts silently; amount/account corrections execute an atomic **void + replacement posting** (reversal journal entry) so balance history stays auditable.

### FR-5: Credit Card Statements & Payments
- Auto-compute or materialize a `CreditCardStatement` for every card's billing cycle:
  - Opening balance, total purchases/debits, EMI installments billed, fees/interest, refunds/credits, payments applied, closing balance, minimum due, due date.
  - Status lifecycle: `OPEN` (current unbilled cycle) → `GENERATED` → `PARTIALLY_PAID` / `PAID` / `OVERDUE`.
- Payment allocation:
  - Paying a credit card allocates payment against oldest unpaid statement(s) first (FIFO), then reduces current cycle balance, with explicit support for overpayments (credit balance on card).
  - Handles refunds occurring *before* vs *after* statement generation correctly.

### FR-6: EMI & Loan Tracking
- Support both **Credit Card EMIs** (blocks credit limit, monthly principal+interest+GST posts to card statement) and **Bank/Personal Loans** (amortization tracked against Bank auto-debit).
- Fields: principal, annual interest rate (in basis points), tenure (months), processing fee, GST on interest (18% configurable), start date, EMI day.
- Generates full `EMIInstallment` schedule (reducing-balance amortization in integer paise with final-installment rounding adjustment).
- Supports early foreclosure (marks remaining installments `FORECLOSED` and settles remaining principal).

### FR-7: Subscriptions & Recurring Bills
- Track recurring expenses (OTT, broadband, rent, SIP/insurance reminders, utility bills) with cadence (`WEEKLY`, `MONTHLY`, `QUARTERLY`, `YEARLY`, `CUSTOM_DAYS`).
- Tracks `nextDueDate`, auto-creates reminders, and optionally creates a `PENDING_CONFIRMATION` transaction draft on due date (or matches incoming SMS/CSV transaction).

### FR-8: Budgets
- Monthly overall spend budget and per-category budgets (unlimited).
- Rollover toggle (optional) and alert thresholds (e.g., 80% warning, 100% exceeded).
- Budget consumption strictly counts `EXPENSE` postings netted by `REFUND` postings; **excludes** `TRANSFER`, `CC_PAYMENT`, and EMI principal repayment (if purchase was already budgeted, or configurable EMI-monthly mode—see `FINANCIAL_ENGINE.md`).

### FR-9: Reminders & Notifications
- Automated reminders for:
  - Credit card statement generated & bill due (e.g., T-5 days, T-1 day, due date).
  - EMI due dates.
  - Subscription renewals.
  - Expected monthly salary check-in.
- Delivered via local device notifications (`expo-notifications`, zero server cost) + optional server-triggered Expo Push/FCM reminders.

### FR-10: SMS Detection, Manual & CSV Imports
- **Play Store–compliant default**:
  - Fast manual entry (< 3 taps for common UPI/card spends).
  - Android Share Sheet / Paste-SMS text parser (user shares or pastes alert text).
  - CSV / Excel-exported bank & card statement importer with column mapping and preview.
- **Sideload / Personal Android Build (Opt-in)**:
  - On-device Android SMS listener (`RECEIVE_SMS`) & inbox sync (`READ_SMS`) for Indian bank/card/UPI sender IDs (e.g., `HDFCBK`, `ICICIB`, `SBIINB`, `AXISBK`, `KOTAKB`).
  - On-device parsing + deterministic deduplication; raw SMS stays on device unless explicitly opted into redacted diagnostics.
- Staging queue (`ImportCandidate`): new detections appear for quick 1-tap confirm, edit category, merge with existing manual entry, or ignore.

### FR-11: Monthly Analytics & Net Worth
- **Monthly Analytics**:
  - Total Income, Total Expense, Net Savings, Savings Rate `%`.
  - Category spend breakdown (with refund netting).
  - Account-wise & Card-wise spend, Credit Utilization `%` per card and aggregate.
  - 6–12 month cashflow trend.
- **Net Worth**:
  - `Total Assets` (Bank + Cash + Wallet + Savings Goals) minus `Total Liabilities` (Credit Card Outstanding + Active EMI/Loan Remaining Principal).
  - Historical end-of-month net worth snapshots + live current net worth.

---

## 4. Non-Functional Requirements

| Category | Requirement |
| :--- | :--- |
| **Cost** | ₹0 fixed infrastructure cost; 100% FOSS libraries; local Docker/Postgres dev works completely offline on LAN. |
| **Data Integrity** | Zero floating-point math for money; all balances governed by balanced `JournalEntry` rows in ACID PostgreSQL transactions. |
| **Offline Resilience** | Mobile client stores cached read models & offline pending transaction outbox in `expo-sqlite`; syncs idempotently when online. |
| **Performance** | API P95 < 150ms locally (< 400ms on cold-started free cloud tier); mobile cold start < 2.5s; SMS parse < 20ms on-device. |
| **Security & Privacy** | Argon2id password hashing, short-lived JWT + rotating refresh tokens, TLS in transit, `expo-secure-store` for tokens, minimal PII, zero third-party ad/analytics SDKs. |
| **Portability** | Full user JSON/CSV export & account deletion; backend runs identically via Docker Compose locally or on any free PaaS/VPS. |

---

## 5. Out of Scope (v1 / ₹0 Phase)

- Automated RBI Account Aggregator (AA) integration (requires licensed TSP/FIU commercial onboarding and paid APIs).
- Live stock/mutual fund market price feeds (can be added later via manual valuation snapshots or free AMFI NAV files).
- Shared multi-user workspaces / splitwise-style group settlement (v1 enforces strict single-owner isolation per account).
- iOS App Store distribution (Android-first; Expo codebase remains portable to iOS later, though iOS does not permit third-party SMS reading).

---

## 6. Key Product Risks & Gaps Identified

1. **Google Play `READ_SMS` Rejection Risk**: Requesting `READ_SMS` on Google Play frequently results in rejection for indie/personal finance apps. *Mitigation*: Separate Play Store build flavor (Share Sheet + Paste + CSV + Manual) from Sideload/Personal build flavor (automatic SMS detection).
2. **Free Cloud Hosting Cold Starts & Expiry**: Render free Postgres expires after 30 days; Supabase pauses after 7 days idle; Neon sleeps after 5 minutes idle. *Mitigation*: Primary workflow supports local/LAN self-hosting (Docker Compose) + Neon (non-expiring 1 GB Postgres) + optional Render/Koyeb/OCI API hosting with mobile offline queue.
3. **Credit Card EMI Double-Counting Trap**: Treating both the full purchase AND monthly EMI bills as expenses doubles reported spending. *Mitigation*: Explicit principal liability transfer model in `FINANCIAL_ENGINE.md`.
4. **Bank SMS Format Drift**: Indian banks change SMS templates frequently and vary between debit card, UPI, and credit card alerts. *Mitigation*: Versioned rule engine in `packages/shared`, confidence scoring, and staging review queue (`ImportCandidate`) rather than blind auto-posting for low-confidence parses.
