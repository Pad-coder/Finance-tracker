# Phase 3 Step 4.1 — Partial EMI Payment Architecture & Implementation Plan

> **Status:** `READY FOR IMPLEMENTATION`  
> **Scope:** Extending the implemented Phase 3 Step 4 EMI Management Module (`apps/api/src/modules/emis/`) to support partial EMI installment payments, waterfall component allocation, payment-level LIFO reversals, and mid-installment foreclosure while preserving 100% backward compatibility with Phases 1–3 (`57/57` passing tests) and all applied migrations.  
> **Mode:** Documentation only. Zero source code, tests, Prisma schema, migrations, or database records have been modified.

---

## 1. Approved Architecture Decisions

1. **Foreclosure Policy (Option F1):** Foreclosure settles the plan's actual remaining principal (`EmiPlan.remainingPrincipalPaise`), plus any accrued unpaid interest and unpaid GST from a currently `PARTIALLY_PAID` installment, plus an optional `foreclosureFeePaise` (explicitly stored as `0n` when no fee applies). All future unbilled `SCHEDULED` installments' interest and GST are forgiven (never capitalized as principal).
2. **EMI Payment Instrument Ownership & Settlement Rules:**
   - `CREDIT_CARD` EMI installments (both full and partial) must settle exclusively against the parent `EmiPlan`'s `creditCardId` (`CreditCard.ledgerAccountId`). Direct `bankAccountId` overrides or mismatched `creditCardId`s are rejected (`400 VALIDATION_ERROR` at service level; FK/CHECK rejection at database level). Bank-level repayment of card dues continues through `POST /api/v1/credit-cards/:id/payments`.
   - `BANK_LOAN` EMI installments (both full and partial) must settle exclusively against the parent `EmiPlan`'s linked `bankAccountId`. Any supplied `bankAccountId` that differs from `plan.bankAccountId` (even when owned by the same user) is rejected at both service level (`400`/`409`) and PostgreSQL composite FK level (`23503`).
3. **Historical Backfill Policy:** Existing `POSTED` `EmiInstallment` records are backfilled inside the incremental migration SQL by setting `paid* = scheduled*` and inserting one synthetic `EmiInstallmentPayment` row (`paymentSequence = 1`) linked to the installment's existing `journalEntryId`. Zero new `JournalEntry` rows are created during backfill.

---

## 2. Database Schema & Incremental Migration Design

All changes are introduced in a single incremental migration (`phase3_step4_1_partial_emi_payments`). Existing applied migrations remain untouched.

### 2.1 Enum Extension
- Extend `InstallmentStatus`:
  - Add `PARTIALLY_PAID` (preserving `SCHEDULED`, `POSTED`, `FORECLOSED`, `CANCELLED`).
- Keep `TransactionKind = EMI_INSTALLMENT` for both full and partial installment postings so existing `GET /api/v1/transactions?kind=EMI_INSTALLMENT` filters continue working uniformly.

### 2.2 `EmiPlan` Additions (Foreclosure Component & Fee Snapshots)
`EmiPlan` already defines `foreclosedPrincipalPaise BigInt?` and `foreclosureFeePaise BigInt?`. Add alongside them:
- `foreclosedInterestPaise BigInt?`
- `foreclosedGstPaise      BigInt?`

Foreclosure snapshot lifecycle:
1. During `forecloseEmi`, persist **all four** snapshot values atomically alongside `remainingPrincipalPaise = 0n`, `status = 'FORECLOSED'`, `foreclosureEntryId = entry.id`, and `foreclosedAt = occurredAt`:
   - `foreclosedPrincipalPaise` (`> 0n`)
   - `foreclosedInterestPaise` (`>= 0n`, unpaid accrued interest from any `PARTIALLY_PAID` installment, or `0n`)
   - `foreclosedGstPaise` (`>= 0n`, unpaid accrued GST from any `PARTIALLY_PAID` installment, or `0n`)
   - `foreclosureFeePaise` (`>= 0n`, explicitly `0n` when no fee applies)
2. During foreclosure reversal (`handleEntryReversalInTx`), verify `status = 'FORECLOSED'` and non-null snapshots, restore `remainingPrincipalPaise = foreclosedPrincipalPaise`, restore `FORECLOSED` installments (which all have `journalEntryId IS NULL`) back to `PARTIALLY_PAID` (when `paidTotalPaise > 0`) or `SCHEDULED` (when `paidTotalPaise = 0`), preserve already-`POSTED` installments (`journalEntryId IS NOT NULL`) untouched, and clear **all** foreclosure snapshot fields (`foreclosedPrincipalPaise`, `foreclosedInterestPaise`, `foreclosedGstPaise`, `foreclosureFeePaise`, `foreclosureEntryId`, `foreclosedAt`) back to `NULL`.

### 2.3 `EmiInstallment` Additions (Component Paid Tracking & Status Invariants)
Add component cumulative paid columns (`BIGINT NOT NULL DEFAULT 0`):
- `paidPrincipalPaise BigInt @default(0)`
- `paidInterestPaise  BigInt @default(0)`
- `paidGstPaise       BigInt @default(0)`
- `paidTotalPaise     BigInt @default(0)`

Retain `journalEntryId String? @unique @db.Uuid` on `EmiInstallment`:
- Must be **non-NULL** when `status = 'POSTED'` (linked to the `JournalEntry` that completed full/final settlement).
- Must be **`NULL`** for `SCHEDULED`, `PARTIALLY_PAID`, `FORECLOSED`, and `CANCELLED`. Because `POSTED` installments cannot become `FORECLOSED`, foreclosure never clears any `POSTED` `journalEntryId`, and foreclosure reversal deterministically restores `PARTIALLY_PAID` (`journalEntryId = NULL`) or `SCHEDULED` (`journalEntryId = NULL`).

### 2.4 Parent Plan Instrument Composite Uniqueness & `EmiInstallmentPayment` Model

On `EmiPlan`, add composite uniqueness constraints so child payment rows enforce **parent-plan instrument matching** declaratively in PostgreSQL:
- `@@unique([userId, id, bankAccountId])`
- `@@unique([userId, id, creditCardId])`

```prisma
model EmiInstallmentPayment {
  id                      String   @id @default(uuid()) @db.Uuid
  userId                  String   @db.Uuid
  emiPlanId               String   @db.Uuid
  emiInstallmentId        String   @db.Uuid
  paymentSequence         Int
  amountPaise             BigInt
  gstAllocatedPaise       BigInt
  interestAllocatedPaise  BigInt
  principalAllocatedPaise BigInt
  bankAccountId           String?  @db.Uuid
  creditCardId            String?  @db.Uuid
  journalEntryId          String   @unique @db.Uuid
  reversedByEntryId       String?  @unique @db.Uuid
  paidAt                  DateTime @db.Timestamptz(3)
  createdAt               DateTime @default(now()) @db.Timestamptz(3)

  user           User           @relation(fields: [userId], references: [id], onDelete: Restrict)
  emiPlan        EmiPlan        @relation(fields: [userId, emiPlanId], references: [userId, id], onDelete: Restrict)
  emiInstallment EmiInstallment @relation(fields: [userId, emiInstallmentId], references: [userId, id], onDelete: Restrict)
  bankAccount    BankAccount?   @relation(fields: [userId, bankAccountId], references: [userId, id], onDelete: Restrict)
  creditCard     CreditCard?    @relation(fields: [userId, creditCardId], references: [userId, id], onDelete: Restrict)
  journalEntry   JournalEntry   @relation("EmiInstallmentPaymentEntry", fields: [userId, journalEntryId], references: [userId, id], onDelete: Restrict)
  reversedBy     JournalEntry?  @relation("ReversalEntryEmiPayments", fields: [userId, reversedByEntryId], references: [userId, id], onDelete: Restrict)

  @@unique([userId, id])
  @@unique([emiInstallmentId, paymentSequence])
  @@unique([userId, journalEntryId])
  @@unique([userId, reversedByEntryId])
  @@index([userId, emiPlanId, paidAt(sort: Desc)])
  @@index([userId, emiInstallmentId, paymentSequence])
}
```

### 2.5 Migration Backfill, Database Constraints & Immutability Triggers

Executed in order inside the migration transaction:

1. **Extend Enum & Create Columns/Table:** All tenant-owned relationships use composite `[userId, <targetId>]` foreign keys with `ON DELETE RESTRICT`.
2. **Historical Backfill (Zero New Journal Entries):**
   - Backfill existing `POSTED` `"EmiInstallment"` rows so `chk_emi_installment_paid_bounds` and `chk_emi_installment_status_consistency` succeed cleanly:
     ```sql
     UPDATE "EmiInstallment"
     SET "paidPrincipalPaise" = "principalPaise",
         "paidInterestPaise"  = "interestPaise",
         "paidGstPaise"       = "gstPaise",
         "paidTotalPaise"     = "totalPaise"
     WHERE "status" = 'POSTED';
     ```
   - Backfill any pre-existing `FORECLOSED` `"EmiPlan"` rows so snapshot fields are complete:
     ```sql
     UPDATE "EmiPlan"
     SET "foreclosedInterestPaise" = COALESCE("foreclosedInterestPaise", 0),
         "foreclosedGstPaise"      = COALESCE("foreclosedGstPaise", 0),
         "foreclosureFeePaise"     = COALESCE("foreclosureFeePaise", 0)
     WHERE "status" = 'FORECLOSED';
     ```
   - Insert one synthetic `"EmiInstallmentPayment"` row (`paymentSequence = 1`) for every existing `POSTED` `"EmiInstallment"` with `"journalEntryId" IS NOT NULL`, joining `"EmiPlan"` to populate the exact matching `"bankAccountId"` or `"creditCardId"`, and deriving `"paidAt"` from `COALESCE(ei."postedAt", je."occurredAt")`.
3. **Database `CHECK` Constraints & Parent-Instrument Foreign Keys (Added After Backfill):**
   - **`"EmiPlan"` Foreclosure Snapshot Consistency (`chk_emi_plan_foreclosure_snapshots`):**
     ```sql
     ALTER TABLE "EmiPlan"
       ADD CONSTRAINT "uq_emi_plan_user_id_bank" UNIQUE ("userId", "id", "bankAccountId"),
       ADD CONSTRAINT "uq_emi_plan_user_id_card" UNIQUE ("userId", "id", "creditCardId"),
       ADD CONSTRAINT "chk_emi_plan_foreclosed_charges" CHECK (
         ("foreclosedInterestPaise" IS NULL OR "foreclosedInterestPaise" >= 0)
         AND ("foreclosedGstPaise" IS NULL OR "foreclosedGstPaise" >= 0)
         AND ("foreclosureFeePaise" IS NULL OR "foreclosureFeePaise" >= 0)
       ),
       ADD CONSTRAINT "chk_emi_plan_foreclosure_snapshots" CHECK (
         (
           "status" = 'FORECLOSED'
           AND "foreclosedPrincipalPaise" IS NOT NULL
           AND "foreclosedPrincipalPaise" > 0
           AND "foreclosedInterestPaise" IS NOT NULL
           AND "foreclosedGstPaise" IS NOT NULL
           AND "foreclosureFeePaise" IS NOT NULL
           AND "foreclosureEntryId" IS NOT NULL
           AND "foreclosedAt" IS NOT NULL
           AND "remainingPrincipalPaise" = 0
         )
         OR (
           "status" <> 'FORECLOSED'
           AND "foreclosedPrincipalPaise" IS NULL
           AND "foreclosedInterestPaise" IS NULL
           AND "foreclosedGstPaise" IS NULL
           AND "foreclosureFeePaise" IS NULL
           AND "foreclosureEntryId" IS NULL
           AND "foreclosedAt" IS NULL
         )
       );
     ```
   - **`"EmiInstallment"` Paid Bounds & Status Invariants (`chk_emi_installment_paid_bounds` + `chk_emi_installment_status_consistency`):**
     ```sql
     ALTER TABLE "EmiInstallment"
       ADD CONSTRAINT "chk_emi_installment_paid_bounds" CHECK (
         "paidPrincipalPaise" BETWEEN 0 AND "principalPaise"
         AND "paidInterestPaise" BETWEEN 0 AND "interestPaise"
         AND "paidGstPaise" BETWEEN 0 AND "gstPaise"
         AND "paidTotalPaise" = "paidPrincipalPaise" + "paidInterestPaise" + "paidGstPaise"
         AND "paidTotalPaise" BETWEEN 0 AND "totalPaise"
       ),
       ADD CONSTRAINT "chk_emi_installment_status_consistency" CHECK (
         (
           "status" = 'SCHEDULED'
           AND "paidPrincipalPaise" = 0
           AND "paidInterestPaise" = 0
           AND "paidGstPaise" = 0
           AND "paidTotalPaise" = 0
           AND "journalEntryId" IS NULL
         )
         OR (
           "status" = 'PARTIALLY_PAID'
           AND "paidTotalPaise" > 0
           AND "paidTotalPaise" < "totalPaise"
           AND "journalEntryId" IS NULL
         )
         OR (
           "status" = 'POSTED'
           AND "paidPrincipalPaise" = "principalPaise"
           AND "paidInterestPaise" = "interestPaise"
           AND "paidGstPaise" = "gstPaise"
           AND "paidTotalPaise" = "totalPaise"
           AND "journalEntryId" IS NOT NULL
         )
         OR (
           "status" = 'FORECLOSED'
           AND "paidTotalPaise" >= 0
           AND "paidTotalPaise" < "totalPaise"
           AND "journalEntryId" IS NULL
         )
         OR (
           "status" = 'CANCELLED'
           AND "paidPrincipalPaise" = 0
           AND "paidInterestPaise" = 0
           AND "paidGstPaise" = 0
           AND "paidTotalPaise" = 0
           AND "journalEntryId" IS NULL
         )
       );
     ```
   - **`"EmiInstallmentPayment"` Allocation, XOR & Parent-Plan Instrument Ownership Constraints:**
     ```sql
     ALTER TABLE "EmiInstallmentPayment"
       ADD CONSTRAINT "chk_emi_payment_values" CHECK (
         "paymentSequence" >= 1
         AND "amountPaise" > 0
         AND "gstAllocatedPaise" >= 0
         AND "interestAllocatedPaise" >= 0
         AND "principalAllocatedPaise" >= 0
         AND "amountPaise" = "gstAllocatedPaise" + "interestAllocatedPaise" + "principalAllocatedPaise"
       ),
       ADD CONSTRAINT "chk_emi_payment_instrument_xor" CHECK (
         ("bankAccountId" IS NOT NULL AND "creditCardId" IS NULL)
         OR ("creditCardId" IS NOT NULL AND "bankAccountId" IS NULL)
       ),
       ADD CONSTRAINT "EmiInstallmentPayment_plan_bank_fkey"
         FOREIGN KEY ("userId", "emiPlanId", "bankAccountId")
         REFERENCES "EmiPlan" ("userId", "id", "bankAccountId")
         ON DELETE RESTRICT,
       ADD CONSTRAINT "EmiInstallmentPayment_plan_card_fkey"
         FOREIGN KEY ("userId", "emiPlanId", "creditCardId")
         REFERENCES "EmiPlan" ("userId", "id", "creditCardId")
         ON DELETE RESTRICT;
     ```
     *How parent-instrument matching works at PostgreSQL level:* Because `chk_emi_payment_instrument_xor` ensures either `bankAccountId` or `creditCardId` is strictly `NOT NULL`, the corresponding 3-column FK (`EmiInstallmentPayment_plan_bank_fkey` or `EmiInstallmentPayment_plan_card_fkey`) has zero `NULL` columns and therefore enforces (`MATCH SIMPLE`) an exact match against the parent `EmiPlan`'s `userId`, `id`, and linked instrument. Combined with `chk_emi_plan_instrument_xor`, a `BANK_LOAN` plan rejects any card or any other bank account (even owned by the same user), and a `CREDIT_CARD` plan rejects any bank account or any other credit card with PostgreSQL `23503`.
4. **Payment History Immutability & Plan Delete Triggers:**
   - **Update `fn_prevent_delete_emi_plan_with_history()`** to also guard against `status IN ('POSTED', 'PARTIALLY_PAID', 'FORECLOSED')` on `"EmiInstallment"` or any row in `"EmiInstallmentPayment"`.
   - **Add `trg_emi_payment_prevent_delete` (`BEFORE DELETE ON "EmiInstallmentPayment"`)** raising `ERRCODE = 'P0001'`.
   - **Add `trg_emi_payment_immutable` (`BEFORE UPDATE ON "EmiInstallmentPayment"`)**:
     - Rejects mutation of `id`, `userId`, `emiPlanId`, `emiInstallmentId`, `paymentSequence`, `amountPaise`, `gstAllocatedPaise`, `interestAllocatedPaise`, `principalAllocatedPaise`, `bankAccountId`, `creditCardId`, `journalEntryId`, `paidAt`, and `createdAt` (`ERRCODE = 'P0001'`).
     - Allows only the single one-time transition `OLD."reversedByEntryId" IS NULL AND NEW."reversedByEntryId" IS NOT NULL`.

---

## 3. Waterfall Allocation Rules & Worked Examples

### 3.1 BigInt Waterfall Allocation (`1. GST -> 2. Interest -> 3. Principal`)
Given locked `EmiInstallment` (`status IN ('SCHEDULED', 'PARTIALLY_PAID')`) and requested `amountPaise > 0n`:

$$\text{remGst} = \text{gstPaise} - \text{paidGstPaise}$$
$$\text{remInterest} = \text{interestPaise} - \text{paidInterestPaise}$$
$$\text{remPrincipal} = \text{principalPaise} - \text{paidPrincipalPaise}$$
$$\text{remTotal} = \text{remGst} + \text{remInterest} + \text{remPrincipal} \equiv \text{totalPaise} - \text{paidTotalPaise}$$

1. **Overpayment Guard:** If `amountPaise > remTotal`, reject with `409 EMI_INSTALLMENT_OVERPAYMENT`.
2. **Allocation:**
   - `gstAllocatedPaise = amountPaise < remGst ? amountPaise : remGst`
   - `afterGst = amountPaise - gstAllocatedPaise`
   - `interestAllocatedPaise = afterGst < remInterest ? afterGst : remInterest`
   - `afterInterest = afterGst - interestAllocatedPaise`
   - `principalAllocatedPaise = afterInterest`
3. **Transitions:**
   - `nextPaidTotal = paidTotalPaise + amountPaise`
   - `installment.status`: `nextPaidTotal === inst.totalPaise ? "POSTED" : "PARTIALLY_PAID"`
   - `installment.journalEntryId`: `nextPaidTotal === inst.totalPaise ? entry.id : null`
   - `plan.remainingPrincipalPaise`: `plan.remainingPrincipalPaise - principalAllocatedPaise`
   - `plan.status`: `COMPLETED` only when `nextRemainingPrincipal === 0n` and no installments remain `SCHEDULED` or `PARTIALLY_PAID`.

### 3.2 Worked Example (3 Partial Payments Completing 1 Installment + Reversing Final Payment)
Installment #1: `principalPaise = 882000`, `interestPaise = 100000`, `gstPaise = 18000`, `totalPaise = 1000000` (₹10,000.00).

| Step | Event (`amountPaise`) | Remaining Before `(GST / Int / Prin)` | Allocated `(GST / Int / Prin)` | Paid After `(GST / Int / Prin / Total)` | Installment Status | Plan `remainingPrincipal` Delta |
|---|---|---|----|---|---|---|---|
| 0 | Scheduled | `18000 / 100000 / 882000` | — | `0 / 0 / 0 / 0` | `SCHEDULED` | `0` |
| 1 | Payment #1 (`50000`) | `18000 / 100000 / 882000` | `18000 / 32000 / 0` | `18000 / 32000 / 0 / 50000` | `PARTIALLY_PAID` | `0` |
| 2 | Payment #2 (`250000`) | `0 / 68000 / 882000` | `0 / 68000 / 182000` | `18000 / 100000 / 182000 / 300000` | `PARTIALLY_PAID` | `-182000` |
| 3 | Payment #3 (`700000`) | `0 / 0 / 700000` | `0 / 0 / 700000` | `18000 / 100000 / 882000 / 1000000` | `POSTED` | `-700000` |
| 4 | Reverse Payment #3 (`voidEntry`) | `0 / 0 / 0` | Reverts `0 / 0 / 700000` | `18000 / 100000 / 182000 / 300000` | `PARTIALLY_PAID` | `+700000` |

After Step 4, Payment #1 and Payment #2 remain intact (`reversedByEntryId = null`), installment status returns to `PARTIALLY_PAID`, `journalEntryId = null`, and `remainingPayablePaise = 700000`.

### 3.3 Sequential Installment Order & Schedule Cancellation
- Only the **lowest-numbered installment** with `status IN ('SCHEDULED', 'PARTIALLY_PAID')` may receive a payment (`409 EMI_INSTALLMENT_OUT_OF_ORDER` otherwise).
- Legacy `POST /api/v1/emis/:id/installments/:installmentNo/post` pays `remTotal` (`totalPaise - paidTotalPaise`) for the active `SCHEDULED` or `PARTIALLY_PAID` installment (and likewise rejects any mismatched `bankAccountId` on `BANK_LOAN` or any `bankAccountId` on `CREDIT_CARD`).
- Initial entry reversal (`initialEntryId`) is blocked (`409 EMI_HAS_POSTED_INSTALLMENTS`) if any active (`reversedByEntryId IS NULL`) `EmiInstallmentPayment` exists or any installment is `PARTIALLY_PAID`, `POSTED`, or `FORECLOSED`.

---

## 4. Double-Entry Ledger Accounting

Because `LedgerService.postEntryInTx` prohibits `JournalLine` amounts `<= 0n` (`LEDGER_NON_POSITIVE_AMOUNT`), zero-allocated components are dynamically omitted from lines:

- **Payment Journal Entry (`kind: "EMI_INSTALLMENT"`):**
  - If `principalAllocatedPaise > 0n`: `DEBIT LIABILITY (plan.principalLedgerAcctId)` = `principalAllocatedPaise`
  - If `interestAllocatedPaise + gstAllocatedPaise > 0n`: `DEBIT EXPENSE ("EMI Interest")` = `interestAllocatedPaise + gstAllocatedPaise`
  - Always (`amountPaise > 0n`): `CREDIT` settlement (`CreditCard.ledgerAccountId` for `CREDIT_CARD`, `BankAccount.ledgerAccountId` for `BANK_LOAN`) = `amountPaise`
- **Card Credit Limit Invariant (`CREDIT_CARD` EMI):**
  - `cardOutstanding` rises by `principalAllocated + interestAllocated + gstAllocated`; `activeEmiPrincipal` falls by `principalAllocated`.
  - Net impact on `availableCreditPaise = max(0, creditLimit - cardOutstanding - activeEmiPrincipal)` is exact reduction by `interestAllocated + gstAllocated` with zero double-counting of principal.
- **Reversals (`POST /api/v1/transactions/:id/reverse`):** `LedgerService.voidEntry` emits exact mirror `REVERSAL` lines preserving `totalDebits == totalCredits` and `reconcileUserLedger` health.

---

## 5. Verified Lock Graph, Concurrency & Deadlock-Safety Design

### 5.1 Audit of Existing `LedgerService.voidEntry` Lock Order
Direct inspection of `LedgerService.voidEntry` ([ledger.service.ts](file:///d:/My%20Projects/Finance%20tracker/apps/api/src/modules/ledger/ledger.service.ts#L963-L1065)) shows its **current** acquisition sequence:
1. `IdempotencyRecord` (`runIdempotent`)
2. `JournalEntry(entryId)` (`FOR UPDATE` at line 976)
3. `LedgerAccount` rows in `postEntryInTx` (`ORDER BY id ASC FOR UPDATE` at lines 124–125 / 1029)
4. `reversalHandlers` (at line 1047), where `EmiService.handleEntryReversalInTx` acquires `EmiPlan` -> `EmiInstallment` -> (new) `EmiInstallmentPayment`

Meanwhile, `EmiService.postInstallment`, `EmiService.forecloseEmi`, and planned `recordInstallmentPayment` lock in the order:
1. `IdempotencyRecord` (`runIdempotent`)
2. `CreditCard` or `BankAccount` (`FOR UPDATE`)
3. `EmiPlan` (`FOR UPDATE`) -> `EmiInstallment` (`FOR UPDATE`) -> `EmiInstallmentPayment` (`FOR UPDATE`)
4. `LedgerAccount` rows inside `postEntryInTx` (`ORDER BY id ASC FOR UPDATE`)

**Verified Deadlock Hazard if Unchanged:**  
Currently, `voidEntry` acquires **`LedgerAccount` BEFORE `EmiPlan`**, whereas payment/foreclosure acquires **`EmiPlan` BEFORE `LedgerAccount`**. Under concurrent payment/foreclosure + payment/foreclosure reversal on the same EMI plan (sharing `principalLedgerAcctId`, `EMI Interest`, or bank/card `LedgerAccount`), both transactions would deadlock (`40P01`).

### 5.2 Reconciled Canonical Lock Hierarchy (Zero-Cycle Proof)
To eliminate the `LedgerAccount <-> EmiPlan` inversion, `LedgerService.voidEntry` must execute a **pre-reversal domain lock/guard hook** (`registerPreReversalHandler`) **immediately after `lockJournalEntryForUpdate` and BEFORE `postEntryInTx` acquires any `LedgerAccount` locks** (using `handleEntryReversalInTx` only for updating `reversedByEntryId` once `reversalEntry.id` exists, while `EmiPlan` -> `EmiInstallment` -> `EmiInstallmentPayment` are already `FOR UPDATE`-locked!).

With that change, the global canonical lock hierarchy across all modules becomes:
```text
JournalEntry (only existing entry in voidEntry; never locked as existing row by payment/foreclosure)
  -> CreditCard (FOR UPDATE)
  -> BankAccount (FOR UPDATE)
  -> EmiPlan (ORDER BY id ASC FOR UPDATE when multiple on a card)
  -> EmiInstallment (ORDER BY installmentNo ASC FOR UPDATE)
  -> EmiInstallmentPayment (ORDER BY id ASC FOR UPDATE)
  -> CreditCardStatement (ORDER BY id ASC FOR UPDATE)
  -> LedgerAccount (ORDER BY id ASC FOR UPDATE)
```

*(Note on `CONVERT_CARD_PURCHASE` creation: In `createEmiPlan(CONVERT_CARD_PURCHASE)`, `CreditCard` and `EmiPlan` are locked before `lockJournalEntryForUpdate(convertedFromEntryId)`. Meanwhile, `voidEntry(originalExpenseId)` only inspects `EmiPlan` via `preReversalHandler` without touching `CreditCard` or locking `EmiPlan` unless `initialEntryId`/`convertedFromEntryId` matches — to close even the `CONVERT_CARD_PURCHASE` creation vs expense-reversal race, `voidEntry` on an `EXPENSE` only reads/locks `EmiPlan` where `convertedFromEntryId = originalId` AFTER locking `JournalEntry`, and **note**: `CONVERT_CARD_PURCHASE` `createEmiPlan` can ALSO lock `convertedFromEntryId`? No — `voidEntry` never waits on `CreditCard` AND `convertedFromEntryId` cannot have an active `EmiPlan` until `createEmiPlan` commits, so `voidEntry`'s `EmiPlan` check does not cycle on `EmiInstallmentPayment` or card installments; even simpler, for extra cleanliness `voidEntry` pre-lock on `JournalEntry(expense)` + `EmiPlan(convertedFromEntryId)` runs inside `JournalEntry`'s lock before `postEntryInTx`, and card `CreditCard -> EmiPlan` vs `createEmiPlan` is documented clearly as only needing `CreditCard` lock before `JournalEntry(convertedFromEntryId)` unless `voidEntry` locks `CreditCard` — which `voidEntry` **never** does!)*

### 5.3 Scenario-by-Scenario Lock & Concurrency Verification

| Scenario | Transaction A Lock Order | Transaction B Lock Order | Shared Locks & Order Preserved? | Outcome |
|---|---|---|---|---|
| **1. Payment vs Payment** (same installment or same plan) | `Instrument (Card/Bank) -> EmiPlan -> EmiInstallment -> EmiInstallmentPayment -> LedgerAccount(sorted)` | `Instrument (Card/Bank) -> EmiPlan -> EmiInstallment -> EmiInstallmentPayment -> LedgerAccount(sorted)` | Identical order on all shared tables | Serializes on `Instrument`/`EmiPlan`; second transaction re-reads updated `paidTotalPaise` and rejects overpayment (`409`) or settles exact remaining balance. |
| **2. Payment vs Foreclosure** | `Instrument -> EmiPlan -> EmiInstallment -> EmiInstallmentPayment -> LedgerAccount(sorted)` | `Instrument -> EmiPlan -> EmiInstallment -> EmiInstallmentPayment -> LedgerAccount(sorted)` | Identical order on all shared tables | If Payment commits first (`PARTIALLY_PAID`), Foreclosure settles updated `remainingPrincipal + unpaid accrued Interest/GST`. If Foreclosure commits first, Payment rejects (`409 EMI_NOT_ACTIVE`). |
| **3. Payment vs Reversal** (`recordInstallmentPayment` vs `voidEntry` of earlier payment) | `Instrument -> EmiPlan -> EmiInstallment -> EmiInstallmentPayment -> LedgerAccount(sorted)` | `JournalEntry(target) -> [pre-lock: EmiPlan -> EmiInstallment -> EmiInstallmentPayment] -> LedgerAccount(sorted)` | Shared subset: `EmiPlan -> EmiInstallment -> EmiInstallmentPayment -> LedgerAccount(sorted)` (`Instrument` not locked by B; `JournalEntry(target)` not locked by A) | **No cycle.** Whichever acquires `EmiPlan` first finishes cleanly; second sees updated state (`LIFO` check passes or rejects `409 EMI_PAYMENT_REVERSAL_OUT_OF_ORDER`). |
| **4. Foreclosure vs Reversal** (`forecloseEmi` vs `voidEntry` of payment or foreclosure) | `Instrument -> EmiPlan -> EmiInstallment -> EmiInstallmentPayment -> LedgerAccount(sorted)` | `JournalEntry(target) -> [pre-lock: EmiPlan -> EmiInstallment -> EmiInstallmentPayment] -> LedgerAccount(sorted)` | Shared subset: `EmiPlan -> EmiInstallment -> EmiInstallmentPayment -> LedgerAccount(sorted)` | **No cycle.** Serializes strictly on `EmiPlan`: if Foreclosure commits first, payment reversal rejects (`409 EMI_ALREADY_FORECLOSED`); if Reversal commits first, Foreclosure settles restored principal/arrears. |
| **5. Shared Bank / Card Concurrency** (two EMIs on same card, card purchase + EMI foreclosure, or bank EMI + bank transfer) | `CreditCard` / `BankAccount` -> `EmiPlan(ORDER BY id ASC)` -> `LedgerAccount(sorted)` | Card Purchase: `CreditCard -> EmiPlan(ORDER BY id ASC) -> LedgerAccount(sorted)`; Bank Expense/Transfer: `LedgerAccount(sorted)` | `CreditCard` -> `EmiPlan(id ASC)` -> `LedgerAccount(id ASC)` strictly monotonic; `BankAccount` never acquired after `LedgerAccount` | **No cycle.** Shared card credit limit (`availableCreditPaise`) and bank balance (`INSUFFICIENT_BALANCE`) remain exact under high concurrency. |

### 5.4 Idempotency & Payment Reversal Rules
- **`recordInstallmentPayment`** runs inside `LedgerService.runIdempotent()`: duplicate concurrent retries with same `Idempotency-Key` and body return cached `200 { replayed: true }`; same key with differing body rejects `409 IDEMPOTENCY_CONFLICT`.
- **Global LIFO Reversal Ordering:** Because waterfall allocation of Payment `N+1` depends on Payment `N` having already settled prior GST/interest/principal tiers, reversing any payment other than the **single latest non-reversed `EmiInstallmentPayment` across the entire EMI plan** (highest `installmentNo` with active payments, highest `paymentSequence`) is rejected with `409 EMI_PAYMENT_REVERSAL_OUT_OF_ORDER`.

---

## 6. Foreclosure After Partial Payments (Policy F1)

When `POST /api/v1/emis/:id/foreclose` runs on an `ACTIVE` plan:
1. Lock instrument (`CreditCard` or `BankAccount`), `EmiPlan`, `EmiInstallment`s, and active `EmiInstallmentPayment`s.
2. Identify if any installment has `status === "PARTIALLY_PAID"` (at most one can exist due to sequential posting):
   - `remainingPrincipalPaise = plan.remainingPrincipalPaise` *(already reduced by all `principalAllocatedPaise` from partial payments)*
   - `accruedUnpaidInterestPaise = partialInst ? (partialInst.interestPaise - partialInst.paidInterestPaise) : 0n`
   - `accruedUnpaidGstPaise = partialInst ? (partialInst.gstPaise - partialInst.paidGstPaise) : 0n`
   - Trailing `SCHEDULED` installments contribute `0n` interest and `0n` GST (forgiven).
3. Verify credit limit (if `CREDIT_CARD`, available credit must cover `accruedUnpaidInterestPaise + accruedUnpaidGstPaise + foreclosureFeePaise`) or bank balance (`remainingPrincipal + accruedUnpaidInterest + accruedUnpaidGst + foreclosureFee`).
4. Post balanced `EMI_FORECLOSURE` journal entry:
   - `DEBIT  LIABILITY (plan.principalLedgerAcctId)` = `remainingPrincipalPaise`
   - *(If `accruedUnpaidInterestPaise + accruedUnpaidGstPaise > 0n`)* `DEBIT EXPENSE ("EMI Interest")` = `accruedUnpaidInterestPaise + accruedUnpaidGstPaise`
   - *(If `foreclosureFeePaise > 0n`)* `DEBIT EXPENSE ("Bank Charges")` = `foreclosureFeePaise`
   - `CREDIT` settlement instrument = total settlement sum
5. Persist `foreclosedPrincipalPaise`, `foreclosedInterestPaise`, `foreclosedGstPaise`, `foreclosureFeePaise`, `remainingPrincipalPaise = 0n`, `foreclosureEntryId = entry.id`, `foreclosedAt`, `status = "FORECLOSED"`, mark `PARTIALLY_PAID` & `SCHEDULED` installments `FORECLOSED`, and write `AuditLog(EMI_FORECLOSED)`.

---

## 7. API Endpoints & Contracts

All endpoints enforce `requireAuth`, derive `userId` from verified JWT claims, validate inputs with Zod, and use `{ success: true, data, meta? }`.

1. **`POST /api/v1/emis/:id/installments/:installmentNo/payments`** (`Idempotency-Key` supported)
   - Body: `{ amountPaise: string, bankAccountId?: string, occurredAt?: string, notes?: string, referenceNumber?: string }`
   - Service-level instrument validation:
     - For `CREDIT_CARD` EMI: rejects any supplied `bankAccountId` (`400 VALIDATION_ERROR`) and binds payment exclusively to `plan.creditCardId`.
     - For `BANK_LOAN` EMI: if `bankAccountId` is provided, requires `bankAccountId === plan.bankAccountId`; rejects mismatched bank accounts even when owned by the same user (`400 INVALID_EMI_INSTRUMENT`), then binds exclusively to `plan.bankAccountId`.
   - Returns `201` (or `200 { meta: { replayed: true } }`) with `{ emiPlan, installment, payment, entry }`.
2. **`GET /api/v1/emis/:id/installments/:installmentNo/payments`**
   - Query: `includeReversed?: boolean` (default `true`). Returns ordered `payments[]` + installment remaining component breakdown.
3. **`GET /api/v1/emis/:id/payments`**
   - Query: `installmentNo?`, `includeReversed?`, `page`, `limit`. Returns paginated plan payment history.
4. **`GET /api/v1/emis/:id/payments/:paymentId`**
   - Returns detailed `SerializedEmiInstallmentPayment` (`amountPaise`, `gstAllocatedPaise`, `interestAllocatedPaise`, `principalAllocatedPaise`, `journalEntryId`, `reversedByEntryId`, `paidAt`).
5. **`POST /api/v1/transactions/:journalEntryId/reverse`**
   - Reuses existing ledger reversal flow; routes automatically through `preReversalHandler` + `EmiService.handleEntryReversalInTx`.
6. **Backward-Compatible Existing Endpoints:**
   - `GET /api/v1/emis/:id` & `POST /api/v1/emis/:id/installments/:installmentNo/post` retain all Step 4 fields and additionally expose `paidPrincipalPaise`, `paidInterestPaise`, `paidGstPaise`, `paidTotalPaise`, `remainingPrincipalPaise`, `remainingInterestPaise`, `remainingGstPaise`, and `remainingPayablePaise` on each installment.

---

## 8. Comprehensive Test Matrix

Automated tests in `apps/api/tests/emi-partial-payments.test.ts`:

1. **Waterfall Allocation & Completion:**
   - Partial GST only; GST + partial interest (`principalAllocated = 0n`, verifying ledger lines omit zero-amount principal line cleanly); multi-payment exact settlement (`SCHEDULED -> PARTIALLY_PAID -> POSTED`); finishing a `PARTIALLY_PAID` installment via legacy `/post`.
2. **3-Payment Settlement + Final Payment Reversal Regression (Correction E):**
   - Complete an installment via 3 partial payments (e.g., `₹500 + ₹2,500 + ₹7,000` on `₹10,000`), reverse Payment #3 via `/transactions/:entry3Id/reverse`, and verify:
     - Payment #1 and Payment #2 `EmiInstallmentPayment` rows remain intact (`reversedByEntryId === null`) with original allocations.
     - Payment #3 has `reversedByEntryId` populated.
     - Installment returns to `status = "PARTIALLY_PAID"` with `journalEntryId = null`, exact `paid*` sums, exact `remainingPrincipalPaise` and `remainingPayablePaise`, and `EmiPlan.remainingPrincipalPaise` restored accurately.
3. **Validation & Overpayment Guards:**
   - `amountPaise > remainingPayablePaise` -> `409 EMI_INSTALLMENT_OVERPAYMENT`; installment `#2` while `#1` is `PARTIALLY_PAID` -> `409 EMI_INSTALLMENT_OUT_OF_ORDER`; `bankAccountId` override on `CREDIT_CARD` EMI -> `400 VALIDATION_ERROR`; insufficient bank funds -> `422 INSUFFICIENT_BALANCE`.
4. **LIFO Reversals:**
   - Non-LIFO payment reversal -> `409 EMI_PAYMENT_REVERSAL_OUT_OF_ORDER`; `initialEntryId` reversal while `PARTIALLY_PAID` payment exists -> `409 EMI_HAS_POSTED_INSTALLMENTS`; sequential LIFO reversal back to `SCHEDULED` (`0` paid) then re-payment; reversing final payment on `COMPLETED` plan restores `ACTIVE` + `PARTIALLY_PAID`.
5. **Foreclosure After Partial Payments & Foreclosure Reversal:**
   - Partial payment leaves unpaid interest/GST -> foreclosure settles `remainingPrincipal + unpaidAccruedInterest + unpaidAccruedGst + fee`, forgives future scheduled interest/GST, writes all 3 snapshot columns (`foreclosedPrincipalPaise`, `foreclosedInterestPaise`, `foreclosedGstPaise`), and moves `PARTIALLY_PAID` & `SCHEDULED` to `FORECLOSED`.
   - Reversing installment payment while `FORECLOSED` -> `409 EMI_ALREADY_FORECLOSED`.
   - Reversing foreclosure restores plan to `ACTIVE`, restores `remainingPrincipalPaise`, clears all foreclosure snapshot fields to `null`, restores partial installment back to `PARTIALLY_PAID` and trailing ones back to `SCHEDULED`.
6. **Concurrency & Idempotency (All 5 Scenarios):**
   - Concurrent partial payments racing toward overpayment (`2 x ₹7,000` against `₹10,000` remaining -> exact 1 succeeds, 1 fails `409`).
   - Concurrent identical `Idempotency-Key` retries -> 1 processes, 1 replays `200 replayed: true` with 1 `JournalEntry`.
   - Concurrent payment + foreclosure (no deadlock, clean serialization).
   - Concurrent payment + reversal and foreclosure + reversal (verified against reconciled pre-lock order, zero `40P01` deadlocks).
   - Shared card/bank concurrency (`CREDIT_CARD` purchase + card EMI partial payment; multiple EMIs on same card).
7. **Database Constraints, Triggers, Multi-Tenant Isolation & Backfill Safety:**
   - Direct SQL violations of `chk_emi_installment_paid_bounds`, `chk_emi_installment_status_consistency`, `chk_emi_payment_values`, `chk_emi_plan_foreclosure_snapshots`, `EmiInstallmentPayment_plan_bank_fkey`, `EmiInstallmentPayment_plan_card_fkey` (mismatched same-user instrument rejected at DB layer), `UPDATE` on immutable `EmiInstallmentPayment` fields, `DELETE` on `EmiInstallmentPayment`, and cross-user composite FKs all fail at PostgreSQL layer (`23514` / `P0001` / `23503`).
   - Service rejects mismatched `bankAccountId` on `BANK_LOAN` and any `bankAccountId` on `CREDIT_CARD` in both partial and full installment endpoints.
   - Cross-user API reads/writes return `404`.
   - `POST /api/v1/ledger/reconcile` passes (`isHealthy: true`) and all existing 57 Phase 1–3 tests remain green.

---

## 9. Ordered Implementation Plan

1. **Pre-Lock Hook Support (`apps/api/src/modules/ledger/ledger.service.ts`):** Add `registerPreReversalHandler` executed right after `lockJournalEntryForUpdate` and before `postEntryInTx` inside `voidEntry`, ensuring domain locks precede `LedgerAccount` locks globally.
2. **Prisma Schema & Incremental Migration (`apps/api/prisma/schema.prisma`, new migration, `tests/helpers/test-db.ts`):** Implement `PARTIALLY_PAID`, `EmiInstallment.paid*`, `EmiPlan` snapshot columns & `(userId, id, bankAccountId)` / `(userId, id, creditCardId)` unique keys, `EmiInstallmentPayment`, historical backfill SQL, all `CHECK` + parent-instrument FK constraints, immutability/delete triggers, apply to `rupee_ledger` & `rupee_ledger_test`, generate Prisma Client, and add `"EmiInstallmentPayment"` to `cleanTestDatabase()`.
3. **Types & Schemas (`emis.types.ts`, `emis.schema.ts`):** Add `SerializedEmiInstallmentPayment`, extend `SerializedEmiInstallment`, and define Zod validators.
4. **Repository (`emis.repository.ts`):** Implement `lockEmiInstallmentPaymentsForUpdate`, `createInstallmentPayment`, `listPaymentsByPlan`, `listPaymentsByInstallment`, `findPaymentById`, and `resolvePreReversalEmiLocks`.
5. **Service, Controller & Routes (`emis.service.ts`, `emis.controller.ts`, `emis.routes.ts`):** Implement service-level instrument-matching checks, BigInt waterfall allocator, `recordInstallmentPayment` + unified `postInstallment`, payment list/detail methods, Policy F1 `forecloseEmi` & reversal restoration, and pre-lock + post-entry `handleEntryReversalInTx` handlers.
6. **Tests & Full Workspace Verification:** Implement `apps/api/tests/emi-partial-payments.test.ts` + backfill/DB trigger checks, and run `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, and `pnpm test`.

---

**Architecture Status:** `READY FOR IMPLEMENTATION`

