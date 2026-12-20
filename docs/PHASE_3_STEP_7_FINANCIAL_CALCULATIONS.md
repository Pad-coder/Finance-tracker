# RupeeLedger — Phase 3 Step 7: Financial Calculations Specification

> **Status**: `ARCHITECTURE APPROVED — READY FOR STEP 7 IMPLEMENTATION`  
> **Arithmetic Policy**: 100% integer paise (`BigInt`, `1 INR = 100n` paise). Zero floating-point currency math. Ratios computed in signed integer basis points (`bps`, `100.00% = 10_000n`) via half-up integer division.

---

## 1. Exact `BigInt` Arithmetic & Ratio Primitives

- **Half-Up Division (`roundHalfUpDivSigned`)** for ratios in basis points (`bps`, where `100 bps = 1.00%`):
  $$\text{ratioBps}(num, den) = \begin{cases} 0 & \text{if } den = 0n \\ \text{sign}(num) \cdot \left\lfloor \frac{|num| \times 10\,000n + |den| / 2n}{|den|} \right\rfloor & \text{if } den \ne 0n \end{cases}$$
- **Bounded Display Percentages**: Clamp `bps` cleanly into `[-1_000_000_000n, 1_000_000_000n]` before formatting `percent = boundedBps / 100` (consistent with `BudgetsService.computeAlertMetrics`).

---

## 2. Complete Accounting Matrix for All 11 `TransactionKind` Values

Verified directly against `LedgerService`, `AccountsService`, `CreditCardsService`, `EmiService`, and `SubscriptionsService`.

For `REVERSAL` entries (`je.kind = 'REVERSAL'`), `LedgerService.voidEntry` links `je.reversesEntryId = orig.id` and forbids reversing another reversal (`ledger.service.ts:986-990`). Every entry therefore has a unique **`effectiveKind`**:
$$\text{effectiveKind}(e) = \begin{cases} \text{orig}.\text{kind} & \text{if } e.\text{kind} = \text{REVERSAL} \\ e.\text{kind} & \text{otherwise} \end{cases}$$

| # | `TransactionKind` | Actual Journal Lines (`DEBIT` / `CREDIT`) | Income Analytics | Expense Analytics | Cash Flow (`BankAsset` Net) | Net Worth Impact |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `INCOME` | `DEBIT Bank ASSET` / `CREDIT Category INCOME` | **`+amount`** (System `Salary` vs Other) | No | **`+amount`** (`incomeReceiptsPaise`) | **`+amount`** |
| 2a | `EXPENSE` (Bank/Cash/Wallet) | `DEBIT Category EXPENSE` / `CREDIT Bank ASSET` | No | **`+amount`** | **`-amount`** (`bankExpensesPaise`) | **`-amount`** |
| 2b | `EXPENSE` (Credit Card / Card Sub) | `DEBIT Category EXPENSE` / `CREDIT CreditCard LIABILITY` | No | **`+amount`** | **`0`** (No cash movement) | **`-amount`** |
| 2c | `EXPENSE` (EMI `NEW_PURCHASE` / Fee) | `DEBIT Expense` / `CREDIT EmiPlan LIABILITY` (or Bank/Card for fee) | No | **`+amount`** | `-fee` if Bank; `0` otherwise | **`-amount`** |
| 3a | `TRANSFER` (Bank-to-Bank `ASSET <-> ASSET`) | `DEBIT ToBank ASSET` / `CREDIT FromBank ASSET` | **Excluded (`0`)** | **Excluded (`0`)** | **`0` aggregate net** (Tracked as `internalTransfersPaise`) | **`0`** |
| 3b | `TRANSFER` (EMI `NEW_LOAN_DISBURSEMENT`) | `DEBIT Bank ASSET` / `CREDIT EmiPlan LIABILITY` | **Excluded (`0`)** | **Excluded (`0`)** | **`+principal`** (`loanDisbursementsPaise`) | **`0`** (`+Asset = +Liability`) |
| 4a | `REFUND` (Bank/Cash/Wallet) | `DEBIT Bank ASSET` / `CREDIT Category EXPENSE` | No | **`-amount`** | **`+amount`** (`bankRefundsPaise`) | **`+amount`** |
| 4b | `REFUND` (Credit Card) | `DEBIT CreditCard LIABILITY` / `CREDIT Category EXPENSE` | No | **`-amount`** | **`0`** | **`+amount`** |
| 5 | `CC_PAYMENT` | `DEBIT CreditCard LIABILITY` / `CREDIT Bank ASSET` | **Excluded (`0`)** | **Excluded (`0`)** | **`-amount`** (`creditCardPaymentsPaise`) | **`0`** |
| 6 | `OPENING_BALANCE` | `Bank ASSET` vs `OPENING_BALANCE_EQUITY`, OR `EQUITY` vs `Card`/`EMI` | **Excluded (`0`)** | **Excluded (`0`)** | **Excluded (`0`)** (Reported in `openingAndAdjustmentsDeltaPaise`) | Sets initial Asset/Liability |
| 7 | `ADJUSTMENT` | `Bank ASSET` or `Card LIABILITY` vs `RECONCILIATION_ADJUSTMENT_EQUITY` | **Excluded (`0`)** | **Excluded (`0`)** | **Excluded (`0`)** (Reported in `openingAndAdjustmentsDeltaPaise`) | Adjusts Asset/Liability |
| 8a | `REVERSAL` of `INCOME` | Opposite of `INCOME` | **`-amount`** | No | **`-amount`** (`incomeReceiptsPaise -= amount`) | **`-amount`** |
| 8b | `REVERSAL` of Bank `EXPENSE` | Opposite of `EXPENSE` | No | **`-amount`** | **`+amount`** (`bankExpensesPaise -= amount`, reduces money spent!) | **`+amount`** |
| 8c | `REVERSAL` of `CC_PAYMENT` | `DEBIT Bank ASSET` / `CREDIT Card LIABILITY` | **Excluded (`0`)** | **Excluded (`0`)** | **`+amount`** (`creditCardPaymentsPaise -= amount`) | **`0`** |
| 8d | `REVERSAL` of `TRANSFER` (`ASSET <-> ASSET` or `NEW_LOAN_DISBURSEMENT`) | Opposite of original `TRANSFER` | **Excluded (`0`)** | **Excluded (`0`)** | Reverses `internalTransfersPaise` or subtracts `loanDisbursementsPaise` | **`0`** |
| 8e | `REVERSAL` of Bank `REFUND` | `DEBIT Category EXPENSE` / `CREDIT Bank ASSET` | No | **`+amount`** | **`-amount`** (`bankRefundsPaise -= amount`) | **`-amount`** |
| 8f | `REVERSAL` of `OPENING_BALANCE` | Opposite of original `OPENING_BALANCE` | **Excluded (`0`)** | **Excluded (`0`)** | **Excluded (`0`)** (Goes strictly to `openingAndAdjustmentsDeltaPaise`) | Reverses initial Asset/Liability |
| 8g | `REVERSAL` of `ADJUSTMENT` | Opposite of original `ADJUSTMENT` | **Excluded (`0`)** | **Excluded (`0`)** | **Excluded (`0`)** (Goes strictly to `openingAndAdjustmentsDeltaPaise`) | Reverses reconciliation adjustment |
| 8h | `REVERSAL` of `EMI_INSTALLMENT` / `EMI_FORECLOSURE` | Opposite of installment/foreclosure | No | Reverses `interest + gst + fee` | Reverses bank outflow (`bankEmiPaymentsPaise` / `bankEmiForeclosuresPaise`) | Reverses `interest + gst + fee` |
| 9 | `EMI_CONVERSION` | `DEBIT CreditCard LIABILITY` / `CREDIT EmiPlan LIABILITY` | No | **No (`0`)** | **`0`** | **`0`** |
| 10 | `EMI_INSTALLMENT` | `DEBIT EmiPlan (P)` + `DEBIT Expense (I+GST)` / `CREDIT Bank or Card` | No | **Only `I + GST`** (`P` excluded) | **`-totalPaid`** if Bank; `0` if Card | **`-(I + GST)`** |
| 11 | `EMI_FORECLOSURE` | `DEBIT EmiPlan (P_rem)` + `DEBIT Expense (arrears + fee)` / `CREDIT Bank or Card` | No | **Only `arrears + fee`** (`P_rem` excluded) | **`-total`** if Bank; `0` if Card | **`-(arrears + fee)`** |

---

## 3. Exact Aggregation Formulas

### 3.1 Income Analytics & System Salary Identification

$$\text{totalIncomePaise} = \sum_{\substack{jl \in \mathcal{E} \\ la(jl).\text{type} = \text{INCOME}}} \Big(\mathbb{I}_{CREDIT}(jl) - \mathbb{I}_{DEBIT}(jl)\Big) \cdot jl.\text{amountPaise}$$

- **`salaryIncomePaise`**: Sum over the seeded system category matching `Category.userId = u AND Category.kind = 'INCOME' AND Category.isSystem = true AND Category.name = 'Salary'`.
- **`otherIncomePaise`**: `totalIncomePaise - salaryIncomePaise`. Any user-created custom category (`isSystem = false`), even if named `"Salary"`, is categorized under `otherIncomePaise` and broken out individually in `byCategory`.

---

### 3.2 Expense Analytics & Largest Expense Fields

$$\text{totalExpensePaise} = \sum_{\substack{jl \in \mathcal{E} \\ la(jl).\text{type} = \text{EXPENSE}}} \Big(\mathbb{I}_{DEBIT}(jl) - \mathbb{I}_{CREDIT}(jl)\Big) \cdot jl.\text{amountPaise}$$

#### Largest Expense Entries (`largestTransactions`)

Inspected `JournalEntry` schema relations:
- Self-relation `EntryReversal`: `reversedBy` (`JournalEntry.reversesEntryId = e.id`)
- Self-relation `RefundLink`: `refunds` (`JournalEntry.linkedRefundForId = e.id AND kind = 'REFUND'`)
- *(There is no `JournalEntry.status` column.)*

For each candidate entry $e$ in `[from, to]` having positive `EXPENSE` debits (covering `e.kind = 'EXPENSE'`, plus optional `EMI_INSTALLMENT` / `EMI_FORECLOSURE` if financing expenses are included):

1. **`originalAmountPaise`**:
   $$\sum_{\substack{jl \in e \\ la(jl).\text{type} = \text{EXPENSE} \\ jl.\text{direction} = \text{DEBIT}}} jl.\text{amountPaise}$$
2. **`refundedAmountPaise`** (all active, non-reversed refunds linked to $e$ regardless of refund date):
   $$\sum_{\substack{r \in e.\text{refunds} \\ r.\text{kind} = \text{REFUND} \\ r.\text{reversedBy} = \text{null}}} \sum_{\substack{jl \in r \\ la(jl).\text{type} = \text{EXPENSE} \\ jl.\text{direction} = \text{CREDIT}}} jl.\text{amountPaise}$$
3. **`reversedAmountPaise`** (if $e$ itself has a reversal entry `rev = e.reversedBy`):
   $$\sum_{\substack{rev = e.\text{reversedBy} \\ jl \in rev \\ la(jl).\text{type} = \text{EXPENSE} \\ jl.\text{direction} = \text{CREDIT}}} jl.\text{amountPaise}$$
4. **`netExpensePaise`**:
   $$\text{netExpensePaise} = \text{originalAmountPaise} - \text{refundedAmountPaise} - \text{reversedAmountPaise}$$

- **Default Behavior**:
  - `includeReversed = false` filters out any entry where `reversedAmountPaise > 0n` (i.e. `e.reversedBy IS NOT NULL`).
  - `includeFullyRefunded = false` filters out any entry where `netExpensePaise <= 0n`.
  - Partially refunded entries (`originalAmountPaise > refundedAmountPaise > 0n`, `reversedAmountPaise = 0n`) remain visible and are ordered by **`netExpensePaise DESC, postedDateIst DESC, id ASC`**, returning all four amounts cleanly.

---

### 3.3 Cash Flow Analytics (With Reversal Kind Inheritance)

Let $\Delta_{\text{bank}}(e)$ be the signed net delta on user `BankAccount` (`ASSET`) ledgers for entry $e$:
$$\Delta_{\text{bank}}(e) = \sum_{\substack{jl \in e \\ \exists ba: ba.\text{ledgerAccountId} = jl.\text{ledgerAccountId}}} \Big(\mathbb{I}_{DEBIT}(jl) - \mathbb{I}_{CREDIT}(jl)\Big) \cdot jl.\text{amountPaise}$$

Join $e$ via `LEFT JOIN "JournalEntry" orig ON orig.id = e."reversesEntryId" AND orig."userId" = e."userId"` and classify strictly by `effectiveKind = COALESCE(orig.kind, e.kind)`:

- If `effectiveKind IN ('OPENING_BALANCE', 'ADJUSTMENT')`:
  $$\text{openingAndAdjustmentsDeltaPaise} \mathrel{+}= \Delta_{\text{bank}}(e)$$
  **(Excluded from `totalMoneyReceivedPaise`, `totalMoneySpentPaise`, and `netCashFlowPaise`!)**
- Else if `effectiveKind = 'TRANSFER'`:
  - Check whether $e$ contains any `LIABILITY` line (`NOT EXISTS` -> internal `ASSET <-> ASSET`; `EXISTS` -> `NEW_LOAN_DISBURSEMENT`).
  - Pure `ASSET <-> ASSET`: aggregate `delta = 0`, track internal movement volume with an **explicit entry sign** (never using `SUM(ABS(...)) / 2` without sign!):
    $$\text{internalTransfersPaise} \mathrel{+}= \left(\begin{cases} -1n & \text{if } e.\text{kind} = \text{REVERSAL} \\ +1n & \text{otherwise} \end{cases}\right) \cdot \frac{1}{2} \sum_{\substack{jl \in e \\ \exists ba: ba.\text{ledgerAccountId} = jl.\text{ledgerAccountId}}} jl.\text{amountPaise}$$
    *(Wait: since every valid `JournalEntry` has `SUM(DEBIT) === SUM(CREDIT)` on `JournalLine` with positive `amountPaise`, `SUM(jl.amountPaise) / 2` across all lines of a pure 2-side `ASSET <-> ASSET` entry equals the transfer amount; multiplying by `-1` when `e.kind = 'REVERSAL'` guarantees original transfers add `+amount` and reversed internal transfers subtract `-amount`!)*
  - `LIABILITY <-> ASSET` (`NEW_LOAN_DISBURSEMENT` / reversal): `loanDisbursementsPaise += Delta_bank(e)`.
- Else operational buckets accumulate signed flow per `effectiveKind`:
  - `incomeReceiptsPaise += Delta_bank(e)` (`effectiveKind = 'INCOME'`)
  - `bankRefundsPaise += Delta_bank(e)` (`effectiveKind = 'REFUND'`)
  - `bankExpensesPaise += (-Delta_bank(e))` (`effectiveKind = 'EXPENSE'`)
  - `creditCardPaymentsPaise += (-Delta_bank(e))` (`effectiveKind = 'CC_PAYMENT'`)
  - `bankEmiPaymentsPaise += (-Delta_bank(e))` (`effectiveKind = 'EMI_INSTALLMENT'`)
  - `bankEmiForeclosuresPaise += (-Delta_bank(e))` (`effectiveKind = 'EMI_FORECLOSURE'`)

Aggregate totals:
$$\text{totalMoneyReceivedPaise} = \text{incomeReceiptsPaise} + \text{loanDisbursementsPaise} + \text{bankRefundsPaise}$$
$$\text{totalMoneySpentPaise} = \text{bankExpensesPaise} + \text{creditCardPaymentsPaise} + \text{bankEmiPaymentsPaise} + \text{bankEmiForeclosuresPaise}$$
$$\text{netCashFlowPaise} = \text{totalMoneyReceivedPaise} - \text{totalMoneySpentPaise}$$

---

### 3.4 User-Configured Net Worth vs Full Ledger-Reconciled Position

Let:
- $v_a = \text{debit}_a - \text{credit}_a$ for each `BankAccount` $a$ (`ASSET`).
- $v_c = \text{credit}_c - \text{debit}_c$ for each `CreditCard` $c$ (`LIABILITY`).
- $v_e = \text{credit}_e - \text{debit}_e$ for each `EmiPlan` $e$ (`LIABILITY`).

#### A. User-Configured Net Worth (Persisted in `NetWorthSnapshot`)
Partition `BankAccount` rows into $A_{\text{inc}} = \{a \mid a.\text{includeInNetWorth} = \text{true}\}$ and $A_{\text{exc}} = \{a \mid a.\text{includeInNetWorth} = \text{false}\}$:
$$\text{totalAssetsPaise} = \sum_{a \in A_{\text{inc}}} \max(0,\ v_a) + \sum_{c} \max(0,\ -v_c)$$
$$\text{totalLiabilitiesPaise} = \sum_{c} \max(0,\ v_c) + \sum_{e} \max(0,\ v_e) + \sum_{a \in A_{\text{inc}}} \max(0,\ -v_a)$$
$$\text{netWorthPaise} = \text{totalAssetsPaise} - \text{totalLiabilitiesPaise}$$

Transparent excluded summary:
- $\text{excludedPositiveAssetsPaise} = \sum_{a \in A_{\text{exc}}} \max(0,\ v_a)$
- $\text{excludedBankOverdraftsPaise} = \sum_{a \in A_{\text{exc}}} \max(0,\ -v_a)$
- $\text{excludedNetPaise} = \sum_{a \in A_{\text{exc}}} v_a = \text{excludedPositiveAssetsPaise} - \text{excludedBankOverdraftsPaise}$

#### B. Full Ledger-Reconciled Position (All Supported Asset & Liability Ledgers)
Covers **all** user `BankAccount`s ($A_{\text{all}} = A_{\text{inc}} \cup A_{\text{exc}}$), all `CreditCard`s, and all `EmiPlan`s (including archived accounts holding non-zero balances):
$$\text{fullLedgerAssetsPaise} = \sum_{a \in A_{\text{all}}} \max(0,\ v_a) + \sum_{c} \max(0,\ -v_c)$$
$$\text{fullLedgerLiabilitiesPaise} = \sum_{c} \max(0,\ v_c) + \sum_{e} \max(0,\ v_e) + \sum_{a \in A_{\text{all}}} \max(0,\ -v_a)$$
$$\text{fullLedgerNetPositionPaise} = \text{fullLedgerAssetsPaise} - \text{fullLedgerLiabilitiesPaise} \equiv \text{netWorthPaise} + \text{excludedNetPaise}$$

*(Note: Notice that if an excluded account has a **negative** balance $v_a = -20\_000n$, `userConfigured.netWorthPaise` omits it while `excludedBankOverdraftsPaise = 20_000n`, `excludedNetPaise = -20_000n`, and `fullLedgerLiabilitiesPaise` includes the ₹200 overdraft so `fullLedgerNetPositionPaise = netWorthPaise - 20_000n` reconciles strictly to the global ledger.)*

---

### 3.5 Credit Utilization Formula (Corrected)

Only **non-archived** `CreditCard`s ($C_{\text{active}}$) and **`ACTIVE` `CREDIT_CARD`-linked** `EmiPlan`s ($E_{\text{active,card}}$) attached to those active cards enter credit utilization:

$$\text{usedCreditPaise} = \sum_{c \in C_{\text{active}}} \max(0n,\ v_c) + \sum_{e \in E_{\text{active,card}}} \max(0n,\ e.\text{remainingPrincipalPaise})$$
$$\text{totalLimitPaise} = \sum_{c \in C_{\text{active}}} c.\text{creditLimitPaise}$$
$$\text{creditUtilizationBps} = \text{totalLimitPaise} > 0n \ ? \ \text{ratioBps}(\text{usedCreditPaise},\ \text{totalLimitPaise}) : 0$$

- An overpaid card (`v_c < 0`) clamps to `0n` (never offsets another card's debt or yields negative utilization).
- Bank-loan EMIs (`sourceType = 'BANK_LOAN'`) and `COMPLETED`/`FORECLOSED`/`CANCELLED` EMIs are excluded.

---

## 4. Worked INR Examples (Exact Paise Math)

### Example 1 — `OPENING_BALANCE` Reversal & `ADJUSTMENT` Reversal in Cash Flow

Suppose on `2026-12-01` User opens Account A with ₹50,000.00 (`5_000_000n`, `OPENING_BALANCE`), logs ₹1,00,000.00 Salary (`INCOME`), posts an upward reconciliation adjustment of ₹2,000.00 (`200_000n`, `ADJUSTMENT`), and then discovers the adjustment was an error and the initial opening balance should have been ₹40,000.00 — so User reverses the `ADJUSTMENT` (`REVERSAL`, `200_000n`) and reverses/replaces the opening balance (`REVERSAL`, `5_000_000n`).

- Without inheriting `orig.kind`, the reversals would hit operational cash outflow (`Bank ASSET` CREDIT of `5_200_000n`), falsely showing `totalMoneySpentPaise = ₹52,000.00` despite **zero real spending**!
- With `effectiveKind = COALESCE(orig.kind, je.kind)`:
  - `effectiveKind` for both reversals is `'ADJUSTMENT'` and `'OPENING_BALANCE'` -> both route exclusively to `openingAndAdjustmentsDeltaPaise` (`-5_200_000n`).
  - `totalMoneyReceivedPaise = "10000000"` (`₹1,00,000.00` Salary)
  - `totalMoneySpentPaise = "0"` (`₹0.00`)
  - `netCashFlowPaise = "10000000"` (`₹1,00,000.00`).

---

### Example 2 — Largest Expenses With Partial Refund & Full Reversal

User posts three `EXPENSE` transactions in December 2026:
1. `E1`: Electronics ₹50,000.00 (`5_000_000n`), later receives a linked partial `REFUND` of ₹15,000.00 (`1_500_000n`).
2. `E2`: Travel ₹40,000.00 (`4_000_000n`), later fully reversed via `voidEntry` (`REVERSAL` `4_000_000n`).
3. `E3`: Groceries ₹20,000.00 (`2_000_000n`), untouched.

- `E1`: `originalAmountPaise = "5000000"`, `refundedAmountPaise = "1500000"`, `reversedAmountPaise = "0"`, `netExpensePaise = "3500000"` (`₹35,000.00`). **Ranked #1**.
- `E2`: `originalAmountPaise = "4000000"`, `refundedAmountPaise = "0"`, `reversedAmountPaise = "4000000"`, `netExpensePaise = "0"`. **Excluded by default (`includeReversed = false`)**.
- `E3`: `originalAmountPaise = "2000000"`, `refundedAmountPaise = "0"`, `reversedAmountPaise = "0"`, `netExpensePaise = "2000000"` (`₹20,000.00`). **Ranked #2**.

---

### Example 3 — Excluded Account With Overdraft (`includeInNetWorth = false`)

User holds:
- Bank A (`includeInNetWorth = true`): `+₹80,000.00` (`8_000_000n`)
- Bank B (`includeInNetWorth = false`): `-₹5,000.00` (`-500_000n` overdraft)
- Credit Card C: `₹10,000.00` (`1_000_000n` outstanding)

Computed positions:
- **User-Configured Net Worth**: `totalAssetsPaise = "8000000"`, `totalLiabilitiesPaise = "1000000"`, `netWorthPaise = "7000000"` (`₹70,000.00`).
- **Excluded Summary**: `excludedPositiveAssetsPaise = "0"`, `excludedBankOverdraftsPaise = "500000"`, `excludedNetPaise = "-500000"`.
- **Full Ledger-Reconciled Position**: `fullLedgerAssetsPaise = "8000000"`, `fullLedgerLiabilitiesPaise = "1500000"`, `fullLedgerNetPositionPaise = "6500000"` (`₹65,000.00` = `₹70,000.00 - ₹5,000.00`). Exact match!

---

### Example 4 — Credit Utilization With Overpaid Card + Active Card EMI

- Card 1 (`limit = ₹1,00,000.00`): overpaid `-₹4,000.00` (`-400_000n`), active Card 1 EMI remaining principal `₹24,000.00` (`2_400_000n`).
- Card 2 (`limit = ₹50,000.00`): outstanding `₹10,000.00` (`1_000_000n`).
- Bank Loan EMI (`sourceType = 'BANK_LOAN'`): remaining principal `₹2,00,000.00`.

Calculation:
- `card1Used = max(0, -400_000n) = 0n` (overpayment does NOT subtract from EMI or Card 2!)
- `card2Used = 1_000_000n`
- `activeCardEmiUsed = 2_400_000n` (Bank Loan EMI `20_000_000n` excluded!)
- `usedCreditPaise = 0n + 1_000_000n + 2_400_000n = 3_400_000n` (`₹34,000.00`)
- `totalLimitPaise = 10_000_000n + 5_000_000n = 15_000_000n` (`₹1,50,000.00`)
- `creditUtilizationBps = roundHalfUpDivSigned(3_400_000n * 10_000n, 15_000_000n) = 2267 bps` (`22.67%`).
