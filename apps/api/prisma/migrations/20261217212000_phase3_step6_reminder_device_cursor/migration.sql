-- CreateIndex
CREATE INDEX "Reminder_userId_status_updatedAt_id_idx" ON "Reminder"("userId", "status", "updatedAt", "id");

-- CreateTable
CREATE TABLE "ReminderDeviceCursor" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "lastAckUpdatedAt" TIMESTAMPTZ(3),
    "lastAckReminderId" UUID,
    "acknowledgedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ReminderDeviceCursor_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReminderDeviceCursor_userId_id_key" ON "ReminderDeviceCursor"("userId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReminderDeviceCursor_userId_sessionId_key" ON "ReminderDeviceCursor"("userId", "sessionId");

-- CreateIndex
CREATE INDEX "ReminderDeviceCursor_userId_lastAckUpdatedAt_idx" ON "ReminderDeviceCursor"("userId", "lastAckUpdatedAt");

-- AddForeignKey
ALTER TABLE "ReminderDeviceCursor" ADD CONSTRAINT "ReminderDeviceCursor_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderDeviceCursor" ADD CONSTRAINT "ReminderDeviceCursor_userId_sessionId_fkey" FOREIGN KEY ("userId", "sessionId") REFERENCES "Session"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddCheckConstraint
ALTER TABLE "ReminderDeviceCursor"
  ADD CONSTRAINT "chk_reminder_device_cursor_pair" CHECK (
    ("lastAckUpdatedAt" IS NULL AND "lastAckReminderId" IS NULL)
    OR ("lastAckUpdatedAt" IS NOT NULL AND "lastAckReminderId" IS NOT NULL)
  );
