-- DropIndex
DROP INDEX "Budget_userId_categoryId_monthKey_key";

-- DropIndex
DROP INDEX "Budget_userId_monthKey_idx";

-- AlterTable
ALTER TABLE "Budget" ADD COLUMN     "isArchived" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Budget_userId_monthKey_isArchived_idx" ON "Budget"("userId", "monthKey", "isArchived");

-- CreateIndex
CREATE INDEX "Budget_userId_categoryId_monthKey_idx" ON "Budget"("userId", "categoryId", "monthKey");

-- Update active overall and category partial unique indexes to respect soft archival
DROP INDEX "uq_budget_overall_month";

CREATE UNIQUE INDEX "uq_budget_overall_month"
  ON "Budget" ("userId", "monthKey")
  WHERE "categoryId" IS NULL AND "isArchived" = false;

CREATE UNIQUE INDEX "uq_budget_category_month"
  ON "Budget" ("userId", "categoryId", "monthKey")
  WHERE "categoryId" IS NOT NULL AND "isArchived" = false;
