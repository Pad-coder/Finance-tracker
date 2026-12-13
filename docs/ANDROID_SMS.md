# Android SMS Integration, Play Policy Compliance & Deduplication — RupeeLedger

## 1. Google Play Policy Reality Check

Google Play classifies `READ_SMS` and `RECEIVE_SMS` as **Restricted Permissions**. Under Google Play's *Permissions and APIs that Access Sensitive Information* policy:
- Only the device's **Default SMS Handler** is normally eligible.
- While Google Play's console documentation lists *"SMS-based money management"* as a narrow exception category, **individual/indie developer accounts face extremely high rejection rates**, especially if the app also supports manual expense entry or lacks corporate/enterprise verification.
- **Warning on `NotificationListenerService`**: Using Android's `NotificationListenerService` to silently scrape banking/UPI notifications as a workaround for `READ_SMS` is **also heavily restricted** and treated by Google Play review as a policy violation if notification management is not the app's primary disclosed core utility.

### Architectural Decision: Dual-Flavor Ingestion Strategy

Rather than risking Play Store account suspension—or crippling personal automation—RupeeLedger separates **two Android build variants** from the exact same Expo codebase (`app.config.ts` driven by `APP_VARIANT`):

| Capability | `playstore` Variant (Play Compliant) | `sideload` Variant (Personal / Direct APK) |
| :--- | :--- | :--- |
| **Android Manifest Permissions** | **Zero** SMS or Notification permissions | `RECEIVE_SMS` + `READ_SMS` (opt-in at runtime) |
| **Manual Quick Entry** | Yes | Yes |
| **Android Share Sheet / Paste SMS** | Yes (user shares/pastes alert text) | Yes |
| **CSV / Statement File Import** | Yes (`expo-document-picker`) | Yes |
| **Real-Time Auto SMS Detection** | No | Yes (Kotlin `BroadcastReceiver` / native module) |
| **Inbox Backfill Scan (last N days)** | No | Yes (`content://sms/inbox` query) |

> **Expo Constraint**: Both `sideload` SMS native modules and custom Share Intent filters require an **Expo Development Build / Prebuild** (`npx expo prebuild`), not standard Expo Go.

---

## 2. Tier 1 (Play Store Safe) Alternatives

1. **Android Share Sheet & Paste-to-Parse**:
   - User copies a bank SMS or taps *Share → RupeeLedger* from Messages/GPay/PhonePe receipt.
   - `packages/shared/sms-parser` runs locally in < 10ms, pre-fills amount, account/card (by `last4`), merchant, UTR, and category, and presents a 1-tap confirmation sheet.
2. **Bank & Credit Card CSV Statement Import**:
   - Users download monthly `.csv` statements from HDFC/ICICI/SBI/Axis netbanking and pick the file via `expo-document-picker`.
   - Built-in bank preset mappers + custom column mapper preview rows, run deduplication against existing ledger entries, and let the user import cleanly.
3. **Quick Templates & Subscription Auto-Drafts**:
   - Recurring bills and frequent merchants (e.g., metro, chai, rent) appear as 1-tap templates.

---

## 3. Tier 2 (Sideload APK) On-Device SMS Pipeline

```mermaid
flowchart TD
    A["Incoming SMS / Inbox Scan (Android)"] --> B{"Sender ID Allowlist / Pattern Check\n(e.g. *-HDFCBK, *-ICICIB, *-SBIINB)"}
    B -- No --> X["Drop immediately (Ignore personal chats)"]
    B -- Yes --> C{"OTP / Security Filter\n(contains OTP, PIN, CVV, 'do not share'?)"}
    C -- Yes --> X
    C -- No --> D["On-Device TypeScript Parser\n(packages/shared/sms-parser)"]
    D --> E{"Parsed Amount & Direction?"}
    E -- Failed --> F["Optional Local 'Unparsed Bank SMS' Inbox\n(Never leaves device)"]
    E -- Success --> G["Compute Deterministic dedupHash\n+ Match last4 to User Bank/Card"]
    G --> H["Queue in expo-sqlite -> POST /imports/sms/batch"]
    H --> I{"Server 3-Stage Deduplication"}
    I -- Exact UTR or dedupHash match --> J["Skip silently (DUPLICATE_EXACT)"]
    I -- Same amount + account within ±48h --> K["Stage as POSSIBLE_DUPLICATE for Merge/Confirm"]
    I -- Unique & High Confidence --> L["Stage in ImportCandidate (PENDING) -> Notify user"]
```

---

## 4. Indian Bank / UPI / Credit Card SMS Parser Design

Indian transactional SMS headers typically follow DLT (Distributed Ledger Technology) sender formats like `AD-HDFCBK`, `VK-ICICIB`, `JX-SBIUPI`, `AX-AXISBK`, `VM-AMEXIN`.

### Parser Extraction Rules (`packages/shared/src/sms-parser/`)
1. **Normalize & Guard**:
   - Strip commas in numbers (`Rs. 1,24,500.50` → `12450050n` paise via exact decimal string splitting—never `parseFloat`!).
   - Discard OTP, login alerts, credit-limit-increase promos, and declined/failed transactions (`failed`, `declined`, `unsuccessful`, `not completed`).
2. **Classify Instrument & Direction**:
   - **Credit Card Spend**: matches `Credit Card xx1234`, `Card ending 1234`, `spent on ICICI Bank Card`.
   - **Bank/UPI Debit**: matches `debited from A/c **5678`, `Sent Rs... via UPI`, `VPA ...`.
   - **Bank Credit / Salary**: matches `credited to A/c **5678`, `NEFT/IMPS/SALARY credited`.
   - **Refund / Reversal**: matches `refunded`, `reversed`, `credit back` + card/account hint.
   - **Card Bill Payment**: matches `payment of Rs... received towards your Credit Card xx1234` (mapped to `CC_PAYMENT` candidate!).
   - **EMI / Statement Alert**: matches `Total Due`, `Min Due`, `Due Date` -> optionally suggests updating statement/reminder rather than creating an expense!
3. **Extract Reference IDs**:
   - UPI 12-digit UTR (`UPI Ref No 432198765432` / `Ref# 4321...`)
   - Card RRN / Auth code / NEFT/IMPS ref.
4. **Confidence Score (0–100)**:
   - `+40` amount extracted, `+25` clear debit/credit/refund verb, `+20` matched user `last4` account/card, `+15` merchant or UTR extracted.
   - `< 70` confidence flagged `NEEDS_REVIEW` prominently in staging queue.

---

## 5. Duplicate-Safe Import & Cross-Source Reconciliation

Users frequently combine **manual entry + SMS + month-end CSV import**, or receive **both** a bank SMS and a UPI app SMS for the same payment. Duplicates are prevented at three layers:

### Layer 1: Exact Reference Number Match
- If `referenceNumber` (e.g., 12-digit UPI UTR `432198765432`) matches an existing `POSTED` `JournalEntry` or `ImportCandidate` for the same `userId`, it is immediately rejected as `DUPLICATE_EXACT`.

### Layer 2: Deterministic Content Fingerprint (`dedupHash`)
Computed identically on mobile & server:
```text
dedupHash = SHA256(
  userId + "|" +
  sourceType + "|" +          // ANDROID_SMS | CSV_BANK | CSV_CREDIT_CARD | SHARE_TEXT
  amountPaise.toString() + "|" +
  (accountLast4 ?? "NONE") + "|" +
  detectedKind + "|" +
  (referenceNumber ?? floorTo5MinBucketIST(occurredAt)) + "|" +
  normalizeMerchant(merchant)
)
```
Enforced at the database level via `@@unique([userId, dedupHash])` on `ImportCandidate`, making batch retries 100% idempotent.

### Layer 3: Cross-Source Fuzzy Reconciliation (Manual ↔ SMS ↔ CSV)
When a `CSV_BANK` row or `ANDROID_SMS` arrives without a matching UTR:
- Query existing `JournalEntry` rows for the same `userId` where:
  - Same `BankAccount` or `CreditCard` (`last4` match),
  - Same `amountPaise`,
  - `occurredAt` within `±48 hours` (accounts for T+1 / T+2 credit card merchant settlement lag between swipe SMS and statement CSV date!).
- If found, mark `ImportCandidate.suspectedDuplicateOfId = existingEntry.id` so the UI offers **"Merge / Link Reference"** (attaches UTR/CSV ref to existing entry without creating a second posting) instead of creating a duplicate expense.
