-- Protect BankAccount and Category rows with posted ledger history from direct SQL deletion

CREATE OR REPLACE FUNCTION fn_prevent_delete_account_with_history()
RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "JournalLine"
    WHERE "userId" = OLD."userId" AND "ledgerAccountId" = OLD."ledgerAccountId"
  ) THEN
    RAISE EXCEPTION 'Cannot physically delete % with posted journal history; archive it instead.', TG_TABLE_NAME
      USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_bank_account_prevent_delete_with_history
  BEFORE DELETE ON "BankAccount"
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_delete_account_with_history();

CREATE TRIGGER trg_category_prevent_delete_with_history
  BEFORE DELETE ON "Category"
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_delete_account_with_history();
