-- CreateSequence
CREATE SEQUENCE "reminder_cancellation_seq" START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;

-- AlterTable
ALTER TABLE "Reminder" ADD COLUMN "cancellationSeq" BIGINT;
ALTER TABLE "ReminderDeviceCursor" ADD COLUMN "lastAckSeq" BIGINT NOT NULL DEFAULT 0;

-- Backfill existing inactive reminders deterministically
WITH ordered_inactive AS (
  SELECT "id", row_number() OVER (ORDER BY "updatedAt" ASC, "id" ASC) AS seq
  FROM "Reminder"
  WHERE "status" IN ('CANCELLED', 'COMPLETED', 'DISMISSED')
)
UPDATE "Reminder" r
SET "cancellationSeq" = o.seq
FROM ordered_inactive o
WHERE r."id" = o."id";

SELECT setval(
  '"reminder_cancellation_seq"',
  COALESCE((SELECT MAX("cancellationSeq") FROM "Reminder"), 1),
  EXISTS (SELECT 1 FROM "Reminder" WHERE "cancellationSeq" IS NOT NULL)
);

-- Maintain monotonic cancellationSeq automatically on transitions
CREATE OR REPLACE FUNCTION assign_reminder_cancellation_seq()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."status" IN ('CANCELLED', 'COMPLETED', 'DISMISSED') THEN
    IF TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status" OR NEW."cancellationSeq" IS NULL THEN
      NEW."cancellationSeq" := nextval('"reminder_cancellation_seq"');
    END IF;
  ELSE
    NEW."cancellationSeq" := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_reminder_cancellation_seq"
BEFORE INSERT OR UPDATE ON "Reminder"
FOR EACH ROW
EXECUTE FUNCTION assign_reminder_cancellation_seq();

-- Partial index for fast cursor pagination on inactive reminders
CREATE INDEX "Reminder_userId_cancellationSeq_idx"
ON "Reminder"("userId", "cancellationSeq")
WHERE "cancellationSeq" IS NOT NULL;

ALTER TABLE "ReminderDeviceCursor"
  ADD CONSTRAINT "chk_reminder_device_cursor_non_neg_seq" CHECK ("lastAckSeq" >= 0);
