  # Financial Calculation & Ledger Engine — RupeeLedger

  ## 1. Core Accounting Axioms

  1. **Integer Paise Everywhere**: Every monetary value is stored and computed in integer paise (`BigInt`, `₹1.00 = 100 paise`). No `number`/`float` arithmetic is allowed for currency.
  2. **Double-Entry Balance Invariant**:
    $$\sum_{\text{DEBIT}} \text{amountPaise} = \sum_{\text{CREDIT}} \text{amountPaise}$$
    Every `JournalEntry` must have $\ge 2$ `JournalLine` rows, all strictly `> 0` paise, and exact debit-credit parity.
  3. **Natural Account Balances**:
    - `ASSET` (Bank, Cash, Wallet) & `EXPENSE`: `Net = DEBIT - CREDIT`
    - `LIABILITY` (Credit Card, EMI Principal — Phase 2+) & `INCOME` & `EQUITY`: `Net = CREDIT - DEBIT`
    - *(Note: Virtual `SavingsGoal` allocations are tracked in `SavingsGoalAllocation` separately from `LedgerAccount` `ASSET` balances so bank balances and net worth are never double-counted.)*
  4. **Immutability & Reversals**:
    - Posted `JournalEntry` and `JournalLine` rows are strictly immutable (enforced by PostgreSQL `BEFORE UPDATE OR DELETE` triggers).
    - Reversing a transaction (`LedgerService.voidEntry`) creates a new `REVERSAL` `JournalEntry` with inverted `DEBIT`/`CREDIT` lines linked via unique `reversesEntryId`. Both the original entry and its reversal remain included in all balance and reporting sums so their net effect is exactly zero.
    - Correcting an entry executes a reversal followed by a new corrected entry atomically.
  5. **IST (`Asia/Kolkata`) Date Normalization**:
    - Indian banking cycles, salary months, and budgets operate on IST calendar dates (`postedDateIst`). Timestamps (`occurredAt`) are stored in UTC and converted to IST (`UTC+05:30`) before determining statement cycle or budget month.

  ---

  ## 2. Posting Rules by Transaction Type (Worked INR Examples)

  | Scenario | Debit Line(s) | Credit Line(s) | Impact on Expense / Budget | Impact on Net Worth |
  | :--- | :--- | :--- | :--- | :--- |
  | **Salary ₹85,000** → HDFC Bank | `ASSET: HDFC Bank` (+₹85,000) | `INCOME: Salary` (+₹85,000) | Income +₹85,000 | +₹85,000 |
  | **UPI Spend ₹450** (Swiggy) via HDFC | `EXPENSE: Food` (+₹450) | `ASSET: HDFC Bank` (-₹450) | Expense +₹450 | -₹450 |
  | **Credit Card Swipe ₹3,200** (Amazon) on ICICI | `EXPENSE: Shopping` (+₹3,200) | `LIABILITY: ICICI Card` (+₹3,200 debt) | Expense +₹3,200 | -₹3,200 |
  | **Self Transfer ₹20,000** (HDFC → SBI) | `ASSET: SBI Bank` (+₹20,000) | `ASSET: HDFC Bank` (-₹20,000) | **₹0** (Excluded) | **₹0** |
  | **Savings Earmark ₹10,000** (HDFC → Emergency Goal) | `ASSET: Emergency Goal` (+₹10,000) | `ASSET: HDFC Bank` (-₹10,000) | **₹0** (Transfer) | **₹0** |
  | **Credit Card Bill Payment ₹12,500** (HDFC → ICICI Card) | `LIABILITY: ICICI Card` (-₹12,500 debt) | `ASSET: HDFC Bank` (-₹12,500) | **₹0** (Avoids double-count!) | **₹0** (-12.5k Asset, -12.5k Liab) |
  | **Merchant Refund ₹1,200** (Amazon → ICICI Card) | `LIABILITY: ICICI Card` (-₹1,200 debt) | `EXPENSE: Shopping` (-₹1,200 net) | Expense **-₹1,200** | +₹1,200 |
  | **UPI Refund ₹450** (Swiggy → HDFC Bank) | `ASSET: HDFC Bank` (+₹450) | `EXPENSE: Food` (-₹450 net) | Expense **-₹450** | +₹450 |
  | **Opening Bank Balance ₹50,000** | `ASSET: HDFC Bank` (+₹50,000) | `EQUITY: OpeningBalance` (+₹50,000) | **₹0** Income | +₹50,000 baseline |
  | **Opening Card Due ₹8,000** | `EQUITY: OpeningBalance` (-₹8,000) | `LIABILITY: ICICI Card` (+₹8,000 debt) | **₹0** Expense | -₹8,000 baseline |

  ---

  ## 3. Atomic Concurrency & Deadlock Prevention

  Whenever `LedgerService.postEntry` runs:
  1. Open a PostgreSQL `READ COMMITTED` or `SERIALIZABLE` transaction via `prisma.$transaction`.
  2. Deduplicate and **sort** all distinct `ledgerAccountId`s lexicographically (UUID ascending).
  3. Execute `SELECT id, "cachedBalancePaise", type FROM "LedgerAccount" WHERE id = ANY($1::uuid[]) AND "userId" = $2 ORDER BY id ASC FOR UPDATE;`
    - Sorting lock acquisition prevents deadlocks when concurrent requests touch overlapping accounts (e.g., Transfer `A -> B` and `B -> A`).
  4. Verify `sumDebits === sumCredits` and `all amounts > 0n`.
  5. Insert `JournalEntry` and `JournalLine` rows, then update `cachedBalancePaise` atomically.

  ---

  ## 4. Credit Card Billing Cycle & Statement Engine

  ### 4.1 Billing Cycle Date Math (IST)
  Given `statementCycleDay = D` (`1..28`, or `99` = last day of month) and transaction IST date `T`:
  - Let `cycleDayInMonth(Y, M)` = `D === 99 ? lastDayOfMonth(Y, M) : D`.
  - If `dayOfMonth(T) <= cycleDayInMonth(year(T), month(T))`:
    - `cycleEndDate` is `cycleDayInMonth(year(T), month(T))` of month `T`.
  - Else:
    - `cycleEndDate` is `cycleDayInMonth(nextMonth(T))` of the next month.
  - `cycleStartDate` = `(previous cycleEndDate) + 1 day`.
  - `dueDate` = `cycleEndDate + gracePeriodDays` (default 20 days).

  > **Example**: `statementCycleDay = 15`, `gracePeriodDays = 20`.  
  > - Purchase on `2026-11-16` falls into cycle `2026-11-16` to `2026-12-15`, due `2027-01-04`.  
  > - Purchase on `2026-12-15` falls into the same cycle ending `2026-12-15` (cut-off inclusive by IST date; configurable).

  ### 4.2 Statement Lifecycle State Machine

  ```mermaid
  stateDiagram-v2
      [*] --> OPEN: First transaction or cycle start
      OPEN --> GENERATED: cycleEndDate passed (Statement generated)
      GENERATED --> PARTIALLY_PAID: Payment >= minDue and < closingBalance
      GENERATED --> PAID: Payment + post-cycle refunds >= closingBalance
      GENERATED --> OVERDUE: Today > dueDate and unpaid > 0
      PARTIALLY_PAID --> PAID: Remaining balance settled
      PARTIALLY_PAID --> OVERDUE: Today > dueDate and unpaid > 0
      OVERDUE --> PAID: Full overdue settled
  ```

  ### 4.3 Statement Calculation & Payment Allocation (FIFO)
  For a statement cycle `[cycleStartDate, cycleEndDate]`:
  - `openingBalancePaise` = previous statement's unpaid carryover (or previous closing balance minus payments/credits applied prior to `cycleEndDate`).
  - `debitsPaise` = sum of `CREDIT` lines on the card's `LedgerAccount` in `[cycleStartDate, cycleEndDate]` (purchases, EMI installments, fees/interest).
  - `creditsPaise` = sum of `DEBIT` lines of kind `REFUND` / `REVERSAL` in `[cycleStartDate, cycleEndDate]`.
  - `closingBalancePaise = max(0, openingBalancePaise + debitsPaise - creditsPaise - paymentsWithinCyclePaise)` (if negative, card holds an overpaid credit balance carried forward).
  - `minimumDuePaise`:
    - If `closingBalancePaise === 0`: `0`
    - Else `min(closingBalancePaise, max(minDueFloorPaise, roundHalfUp(closingBalancePaise * minDuePercentBps / 10000)))`.

  **Payment Allocation (`CC_PAYMENT`)**:
  1. Fetch all `GENERATED` / `PARTIALLY_PAID` / `OVERDUE` statements for that card ordered by `cycleEndDate ASC` (oldest first).
  2. Allocate payment paise across each statement's remaining unpaid amount (`closingBalancePaise - paymentsAppliedPaise`), inserting `StatementPaymentAllocation` rows.
  3. Update statement statuses (`PARTIALLY_PAID` or `PAID`).
  4. Any excess payment reduces the `OPEN` (unbilled) cycle balance or creates a negative outstanding (credit surplus).

  ### 4.4 Available Credit Limit Calculation
  - **Standalone Card**:
    $$\text{Available Limit} = \text{creditLimitPaise} - \max(0, \text{cardOutstandingPaise}) - \text{activeCardEmiRemainingPrincipalPaise}$$
  - **Shared Limit Group** (multiple cards sharing one bank limit):
    $$\text{Group Available} = \text{sharedLimitPaise} - \sum_{c \in \text{group}} \left(\max(0, \text{outstanding}_c) + \text{activeEmiRemainingPrincipal}_c\right)$$

  ---

  ## 5. EMI & Amortization Engine (Zero-Float Integer Math)

  ### 5.1 Monthly Reducing-Balance Formula
  Let:
  - $P$ = `principalPaise` (`BigInt`)
  - $n$ = `tenureMonths`
  - $r$ = monthly rate = `(annualInterestBps / 10000) / 12`

  Because $r$ is fractional, compute EMI in high-precision scaled integer arithmetic (e.g., `10^12` fixed-point scale using `BigInt`) or deterministic Newton/binary/decimal integer math, then round each installment to integer paise:
  - If `annualInterestBps === 0` (No-Cost EMI):
    - `basePrincipal = P / BigInt(n)`, remainder `rem = P % BigInt(n)`.
    - First `rem` installments get `+1 paise` (or add `rem` to the final installment) so $\sum \text{principal}_k \equiv P$ **exact to the single paisa**.
  - If `annualInterestBps > 0`:
    - For each month $k = 1 \dots n-1$:
      - `interest_k = roundHalfUp(remainingPrincipal * BigInt(annualInterestBps), 120000n)` *(since 10000 bps × 12 months = 120,000)*
      - `principal_k = min(remainingPrincipal, fixedEmiPaise - interest_k)`
    - Final month $n$:
      - `principal_n = remainingPrincipal` *(absorbs any rounding residue so total principal repaid equals $P$ identically!)*
      - `interest_n = roundHalfUp(remainingPrincipal * BigInt(annualInterestBps), 120000n)`
    - For Credit Card EMIs: `gst_k = roundHalfUp(interest_k * BigInt(gstRateBps), 10000n)` (default `1800` bps = 18% GST on interest).

  ### 5.2 EMI Ledger Posting (Avoiding Double Counting)
  1. **When EMI is created from a ₹24,000 purchase (6m CC EMI)**:
    - `DEBIT Expense: Electronics` ₹24,000 | `CREDIT LIABILITY: EmiPrincipal (Phone EMI)` ₹24,000.
    - `EmiPlan.remainingPrincipalPaise = 2400000n`, linked to `creditCardId` (blocks ₹24,000 of available credit limit immediately).
    - *(Note: If the user converted an already-logged ₹24,000 CC purchase into EMI, we post `DEBIT LIABILITY: CreditCard` ₹24,000 | `CREDIT LIABILITY: EmiPrincipal` ₹24,000 so the purchase isn't counted twice in Expenses!)*
  2. **When Monthly Installment #k posts on EMI Due Date**:
    - **CC EMI**:
      - `DEBIT LIABILITY: EmiPrincipal` (`principal_k`)
      - `DEBIT EXPENSE: Interest & GST` (`interest_k + gst_k`)
      - `CREDIT LIABILITY: CreditCard` (`principal_k + interest_k + gst_k`) → billed onto the active `CreditCardStatement`!
    - **Bank Loan EMI**:
      - `DEBIT LIABILITY: EmiPrincipal` (`principal_k`)
      - `DEBIT EXPENSE: Interest & Fees` (`interest_k`)
      - `CREDIT ASSET: BankAccount` (`principal_k + interest_k`)
  3. **Budgeting Rule for EMIs**:
    - Because the original ₹24,000 purchase hit `Expense: Electronics` at purchase time, monthly `principal_k` transfers between `EmiPrincipal` and `CreditCard` are **excluded** from monthly Expense budgets (only `interest_k + gst_k` is new expense).
    - *Optional User Preference*: Users who prefer cashflow budgeting on existing loans where no initial purchase expense was logged (e.g., pre-existing home/car loan) can track principal+interest as a budgeted monthly commitment in Analytics "Cash Outflow" view without corrupting double-entry net worth.

  ---

  ## 6. Budgets, Monthly Analytics & Net Worth Formulas

  ### 6.1 Budget & Category Spend (Refund-Netted)
  For user $u$, month `YYYY-MM` (using IST `postedDateIst`), and category $c$:
  $$\text{NetSpend}(c) = \sum_{\substack{\text{line} \in \text{EXPENSE}(c) \\ \text{entry.status = POSTED} \\ \text{entry.kind} \in \{\text{EXPENSE, REFUND, EMI\_INSTALLMENT}\}}} (\text{DEBIT} - \text{CREDIT})$$
  - Refunds (`CREDIT` to `Expense` category) automatically reduce `NetSpend(c)`.
  - `TRANSFER`, `CC_PAYMENT`, and `OPENING_BALANCE` never touch `EXPENSE` accounts, so they are **mathematically impossible** to miscount in budgets.

  ### 6.2 Monthly Analytics Metrics
  - **Total Income**: $\sum (\text{CREDIT} - \text{DEBIT})$ on all `INCOME` ledger accounts for the month.
  - **Total Expense**: $\sum (\text{DEBIT} - \text{CREDIT})$ on all `EXPENSE` ledger accounts for the month.
  - **Net Savings**: $\text{Total Income} - \text{Total Expense}$.
  - **Savings Rate (%)**: $\text{Total Income} > 0 ? \lfloor \frac{\text{Net Savings} \times 10000}{\text{Total Income}} \rfloor / 100 : 0$.
  - **Credit Utilization (%)**: $\frac{\sum \max(0, \text{cardOutstanding}) + \text{cardEmiRemainingPrincipal}}{\sum \text{effectiveCreditLimits}} \times 100$.

  ### 6.3 Net Worth Formula
  $$\text{Total Assets} = \sum_{\substack{a \in \text{BankAccounts} \\ a.\text{includeInNetWorth} = \text{true}}} a.\text{cachedBalancePaise}$$
  $$\text{Total Liabilities} = \sum_{c \in \text{CreditCards}} \max(0, c.\text{cachedBalancePaise}) + \sum_{e \in \text{ActiveEmiPlans}} e.\text{remainingPrincipalPaise}$$
  $$\text{Net Worth} = \text{Total Assets} - \text{Total Liabilities}$$
  *(Note: If a credit card has an overpaid surplus `cachedBalancePaise < 0`, `abs(cachedBalancePaise)` is added to Total Assets / reduced from Liabilities.)*


  ---

  ## 7. Phase 1 Implemented Engine Mechanics (`apps/api/src/modules/ledger/`)

  - **Centralized Posting (`LedgerService.postEntry` / `postEntryInTx`)**: Validates `>= 2` lines, positive `BigInt` paise amounts, `SUM(DEBIT) === SUM(CREDIT)`, acquires sorted `FOR UPDATE` row locks on all referenced `LedgerAccount` rows (`ORDER BY id ASC`), checks `isArchived`, checks `INSUFFICIENT_BALANCE` for negative deltas on `ASSET` accounts, inserts `JournalEntry` + `JournalLine` rows, and updates `cachedBalancePaise` inside the same ACID transaction.
  - **Refund Serialization**: When `originalTransactionId` is provided, `LedgerService.recordRefund` locks the original `EXPENSE` `JournalEntry` `FOR UPDATE`, verifies it is not reversed, aggregates active non-reversed linked refunds, and rejects cumulative over-refunds (`409 REFUND_EXCEEDS_ORIGINAL`). Reversing an expense with active unreversed refunds is blocked (`409 HAS_ACTIVE_REFUNDS`) until linked refunds are reversed first.
  - **Adjustments**: `LedgerService.recordAdjustment` requires an explicit `direction` (`INCREASE` | `DECREASE`), positive `amountPaise`, and mandatory `reason`, posting against `RECONCILIATION_ADJUSTMENT_EQUITY` and recording an `AuditLog` entry.
  - **Reconciliation (`LedgerService.reconcileUserLedger`)**: Aggregates all `JournalLine` rows per `LedgerAccount`, compares against `cachedBalancePaise`, verifies global trial balance (`totalDebitsPaise === totalCreditsPaise`), checks for any entry with `< 2` lines or debit/credit imbalance, logs the run to `AuditLog`, and reports discrepancies without silently mutating historical balances.


  ---

  ## 8. Phase 2 Implemented Credit Card & Billing Rules

  - **Cycle Clamping**: `statementCycleDay` supports `1..31` and `99` (month-end), clamped via `effectiveCycleDay(year, month, cycleDay)` in `packages/shared` (handles Feb 28/29 leap years and 30/31-day months).
  - **Billing Date Changes**: Already generated `CreditCardStatement` rows remain immutable; subsequent cycles start at `previousCycleEndDate + 1 day` (`computeNextCycleRange`).
  - **Rolling Statement Settlement**: `StatementPaymentAllocation` and `StatementCreditAllocation` track `DIRECT` settlements and `ROLLOVER_SETTLEMENT` propagations across newer closed statements that rolled over an earlier statement's unpaid balance, keeping `billedBalancePaise + unbilledBalancePaise === outstandingPaise`.
  - **Reversal of `CC_PAYMENT` / Post-Cycle `REFUND`**: `LedgerService.voidEntry` invokes `CreditCardsService.handleEntryReversalInTx` inside the same PostgreSQL transaction, marking allocations with `reversedByEntryId` and recomputing statement settlement totals and statuses (`PAID` → `OVERDUE`/`GENERATED`).


  ---

  ## 9. Phase 3 Planned Accounting & Calculation Rules (Not Yet Implemented — `DESIGN APPROVED — READY FOR PHASE 3 IMPLEMENTATION`)

  - **Exact `BigInt` Fixed-Point EMI Amortization, Domain Limit & Full Schedule Validation**:
    - Uses scale $S = 10^{24}$ (`FP_SCALE`) with non-negative `roundHalfUpDiv(a, b) = (a + b / 2n) / b`, `ceilDiv(a, b)` (pure integer `BigInt`, zero floats), $O(\log n)$ binary exponentiation for $F_{\text{fp}} = (S + r_{\text{fp}})^n$, and $\text{baseEmiPaise} = \text{roundHalfUpDiv}(P \times r_{\text{fp}} \times F_{\text{fp}}, (F_{\text{fp}} - S) \times S)$.
    - **Supported Individual Plan Principal Domain**: While PostgreSQL signed `BIGINT` max is `2^63 - 1 = 9,223,372,036,854,775,807n` (`~9.22 × 10^{18}` paise) and general Phase 1/2 Zod schemas have no numeric upper bound, EMI amortization enforces `principalPaise <= MAX_EMI_PRINCIPAL_PAISE` (`10n ** 14n` paise = `₹1 lakh crore`) per individual EMI plan. At `BIGINT` max, fixed-point drift reaches `0.123` paise (`> 10^{-4}`) and a single-installment `totalPaise` (`P + interest + gst`) can overflow `BIGINT`. Capping each individual plan at `10^{14}` keeps per-installment `totalPaise` (`<= 1.125 × 10^{14}`) and single-plan transactions $> 80{,}000\times$ below `BIGINT` overflow (without alone capping multi-plan aggregate user `LedgerAccount.cachedBalancePaise`), and proves $\delta_{\text{fp}} \le 1.03 \times 10^{-5} < 10^{-4}$ analytically ($\delta_{\text{fp}} = P|\Delta r| \le P/(2S)$ directly for $n=1$ since $E_{\text{fp}} = P(1 + r_{\text{fp}}/S)$ and $E^* = P(1+r)$; $\delta_{\text{fp}} \le 1.03 \times 10^{-19} P$ for $n \ge 2$).
    - Zero-interest ($B = 0$) splits principal evenly via `allocatePaiseEqually(P, n)`.
    - For $B > 0$ (`simulateAndValidateEmiSchedule`, zero `max(0n, ...)` clamping, `422 INVALID_EMI_SCHEDULE` on failure):
      - Every installment satisfies $\text{principal}_k \ge 1n$, $\text{total}_k > 0n$, and $\sum_{k=1}^n \text{principal}_k \equiv P$.
      - For $n \ge 2$, every intermediate month $k < n$ satisfies $\text{baseEmiPaise} > \text{interest}_k$ (no zero-principal/negative amortization) and $\text{baseEmiPaise} - \text{interest}_k < \text{remaining}$ (no early payoff).
      - **Separate Bounds for $n \ge 2$**:
        1. **Mathematical Rounding-Error Bound ($M_{\text{proof}}$)**: $M_{\text{proof}} = \text{ceilDiv}(F_{\text{fp}} - S, r_{\text{fp}}) + \text{ceilDiv}(F_{\text{fp}} - S, r_{\text{fp}} \cdot 10\,000n) + 1n \ge \lceil (1 + 10^{-4}) A_n \rceil$ (covers compounded $\epsilon_0$, all $\eta_k$, and $\delta_{\text{fp}}$).
        2. **Product Anti-Balloon Policy ($M_{\text{rel}}$)**: $M_{\text{rel}} = \text{baseEmiPaise} / 4n$ ($\lfloor \text{baseEmiPaise} / 4 \rfloor$, no `2`-paisa floor that would permit 200%–300% sub-rupee balloons). Caps the absolute final-installment rounding residue $|\text{principal}_n - (\text{baseEmiPaise} - \text{interest}_n)|$ at 25% of `baseEmiPaise` relative to the expected final principal (rather than bounding `principal_n` itself within 25% of `baseEmiPaise`).
        - Final installment must satisfy $|\text{principal}_n - (\text{baseEmiPaise} - \text{interest}_n)| \le \min(M_{\text{proof}},\ M_{\text{rel}})$.
    - Test suite explicitly verifies against an independent exact-rational reference: tiny principals (`12n @ 0%`, `1n @ 1 bps 1M`, `100n @ 18% 12M` pass; `8n @ 5% 6M`, `26n @ 18% 24M`, `1050n @ 8.5% 360M` reject), max supported principal (`10^{14}n`), max interest (`10000` bps), max tenure (`360`), high-interest + short-tenure combinations, intermediate `FP_SCALE` rounding, and final installment precision.
  - **EMI Reversal & Foreclosure Rules**:
    - Only the latest `POSTED` installment may reverse (`409 EMI_REVERSAL_OUT_OF_ORDER`); blocked if plan is `FORECLOSED`; reversing the final installment of a `COMPLETED` plan restores `ACTIVE`.
    - Foreclosure (`kind: EMI_FORECLOSURE`) posts `DEBIT EmiPrincipal (remainingPrincipalPaise)` + optional `DEBIT EXPENSE: Bank Charges (foreclosureFeePaise)` against `CREDIT CreditCard | BankAccount`, marks remaining `SCHEDULED` installments `FORECLOSED`, and supports reversal of `foreclosureEntryId`.
  - **Billed Card Purchase Conversion (`CONVERT_CARD_PURCHASE`) & Available Credit**:
    - `CONVERT_CARD_PURCHASE` transfers liability (`DEBIT CreditCard` / `CREDIT EmiPrincipal`) with ₹0 new expense. If the original purchase `JournalLine` was billed on a closed `CreditCardStatement`, it automatically runs Phase 2's `StatementCreditAllocation` (`CREDIT`, `DIRECT` + `ROLLOVER_SETTLEMENT`) against unpaid closed statements while leaving immutable `CreditCardStatement` snapshots and `CreditCardStatementLine` rows unchanged (preserving statement due + EMI principal reconciliation, and restoring statement due if the conversion entry is reversed).
    - $$\text{availableCreditPaise} = \max\Big(0,\ \text{creditLimitPaise} - \text{cardOutstandingPaise} - \sum e.\text{remainingPrincipalPaise}\Big)$$
  - **Zero Double-Counting Across EMIs, Subscriptions, Fees, Budgets & Net Worth**:
    - `EMI_INSTALLMENT` transfers `principal_k` (`DEBIT EmiPrincipal` / `CREDIT CreditCard`) and books only `interest_k + gst_k` to `EXPENSE: EMI Interest`. Processing and foreclosure fees book to `EXPENSE: Bank Charges` on their `postedDateIst`.
    - Retroactive `SubscriptionPayment` catch-up recordings (`billingDate < subscription.nextDueDate`) post an occurrence-unique `EXPENSE` without advancing `nextDueDate`; `nextDueDate` advances only when `billingDate >= subscription.nextDueDate`.
    - Net Worth sums positive `CreditCard` balances + `EmiPlan.remainingPrincipalPaise` (never double-counting principal or virtual `SavingsGoal` allocations).
  - **Budgets & Refund Reporting Month**:
    - Consumption aggregates `DEBIT - CREDIT` on `EXPENSE` `LedgerAccount`s by the **`postedDateIst` calendar month of each entry** (so a refund reduces consumption in the refund's `postedDateIst` month without rewriting prior closed months).
    - If refunds exceed gross expenses in a month (`spentPaise < 0n`), `spentPaise` preserves the exact negative paise string while `utilizationPercent` floors at `0`.
  - **IST Snapshot Upsert**: `POST /api/v1/analytics/net-worth/snapshots` upserts by `(userId, snapshotDate)` defaulted to `toIstCalendarDate(new Date())`.
