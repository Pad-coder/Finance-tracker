export interface SqliteMigration {
  version: number;
  name: string;
  statements: string[];
}

/**
 * Versioned local SQLite schema mirroring the confirmed Phase 0-4.1 backend contracts.
 *
 * Financial Precision Rule:
 *   ALL monetary columns use TEXT storing exact integer paise strings (e.g. "900000000000001").
 *   Zero REAL/FLOAT columns are permitted.
 *
 * Tenant Isolation Rule:
 *   Every cached entity uses composite PRIMARY KEY (user_id, id).
 *
 * Security Rule:
 *   Access tokens and refresh tokens are NEVER stored in SQLite.
 */
export const V1_INITIAL_SCHEMA: SqliteMigration = {
  version: 1,
  name: "initial_local_cache_and_outbox",
  statements: [
    // Sync metadata per user
    `CREATE TABLE IF NOT EXISTS sync_metadata (
      user_id TEXT PRIMARY KEY,
      restore_generation_id TEXT,
      active_snapshot_at TEXT,
      tx_window_start_date_ist TEXT,
      last_synced_at TEXT,
      last_error_code TEXT,
      last_error_message TEXT,
      updated_at TEXT NOT NULL
    )`,

    // Per-entity sync cursors
    `CREATE TABLE IF NOT EXISTS sync_entity_state (
      user_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      cursor_token TEXT,
      last_synced_at TEXT,
      PRIMARY KEY (user_id, entity_type)
    )`,

    // Durable FIFO offline mutation outbox
    `CREATE TABLE IF NOT EXISTS sync_outbox (
      client_mutation_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      mutation_type TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      http_method TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      local_entity_id TEXT,
      server_entity_id TEXT,
      depends_on_mutation_id TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'IN_FLIGHT', 'RETRY_WAIT', 'ACKNOWLEDGED', 'FAILED_PERMANENT')),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      claim_owner TEXT,
      lease_expires_at TEXT,
      error_category TEXT,
      last_error_code TEXT,
      last_error_message TEXT,
      blocked_by_mutation_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_sync_outbox_queue
      ON sync_outbox (user_id, status, next_retry_at, seq)`,
    `CREATE INDEX IF NOT EXISTS idx_sync_outbox_dep
      ON sync_outbox (user_id, depends_on_mutation_id)`,

    // Explicit local-to-server ID mapping table (scoped by user)
    `CREATE TABLE IF NOT EXISTS local_id_mappings (
      user_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      local_id TEXT NOT NULL,
      server_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, entity_type, local_id)
    )`,

    // Reminder cancellation device acknowledgement cursor
    `CREATE TABLE IF NOT EXISTS reminder_device_state (
      user_id TEXT PRIMARY KEY,
      acknowledged_cursor TEXT,
      acknowledged_at TEXT,
      updated_at TEXT NOT NULL
    )`,

    // 1. Bank, Cash & Wallet Accounts
    `CREATE TABLE IF NOT EXISTS cached_accounts (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      ledger_account_id TEXT NOT NULL,
      account_type TEXT NOT NULL,
      bank_name TEXT NOT NULL,
      nickname TEXT NOT NULL,
      last4 TEXT,
      opening_date TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      is_default INTEGER NOT NULL DEFAULT 0,
      include_in_net_worth INTEGER NOT NULL DEFAULT 1,
      is_archived INTEGER NOT NULL DEFAULT 0,
      cached_balance_paise TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,

    // 2. Categories
    `CREATE TABLE IF NOT EXISTS cached_categories (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      ledger_account_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      icon TEXT,
      color_hex TEXT,
      is_system INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,

    // 3. Credit Cards
    `CREATE TABLE IF NOT EXISTS cached_credit_cards (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      ledger_account_id TEXT NOT NULL,
      issuer_bank TEXT NOT NULL,
      card_name TEXT NOT NULL,
      last4 TEXT NOT NULL,
      network TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      color_hex TEXT,
      credit_limit_paise TEXT NOT NULL,
      outstanding_paise TEXT NOT NULL,
      statement_cycle_day INTEGER NOT NULL,
      grace_period_days INTEGER NOT NULL,
      min_due_percent_bps INTEGER NOT NULL,
      min_due_floor_paise TEXT NOT NULL,
      opening_date TEXT NOT NULL,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,

    // 4. Credit Card Statements (immutable snapshots)
    `CREATE TABLE IF NOT EXISTS cached_credit_card_statements (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      credit_card_id TEXT NOT NULL,
      cycle_start_date TEXT NOT NULL,
      cycle_end_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      opening_balance_paise TEXT NOT NULL,
      debits_paise TEXT NOT NULL,
      credits_paise TEXT NOT NULL,
      payments_within_cycle_paise TEXT NOT NULL,
      closing_balance_paise TEXT NOT NULL,
      minimum_due_paise TEXT NOT NULL,
      payments_applied_paise TEXT NOT NULL,
      credits_applied_paise TEXT NOT NULL,
      status TEXT NOT NULL,
      generated_at TEXT NOT NULL,
      paid_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,

    // 5. Savings Goals (virtual envelopes)
    `CREATE TABLE IF NOT EXISTS cached_savings_goals (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      target_amount_paise TEXT NOT NULL,
      allocated_amount_paise TEXT NOT NULL,
      target_date TEXT,
      description TEXT,
      linked_account_id TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,

    // 6. Transactions (JournalEntry + serialized lines JSON with paise strings)
    `CREATE TABLE IF NOT EXISTS cached_transactions (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      kind TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      posted_date_ist TEXT NOT NULL,
      description TEXT NOT NULL,
      merchant TEXT,
      notes TEXT,
      reference_number TEXT,
      adjustment_reason TEXT,
      reverses_entry_id TEXT,
      reversed_by_entry_id TEXT,
      linked_refund_for_id TEXT,
      lines_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cached_tx_user_date
      ON cached_transactions (user_id, posted_date_ist DESC, created_at DESC)`,

    // 7. Budgets
    `CREATE TABLE IF NOT EXISTS cached_budgets (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      category_id TEXT,
      month_key TEXT NOT NULL,
      limit_paise TEXT NOT NULL,
      alert_at_percent INTEGER NOT NULL,
      rollover_enabled INTEGER NOT NULL DEFAULT 0,
      carryover_paise TEXT NOT NULL,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,

    // 8. EMI Plans (+ serialized installments JSON with paise strings)
    `CREATE TABLE IF NOT EXISTS cached_emi_plans (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      principal_ledger_acct_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      creation_mode TEXT NOT NULL,
      credit_card_id TEXT,
      bank_account_id TEXT,
      converted_from_entry_id TEXT,
      title TEXT NOT NULL,
      merchant TEXT,
      principal_paise TEXT NOT NULL,
      remaining_principal_paise TEXT NOT NULL,
      annual_interest_bps INTEGER NOT NULL,
      gst_rate_bps INTEGER NOT NULL,
      tenure_months INTEGER NOT NULL,
      processing_fee_paise TEXT NOT NULL,
      status TEXT NOT NULL,
      start_date TEXT NOT NULL,
      installments_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,

    // 9. Subscriptions
    `CREATE TABLE IF NOT EXISTS cached_subscriptions (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      amount_paise TEXT NOT NULL,
      cadence TEXT NOT NULL,
      custom_days INTEGER,
      anchor_day INTEGER NOT NULL,
      next_due_date TEXT NOT NULL,
      category_id TEXT NOT NULL,
      bank_account_id TEXT,
      credit_card_id TEXT,
      reminder_lead_days INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,

    // 10. Reminders
    `CREATE TABLE IF NOT EXISTS cached_reminders (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT,
      related_entity_type TEXT,
      related_id TEXT,
      due_date TEXT NOT NULL,
      remind_at TEXT NOT NULL,
      dedup_key TEXT,
      status TEXT NOT NULL,
      completed_at TEXT,
      cancellation_seq TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cached_reminders_user_status
      ON cached_reminders (user_id, status, due_date)`,
  ],
};

export const V2_IMPORT_CANDIDATES_SCHEMA: SqliteMigration = {
  version: 2,
  name: "cached_import_candidates_offline_review",
  statements: [
    `CREATE TABLE IF NOT EXISTS cached_import_candidates (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      status TEXT NOT NULL,
      detected_kind TEXT NOT NULL,
      amount_paise TEXT NOT NULL,
      account_last4 TEXT,
      matched_bank_account_id TEXT,
      to_bank_account_id TEXT,
      matched_credit_card_id TEXT,
      suggested_category_id TEXT,
      original_transaction_id TEXT,
      sender_id TEXT,
      merchant TEXT,
      reference_number TEXT,
      occurred_at TEXT NOT NULL,
      confidence_score INTEGER NOT NULL,
      dedup_hash TEXT NOT NULL,
      suspected_duplicate_of_id TEXT,
      posted_entry_id TEXT,
      edited_kind TEXT,
      edited_amount_paise TEXT,
      edited_occurred_at TEXT,
      edited_description TEXT,
      edited_merchant TEXT,
      edited_notes TEXT,
      user_corrected INTEGER NOT NULL DEFAULT 0,
      edited_at TEXT,
      raw_error TEXT,
      pending_sync_action TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cached_import_candidates_user_status
      ON cached_import_candidates (user_id, status, occurred_at DESC)`,
  ],
};

export const V3_SMS_INTELLIGENCE_SCHEMA: SqliteMigration = {
  version: 3,
  name: "sms_card_intelligence_and_discovered_cards",
  statements: [
    `ALTER TABLE cached_credit_cards ADD COLUMN display_name TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN detected_event_type TEXT NOT NULL DEFAULT 'EXPENSE'`,
    `ALTER TABLE cached_import_candidates ADD COLUMN edited_event_type TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN possible_event_types_json TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN source_account_last4 TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN destination_account_last4 TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN ambiguous_card_suffixes_json TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN bank_code TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN bank_name TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN card_product_name TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN discovered_card_id TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN normalized_merchant TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN merchant_kind TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN is_opaque_merchant INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE cached_import_candidates ADD COLUMN suggested_category_reason TEXT`,
    `ALTER TABLE cached_import_candidates ADD COLUMN review_reason TEXT`,
    `CREATE TABLE IF NOT EXISTS cached_discovered_cards (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      bank_code TEXT,
      issuer_bank TEXT NOT NULL,
      card_product_name TEXT,
      last4 TEXT NOT NULL,
      status TEXT NOT NULL,
      matched_credit_card_id TEXT,
      source_candidate_id TEXT,
      sample_sender_id TEXT,
      detection_count INTEGER NOT NULL DEFAULT 1,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,
    `CREATE TABLE IF NOT EXISTS app_sms_preferences (
      user_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      permission_status TEXT NOT NULL DEFAULT 'UNASKED',
      last_scan_ms TEXT,
      updated_at TEXT NOT NULL
    )`,
  ],
};

export const SQLITE_MIGRATIONS: readonly SqliteMigration[] = [
  V1_INITIAL_SCHEMA,
  V2_IMPORT_CANDIDATES_SCHEMA,
  V3_SMS_INTELLIGENCE_SCHEMA,
];
