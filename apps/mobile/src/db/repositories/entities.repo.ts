import type { SqlBindValue, SqliteExecutor } from "../types";
import type { SyncEntityName } from "./sync-state.repo";

function toStr(val: unknown, fallback = ""): string {
  return typeof val === "string" ? val : fallback;
}
function toOptStr(val: unknown): string | null {
  return typeof val === "string" ? val : null;
}
function toBoolInt(val: unknown, fallback = 0): number {
  return typeof val === "boolean" ? (val ? 1 : 0) : fallback;
}
function toInt(val: unknown, fallback = 0): number {
  return typeof val === "number" && Number.isFinite(val) ? Math.trunc(val) : fallback;
}

export class LocalEntitiesRepository {
  constructor(private readonly db: SqliteExecutor) {}

  async upsertEntitySlice(
    userId: string,
    entityType: SyncEntityName,
    items: readonly Record<string, unknown>[],
  ): Promise<void> {
    for (const item of items) {
      switch (entityType) {
        case "accounts":
          await this.upsertAccount(userId, item);
          break;
        case "categories":
          await this.upsertCategory(userId, item);
          break;
        case "creditCards":
          await this.upsertCreditCard(userId, item);
          break;
        case "statements":
          await this.upsertStatement(userId, item);
          break;
        case "savingsGoals":
          await this.upsertSavingsGoal(userId, item);
          break;
        case "transactions":
          await this.upsertTransaction(userId, item);
          break;
        case "budgets":
          await this.upsertBudget(userId, item);
          break;
        case "emis":
          await this.upsertEmiPlan(userId, item);
          break;
        case "subscriptions":
          await this.upsertSubscription(userId, item);
          break;
        case "reminders":
          await this.upsertReminder(userId, item);
          break;
      }
    }
  }

  async upsertAccount(userId: string, r: Record<string, unknown>): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO cached_accounts (
        user_id, id, ledger_account_id, account_type, bank_name, nickname, last4,
        opening_date, currency, is_default, include_in_net_worth, is_archived,
        cached_balance_paise, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        ledger_account_id = excluded.ledger_account_id,
        account_type = excluded.account_type,
        bank_name = excluded.bank_name,
        nickname = excluded.nickname,
        last4 = excluded.last4,
        opening_date = excluded.opening_date,
        currency = excluded.currency,
        is_default = excluded.is_default,
        include_in_net_worth = excluded.include_in_net_worth,
        is_archived = excluded.is_archived,
        cached_balance_paise = excluded.cached_balance_paise,
        updated_at = excluded.updated_at`,
      [
        userId,
        toStr(r.id),
        toStr(r.ledgerAccountId),
        toStr(r.accountType),
        toStr(r.bankName),
        toStr(r.nickname),
        toOptStr(r.last4),
        toStr(r.openingDate),
        toStr(r.currency, "INR"),
        toBoolInt(r.isDefault),
        toBoolInt(r.includeInNetWorth, 1),
        toBoolInt(r.isArchived),
        toStr(r.cachedBalancePaise, "0"),
        toStr(r.createdAt),
        toStr(r.updatedAt),
      ],
    );
  }

  async listAccounts(userId: string, includeArchived = false) {
    return this.db.getAllAsync<{
      id: string;
      nickname: string;
      bank_name: string;
      account_type: string;
      cached_balance_paise: string;
      is_archived: number;
      updated_at: string;
    }>(
      includeArchived
        ? "SELECT * FROM cached_accounts WHERE user_id = ? ORDER BY bank_name ASC, nickname ASC"
        : "SELECT * FROM cached_accounts WHERE user_id = ? AND is_archived = 0 ORDER BY bank_name ASC, nickname ASC",
      [userId],
    );
  }

  async upsertCategory(userId: string, r: Record<string, unknown>): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO cached_categories (
        user_id, id, ledger_account_id, name, kind, icon, color_hex,
        is_system, is_archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        name = excluded.name,
        kind = excluded.kind,
        icon = excluded.icon,
        color_hex = excluded.color_hex,
        is_system = excluded.is_system,
        is_archived = excluded.is_archived,
        updated_at = excluded.updated_at`,
      [
        userId,
        toStr(r.id),
        toStr(r.ledgerAccountId),
        toStr(r.name),
        toStr(r.kind),
        toOptStr(r.icon),
        toOptStr(r.colorHex),
        toBoolInt(r.isSystem),
        toBoolInt(r.isArchived),
        toStr(r.createdAt),
        toStr(r.updatedAt),
      ],
    );
  }

  async upsertCreditCard(userId: string, r: Record<string, unknown>): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO cached_credit_cards (
        user_id, id, ledger_account_id, issuer_bank, card_name, display_name, last4, network,
        currency, color_hex, credit_limit_paise, outstanding_paise, statement_cycle_day,
        grace_period_days, min_due_percent_bps, min_due_floor_paise, opening_date,
        is_archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        issuer_bank = excluded.issuer_bank,
        card_name = excluded.card_name,
        display_name = excluded.display_name,
        last4 = excluded.last4,
        network = excluded.network,
        color_hex = excluded.color_hex,
        credit_limit_paise = excluded.credit_limit_paise,
        outstanding_paise = excluded.outstanding_paise,
        statement_cycle_day = excluded.statement_cycle_day,
        grace_period_days = excluded.grace_period_days,
        min_due_percent_bps = excluded.min_due_percent_bps,
        min_due_floor_paise = excluded.min_due_floor_paise,
        is_archived = excluded.is_archived,
        updated_at = excluded.updated_at`,
      [
        userId,
        toStr(r.id),
        toStr(r.ledgerAccountId),
        toStr(r.issuerBank),
        toStr(r.cardName),
        toOptStr(r.displayName),
        toStr(r.last4),
        toStr(r.network),
        toStr(r.currency, "INR"),
        toOptStr(r.colorHex),
        toStr(r.creditLimitPaise, "0"),
        toStr(r.outstandingPaise, "0"),
        toInt(r.statementCycleDay),
        toInt(r.gracePeriodDays),
        toInt(r.minDuePercentBps),
        toStr(r.minDueFloorPaise, "0"),
        toStr(r.openingDate),
        toBoolInt(r.isArchived),
        toStr(r.createdAt),
        toStr(r.updatedAt),
      ],
    );
  }

  async upsertStatement(userId: string, r: Record<string, unknown>): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO cached_credit_card_statements (
        user_id, id, credit_card_id, cycle_start_date, cycle_end_date, due_date,
        opening_balance_paise, debits_paise, credits_paise, payments_within_cycle_paise,
        closing_balance_paise, minimum_due_paise, payments_applied_paise, credits_applied_paise,
        status, generated_at, paid_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        payments_applied_paise = excluded.payments_applied_paise,
        credits_applied_paise = excluded.credits_applied_paise,
        status = excluded.status,
        paid_at = excluded.paid_at,
        updated_at = excluded.updated_at`,
      [
        userId,
        toStr(r.id),
        toStr(r.creditCardId),
        toStr(r.cycleStartDate),
        toStr(r.cycleEndDate),
        toStr(r.dueDate),
        toStr(r.openingBalancePaise, "0"),
        toStr(r.debitsPaise, "0"),
        toStr(r.creditsPaise, "0"),
        toStr(r.paymentsWithinCyclePaise, "0"),
        toStr(r.closingBalancePaise, "0"),
        toStr(r.minimumDuePaise, "0"),
        toStr(r.paymentsAppliedPaise, "0"),
        toStr(r.creditsAppliedPaise, "0"),
        toStr(r.status),
        toStr(r.generatedAt),
        toOptStr(r.paidAt),
        toStr(r.createdAt),
        toStr(r.updatedAt),
      ],
    );
  }

  async upsertSavingsGoal(userId: string, r: Record<string, unknown>): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO cached_savings_goals (
        user_id, id, name, target_amount_paise, allocated_amount_paise,
        target_date, description, linked_account_id, is_archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        name = excluded.name,
        target_amount_paise = excluded.target_amount_paise,
        allocated_amount_paise = excluded.allocated_amount_paise,
        target_date = excluded.target_date,
        description = excluded.description,
        linked_account_id = excluded.linked_account_id,
        is_archived = excluded.is_archived,
        updated_at = excluded.updated_at`,
      [
        userId,
        toStr(r.id),
        toStr(r.name),
        toStr(r.targetAmountPaise, "0"),
        toStr(r.allocatedAmountPaise, "0"),
        toOptStr(r.targetDate),
        toOptStr(r.description),
        toOptStr(r.linkedAccountId),
        toBoolInt(r.isArchived),
        toStr(r.createdAt),
        toStr(r.updatedAt),
      ],
    );
  }

  async upsertTransaction(userId: string, r: Record<string, unknown>): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO cached_transactions (
        user_id, id, kind, occurred_at, posted_date_ist, description, merchant, notes,
        reference_number, adjustment_reason, reverses_entry_id, reversed_by_entry_id,
        linked_refund_for_id, lines_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        reversed_by_entry_id = excluded.reversed_by_entry_id,
        updated_at = excluded.updated_at`,
      [
        userId,
        toStr(r.id),
        toStr(r.kind),
        toStr(r.occurredAt),
        toStr(r.postedDateIst),
        toStr(r.description),
        toOptStr(r.merchant),
        toOptStr(r.notes),
        toOptStr(r.referenceNumber),
        toOptStr(r.adjustmentReason),
        toOptStr(r.reversesEntryId),
        toOptStr(r.reversedByEntryId),
        toOptStr(r.linkedRefundForId),
        JSON.stringify(r.lines ?? []),
        toStr(r.createdAt),
        toStr(r.updatedAt),
      ],
    );
  }

  async listTransactions(userId: string, limit = 100) {
    return this.db.getAllAsync<{
      id: string;
      kind: string;
      posted_date_ist: string;
      description: string;
      lines_json: string;
      created_at: string;
    }>(
      "SELECT id, kind, posted_date_ist, description, lines_json, created_at FROM cached_transactions WHERE user_id = ? ORDER BY posted_date_ist DESC, created_at DESC LIMIT ?",
      [userId, limit],
    );
  }

  async upsertBudget(userId: string, r: Record<string, unknown>): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO cached_budgets (
        user_id, id, category_id, month_key, limit_paise, alert_at_percent,
        rollover_enabled, carryover_paise, is_archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        limit_paise = excluded.limit_paise,
        alert_at_percent = excluded.alert_at_percent,
        rollover_enabled = excluded.rollover_enabled,
        carryover_paise = excluded.carryover_paise,
        is_archived = excluded.is_archived,
        updated_at = excluded.updated_at`,
      [
        userId,
        toStr(r.id),
        toOptStr(r.categoryId),
        toStr(r.monthKey),
        toStr(r.limitPaise, "0"),
        toInt(r.alertAtPercent, 80),
        toBoolInt(r.rolloverEnabled),
        toStr(r.carryoverPaise, "0"),
        toBoolInt(r.isArchived),
        toStr(r.createdAt),
        toStr(r.updatedAt),
      ],
    );
  }

  async upsertEmiPlan(userId: string, r: Record<string, unknown>): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO cached_emi_plans (
        user_id, id, principal_ledger_acct_id, source_type, creation_mode,
        credit_card_id, bank_account_id, converted_from_entry_id, title, merchant,
        principal_paise, remaining_principal_paise, annual_interest_bps, gst_rate_bps,
        tenure_months, processing_fee_paise, status, start_date, installments_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        remaining_principal_paise = excluded.remaining_principal_paise,
        status = excluded.status,
        installments_json = excluded.installments_json,
        updated_at = excluded.updated_at`,
      [
        userId,
        toStr(r.id),
        toStr(r.principalLedgerAcctId),
        toStr(r.sourceType),
        toStr(r.creationMode),
        toOptStr(r.creditCardId),
        toOptStr(r.bankAccountId),
        toOptStr(r.convertedFromEntryId),
        toStr(r.title),
        toOptStr(r.merchant),
        toStr(r.principalPaise, "0"),
        toStr(r.remainingPrincipalPaise, "0"),
        toInt(r.annualInterestBps),
        toInt(r.gstRateBps),
        toInt(r.tenureMonths),
        toStr(r.processingFeePaise, "0"),
        toStr(r.status),
        toStr(r.startDate),
        JSON.stringify(r.installments ?? []),
        toStr(r.createdAt),
        toStr(r.updatedAt),
      ],
    );
  }

  async upsertSubscription(userId: string, r: Record<string, unknown>): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO cached_subscriptions (
        user_id, id, name, amount_paise, cadence, custom_days, anchor_day,
        next_due_date, category_id, bank_account_id, credit_card_id,
        reminder_lead_days, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        name = excluded.name,
        amount_paise = excluded.amount_paise,
        cadence = excluded.cadence,
        custom_days = excluded.custom_days,
        anchor_day = excluded.anchor_day,
        next_due_date = excluded.next_due_date,
        category_id = excluded.category_id,
        bank_account_id = excluded.bank_account_id,
        credit_card_id = excluded.credit_card_id,
        reminder_lead_days = excluded.reminder_lead_days,
        status = excluded.status,
        updated_at = excluded.updated_at`,
      [
        userId,
        toStr(r.id),
        toStr(r.name),
        toStr(r.amountPaise, "0"),
        toStr(r.cadence),
        r.customDays === null || r.customDays === undefined ? null : toInt(r.customDays),
        toInt(r.anchorDay),
        toStr(r.nextDueDate),
        toStr(r.categoryId),
        toOptStr(r.bankAccountId),
        toOptStr(r.creditCardId),
        toInt(r.reminderLeadDays, 3),
        toStr(r.status),
        toStr(r.createdAt),
        toStr(r.updatedAt),
      ],
    );
  }

  async upsertReminder(userId: string, r: Record<string, unknown>): Promise<void> {
    await this.db.runAsync(
      `INSERT INTO cached_reminders (
        user_id, id, type, title, body, related_entity_type, related_id,
        due_date, remind_at, dedup_key, status, completed_at, cancellation_seq,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        title = excluded.title,
        body = excluded.body,
        due_date = excluded.due_date,
        remind_at = excluded.remind_at,
        status = excluded.status,
        completed_at = excluded.completed_at,
        cancellation_seq = excluded.cancellation_seq,
        updated_at = excluded.updated_at`,
      [
        userId,
        toStr(r.id),
        toStr(r.type),
        toStr(r.title),
        toOptStr(r.body),
        toOptStr(r.relatedEntityType),
        toOptStr(r.relatedId),
        toStr(r.dueDate),
        toStr(r.remindAt),
        toOptStr(r.dedupKey),
        toStr(r.status),
        toOptStr(r.completedAt),
        toOptStr(r.cancellationSeq),
        toStr(r.createdAt),
        toStr(r.updatedAt),
      ],
    );
  }

  async listReminders(userId: string) {
    return this.db.getAllAsync<{
      id: string;
      type: string;
      status: string;
      title: string;
      body: string | null;
      due_date: string;
      remind_at: string;
      cancellation_seq: string | null;
    }>(
      "SELECT id, type, status, title, body, due_date, remind_at, cancellation_seq FROM cached_reminders WHERE user_id = ? ORDER BY due_date ASC",
      [userId],
    );
  }

  async listCategories(userId: string, kind?: "INCOME" | "EXPENSE") {
    if (kind) {
      return this.db.getAllAsync<{
        id: string;
        name: string;
        kind: string;
        is_archived: number;
      }>(
        "SELECT id, name, kind, is_archived FROM cached_categories WHERE user_id = ? AND kind = ? AND is_archived = 0 ORDER BY name ASC",
        [userId, kind],
      );
    }
    return this.db.getAllAsync<{
      id: string;
      name: string;
      kind: string;
      is_archived: number;
    }>(
      "SELECT id, name, kind, is_archived FROM cached_categories WHERE user_id = ? AND is_archived = 0 ORDER BY kind ASC, name ASC",
      [userId],
    );
  }

  async listCreditCards(userId: string, includeArchived = false) {
    return this.db.getAllAsync<{
      id: string;
      issuer_bank: string;
      card_name: string;
      display_name: string | null;
      last4: string;
      network: string;
      credit_limit_paise: string;
      outstanding_paise: string;
      statement_cycle_day: number;
      grace_period_days: number;
      min_due_percent_bps: number;
      min_due_floor_paise: string;
      is_archived: number;
    }>(
      includeArchived
        ? "SELECT id, issuer_bank, card_name, display_name, last4, network, credit_limit_paise, outstanding_paise, statement_cycle_day, grace_period_days, min_due_percent_bps, min_due_floor_paise, is_archived FROM cached_credit_cards WHERE user_id = ? ORDER BY card_name ASC"
        : "SELECT id, issuer_bank, card_name, display_name, last4, network, credit_limit_paise, outstanding_paise, statement_cycle_day, grace_period_days, min_due_percent_bps, min_due_floor_paise, is_archived FROM cached_credit_cards WHERE user_id = ? AND is_archived = 0 ORDER BY card_name ASC",
      [userId],
    );
  }

  async listStatements(userId: string) {
    return this.db.getAllAsync<{
      id: string;
      credit_card_id: string;
      cycle_start_date: string;
      cycle_end_date: string;
      due_date: string;
      closing_balance_paise: string;
      minimum_due_paise: string;
      payments_applied_paise: string;
      credits_applied_paise: string;
      status: string;
    }>(
      "SELECT id, credit_card_id, cycle_start_date, cycle_end_date, due_date, closing_balance_paise, minimum_due_paise, payments_applied_paise, credits_applied_paise, status FROM cached_credit_card_statements WHERE user_id = ? ORDER BY cycle_end_date DESC",
      [userId],
    );
  }

  async listSavingsGoals(userId: string) {
    return this.db.getAllAsync<{
      id: string;
      name: string;
      target_amount_paise: string;
      allocated_amount_paise: string;
      target_date: string | null;
      is_archived: number;
    }>(
      "SELECT id, name, target_amount_paise, allocated_amount_paise, target_date, is_archived FROM cached_savings_goals WHERE user_id = ? AND is_archived = 0 ORDER BY name ASC",
      [userId],
    );
  }

  async listBudgets(userId: string, monthKey: string) {
    return this.db.getAllAsync<{
      id: string;
      category_id: string | null;
      month_key: string;
      limit_paise: string;
      alert_at_percent: number;
      rollover_enabled: number;
      carryover_paise: string;
      is_archived: number;
    }>(
      "SELECT id, category_id, month_key, limit_paise, alert_at_percent, rollover_enabled, carryover_paise, is_archived FROM cached_budgets WHERE user_id = ? AND month_key = ? AND is_archived = 0",
      [userId, monthKey],
    );
  }

  async listEmiPlans(userId: string) {
    return this.db.getAllAsync<{
      id: string;
      title: string;
      source_type: string;
      principal_paise: string;
      remaining_principal_paise: string;
      annual_interest_bps: number;
      tenure_months: number;
      status: string;
      start_date: string;
      installments_json: string;
    }>(
      "SELECT id, title, source_type, principal_paise, remaining_principal_paise, annual_interest_bps, tenure_months, status, start_date, installments_json FROM cached_emi_plans WHERE user_id = ? ORDER BY start_date DESC",
      [userId],
    );
  }

  async listSubscriptions(userId: string) {
    return this.db.getAllAsync<{
      id: string;
      name: string;
      amount_paise: string;
      cadence: string;
      next_due_date: string;
      status: string;
    }>(
      "SELECT id, name, amount_paise, cadence, next_due_date, status FROM cached_subscriptions WHERE user_id = ? ORDER BY next_due_date ASC",
      [userId],
    );
  }

  async upsertImportCandidates(
    userId: string,
    items: ReadonlyArray<Record<string, unknown>>,
  ): Promise<void> {
    for (const r of items) {
      const id = toStr(r.id);
      if (!id) continue;

      // Do not overwrite locally queued offline approval/ignore/edit before outbox sync finishes
      const existing = await this.db.getFirstAsync<{ pending_sync_action: string | null }>(
        "SELECT pending_sync_action FROM cached_import_candidates WHERE user_id = ? AND id = ?",
        [userId, id],
      );
      if (existing?.pending_sync_action) {
        continue;
      }

      await this.db.runAsync(
        `INSERT INTO cached_import_candidates (
          user_id, id, batch_id, source_type, status, detected_kind,
          detected_event_type, edited_event_type, possible_event_types_json,
          amount_paise, account_last4, source_account_last4, destination_account_last4,
          ambiguous_card_suffixes_json, bank_code, bank_name, card_product_name,
          matched_bank_account_id, to_bank_account_id, matched_credit_card_id, discovered_card_id,
          suggested_category_id, suggested_category_reason, original_transaction_id,
          sender_id, merchant, normalized_merchant, merchant_kind, is_opaque_merchant,
          reference_number, occurred_at, confidence_score, review_reason, dedup_hash,
          suspected_duplicate_of_id, posted_entry_id, edited_kind, edited_amount_paise,
          edited_occurred_at, edited_description, edited_merchant, edited_notes,
          user_corrected, edited_at, raw_error, pending_sync_action, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
        ON CONFLICT(user_id, id) DO UPDATE SET
          status = excluded.status,
          detected_event_type = excluded.detected_event_type,
          edited_event_type = excluded.edited_event_type,
          possible_event_types_json = excluded.possible_event_types_json,
          matched_bank_account_id = excluded.matched_bank_account_id,
          to_bank_account_id = excluded.to_bank_account_id,
          matched_credit_card_id = excluded.matched_credit_card_id,
          discovered_card_id = excluded.discovered_card_id,
          suggested_category_id = excluded.suggested_category_id,
          suggested_category_reason = excluded.suggested_category_reason,
          original_transaction_id = excluded.original_transaction_id,
          suspected_duplicate_of_id = excluded.suspected_duplicate_of_id,
          posted_entry_id = excluded.posted_entry_id,
          edited_kind = excluded.edited_kind,
          edited_amount_paise = excluded.edited_amount_paise,
          edited_occurred_at = excluded.edited_occurred_at,
          edited_description = excluded.edited_description,
          edited_merchant = excluded.edited_merchant,
          edited_notes = excluded.edited_notes,
          user_corrected = excluded.user_corrected,
          edited_at = excluded.edited_at,
          raw_error = excluded.raw_error,
          updated_at = excluded.updated_at`,
        [
          userId,
          id,
          toStr(r.batchId),
          toStr(r.sourceType),
          toStr(r.status),
          toStr(r.detectedKind, "UNKNOWN"),
          toStr(r.detectedEventType, toStr(r.detectedKind, "UNKNOWN")),
          toOptStr(r.editedEventType),
          Array.isArray(r.possibleEventTypes) ? JSON.stringify(r.possibleEventTypes) : null,
          toStr(r.amountPaise, "0"),
          toOptStr(r.accountLast4),
          toOptStr(r.sourceAccountLast4),
          toOptStr(r.destinationAccountLast4),
          Array.isArray(r.ambiguousCardSuffixes) ? JSON.stringify(r.ambiguousCardSuffixes) : null,
          toOptStr(r.bankCode),
          toOptStr(r.bankName),
          toOptStr(r.cardProductName),
          toOptStr(r.matchedBankAccountId),
          toOptStr(r.toBankAccountId),
          toOptStr(r.matchedCreditCardId),
          toOptStr(r.discoveredCardId),
          toOptStr(r.suggestedCategoryId),
          toOptStr(r.suggestedCategoryReason),
          toOptStr(r.originalTransactionId),
          toOptStr(r.senderId),
          toOptStr(r.merchant),
          toOptStr(r.normalizedMerchant),
          toOptStr(r.merchantKind),
          toBoolInt(r.isOpaqueMerchant),
          toOptStr(r.referenceNumber),
          toStr(r.occurredAt),
          toInt(r.confidenceScore),
          toOptStr(r.reviewReason),
          toStr(r.dedupHash),
          toOptStr(r.suspectedDuplicateOfId),
          toOptStr(r.postedEntryId),
          toOptStr(r.editedKind),
          toOptStr(r.editedAmountPaise),
          toOptStr(r.editedOccurredAt),
          toOptStr(r.editedDescription),
          toOptStr(r.editedMerchant),
          toOptStr(r.editedNotes),
          toBoolInt(r.userCorrected),
          toOptStr(r.editedAt),
          toOptStr(r.rawError),
          toStr(r.createdAt),
          toStr(r.updatedAt),
        ],
      );
    }
  }

  async listImportCandidates(userId: string, filters?: { status?: string; sourceType?: string }) {
    const clauses = ["user_id = ?"];
    const params: SqlBindValue[] = [userId];
    if (filters?.status) {
      clauses.push("status = ?");
      params.push(filters.status);
    }
    if (filters?.sourceType) {
      clauses.push("source_type = ?");
      params.push(filters.sourceType);
    }
    return this.db.getAllAsync<{
      id: string;
      batch_id: string;
      source_type: string;
      status: string;
      detected_kind: string;
      detected_event_type: string;
      edited_event_type: string | null;
      possible_event_types_json: string | null;
      amount_paise: string;
      account_last4: string | null;
      source_account_last4: string | null;
      destination_account_last4: string | null;
      ambiguous_card_suffixes_json: string | null;
      bank_code: string | null;
      bank_name: string | null;
      card_product_name: string | null;
      matched_bank_account_id: string | null;
      to_bank_account_id: string | null;
      matched_credit_card_id: string | null;
      discovered_card_id: string | null;
      suggested_category_id: string | null;
      suggested_category_reason: string | null;
      original_transaction_id: string | null;
      sender_id: string | null;
      merchant: string | null;
      normalized_merchant: string | null;
      merchant_kind: string | null;
      is_opaque_merchant: number;
      reference_number: string | null;
      occurred_at: string;
      confidence_score: number;
      review_reason: string | null;
      dedup_hash: string;
      suspected_duplicate_of_id: string | null;
      posted_entry_id: string | null;
      edited_kind: string | null;
      edited_amount_paise: string | null;
      edited_occurred_at: string | null;
      edited_description: string | null;
      edited_merchant: string | null;
      edited_notes: string | null;
      user_corrected: number;
      edited_at: string | null;
      raw_error: string | null;
      pending_sync_action: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT * FROM cached_import_candidates WHERE ${clauses.join(" AND ")} ORDER BY occurred_at DESC, created_at DESC`,
      params,
    );
  }

  async purgeLocalUnpostedCandidates(userId: string): Promise<void> {
    await this.db.runAsync(
      `DELETE FROM cached_import_candidates
       WHERE user_id = ?
         AND status NOT IN ('POSTED', 'MERGED')
         AND pending_sync_action IS NULL`,
      [userId],
    );
  }

  async upsertDiscoveredCards(
    userId: string,
    items: ReadonlyArray<Record<string, unknown>>,
  ): Promise<void> {
    for (const r of items) {
      const id = toStr(r.id);
      if (!id) continue;
      await this.db.runAsync(
        `INSERT INTO cached_discovered_cards (
          user_id, id, bank_code, issuer_bank, card_product_name, last4, status,
          matched_credit_card_id, source_candidate_id, sample_sender_id, detection_count,
          first_seen_at, last_seen_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, id) DO UPDATE SET
          status = excluded.status,
          matched_credit_card_id = excluded.matched_credit_card_id,
          detection_count = excluded.detection_count,
          last_seen_at = excluded.last_seen_at,
          updated_at = excluded.updated_at`,
        [
          userId,
          id,
          toOptStr(r.bankCode),
          toStr(r.issuerBank),
          toOptStr(r.cardProductName),
          toStr(r.last4),
          toStr(r.status),
          toOptStr(r.matchedCreditCardId),
          toOptStr(r.sourceCandidateId),
          toOptStr(r.sampleSenderId),
          toInt(r.detectionCount, 1),
          toStr(r.firstSeenAt),
          toStr(r.lastSeenAt),
          toStr(r.createdAt),
          toStr(r.updatedAt),
        ],
      );
    }
  }

  async listDiscoveredCards(userId: string, status?: string) {
    if (status) {
      return this.db.getAllAsync<{
        id: string;
        bank_code: string | null;
        issuer_bank: string;
        card_product_name: string | null;
        last4: string;
        status: string;
        matched_credit_card_id: string | null;
        detection_count: number;
        last_seen_at: string;
      }>(
        "SELECT id, bank_code, issuer_bank, card_product_name, last4, status, matched_credit_card_id, detection_count, last_seen_at FROM cached_discovered_cards WHERE user_id = ? AND status = ? ORDER BY last_seen_at DESC",
        [userId, status],
      );
    }
    return this.db.getAllAsync<{
      id: string;
      bank_code: string | null;
      issuer_bank: string;
      card_product_name: string | null;
      last4: string;
      status: string;
      matched_credit_card_id: string | null;
      detection_count: number;
      last_seen_at: string;
    }>(
      "SELECT id, bank_code, issuer_bank, card_product_name, last4, status, matched_credit_card_id, detection_count, last_seen_at FROM cached_discovered_cards WHERE user_id = ? ORDER BY last_seen_at DESC",
      [userId],
    );
  }

  async getSmsPreferences(userId: string) {
    return this.db.getFirstAsync<{
      user_id: string;
      enabled: number;
      permission_status: string;
      last_scan_ms: string | null;
      updated_at: string;
    }>("SELECT * FROM app_sms_preferences WHERE user_id = ?", [userId]);
  }

  async setSmsPreferences(
    userId: string,
    params: {
      enabled?: boolean;
      permissionStatus?: string;
      lastScanMs?: string | null;
      nowIso: string;
    },
  ): Promise<void> {
    const existing = await this.getSmsPreferences(userId);
    const enabled =
      params.enabled !== undefined ? (params.enabled ? 1 : 0) : (existing?.enabled ?? 0);
    const permissionStatus = params.permissionStatus ?? existing?.permission_status ?? "UNASKED";
    const lastScanMs =
      params.lastScanMs !== undefined ? params.lastScanMs : (existing?.last_scan_ms ?? null);

    await this.db.runAsync(
      `INSERT INTO app_sms_preferences (user_id, enabled, permission_status, last_scan_ms, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         enabled = excluded.enabled,
         permission_status = excluded.permission_status,
         last_scan_ms = excluded.last_scan_ms,
         updated_at = excluded.updated_at`,
      [userId, enabled, permissionStatus, lastScanMs, params.nowIso],
    );
  }

  async markImportCandidateOfflineAction(
    userId: string,
    candidateId: string,
    params: {
      pendingSyncAction: "CONFIRM" | "EDIT" | "REJECT" | "LINK" | null;
      status?: string;
      editedKind?: string | null;
      editedAmountPaise?: string | null;
      editedOccurredAt?: string | null;
      editedDescription?: string | null;
      editedMerchant?: string | null;
      editedNotes?: string | null;
      matchedBankAccountId?: string | null;
      toBankAccountId?: string | null;
      matchedCreditCardId?: string | null;
      suggestedCategoryId?: string | null;
      originalTransactionId?: string | null;
      suspectedDuplicateOfId?: string | null;
      userCorrected?: boolean;
      editedAt?: string | null;
      nowIso: string;
    },
  ): Promise<void> {
    await this.db.runAsync(
      `UPDATE cached_import_candidates SET
        pending_sync_action = ?,
        status = COALESCE(?, status),
        edited_kind = COALESCE(?, edited_kind),
        edited_amount_paise = COALESCE(?, edited_amount_paise),
        edited_occurred_at = COALESCE(?, edited_occurred_at),
        edited_description = COALESCE(?, edited_description),
        edited_merchant = COALESCE(?, edited_merchant),
        edited_notes = COALESCE(?, edited_notes),
        matched_bank_account_id = ?,
        to_bank_account_id = ?,
        matched_credit_card_id = ?,
        suggested_category_id = ?,
        original_transaction_id = ?,
        suspected_duplicate_of_id = COALESCE(?, suspected_duplicate_of_id),
        user_corrected = CASE WHEN ? = 1 THEN 1 ELSE user_corrected END,
        edited_at = COALESCE(?, edited_at),
        updated_at = ?
      WHERE user_id = ? AND id = ?`,
      [
        params.pendingSyncAction,
        params.status ?? null,
        params.editedKind ?? null,
        params.editedAmountPaise ?? null,
        params.editedOccurredAt ?? null,
        params.editedDescription ?? null,
        params.editedMerchant ?? null,
        params.editedNotes ?? null,
        params.matchedBankAccountId ?? null,
        params.toBankAccountId ?? null,
        params.matchedCreditCardId ?? null,
        params.suggestedCategoryId ?? null,
        params.originalTransactionId ?? null,
        params.suspectedDuplicateOfId ?? null,
        params.userCorrected ? 1 : 0,
        params.editedAt ?? null,
        params.nowIso,
        userId,
        candidateId,
      ],
    );
  }
}
