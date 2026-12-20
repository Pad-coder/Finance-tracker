import { parseCalendarDateString } from "@rupee-ledger/shared";
import { z } from "zod";

const monthKeySchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month must be in YYYY-MM format.");

const yearSchema = z.string().regex(/^\d{4}$/, "year must be a 4-digit YYYY string.");

const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format.")
  .refine((val) => {
    try {
      parseCalendarDateString(val);
      return true;
    } catch {
      return false;
    }
  }, "Date must be a valid calendar date.");

const booleanQuerySchema = z.preprocess(
  (val) => (val === "true" ? true : val === "false" ? false : val),
  z.boolean(),
);

const granularitySchema = z.enum(["day", "week", "month"]);

const periodFilterBase = z.object({
  month: monthKeySchema.optional(),
  year: yearSchema.optional(),
  from: dateStringSchema.optional(),
  to: dateStringSchema.optional(),
  granularity: granularitySchema.optional(),
});

function validatePeriodCombination(
  data: { month?: string; year?: string; from?: string; to?: string },
  ctx: z.RefinementCtx,
): void {
  const hasFrom = data.from !== undefined;
  const hasTo = data.to !== undefined;
  if (hasFrom !== hasTo) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [hasFrom ? "to" : "from"],
      message: "from and to must both be provided together.",
    });
  }
  const selectorCount =
    (data.month !== undefined ? 1 : 0) +
    (data.year !== undefined ? 1 : 0) +
    (hasFrom && hasTo ? 1 : 0);
  if (selectorCount > 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["month"],
      message: "Specify at most one period selector: month, year, or from/to range.",
    });
  }
}

export const dashboardQuerySchema = z.object({
  month: monthKeySchema.optional(),
});

export const incomeQuerySchema = periodFilterBase.superRefine(validatePeriodCombination);

export const expensesQuerySchema = periodFilterBase
  .extend({
    topCategoriesLimit: z.coerce.number().int().min(1).max(50).default(5),
    largestTransactionsLimit: z.coerce.number().int().min(1).max(50).default(10),
    includeReversed: booleanQuerySchema.default(false),
    includeFullyRefunded: booleanQuerySchema.default(false),
  })
  .superRefine(validatePeriodCombination);

export const cashFlowQuerySchema = periodFilterBase.superRefine(validatePeriodCombination);

export const categoriesAnalyticsQuerySchema = z
  .object({
    kind: z.enum(["EXPENSE", "INCOME"]).default("EXPENSE"),
    month: monthKeySchema.optional(),
    year: yearSchema.optional(),
    from: dateStringSchema.optional(),
    to: dateStringSchema.optional(),
    includeZero: booleanQuerySchema.default(false),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .superRefine(validatePeriodCombination);

export const budgetsAnalyticsQuerySchema = z.object({
  month: monthKeySchema.optional(),
  historyMonths: z.coerce.number().int().min(1).max(24).default(6),
});

export const netWorthHistoryQuerySchema = z
  .object({
    granularity: z.enum(["daily", "monthly"]).default("monthly"),
    from: dateStringSchema.optional(),
    to: dateStringSchema.optional(),
    includeLedgerComputed: booleanQuerySchema.default(true),
  })
  .superRefine((data, ctx) => {
    const hasFrom = data.from !== undefined;
    const hasTo = data.to !== undefined;
    if (hasFrom !== hasTo) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasFrom ? "to" : "from"],
        message: "from and to must both be provided together.",
      });
    }
  });

export const createNetWorthSnapshotSchema = z
  .object({
    snapshotDate: dateStringSchema.optional(),
    fromDate: dateStringSchema.optional(),
    toDate: dateStringSchema.optional(),
  })
  .superRefine((data, ctx) => {
    const hasFrom = data.fromDate !== undefined;
    const hasTo = data.toDate !== undefined;
    if (hasFrom !== hasTo) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasFrom ? "toDate" : "fromDate"],
        message: "fromDate and toDate must both be provided together.",
      });
    }
    if (data.snapshotDate !== undefined && (hasFrom || hasTo)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["snapshotDate"],
        message: "Provide either snapshotDate or fromDate/toDate range, not both.",
      });
    }
  });

export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;
export type IncomeAnalyticsQuery = z.infer<typeof incomeQuerySchema>;
export type ExpenseAnalyticsQuery = z.infer<typeof expensesQuerySchema>;
export type CashFlowAnalyticsQuery = z.infer<typeof cashFlowQuerySchema>;
export type CategoriesAnalyticsQuery = z.infer<typeof categoriesAnalyticsQuerySchema>;
export type BudgetsAnalyticsQuery = z.infer<typeof budgetsAnalyticsQuerySchema>;
export type NetWorthHistoryQuery = z.infer<typeof netWorthHistoryQuerySchema>;
export type CreateNetWorthSnapshotInput = z.infer<typeof createNetWorthSnapshotSchema>;
