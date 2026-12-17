# Phase 3 Architecture & Design Specification — RupeeLedger

> **Scope**: Budgets, EMIs & Amortization, Subscriptions, Reminders, and Monthly Analytics & Net Worth  
> **Status**: `DESIGN APPROVED — READY FOR PHASE 3 IMPLEMENTATION` (Documentation Only — Zero Phase 3 Code or Migrations Written)  
> **Zero-Cost Guarantee**: 100% FOSS TypeScript / Node.js 24 LTS / Express 5 / Prisma 7 / PostgreSQL 16.16; zero paid services or external workers.

---

## 1. Phase 1 & Phase 2 Alignment & Implementation Status

All Phase 3 designs build strictly on the **implemented** Phase 1 and Phase 2 codebase without altering existing applied migrations (`20261206092419_init_phase1`, `20261206100500_protect_account_category_history_delete`, `20261213123536_phase2_credit_cards_and_statements`) or weakening any accounting invariant.

### Implementation Status Matrix
| Component | Status | Verified Symbols / Endpoints in Repo |
| :--- | :--- | :--- |
| **Auth, Users & Sessions** | **Implemented (Phase 1)** | `User` (`id`, `email`, `fullName`, `currency`, `timezone`), `Session`, `RefreshTokenHistory`; `/api/v1/auth/*` |
| **Core Double-Entry Ledger** | **Implemented (Phase 1)** | `LedgerAccount` (`ASSET`, `LIABILITY`, `INCOME`, `EXPENSE`, `EQUITY`), `JournalEntry` (`postedDateIst`, `occurredAt`, `reversesEntryId`, `linkedRefundForId`), `JournalLine`, `IdempotencyRecord`, `AuditLog`; `LedgerService.postEntryInTx()`, `voidEntry()`, `runIdempotent()`, `reconcileUserLedger()` |
| **Bank Accounts, Savings Goals & Categories** | **Implemented (Phase 1)** | `BankAccount` (`includeInNetWorth`, `isArchived`), `SavingsGoal`, `SavingsGoalAllocation`, `Category` (`INCOME`, `EXPENSE`, `SYSTEM`, `isSystem`, `isArchived`) |
| **Credit Cards & Statements** | **Implemented (Phase 2)** | `CreditCard` (`creditLimitPaise`, `statementCycleDay`, `gracePeriodDays`, `minDuePercentBps`, `minDueFloorPaise`, `openingDate`, `isArchived`), `CreditCardStatement`, `CreditCardStatementLine`, `StatementPaymentAllocation`, `StatementCreditAllocation`; `/api/v1/credit-cards/*` |
| **Budgets, EMIs, Subscriptions, Reminders, Analytics** | **Not Yet Implemented (Proposed Phase 3)** | `Budget`, `EmiPlan`, `EmiInstallment`, `Subscription`, `SubscriptionPayment`, `Reminder`, `NetWorthSnapshot`; `/api/v1/{budgets,emis,subscriptions,reminders,analytics}/*` |

```mermaid
flowchart LR
    Budgets["budgets (Phase 3 - Proposed)"] --> Ledger["ledger (Phase 1 - Implemented)"]
    EMIs["emis (Phase 3 - Proposed)"] --> Ledger
    EMIs --> Cards["credit-cards (Phase 2 - Implemented)"]
    Subs["subscriptions (Phase 3 - Proposed)"] --> Ledger
    Subs --> Cards
    Subs --> Reminders["reminders (Phase 3 - Proposed)"]
    Reminders --> Cards
    Reminders --> EMIs
    Analytics["analytics (Phase 3 - Proposed)"] --> Ledger
    Analytics --> Cards
    Analytics --> EMIs
```

---

## 2. Proposed Database Schema & Multi-Tenant Constraints (Phase 3 — Not Yet Implemented)

### Proposed Enum Additions
- Extend `TransactionKind`: add `EMI_CONVERSION`, `EMI_INSTALLMENT`, `EMI_FORECLOSURE`.
- New enums:
  - `EmiSourceType`: `CREDIT_CARD`, `BANK_LOAN`
  - `EmiCreationMode`: `NEW_PURCHASE`, `CONVERT_CARD_PURCHASE`, `NEW_LOAN_DISBURSEMENT`, `OPENING_EXISTING`
  - `EmiStatus`: `ACTIVE`, `COMPLETED`, `FORECLOSED`, `CANCELLED`
  - `InstallmentStatus`: `SCHEDULED`, `POSTED`, `FORECLOSED`, `CANCELLED`
  - `RecurrenceCadence`: `WEEKLY`, `MONTHLY`, `QUARTERLY`, `YEARLY`, `CUSTOM_DAYS`
  - `SubscriptionStatus`: `ACTIVE`, `PAUSED`, `CANCELLED`
  - `ReminderType`: `CC_BILL_DUE`, `EMI_DUE`, `SUBSCRIPTION_RENEWAL`, `SALARY_CHECKIN`, `CUSTOM`
  - `ReminderStatus`: `PENDING`, `SENT`, `DISMISSED`, `COMPLETED`, `CANCELLED`

```mermaid
erDiagram
    User ||--o{ Budget : "sets"
    Category ||--o{ Budget : "scopes"
    User ||--o{ EmiPlan : "tracks"
    LedgerAccount ||--o| EmiPlan : "backs_principal_liability"
    CreditCard ||--o{ EmiPlan : "blocks_limit_for"
    BankAccount ||--o{ EmiPlan : "links_loan_account"
    JournalEntry ||--o| EmiPlan : "converted_or_initial_or_foreclosed_by"
    EmiPlan ||--|{ EmiInstallment : "amortizes"
    JournalEntry ||--o| EmiInstallment : "posted_by"
    User ||--o{ Subscription : "tracks"
    Category ||--o{ Subscription : "classifies"
    BankAccount ||--o{ Subscription : "pays"
    CreditCard ||--o{ Subscription : "charges"
    Subscription ||--o{ SubscriptionPayment : "records_occurrence"
    JournalEntry ||--o| SubscriptionPayment : "posts"
    User ||--o{ Reminder : "receives"
    User ||--o{ NetWorthSnapshot : "archives"
```

### Proposed Models, Composite Tenant FKs & PostgreSQL Constraints

Every Phase 3 table includes `userId` (`@db.Uuid`), `@@unique([userId, id])`, `@db.Timestamptz(3)` for instants, `@db.Date` for calendar dates, `BigInt` for paise, and composite `[userId, relatedId]` foreign keys referencing `[userId, id]` with `ON DELETE RESTRICT` on all financial tables:

1. **`Budget`**:
   - Fields: `id`, `userId`, `categoryId` (`String? @db.Uuid`), `monthKey` (`String @db.VarChar(7)`), `limitPaise` (`BigInt`), `alertAtPercent` (`Int @default(80)`), `rolloverEnabled` (`Boolean @default(false)`), `carryoverPaise` (`BigInt @default(0)`), `createdAt`, `updatedAt`.
   - Composite FK: `[userId, categoryId]` → `Category([userId, id])` (`ON DELETE RESTRICT`).
   - Constraints:
     - `@@unique([userId, categoryId, monthKey])`
     - Partial unique index: `CREATE UNIQUE INDEX "uq_budget_overall_month" ON "Budget" ("userId", "monthKey") WHERE "categoryId" IS NULL;`
     - `CHECK ("limitPaise" > 0 AND "carryoverPaise" >= 0 AND "alertAtPercent" BETWEEN 1 AND 100 AND "monthKey" ~ '^\d{4}-(0[1-9]|1[0-2])$')`

2. **`EmiPlan`**:
   - Fields: `id`, `userId`, `principalLedgerAcctId` (`@unique`), `sourceType`, `creationMode`, `creditCardId?`, `bankAccountId?`, `convertedFromEntryId?` (`@unique`), `initialEntryId?` (`@unique`), `foreclosureEntryId?` (`@unique`), `title`, `merchant?`, `principalPaise`, `remainingPrincipalPaise`, `foreclosedPrincipalPaise?`, `annualInterestBps`, `gstRateBps`, `processingFeePaise`, `foreclosureFeePaise?`, `tenureMonths`, `startDate` (`@db.Date`), `emiDayOfMonth`, `status`, `foreclosedAt?` (`@db.Timestamptz(3)`), `createdAt`, `updatedAt`.
   - Composite FKs (`ON DELETE RESTRICT`):
     - `[userId, principalLedgerAcctId]` → `LedgerAccount([userId, id])`
     - `[userId, creditCardId]` → `CreditCard([userId, id])`
     - `[userId, bankAccountId]` → `BankAccount([userId, id])`
     - `[userId, convertedFromEntryId]` → `JournalEntry([userId, id])`
     - `[userId, initialEntryId]` → `JournalEntry([userId, id])`
     - `[userId, foreclosureEntryId]` → `JournalEntry([userId, id])`
   - Constraints:
     - `CHECK ("principalPaise" >= "tenureMonths" AND "tenureMonths" BETWEEN 1 AND 360)` *(guarantees >= 1 paise principal per month)*
     - `CHECK ("remainingPrincipalPaise" >= 0 AND "remainingPrincipalPaise" <= "principalPaise")`
     - `CHECK ("annualInterestBps" BETWEEN 0 AND 10000 AND "gstRateBps" BETWEEN 0 AND 5000)`
     - `CHECK ("processingFeePaise" >= 0 AND ("foreclosureFeePaise" IS NULL OR "foreclosureFeePaise" >= 0))`
     - `CHECK ("emiDayOfMonth" BETWEEN 1 AND 28)`
     - Instrument XOR check: `CHECK (("sourceType" = 'CREDIT_CARD' AND "creditCardId" IS NOT NULL AND "bankAccountId" IS NULL) OR ("sourceType" = 'BANK_LOAN' AND "bankAccountId" IS NOT NULL AND "creditCardId" IS NULL))`
     - Creation-mode consistency check: `CHECK (("creationMode" = 'CONVERT_CARD_PURCHASE' AND "sourceType" = 'CREDIT_CARD' AND "convertedFromEntryId" IS NOT NULL) OR ("creationMode" <> 'CONVERT_CARD_PURCHASE' AND "convertedFromEntryId" IS NULL))`
     - Partial unique index preventing double-conversion even if cancelled plan cleanup occurs: `CREATE UNIQUE INDEX "uq_emi_active_converted_entry" ON "EmiPlan" ("userId", "convertedFromEntryId") WHERE "convertedFromEntryId" IS NOT NULL AND "status" <> 'CANCELLED';`
     - `BEFORE DELETE` trigger blocking physical deletion of `EmiPlan` if any `JournalLine` exists on `principalLedgerAcctId` or any installment is `POSTED`/`FORECLOSED` (`P0001`).

3. **`EmiInstallment`**:
   - Fields: `id`, `userId`, `emiPlanId`, `installmentNo`, `dueDate` (`@db.Date`), `principalPaise`, `interestPaise`, `gstPaise`, `totalPaise`, `status`, `journalEntryId?` (`@unique`), `postedAt?` (`@db.Timestamptz(3)`).
   - Composite FKs (`ON DELETE RESTRICT`):
     - `[userId, emiPlanId]` → `EmiPlan([userId, id])`
     - `[userId, journalEntryId]` → `JournalEntry([userId, id])`
   - Constraints:
     - `@@unique([emiPlanId, installmentNo])`, `@@unique([userId, journalEntryId])`
     - `CHECK ("installmentNo" >= 1 AND "principalPaise" >= 0 AND "interestPaise" >= 0 AND "gstPaise" >= 0 AND "totalPaise" = "principalPaise" + "interestPaise" + "gstPaise" AND "totalPaise" > 0)`
     - `BEFORE DELETE` trigger blocking deletion (`P0001`).

4. **`Subscription` & `SubscriptionPayment`**:
   - `Subscription`: `id`, `userId`, `name`, `amountPaise`, `cadence`, `customDays?`, `anchorDay` (`Int`, `1..31`), `nextDueDate` (`@db.Date`), `categoryId`, `bankAccountId?`, `creditCardId?`, `reminderLeadDays` (`Int @default(3)`), `status`, `createdAt`, `updatedAt`.
     - Composite FKs to `Category([userId, id])`, `BankAccount([userId, id])`, `CreditCard([userId, id])` (`ON DELETE RESTRICT`).
     - `CHECK ("amountPaise" > 0 AND "reminderLeadDays" BETWEEN 0 AND 30)`
     - `CHECK (NOT ("bankAccountId" IS NOT NULL AND "creditCardId" IS NOT NULL))`
     - `CHECK ("cadence" <> 'CUSTOM_DAYS' OR ("customDays" IS NOT NULL AND "customDays" BETWEEN 1 AND 365))`
   - `SubscriptionPayment` (Occurrence-level duplicate prevention):
     - `id`, `userId`, `subscriptionId`, `billingDate` (`@db.Date`), `journalEntryId` (`@unique`), `reversedByEntryId?`, `createdAt`.
     - Composite FKs to `Subscription([userId, id])`, `JournalEntry([userId, id])` (`journalEntryId` & `reversedByEntryId`) (`ON DELETE RESTRICT`).
     - Partial unique index preventing two active payments for the exact same billing occurrence: `CREATE UNIQUE INDEX "uq_subscription_active_billing_date" ON "SubscriptionPayment" ("userId", "subscriptionId", "billingDate") WHERE "reversedByEntryId" IS NULL;`

5. **`Reminder`**:
   - Fields: `id`, `userId`, `type`, `title`, `body?`, `relatedEntityType?` (`'CreditCardStatement' | 'EmiInstallment' | 'Subscription'`), `relatedId?` (`@db.Uuid`), `dueDate` (`@db.Date`), `remindAt` (`@db.Timestamptz(3)`), `dedupKey` (`String? @db.VarChar(160)`), `status`, `completedAt?` (`@db.Timestamptz(3)`), `createdAt`, `updatedAt`.
   - `@@unique([userId, dedupKey])`, `@@index([userId, status, remindAt])`.

6. **`NetWorthSnapshot`**:
   - Fields: `id`, `userId`, `snapshotDate` (`@db.Date`), `totalAssetsPaise` (`BigInt`), `totalLiabilitiesPaise` (`BigInt`), `netWorthPaise` (`BigInt`), `breakdownJson` (`Json`), `createdAt`, `updatedAt`.
   - `@@unique([userId, snapshotDate])`
   - `CHECK ("netWorthPaise" = "totalAssetsPaise" - "totalLiabilitiesPaise" AND "totalAssetsPaise" >= 0 AND "totalLiabilitiesPaise" >= 0)`

---

## 3. Exact Reducing-Balance EMI Math (`packages/shared/src/emis/amortization.ts`)

### Inputs & Supported Principal Domain
- $P$ = `principalPaise` (`BigInt`, $n \le P \le \text{MAX\_EMI\_PRINCIPAL\_PAISE}$, where `MAX_EMI_PRINCIPAL_PAISE = 10n ** 14n` = `₹1 lakh crore` / `₹10^{12}`)
  - **PostgreSQL `BIGINT` Maximum**: Signed 64-bit integer limit is `2^63 - 1 = 9,223,372,036,854,775,807n` (`~9.22 × 10^{18}` paise).
  - **General Phase 1/2 Zod Schemas**: `positivePaiseStringSchema` validates `/^[1-9]\d*$/` without an upper ceiling.
  - **EMI Engine Individual Plan Domain Limit (`10^14` paise)**: At PostgreSQL `BIGINT` max (`9.22 × 10^18`), fixed-point drift $\delta_{\text{fp}}$ reaches `0.123` paise (`B = 1, n = 2`, exceeding `10^-4`) AND a single-installment `totalPaise` (`P + interest + gst` at `B = 10000, G = 5000, n = 1`) reaches `1.038 × 10^19`, overflowing PostgreSQL `BIGINT` (`22003`). Bounding each **individual** EMI plan to `principalPaise <= MAX_EMI_PRINCIPAL_PAISE` (`10^14` paise) ensures each individual plan's `principalPaise`, per-installment `totalPaise` (`<= 1.125 × 10^14`), and single-plan transaction stay $> 80{,}000\times$ below PostgreSQL signed `BIGINT` max, and proves $\delta_{\text{fp}} \le 1.03 \times 10^{-5} < 10^{-4}$ analytically across all `(B, n)`. Note: this per-plan limit governs single EMI plan amortization precision and single-installment/per-transaction safety; it does not by itself enforce an aggregate cap across all historical user `LedgerAccount.cachedBalancePaise` balances. Inputs exceeding `MAX_EMI_PRINCIPAL_PAISE` are rejected explicitly (`422 INVALID_EMI_SCHEDULE`).
- $n$ = `tenureMonths` (`Int`, $1 \le n \le 360$)
- $B$ = `annualInterestBps` (`Int`, $0 \le B \le 10000$)
- $G$ = `gstRateBps` (`Int`, $0 \le G \le 5000$)

### Deterministic `BigInt` Fixed-Point Algorithm
1. Define scale $S = 10^{24}$ (`FP_SCALE = 10n ** 24n`), exact non-negative half-up integer division, and exact non-negative ceiling division (zero floats):
   $$\text{roundHalfUpDiv}(a, b) = \left\lfloor \frac{a + \lfloor b / 2 \rfloor}{b} \right\rfloor, \qquad \text{ceilDiv}(a, b) = \left\lfloor \frac{a + b - 1}{b} \right\rfloor\ (a > 0;\ 0\text{ if }a=0) \qquad (a \ge 0,\ b > 0)$$
2. **Case A ($B = 0$ — No-Cost EMI)**:
   - $\text{base} = \lfloor P / n \rfloor$, $\text{rem} = P \bmod n$.
   - For $k = 1 \dots n$: $\text{principal}_k = \text{base} + (k \le \text{rem} ? 1 : 0)$, $\text{interest}_k = 0$, $\text{gst}_k = 0$, $\text{total}_k = \text{principal}_k$.
   - Guarantee: $\sum_{k=1}^{n} \text{principal}_k \equiv P$.
3. **Case B ($B > 0$ — Reducing Balance)**:
   - Monthly rate in fixed-point $S$:
     $$r_{\text{fp}} = \text{roundHalfUpDiv}(\text{BigInt}(B) \times S,\ 120\_000n)$$
   - Fixed-point multiplication: $\text{fpMul}(x, y) = \text{roundHalfUpDiv}(x \times y,\ S)$.
   - Compound factor $F_{\text{fp}} = (S + r_{\text{fp}})^n$ computed via $O(\log n)$ binary exponentiation using `fpMul`.
   - Base monthly EMI (rounded half-up to integer paise):
     $$\text{baseEmiPaise} = \text{roundHalfUpDiv}\!\left(P \times r_{\text{fp}} \times F_{\text{fp}},\ (F_{\text{fp}} - S) \times S\right)$$
   - Schedule generation (`remaining = P`, no `max(0n, ...)` or `min(remaining, ...)` clamping):
     - For $k = 1 \dots n - 1$:
       - $\text{interest}_k = \text{roundHalfUpDiv}(\text{remaining} \times \text{BigInt}(B),\ 120\_000n)$
       - **Reject** immediately (`INVALID_EMI_SCHEDULE`) if $\text{baseEmiPaise} \le \text{interest}_k$ *(no zero-principal or negative amortization allowed)*.
       - $\text{principal}_k = \text{baseEmiPaise} - \text{interest}_k$
       - **Reject** immediately (`INVALID_EMI_SCHEDULE`) if $\text{principal}_k \ge \text{remaining}$ *(no early payoff before final installment $n$ allowed)*.
       - $\text{remaining} \leftarrow \text{remaining} - \text{principal}_k$
       - $\text{gst}_k = \text{roundHalfUpDiv}(\text{interest}_k \times \text{BigInt}(G),\ 10\_000n)$
       - $\text{total}_k = \text{principal}_k + \text{interest}_k + \text{gst}_k$
     - For final installment $k = n$:
       - $\text{principal}_n = \text{remaining}$ *(absorbs cumulative integer rounding residue so $\sum_{k=1}^n \text{principal}_k \equiv P$ exact to 1 paisa)*
       - $\text{interest}_n = \text{roundHalfUpDiv}(\text{remaining} \times \text{BigInt}(B),\ 120\_000n)$
       - $\text{gst}_n = \text{roundHalfUpDiv}(\text{interest}_n \times \text{BigInt}(G),\ 10\_000n)$
       - $\text{total}_n = \text{principal}_n + \text{interest}_n + \text{gst}_n$

### Rigorous Error-Bound Proof & Simulation Validation (`simulateAndValidateEmiSchedule`)
Let $r = \frac{B}{120\,000} \in [\frac{1}{120\,000}, \frac{1}{12}]$ and let $E^* = \frac{P r (1+r)^n}{(1+r)^n - 1}$, $R^*_k = R^*_{k-1}(1+r) - E^*$ ($R^*_0 = P$, $R^*_n = 0$).

1. **Analytical Proof of Fixed-Point EMI Error $\delta_{\text{fp}} \le 10^{-4}$ on $P \le 10^{14}$**:
   - Rate quantization: $|\Delta r| = |\frac{r_{\text{fp}}}{S} - r| \le \frac{1}{2S}$.
   - Binary exponentiation `fpPow(S + r_fp, n)` ($n \le 360$, $\lfloor \log_2 n \rfloor \le 8$): since $1 + \hat{r} \ge 1$, every `fpMul` propagates relative error as $|\varepsilon_{xy}| \le |\varepsilon_x| + |\varepsilon_y| + |\varepsilon_x||\varepsilon_y| + \frac{1}{2S}$. Across bits $n = \sum b_i 2^i$, the weights $2^i$ sum exactly to $n$, bounding relative `fpPow` error vs $(1+\hat{r})^n$ by $\frac{n}{2S}(1+10^{-18})$. Combined with $|(1+\hat{r})^n - (1+r)^n| \le \frac{n}{2S}(1+10^{-18})(1+r)^n$, we obtain $\left|\frac{\hat{F} - F}{F}\right| \le \frac{n}{S}(1+10^{-17}) \le 3.6 \times 10^{-22}$.
   - For **$n = 1$**: `fpPow` performs zero multiplications, so $F_{\text{fp}} = S + r_{\text{fp}}$ ($F_{\text{fp}} - S = r_{\text{fp}}$) and directly:
     $$E_{\text{fp}} = P \cdot \left(1 + \frac{r_{\text{fp}}}{S}\right),\qquad E^* = P \cdot (1 + r) \implies \delta_{\text{fp}} = P \cdot |\Delta r| \le \frac{P}{2S} = 5 \times 10^{-25} P$$
   - For **$n \ge 2$**: exact algebraic expansion $\frac{\hat{r}\hat{F}}{\hat{F}-1} - \frac{rF}{F-1} = \frac{\Delta r\,\hat{F}}{\hat{F}-1} - \frac{r(\hat{F}-F)}{(\hat{F}-1)(F-1)}$ with the exact binomial inequality $F - 1 \ge n r$ ($\implies \frac{n}{F-1} \le \frac{1}{r} \le 120\,000$) and $E^* \le \frac{P(1+1/12)^2}{2+1/12} < 0.564 P$ gives:
     $$\delta_{\text{fp}} = |E_{\text{fp}} - E^*| \le \left(\frac{60\,000}{S} + \frac{120\,000}{S}\right)(1 + 10^{-15}) E^* \le 1.82 \times 10^{-19} E^* \le 1.03 \times 10^{-19} P$$
   - Combining $n = 1$ and $n \ge 2$:
     $$\forall P \le 10^{14}:\ \delta_{\text{fp}} \le 1.03 \times 10^{-5} < 10^{-4}\text{ paise!}$$
2. **Mathematical Rounding-Error Bound ($M_{\text{proof}}$)**:
   When no clamping occurs for $k < n$, discrete balance deviation $d_k = R_k - R^*_k$ evolves as $d_k = (1+r)d_{k-1} + (\eta_k - \epsilon_0)$ ($|\eta_k| \le \frac{1}{2}$, $|\epsilon_0| \le \frac{1}{2} + \delta_{\text{fp}}$), yielding:
   $$\text{residue} = \sum_{j=0}^{n-1} (1+r)^j (\eta_{n-j} - \epsilon_0) \implies |\text{residue}| \le (1 + \delta_{\text{fp}}) A_n, \qquad A_n = \frac{(1+r)^n - 1}{r}$$
   Because $|\hat{A}_n - A_n| \le \frac{n F}{S r} + \frac{F-1}{2 S r^2} < 2 \times 10^{-8}$ paise across all $B \in [1,10000], n \in [1,360]$, exact integer `ceilDiv` produces a strictly valid upper bound (zero floats):
   $$M_{\text{proof}} = \text{ceilDiv}(F_{\text{fp}} - S,\ r_{\text{fp}}) + \text{ceilDiv}(F_{\text{fp}} - S,\ r_{\text{fp}} \cdot 10\,000n) + 1n \ge \left\lceil (1 + 10^{-4}) A_n \right\rceil$$
3. **Product Anti-Balloon Policy ($M_{\text{rel}}$, Separate From Rounding Proof)**:
   - Policy rule: $M_{\text{rel}} = \text{baseEmiPaise} / 4n$ ($\lfloor \text{baseEmiPaise} / 4 \rfloor$) for $n \ge 2$. It caps the **absolute final-installment rounding residue** $|\text{principal}_n - (\text{baseEmiPaise} - \text{interest}_n)|$ relative to `expectedFinalPrincipal` (`baseEmiPaise - interest_n`, which tracks `baseEmiPaise`), keeping any residual adjustment within 25% of `baseEmiPaise` rather than guaranteeing that `principal_n` itself is within 25% of `baseEmiPaise`.
   - **Why `max(2, ...)` was removed**: an unconditional `2`-paisa floor would let ultra-tiny EMIs (`P = 8n, B = 500, n = 6`: `baseEmi = 1n`, final = `3n` [300%]; `P = 26n, B = 1800, n = 24`: `baseEmi = 1n`, final = `3n` [300%]) pass despite massive residual spikes. With pure $\lfloor \text{baseEmiPaise} / 4 \rfloor$, `baseEmi <= 3` permits only exact `0`-residue schedules (`P = 12n @ 1 bps 12M` passes), `P = 100n @ 18% 12M` (`baseEmi = 9`, `absRes = 2 <= 2`) passes, and all tiny balloons reject.
4. **Enforced Simulation Condition** (for $B > 0,\ n \ge 2$): $|\text{residue}| \le \min(M_{\text{proof}},\ M_{\text{rel}})$, $\text{principal}_k \ge 1n\ \forall k$, $\text{total}_k > 0n\ \forall k$, and $\sum_{k=1}^n \text{principal}_k \equiv P$. Any failure rejects with **`422 INVALID_EMI_SCHEDULE`**.
- For $n = 1$, $k < n$ is skipped and $\text{principal}_1 = P$, $\text{interest}_1 = \text{roundHalfUpDiv}(P \cdot B, 120\_000n)$.
- Installment due dates start on `startDate` ($k = 1$) and step monthly by `emiDayOfMonth` (`1..28`), so February/leap-year day clamping is never ambiguous.

#### Representative Audited Schedules (Verified Against Exact BigInt Rational Reference)
| Principal | APR (`B`) | Tenure (`n`) | `baseEmi` | `principal_n` | `expected_n` | Residue | `M_proof` | `M_rel` | Result |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `₹50,00,000` (`500000000n`) | `8.5%` (`850`) | `360` | `3844567` | `3818239` | `3817521` | `718` | `1653` | `961141` | **PASS** |
| `₹5,00,000` (`50000000n`) | `12%` (`1200`) | `360` | `514306` | `510270` | `509203` | `1067` | `3497` | `128576` | **PASS** |
| `₹1,00,000` (`10000000n`) | `15%` (`1500`) | `360` | `126444` | `127679` | `124848` | `2831` | `6926` | `31611` | **PASS** |
| `₹1,00,000` (`10000000n`) | `100%` (`10000`) | `24` | `976322` | `901252` | `901218` | `34` | `72` | `244080` | **PASS** |
| `₹10,00,000` (`100000000n`) | `10%` (`1000`) | `240` | `965022` | `956772` | `957049` | `277` | `762` | `241255` | **PASS** |
| `₹1L Cr` (`10^14n` max) | `8.5%` (`850`) | `360` | `768913483584` | `763505321482` | `763505320890` | `592` | `1653` | `192228370896` | **PASS** |
| `₹1L Cr` (`10^14n` max) | `15%` (`1500`) | `360` | `1264444021565` | `1248833601770` | `1248833601543` | `227` | `6926` | `316111005391` | **PASS** |
| `₹1L Cr` (`10^14n` max) | `100%` (`10000`) | `24` | `9763223505989` | `9012206313206` | `9012206313222` | `16` | `72` | `2440805876497` | **PASS** |
| `₹1L Cr` (`10^14n` max) | `100%` (`10000`) | `360` | `8333333333336` | `5126961463412` | `7906086544718` | `2779125081306` | `39226804105676` | `2083333333334` | **REJECT (`absRes > M_rel`)** |
| `₹50,00,000` (`500000000n`) | `100%` (`10000`) | `360` | `41666667` | — | — | — | — | — | **REJECT (`k=1: baseEmi <= interest`)** |
| `₹0.08` (`8n`) | `5%` (`500`) | `6` | `1` | `3` | `1` | `2` | `9` | `0` | **REJECT (`absRes > M_rel`, 300%)** |
| `₹10.50` (`1050n`) | `8.5%` (`850`) | `360` | `8` | `64` | `8` | `56` | `1653` | `2` | **REJECT (`absRes > M_rel`, 800%)** |

### Required EMI Amortization Test Matrix
Phase 3 automated tests must verify `simulateAndValidateEmiSchedule` against an independent exact-rational reference across:
1. **Tiny principal amounts**: `P = 12n` (`n=12, B=0`), `P = 1n` (`n=1, B=1`), `P = 12n` (`n=12, B=1`), `P = 100n` (`n=12, B=1800`) pass; tiny positive-interest zero-principal (`P = 24n, n = 24, B = 10000`) and tiny-principal balloons (`P = 8n @ 5% 6M`, `P = 26n @ 18% 24M`, `P = 1050n @ 8.5% 360M`) fail explicitly with `INVALID_EMI_SCHEDULE`.
2. **Maximum supported principal (`MAX_EMI_PRINCIPAL_PAISE = 10^14n`)**: multi-rate/multi-tenure tests (`1`, `850`, `1200`, `1500`, `10000` bps × `2`, `24`, `360`M) plus rejection of `10^14n + 1n`.
3. **Maximum annual interest**: `annualInterestBps = 10000` (100% p.a.) across realistic, short, max-principal, and perpetuity-like invalid schedules (`₹50L @ 100% 360M`).
4. **Maximum tenure**: `tenureMonths = 360` (30 years) including `₹50L @ 8.5%`, `₹5L @ 12%`, `₹1L @ 15%`, `₹50L @ 1 bps` with `O(log n)` binary exponentiation stability.
5. **High-interest & short-tenure combinations**: `annualInterestBps = 10000` over `tenureMonths = 1, 3, 6, 12, 24`.
6. **Intermediate fixed-point rounding & precision**: `FP_SCALE = 10n ** 24n`, `roundHalfUpDiv` odd/even ties, `fpMul`, `ceilDiv`, `sum(principal_k) === principalPaise`, `principal_k >= 1n`, `total_k > 0n`, and `absRes <= min(M_proof, M_rel)`.

---

## 4. Strict EMI Creation-Mode Validation, Schedule Reversals & Foreclosure

### 4.1 Creation-Mode Validation Matrix (`POST /api/v1/emis`)
| `creationMode` | Allowed `sourceType` | Required Instrument / Links | Service & DB Validation | Ledger Posting (`initialEntryId`) |
| :--- | :--- | :--- | :--- | :--- |
| `NEW_PURCHASE` | `CREDIT_CARD` only | `creditCardId`, `categoryId` (`EXPENSE`), no `bankAccountId`, no `originalTransactionId` | Lock `CreditCard` `FOR UPDATE`; card & category active & owned; check `cardAvailableCredit >= principalPaise + processingFeePaise` | `kind: EMI_CONVERSION`: `DEBIT EXPENSE: Category (P)`, `CREDIT LIABILITY: EmiPrincipal (P)` |
| `CONVERT_CARD_PURCHASE` | `CREDIT_CARD` only | `creditCardId`, `originalTransactionId`, no `bankAccountId`, no `categoryId` | Lock `CreditCard` + original `JournalEntry` `FOR UPDATE`; original must be `EXPENSE` on **this** `creditCardId`, unreversed, **zero** active linked refunds, `principalPaise === originalAmountPaise`, and not already converted (`uq_emi_active_converted_entry`) | `kind: EMI_CONVERSION`: `DEBIT LIABILITY: CreditCard (P)`, `CREDIT LIABILITY: EmiPrincipal (P)` + automatic `StatementCreditAllocation` if billed on an unpaid closed statement |
| `NEW_LOAN_DISBURSEMENT` | `BANK_LOAN` only | `bankAccountId`, no `creditCardId`, no `originalTransactionId` | Lock `BankAccount` `FOR UPDATE`; bank active & owned | `kind: EMI_CONVERSION`: `DEBIT ASSET: BankAccount (P)`, `CREDIT LIABILITY: EmiPrincipal (P)` |
| `OPENING_EXISTING` | `CREDIT_CARD` or `BANK_LOAN` | Matching `creditCardId` or `bankAccountId`, no `originalTransactionId` | Lock instrument `FOR UPDATE`; if `CREDIT_CARD`, verify `cardAvailableCredit >= principalPaise + processingFeePaise` | `kind: OPENING_BALANCE`: `DEBIT EQUITY: OPENING_BALANCE_EQUITY (P)`, `CREDIT LIABILITY: EmiPrincipal (P)` |

*(If `processingFeePaise > 0n`, an accompanying `EXPENSE` entry `DEBIT EXPENSE: Bank Charges` / `CREDIT CreditCard|BankAccount` posts atomically in the same transaction after balance/limit checks.)*

#### Billed Credit Card Purchase Conversion (`StatementCreditAllocation` & Reconciliation)
When `CONVERT_CARD_PURCHASE` targets an expense whose credit-card `JournalLine` is linked via `CreditCardStatementLine` to a closed `CreditCardStatement`:
1. **Immutable Snapshots Preserved**: The historical `CreditCardStatement` (`openingBalancePaise`, `debitsPaise`, `creditsPaise`, `closingBalancePaise`, `minimumDuePaise`) and `CreditCardStatementLine` rows are **never mutated**.
2. **Automatic Credit Allocation**: Within the same database transaction, `EmiService` invokes `CreditCardsService` credit settlement allocation (`settlementKind: "CREDIT"`, creating `StatementCreditAllocation` rows with `DIRECT` and, for newer closed statements rolling over an unpaid balance, `ROLLOVER_SETTLEMENT`) against eligible unpaid closed statements (`cycleEndDate <= conversionPostedDateIst`), updating `creditsAppliedPaise`, `status` (`PARTIALLY_PAID` / `PAID`), and `paidAt`.
3. **Reconciliation Invariant**:
   - Card `billedBalancePaise` + `unbilledBalancePaise === cardOutstandingPaise` holds exact.
   - Converting a billed purchase reduces unpaid statement `remainingDuePaise` immediately while increasing `EmiPlan.remainingPrincipalPaise` by $P$, so total debt (`max(0, cardOutstandingPaise) + activeEmi.remainingPrincipalPaise`, with any card overpayment `< 0` reducing net card balance) never double-counts or drops liability.
   - Reversing the `EMI_CONVERSION` entry triggers `CreditCardsService.handleEntryReversalInTx()`, marking those `StatementCreditAllocation` rows with `reversedByEntryId` and restoring the statement's unpaid balance and `status`.

### 4.2 Installment Reversal Ordering & Guards (`POST /api/v1/transactions/:id/reverse`)
To keep EMI schedules mathematically consistent:
1. **LIFO-Only Installment Reversal**: When reversing an `EMI_INSTALLMENT` entry for installment `#k`, `EmiService.handleEntryReversalInTx` locks `EmiPlan` + all `EmiInstallment` rows `FOR UPDATE` and verifies `#k` is the **highest-numbered `POSTED` installment** (`no` installment `> k` has `status = 'POSTED'`). Otherwise rejects with `409 EMI_REVERSAL_OUT_OF_ORDER`.
2. **Blocked After Foreclosure**: If `EmiPlan.status === 'FORECLOSED'`, reversing any `EMI_INSTALLMENT` is rejected (`409 EMI_ALREADY_FORECLOSED`) — the `EMI_FORECLOSURE` entry must be reversed first.
3. **Allowed After `COMPLETED` (Final Installment)**: If `EmiPlan.status === 'COMPLETED'` and `#n` is the latest posted installment, reversing `#n` atomically sets installment `#n` back to `SCHEDULED` (`journalEntryId = null`, `postedAt = null`), restores `remainingPrincipalPaise += principal_n`, and transitions `EmiPlan.status` from `COMPLETED` back to `ACTIVE`.
4. **Initial Conversion Reversal**: Reversing `initialEntryId` is rejected (`409 EMI_HAS_POSTED_INSTALLMENTS`) if any installment is `POSTED` or `FORECLOSED`; otherwise transitions `EmiPlan.status = 'CANCELLED'`, `remainingPrincipalPaise = 0n`, and all `SCHEDULED` installments to `CANCELLED`.

### 4.3 Foreclosure Accounting (`POST /api/v1/emis/:id/foreclose`)
- **Guards**: Locks `EmiPlan`, all `EmiInstallment`s, and target instrument (`CreditCard` or `BankAccount`) `FOR UPDATE`. Requires `EmiPlan.status === 'ACTIVE'` and `remainingPrincipalPaise > 0n`.
- **Optional Fee**: `foreclosureFeePaise` (`>= 0n`, default `0n`).
  - For `CREDIT_CARD`: checks `cardAvailableCredit` covers `foreclosureFeePaise` (since `remainingPrincipalPaise` shifts from `EmiPrincipal` to `CreditCard`, net limit delta is `+foreclosureFeePaise`).
  - For `BANK_LOAN`: checks source `BankAccount` balance covers `remainingPrincipalPaise + foreclosureFeePaise` (`422 INSUFFICIENT_BALANCE`).
- **Ledger Posting (`kind: EMI_FORECLOSURE`)**:
  - `DEBIT LIABILITY: EmiPrincipal` = `remainingPrincipalPaise`
  - (If `foreclosureFeePaise > 0n`) `DEBIT EXPENSE: Bank Charges` = `foreclosureFeePaise`
  - `CREDIT LIABILITY: CreditCard` *(or `ASSET: BankAccount`)* = `remainingPrincipalPaise + foreclosureFeePaise`
- **State Transition**: `EmiPlan` → `status = 'FORECLOSED'`, `remainingPrincipalPaise = 0n`, `foreclosedPrincipalPaise = prevRemaining`, `foreclosureFeePaise`, `foreclosureEntryId = entry.id`; all `SCHEDULED` installments → `status = 'FORECLOSED'`; writes `AuditLog`.
- **Foreclosure Reversal**: Reversing `foreclosureEntryId` via `/transactions/:id/reverse` (only valid if `EmiPlan.status === 'FORECLOSED'`) restores `FORECLOSED` installments to `SCHEDULED`, restores `remainingPrincipalPaise = foreclosedPrincipalPaise`, clears `foreclosureEntryId`, and returns `EmiPlan.status` to `ACTIVE`.

---

## 5. Subscription Concurrency & Occurrence Idempotency

- **Endpoint**: `POST /api/v1/subscriptions/:id/record-payment`
- **Transaction & Locking Protocol**:
  1. Wraps operation in `LedgerService.runIdempotent()` (handles HTTP `Idempotency-Key` retries & payload conflict `409 IDEMPOTENCY_CONFLICT`).
  2. Acquires `SELECT ... FROM "Subscription" WHERE id = $1 AND "userId" = $2 FOR UPDATE`.
  3. Verifies `status === 'ACTIVE'` (`409 SUBSCRIPTION_NOT_ACTIVE` otherwise).
  4. Resolves payment instrument: explicit body override (`bankAccountId` or `creditCardId`, mutually exclusive) or `subscription.bankAccountId` / `subscription.creditCardId`. Verifies ownership & `!isArchived`.
  5. Determines `billingDate = body.billingDate ?? subscription.nextDueDate` (explicit historical `YYYY-MM-DD` dates supported for catching up missed billing occurrences).
  6. Inserts `SubscriptionPayment(userId, subscriptionId, billingDate, journalEntryId)`: partial unique index `uq_subscription_active_billing_date` prevents two concurrent requests from ever paying the same billing occurrence even with different or missing `Idempotency-Key`s (`409 SUBSCRIPTION_OCCURRENCE_ALREADY_PAID`).
  7. Posts `EXPENSE` via `CreditCardsService.recordPurchaseInTx()` (for card, checking credit limit) or `LedgerService.postEntryInTx()` (for bank, checking `INSUFFICIENT_BALANCE`).
  8. Advances `Subscription.nextDueDate` by `cadence` using `anchorDay` (month-end clamping: `Jan 31 -> Feb 28/29 -> Mar 31`) **only when `billingDate >= subscription.nextDueDate`** (stepping forward from `billingDate`); if recording a retroactive occurrence (`billingDate < subscription.nextDueDate`), `subscription.nextDueDate` remains unchanged.
  9. Marks any matching `SUBSCRIPTION_RENEWAL` `PENDING` reminder `COMPLETED` (matching `(subscriptionId, billingDate)`) and, when `nextDueDate` advanced, inserts the next `PENDING` reminder.
  10. Reversing the `JournalEntry` marks `SubscriptionPayment.reversedByEntryId = reversalEntryId`, allowing that occurrence to be re-recorded cleanly if reversed by mistake.

---

## 6. Reminder Lifecycle, Stale Cleanup & Concurrent Sync

- **Sync Endpoint**: `POST /api/v1/reminders/sync`
- **Concurrency Safety**: Acquires transaction-scoped advisory lock `pg_advisory_xact_lock(hashtext('reminders_sync:' || $userId))` so parallel sync requests for the same user serialize cleanly without locking `User`.
- **Lifecycle State Transitions**:
  1. **Auto-Complete (`-> COMPLETED`)**: `PENDING` reminders whose target `CreditCardStatement` is `PAID`, `EmiInstallment` is `POSTED | FORECLOSED`, or `SubscriptionPayment` exists (non-reversed) for `(relatedId, dueDate)` transition to `COMPLETED` (`completedAt = now()`).
  2. **Stale Cancellation (`-> CANCELLED`)**: `PENDING` auto-generated reminders (`dedupKey IS NOT NULL`) whose source became inactive/obsolete (`CreditCard.isArchived = true`, `EmiPlan.status <> 'ACTIVE'`, `Subscription.status <> 'ACTIVE'`, or `Subscription.nextDueDate <> reminder.dueDate`, or `CreditCardStatement` no longer exists as unpaid) transition to `CANCELLED`.
  3. **Idempotent Regeneration**: Computes desired reminders within the 30-day IST lookahead window using deterministic `dedupKey`s:
     - `CC_BILL_DUE:<statementId>:<leadDays>` (`5, 1, 0`)
     - `EMI_DUE:<emiPlanId>:<installmentNo>:<leadDays>` (`3, 0`)
     - `SUBSCRIPTION_RENEWAL:<subscriptionId>:<dueDateIso>:<leadDays>` (`reminderLeadDays, 0`)
     Inserts via `INSERT ... ON CONFLICT ("userId", "dedupKey") DO NOTHING` — preserving user `DISMISSED` / `COMPLETED` decisions and preventing duplicates!

### 6.1 Transactional Tenant Isolation for Polymorphic `Reminder` References
Because `relatedEntityType` + `relatedId` is polymorphic and cannot use a single SQL foreign key, `RemindersService` enforces strict transactional validation inside `$transaction` on `POST /api/v1/reminders`, `PATCH /api/v1/reminders/:id`, and `POST /api/v1/reminders/sync`:
1. **Paired Reference Rule**: `relatedEntityType` and `relatedId` must either both be `null` or both be provided (`400 VALIDATION_ERROR`). Only allowlisted types `'CreditCardStatement' | 'EmiInstallment' | 'Subscription'` are accepted (`CUSTOM` reminders may omit both or link to an allowlisted entity; system reminder types must match their target entity type).
2. **Entity Existence & Tenant Ownership (`userId`)**: Within the transaction, query the exact target table filtered by `WHERE id = $relatedId AND "userId" = $authenticatedUserId` (`FOR SHARE`). If missing (including if owned by another user), fail with `404` (`NOT_FOUND`) so cross-tenant IDs cannot be linked or enumerated.
3. **Valid Lifecycle Status Validation** (for active `PENDING`/`SENT` reminders):
   - `CreditCardStatement`: `status IN ('GENERATED', 'PARTIALLY_PAID', 'OVERDUE')` (not `PAID`) and parent `CreditCard.isArchived === false`.
   - `EmiInstallment`: `status === 'SCHEDULED'` and parent `EmiPlan.status === 'ACTIVE'`.
   - `Subscription`: `status === 'ACTIVE'`.
4. **Update Isolation (`PATCH /api/v1/reminders/:id`)**: Filter `Reminder` strictly by `WHERE id = $id AND "userId" = $authenticatedUserId` and allow updating only user-mutable fields (`title`, `body`, `dueDate`, `remindAt`, `status` transitions `PENDING|SENT -> DISMISSED|COMPLETED|CANCELLED`), never reassigning `userId`, `relatedEntityType`, `relatedId`, or `dedupKey`.

---

## 7. Analytics & Net Worth Clarifications

1. **Refund Reporting Month**: Refunds reduce net expenses and budget consumption in the **`postedDateIst` calendar month of the refund entry** (keeping closed historical months deterministic rather than silently mutating past months).
2. **Negative Budget Consumption**: If refunds exceed gross expenses in a category/month, `spentPaise` returns the exact negative integer paise string (e.g., `"-50000"`), `remainingPaise = effectiveLimitPaise - spentPaise`, `utilizationPercent = 0`, and `alertState = "OK"`.
3. **Processing & Foreclosure Fees**: Posted to the system `EXPENSE: Bank Charges` category on their `postedDateIst`, so they appear cleanly in monthly expenses, category breakdowns, and budgets.
4. **Zero Double-Counting in Analytics & Net Worth**:
   - `TRANSFER`, `CC_PAYMENT`, and `OPENING_BALANCE` never touch `EXPENSE` or `INCOME` accounts.
   - `CONVERT_CARD_PURCHASE` shifts debt from `CreditCard` to `EmiPlan`; `EMI_INSTALLMENT` shifts `principal_k` from `EmiPlan` back to `CreditCard` and only books `interest_k + gst_k` as `EXPENSE`.
   - Net Worth computes `totalLiabilitiesPaise = sum(max(0, cardOutstanding)) + sum(activeEmiPlan.remainingPrincipalPaise)` (with overpaid card surpluses `< 0` counted as assets) and **excludes** virtual `SavingsGoal` allocations from `totalAssetsPaise`.
   - Monthly scheduled EMI commitments (`emiObligationPaise`) are reported separately as cashflow metadata and never added to `totalExpensePaise`.
5. **IST-Date Snapshot Upsert (`POST /api/v1/analytics/net-worth/snapshots`)**: Defaults `snapshotDate` to `toIstCalendarDate(new Date())` (`YYYY-MM-DD` in `Asia/Kolkata`) and performs `INSERT ... ON CONFLICT ("userId", "snapshotDate") DO UPDATE` using live verified `JournalLine` & active `EmiPlan` sums, making repeated or concurrent snapshot calls for the same IST date completely idempotent.

---

## 8. `PHASE_3_FINAL_REVIEW_CHECKLIST`

| # | Requirement / Final Approval Correction | Documented Resolution | Status |
| :--- | :--- | :--- | :--- |
| 1 | Billed credit card purchase conversion (`CONVERT_CARD_PURCHASE`) | Approved automatic `StatementCreditAllocation` (`CREDIT`, `DIRECT` + `ROLLOVER_SETTLEMENT`) against unpaid closed statements; preserves immutable `CreditCardStatement` / `CreditCardStatementLine` snapshots; reconciles statement due + EMI principal; reversal restores statement due | **Approved & Addressed** |
| 2 | Retroactive subscription payment recording | Approved optional historical `billingDate` defaulting to `subscription.nextDueDate`; advances `nextDueDate` only when `billingDate >= subscription.nextDueDate`; preserves `Subscription ... FOR UPDATE`, `uq_subscription_active_billing_date`, and `Idempotency-Key` | **Approved & Addressed** |
| 3 | EMI amortization validation & edge-case tests | Removed `max(0n, ...)` clamping; mandated `simulateAndValidateEmiSchedule` rejecting `0`-principal months, negative amortization (`baseEmiPaise <= interest_k`), early payoff, and excess final rounding residue (`> min(M_proof, M_rel)`) with `422 INVALID_EMI_SCHEDULE`; added exact-rational test matrix | **Approved & Addressed** |
| 4 | Reminder transactional polymorphic tenant isolation | Validated paired `relatedEntityType`/`relatedId`, allowlisted types (`CreditCardStatement`, `EmiInstallment`, `Subscription`), existence + `userId` ownership (`FOR SHARE`), and active lifecycle status inside `$transaction` | **Approved & Addressed** |
| 5 | Reversal ordering, foreclosure, analytics & schema alignment | LIFO-only installment reversals, full foreclosure + reversal accounting, strict creation-mode validation, IST `NetWorthSnapshot` upsert, negative budget & refund month clarity, and exact Phase 1/2 schema symbol alignment | **Approved & Addressed** |

**Unresolved Decisions**: None (`DESIGN APPROVED — READY FOR PHASE 3 IMPLEMENTATION`).
