# RupeeLedger — SMS Integration, Share Sheet & CSV Import Architecture (Phase 5)

**Status**: `ARCHITECTURE SPECIFICATION — AWAITING APPROVAL`
**Builds On**: Existing `docs/ANDROID_SMS.md`, `@rupee-ledger/shared`, `LedgerService`, `CreditCardsService`, `AccountsService`.
**Existing Status**: Not yet implemented in `packages/shared`, `apps/api`, or `apps/mobile`.

---

## 1. Platform & Policy Constraints (Non-Negotiable)

| Platform / Variant | Auto SMS Inbox / Receiver | Share Sheet / Paste SMS | CSV Statement Import | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Android (`playstore` variant)** | **NO** (zero SMS permissions) | **YES** | **YES** | Complies with Google Play restricted permissions policy; zero `READ_SMS`/`RECEIVE_SMS`/`NotificationListenerService`. |
| **Android (`sideload` variant)** | **YES** (opt-in runtime permission) | **YES** | **YES** | Built via `APP_VARIANT=sideload` + Expo Config Plugin + native Kotlin module (requires Dev Build / Gradle prebuild, **never Expo Go**). |
| **iOS** | **NO** (OS disallows general SMS inbox access) | **YES** (iOS Share Extension / Paste) | **YES** | Full manual, CSV, and Share Sheet parity. |

### Privacy-by-Design Rules
1. **Zero Raw SMS Inbox Upload**: Raw SMS text is **never** sent to or persisted on the backend. Parsing, sender filtering, and OTP rejection execute 100% on-device.
2. **Minimum Structured Payload**: Only parsed fields (`sourceType`, `detectedKind`, `amountPaise`, `accountLast4`, `merchant`, `referenceNumber`, `occurredAt`, `senderId`, `confidenceScore`, `dedupHash`) are sent to `/api/v1/imports/sms/batch`.
3. **No Auto-Posting to Ledger**: All imported candidates (SMS, Share Sheet, CSV) land in `ImportCandidate` (`PENDING` / `POSSIBLE_DUPLICATE` / `NEEDS_REVIEW`). Money only enters the double-entry `JournalEntry` ledger after explicit user confirmation via `LedgerService` / `CreditCardsService`.

---

## 2. Shared On-Device Parser (`packages/shared/src/sms-parser/`)

Pure TypeScript module with zero Node/React Native dependencies (runs identically on Android, iOS, backend unit tests, and Share Sheet).

### Proposed File Structure
```text
packages/shared/src/sms-parser/
├── types.ts            # ParsedSmsCandidate, BankParserRule, FilterReason
├── otp-filter.ts       # Immediate reject for OTP, PIN, CVV, promos, failed tx
├── amount-parser.ts    # Exact string->BigInt paise parser (handles ₹, Rs., INR, 1,24,500.50; ZERO parseFloat)
├── dedup-hash.ts       # Deterministic SHA-256 input canonicalizer (browser/RN/Node portable)
├── banks/
│   ├── hdfc.ts         # DLT senders *-HDFCBK, *-HDFCCC
│   ├── icici.ts        # *-ICICIB, *-ICICIC
│   ├── sbi.ts          # *-SBIINB, *-SBIUPI, *-SBICRD
│   ├── axis.ts         # *-AXISBK
│   ├── kotak.ts        # *-KOTAKB
│   ├── amex.ts         # *-AMEXIN
│   └── generic-upi.ts  # Fallback Indian bank/UPI templates
└── parse-sms.ts        # Pipeline orchestrator + confidence scoring (0–100)
```

### Parsing Pipeline
1. **Sender Pattern Check**: For inbox/receiver mode, require Indian DLT header format (`^[A-Z]{2}-[A-Z0-9]{4,8}$` or user-configured allowlist). Personal mobile numbers are dropped immediately.
2. **OTP & Noise Filter**: Reject before regex extraction if message matches:
   - Auth/secrets: `otp`, `one time password`, `verification code`, `cvv`, `mpin`, `upi pin`, `do not share`, `valid for \d+ min`.
   - Non-transactions: `declined`, `failed`, `unsuccessful`, `not completed`, `could not be processed`, `pre-approved`, `limit increased`, `offer`.
3. **Bank-Specific Rule Match → Generic Fallback**:
   - Extract `detectedKind`: `EXPENSE`, `INCOME`, `REFUND`, `CC_PAYMENT`, `EMI_INFO`, `STATEMENT_ALERT`, `TRANSFER`.
   - Extract `amountPaise` using exact integer string splitting (`1,24,500.50` → `12450050n`). Reject ambiguous multi-amount alerts as low-confidence or ignore statement-only alerts if no payment occurred.
   - Extract `accountLast4` (`A/c **5678`, `xx1234`, `ending 1234`).
   - Extract `referenceNumber` (12-digit UPI UTR, RRN, NEFT/IMPS ref).
   - Extract normalized `merchant` / counterparty.
4. **Confidence Score (0–100)**:
   - `+40` exact amount parsed, `+25` unambiguous direction verb, `+20` matched `last4`, `+15` merchant or reference extracted.
   - `< 70` flagged `NEEDS_REVIEW` in mobile UI.

---

## 3. Deterministic Duplicate Detection (3 Layers)

1. **Layer 1 — Exact Reference Match**: Same `userId` + normalized `referenceNumber` (e.g., 12-digit UPI UTR) already present in `JournalEntry.referenceNumber` or non-rejected `ImportCandidate` → mark `DUPLICATE_EXACT` and skip.
2. **Layer 2 — Deterministic `dedupHash`**:
   ```text
   dedupHash = SHA256(
     userId + "|" +
     sourceType + "|" +                         // ANDROID_SMS | SHARE_TEXT | CSV_BANK | CSV_CREDIT_CARD
     amountPaise.toString() + "|" +
     (accountLast4 ?? "NONE") + "|" +
     detectedKind + "|" +
     (referenceNumber ?? floorTo5MinBucketIST(occurredAt)) + "|" +
     normalizeMerchant(merchant)
   )
   ```
   Enforced in PostgreSQL via `@@unique([userId, dedupHash])` on `ImportCandidate`.
   *(Note: To keep `packages/shared` pure without Node-only `crypto`, expose `buildDedupCanonicalString(...)` in `@rupee-ledger/shared` and hash with platform SHA-256: `node:crypto` in API, `expo-crypto` in mobile.)*
3. **Layer 3 — Cross-Source Fuzzy Reconciliation (±48h)**:
   - When no UTR matches, query `JournalEntry` rows for the same `userId`, matching `BankAccount`/`CreditCard` (`last4` or explicit `accountId`/`creditCardId`), same `amountPaise`, and `occurredAt` within `±48 hours` (handles credit-card T+1/T+2 settlement lag).
   - Stage as `POSSIBLE_DUPLICATE` with `suspectedDuplicateOfId = existingEntry.id`, offering **Merge / Link Reference** instead of double-posting.

---

## 4. CSV Statement Import (`packages/shared/src/csv/` + `apps/api/src/modules/imports/`)

### Flow
1. User picks `.csv` file on mobile (`expo-document-picker`, capped at **2 MB** and **5,000 rows**).
2. Mobile uploads multipart/text to `POST /api/v1/imports/csv/preview` (with chosen bank preset or custom column mapping: `date`, `description`, `debit`, `credit`, `amount`, `direction`, `referenceNumber`, plus target `bankAccountId` or `creditCardId`).
3. Server parses via streaming `csv-parse` in memory (no temp files written to disk on free PaaS), validates dates (IST), parses amounts strictly as `BigInt` paise, runs 3-layer deduplication, and returns:
   - Row-level validation status (`READY`, `DUPLICATE_EXACT`, `POSSIBLE_DUPLICATE`, `INVALID`).
   - Invalid row error messages & batch summary counts.
4. User reviews preview and taps **Commit** → `POST /api/v1/imports/csv/commit` creates an `ImportBatch` and persists valid rows into `ImportCandidate` (or posts confirmed rows atomically through `LedgerService`/`CreditCardsService` when user explicitly selects "Post selected").
5. **CSV Formula Injection Protection**: Any CSV export or echoed error description starting with `=`, `+`, `-`, `@`, `\t`, or `\r` is neutralized when exported.

### Bank Presets (Initial)
- HDFC Bank Savings/Current CSV
- HDFC Credit Card CSV
- ICICI Bank Savings CSV
- SBI Bank Savings CSV
- Axis Bank Savings CSV
- Generic Custom Mapper (user selects columns in UI)

---

## 5. Share Sheet & Pasted SMS Flow (Tier 1 — Play Safe & iOS Compatible)
1. **Android Share Intent / iOS Share Sheet**: User shares a bank alert or payment confirmation text to RupeeLedger (requires `expo-share-intent` or custom native intent filter in Dev Build).
2. **Paste-to-Parse Modal**: In-app button on Transactions/Imports screen accepts pasted SMS/alert text.
3. Both run `parseSmsLocally()` on-device in <10 ms, pre-fill the Quick Add / Review sheet with matched `accountId`/`creditCardId`, amount, merchant, UTR, and suggested category, and let the user confirm with 1 tap.
4. On confirm, the transaction is posted via the existing `/api/v1/transactions/*` or `/api/v1/credit-cards/:id/*` endpoint (offline-safe via `sync_outbox`).

---

## 6. Sideload Android Native SMS Module (Tier 2 — `APP_VARIANT=sideload` Only)
- Gated in `apps/mobile/app.config.ts`:
  - `APP_VARIANT === "sideload"` → injects Expo Config Plugin adding `RECEIVE_SMS` + `READ_SMS` permissions and Kotlin `SmsReceiver` (`BroadcastReceiver`) + `SmsInboxScanner` Turbo/Expo Module.
  - `APP_VARIANT === "playstore"` (default) → plugin is **not loaded**; manifest contains zero SMS permissions.
- **Runtime Permissions**: Opt-in wizard explains exact privacy guarantees (*"OTPs are dropped on-device; raw SMS never leaves your phone"*).
- **Inbox Backfill**: Scans last `N` days (default 30, max 180) from `content://sms/inbox` in batches, writes structured candidates into local SQLite `sms_staging_queue`, then syncs batches of 50 to `POST /api/v1/imports/sms/batch`.
- **Android Build Requirement**: Tested using local Gradle / Expo Dev Client (`adb emu sms send` + real bank SMS corpus).

---

## 7. Failure Reporting & Import History
- Every SMS batch or CSV upload records an `ImportBatch` row (`totalRows`, `stagedCount`, `duplicateCount`, `failedCount`, `status`, `errorSummaryJson`).
- Users view import history on `more/imports.tsx`, retry failed candidates, bulk-approve high-confidence rows, or bulk-dismiss unwanted rows.

