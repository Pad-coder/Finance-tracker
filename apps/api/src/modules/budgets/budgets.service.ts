import { Prisma, type PrismaClient } from "@prisma/client";
import { formatIstDateString, paiseToString, parsePaiseString } from "@rupee-ledger/shared";
import { ConflictError, NotFoundError, ValidationError } from "../../common/errors/app-error.js";
import { LedgerService } from "../ledger/ledger.service.js";
import {
  BudgetsRepository,
  buildBackwardMonthKeys,
  getMonthCalendarRange,
  previousMonthKey,
  type BudgetWithCategory,
} from "./budgets.repository.js";
import type {
  BudgetSummaryQuery,
  CreateBudgetInput,
  ListBudgetsQuery,
  UpdateBudgetInput,
} from "./budgets.schema.js";
import type {
  BudgetAlertState,
  BudgetExpenseAggregate,
  SerializedBudgetUsage,
  SerializedCategorySpendItem,
  SerializedMonthlyBudgetsSummary,
  SerializedSingleBudgetSummary,
} from "./budgets.types.js";

const MAX_ROLLOVER_LOOKBACK_MONTHS = 24;
const MAX_DISPLAY_BPS = 1_000_000_000n;

function isUniqueConstraintError(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
    return true;
  }
  if (typeof err === "object" && err !== null) {
    const rec = err as { code?: unknown; cause?: { code?: unknown } };
    if (rec.code === "23505" || rec.cause?.code === "23505") {
      return true;
    }
  }
  return false;
}

function zeroExpenseAggregate(): BudgetExpenseAggregate {
  return {
    grossExpensesPaise: 0n,
    refundsAndCreditsPaise: 0n,
    netSpentPaise: 0n,
    transactionCount: 0,
  };
}

function computeAlertMetrics(
  spentPaise: bigint,
  effectiveLimitPaise: bigint,
  alertAtPercent: number,
): {
  utilizationBps: number;
  utilizationPercent: number;
  alertState: BudgetAlertState;
  isAlertTriggered: boolean;
} {
  if (spentPaise <= 0n || effectiveLimitPaise <= 0n) {
    return {
      utilizationBps: 0,
      utilizationPercent: 0,
      alertState: "OK",
      isAlertTriggered: false,
    };
  }

  const rawBps = (spentPaise * 10_000n) / effectiveLimitPaise;
  const boundedBps = rawBps > MAX_DISPLAY_BPS ? Number(MAX_DISPLAY_BPS) : Number(rawBps);
  const utilizationPercent = boundedBps / 100;

  let alertState: BudgetAlertState = "OK";
  if (spentPaise >= effectiveLimitPaise) {
    alertState = "EXCEEDED";
  } else if (spentPaise * 100n >= effectiveLimitPaise * BigInt(alertAtPercent)) {
    alertState = "WARNING";
  }

  return {
    utilizationBps: boundedBps,
    utilizationPercent,
    alertState,
    isAlertTriggered: alertState !== "OK",
  };
}

export class BudgetsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly repo: BudgetsRepository,
    private readonly ledgerService: LedgerService,
  ) {}

  private currentIstMonthKey(): string {
    return formatIstDateString(new Date()).slice(0, 7);
  }

  private budgetScopeKey(categoryId: string | null): string {
    return categoryId ?? "__OVERALL__";
  }

  /**
   * Computes usage, carryover rollover chain, remaining amount, utilization, and alerts
   * in pure BigInt paise using batched ledger queries.
   */
  private async enrichBudgetsWithUsage(
    userId: string,
    budgets: BudgetWithCategory[],
    tx?: Prisma.TransactionClient,
  ): Promise<SerializedBudgetUsage[]> {
    if (budgets.length === 0) {
      return [];
    }

    const lookbackMonthSet = new Set<string>();
    for (const b of budgets) {
      if (b.rolloverEnabled) {
        for (const m of buildBackwardMonthKeys(b.monthKey, MAX_ROLLOVER_LOOKBACK_MONTHS + 1)) {
          lookbackMonthSet.add(m);
        }
      } else {
        lookbackMonthSet.add(b.monthKey);
      }
    }

    const allMonthsNeeded = Array.from(lookbackMonthSet);
    const [priorChainBudgets, expenseData] = await Promise.all([
      this.repo.listActivePriorChainBudgets(userId, allMonthsNeeded, tx),
      this.repo.aggregateExpenseByMonths(userId, allMonthsNeeded, tx),
    ]);

    // Map (scopeKey -> Map(monthKey -> BudgetWithCategory)) for contiguous rollover chains
    const chainMap = new Map<string, Map<string, BudgetWithCategory>>();
    for (const b of priorChainBudgets) {
      const scope = this.budgetScopeKey(b.categoryId);
      let mMap = chainMap.get(scope);
      if (!mMap) {
        mMap = new Map();
        chainMap.set(scope, mMap);
      }
      mMap.set(b.monthKey, b);
    }

    const getMonthSpend = (budget: BudgetWithCategory): BudgetExpenseAggregate => {
      if (budget.categoryId === null) {
        return expenseData.totalsByMonth.get(budget.monthKey) ?? zeroExpenseAggregate();
      }
      if (!budget.category) {
        return zeroExpenseAggregate();
      }
      return (
        expenseData.byMonthAndLedger.get(budget.monthKey)?.get(budget.category.ledgerAccountId) ??
        zeroExpenseAggregate()
      );
    };

    const computeCarriedInFromPrevious = (target: BudgetWithCategory): bigint => {
      if (!target.rolloverEnabled || target.isArchived) {
        return 0n;
      }

      const scopeMap = chainMap.get(this.budgetScopeKey(target.categoryId));
      if (!scopeMap) {
        return 0n;
      }

      // Collect contiguous active rolloverEnabled ancestor months backwards from target.monthKey - 1
      const ancestors: BudgetWithCategory[] = [];
      let cursor = previousMonthKey(target.monthKey);
      for (let i = 0; i < MAX_ROLLOVER_LOOKBACK_MONTHS; i++) {
        const prevBudget = scopeMap.get(cursor);
        if (!prevBudget || !prevBudget.rolloverEnabled) {
          break;
        }
        ancestors.push(prevBudget);
        cursor = previousMonthKey(cursor);
      }

      if (ancestors.length === 0) {
        return 0n;
      }

      // Walk forward chronologically from oldest contiguous ancestor to target - 1
      ancestors.reverse();
      let carryForward = 0n;
      for (const ancestor of ancestors) {
        const effCarry = ancestor.carryoverPaise + carryForward;
        const effLimit = ancestor.limitPaise + effCarry;
        const spend = getMonthSpend(ancestor).netSpentPaise;
        const remaining = effLimit - spend;
        carryForward = remaining > 0n ? remaining : 0n;
      }
      return carryForward;
    };

    return budgets.map((budget) => {
      const spend = getMonthSpend(budget);
      const manualCarryover = budget.rolloverEnabled ? budget.carryoverPaise : 0n;
      const carriedInFromPrevious = computeCarriedInFromPrevious(budget);
      const effectiveCarryover = manualCarryover + carriedInFromPrevious;
      const effectiveLimit = budget.limitPaise + effectiveCarryover;
      const remaining = effectiveLimit - spend.netSpentPaise;
      const metrics = computeAlertMetrics(
        spend.netSpentPaise,
        effectiveLimit,
        budget.alertAtPercent,
      );

      return {
        id: budget.id,
        categoryId: budget.categoryId,
        categoryName: budget.category?.name ?? null,
        monthKey: budget.monthKey,
        limitPaise: paiseToString(budget.limitPaise),
        manualCarryoverPaise: paiseToString(manualCarryover),
        carriedInFromPreviousPaise: paiseToString(carriedInFromPrevious),
        effectiveCarryoverPaise: paiseToString(effectiveCarryover),
        effectiveLimitPaise: paiseToString(effectiveLimit),
        grossExpensesPaise: paiseToString(spend.grossExpensesPaise),
        refundsAndCreditsPaise: paiseToString(spend.refundsAndCreditsPaise),
        spentPaise: paiseToString(spend.netSpentPaise),
        remainingPaise: paiseToString(remaining),
        alertAtPercent: budget.alertAtPercent,
        utilizationBps: metrics.utilizationBps,
        utilizationPercent: metrics.utilizationPercent,
        alertState: metrics.alertState,
        isAlertTriggered: metrics.isAlertTriggered,
        rolloverEnabled: budget.rolloverEnabled,
        isArchived: budget.isArchived,
        currency: "INR",
        createdAt: budget.createdAt.toISOString(),
        updatedAt: budget.updatedAt.toISOString(),
      };
    });
  }

  async createBudget(
    userId: string,
    input: CreateBudgetInput,
    idempotencyKey?: string,
  ): Promise<{ budget: SerializedBudgetUsage; replayed: boolean }> {
    const limitPaise = parsePaiseString(input.limitPaise);
    const carryoverPaise = parsePaiseString(input.carryoverPaise ?? "0");
    const categoryId = input.categoryId ?? null;

    if (limitPaise <= 0n) {
      throw new ValidationError("limitPaise must be greater than 0.");
    }

    try {
      const res = await this.ledgerService.runIdempotent<SerializedBudgetUsage>({
        userId,
        idempotencyKey,
        method: "POST",
        path: "/api/v1/budgets",
        requestBody: input,
        execute: async (tx) => {
          if (categoryId !== null) {
            const category = await tx.category.findFirst({
              where: { id: categoryId, userId },
            });
            if (!category) {
              throw new NotFoundError("Category not found.");
            }
            if (category.kind !== "EXPENSE") {
              throw new ValidationError("Budgets can only be created for EXPENSE categories.");
            }
            if (category.isArchived) {
              throw new ConflictError(
                "CATEGORY_ARCHIVED",
                "Archived category cannot be used for a new budget.",
              );
            }
          }

          const existingActive = await tx.budget.findFirst({
            where: {
              userId,
              categoryId,
              monthKey: input.monthKey,
              isArchived: false,
            },
          });
          if (existingActive) {
            throw new ConflictError(
              "BUDGET_ALREADY_EXISTS",
              categoryId === null
                ? `An active overall budget already exists for ${input.monthKey}.`
                : `An active budget for this category already exists for ${input.monthKey}.`,
            );
          }

          const created = await tx.budget.create({
            data: {
              userId,
              categoryId,
              monthKey: input.monthKey,
              limitPaise,
              alertAtPercent: input.alertAtPercent,
              rolloverEnabled: input.rolloverEnabled,
              carryoverPaise: input.rolloverEnabled ? carryoverPaise : 0n,
              isArchived: false,
            },
            include: { category: true },
          });

          const [serialized] = await this.enrichBudgetsWithUsage(userId, [created], tx);
          if (!serialized) {
            throw new Error("Failed to compute created budget summary.");
          }

          return {
            statusCode: 201,
            payload: serialized,
          };
        },
      });

      return { budget: res.payload, replayed: res.replayed };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new ConflictError(
          "BUDGET_ALREADY_EXISTS",
          categoryId === null
            ? `An active overall budget already exists for ${input.monthKey}.`
            : `An active budget for this category already exists for ${input.monthKey}.`,
        );
      }
      throw err;
    }
  }

  async listBudgets(userId: string, query: ListBudgetsQuery) {
    const monthKey = query.month ?? this.currentIstMonthKey();
    const skip = (query.page - 1) * query.limit;

    const { items, total } = await this.repo.listByMonth(
      userId,
      monthKey,
      query.includeArchived,
      skip,
      query.limit,
    );

    const enriched = await this.enrichBudgetsWithUsage(userId, items);

    return {
      monthKey,
      items: enriched,
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
      },
    };
  }

  async getBudgetById(userId: string, budgetId: string): Promise<SerializedBudgetUsage> {
    const budget = await this.repo.findById(userId, budgetId);
    if (!budget) {
      throw new NotFoundError("Budget not found.");
    }
    const [enriched] = await this.enrichBudgetsWithUsage(userId, [budget]);
    if (!enriched) {
      throw new NotFoundError("Budget not found.");
    }
    return enriched;
  }

  async getSingleBudgetSummary(
    userId: string,
    budgetId: string,
  ): Promise<SerializedSingleBudgetSummary> {
    const budget = await this.repo.findById(userId, budgetId);
    if (!budget) {
      throw new NotFoundError("Budget not found.");
    }

    const [enriched] = await this.enrichBudgetsWithUsage(userId, [budget]);
    if (!enriched) {
      throw new NotFoundError("Budget not found.");
    }

    const transactionCount = await this.repo.countMonthExpenseEntries(
      userId,
      budget.monthKey,
      budget.category?.ledgerAccountId,
    );
    const range = getMonthCalendarRange(budget.monthKey);

    return {
      ...enriched,
      transactionCount,
      periodStartIst: range.startIso,
      periodEndIst: range.endIso,
    };
  }

  async getMonthlySummary(
    userId: string,
    query: BudgetSummaryQuery,
  ): Promise<SerializedMonthlyBudgetsSummary> {
    const monthKey = query.month ?? this.currentIstMonthKey();
    const range = getMonthCalendarRange(monthKey);

    const [{ items: activeBudgets }, expenseCategories, expenseData] = await Promise.all([
      this.repo.listByMonth(userId, monthKey, false, 0, 500),
      this.repo.listExpenseCategories(userId),
      this.repo.aggregateExpenseByMonths(userId, [monthKey]),
    ]);

    const enriched = await this.enrichBudgetsWithUsage(userId, activeBudgets);
    const overallBudget = enriched.find((b) => b.categoryId === null) ?? null;
    const categoryBudgets = enriched.filter((b) => b.categoryId !== null);

    const monthTotals = expenseData.totalsByMonth.get(monthKey) ?? zeroExpenseAggregate();
    const monthLedgerMap =
      expenseData.byMonthAndLedger.get(monthKey) ?? new Map<string, BudgetExpenseAggregate>();

    let totalBudgetedCategoriesLimitPaise = 0n;
    let totalBudgetedCategoriesSpentPaise = 0n;
    const budgetByCategoryId = new Map<string, SerializedBudgetUsage>();

    for (const cb of categoryBudgets) {
      if (cb.categoryId) {
        budgetByCategoryId.set(cb.categoryId, cb);
      }
      totalBudgetedCategoriesLimitPaise += parsePaiseString(cb.effectiveLimitPaise);
      totalBudgetedCategoriesSpentPaise += parsePaiseString(cb.spentPaise);
    }

    const unbudgetedExpensePaise = monthTotals.netSpentPaise - totalBudgetedCategoriesSpentPaise;

    let alertsCount = 0;
    let exceededCount = 0;
    for (const b of enriched) {
      if (b.alertState === "WARNING") {
        alertsCount++;
      } else if (b.alertState === "EXCEEDED") {
        alertsCount++;
        exceededCount++;
      }
    }

    const categoryBreakdown: SerializedCategorySpendItem[] = [];
    for (const cat of expenseCategories) {
      const agg = monthLedgerMap.get(cat.ledgerAccountId) ?? zeroExpenseAggregate();
      const budget = budgetByCategoryId.get(cat.id) ?? null;
      if (
        agg.grossExpensesPaise !== 0n ||
        agg.refundsAndCreditsPaise !== 0n ||
        agg.netSpentPaise !== 0n ||
        budget !== null
      ) {
        categoryBreakdown.push({
          categoryId: cat.id,
          categoryName: cat.name,
          grossExpensesPaise: paiseToString(agg.grossExpensesPaise),
          refundsAndCreditsPaise: paiseToString(agg.refundsAndCreditsPaise),
          spentPaise: paiseToString(agg.netSpentPaise),
          budgetId: budget?.id ?? null,
          budgetLimitPaise: budget?.effectiveLimitPaise ?? null,
          alertState: budget?.alertState ?? null,
        });
      }
    }

    return {
      monthKey,
      periodStartIst: range.startIso,
      periodEndIst: range.endIso,
      currency: "INR",
      overallBudget,
      categoryBudgets,
      totalExpensePaise: paiseToString(monthTotals.netSpentPaise),
      totalGrossExpensePaise: paiseToString(monthTotals.grossExpensesPaise),
      totalRefundsAndCreditsPaise: paiseToString(monthTotals.refundsAndCreditsPaise),
      totalBudgetedCategoriesLimitPaise: paiseToString(totalBudgetedCategoriesLimitPaise),
      totalBudgetedCategoriesSpentPaise: paiseToString(totalBudgetedCategoriesSpentPaise),
      unbudgetedExpensePaise: paiseToString(unbudgetedExpensePaise),
      alertsCount,
      exceededCount,
      categoryBreakdown,
    };
  }

  async updateBudget(
    userId: string,
    budgetId: string,
    input: UpdateBudgetInput,
  ): Promise<SerializedBudgetUsage> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await this.repo.lockBudgetForUpdate(tx, userId, budgetId);
      if (!existing) {
        throw new NotFoundError("Budget not found.");
      }
      if (existing.isArchived) {
        throw new ConflictError("BUDGET_ARCHIVED", "Archived budgets cannot be updated.");
      }

      const nextRolloverEnabled = input.rolloverEnabled ?? existing.rolloverEnabled;
      const nextCarryover =
        input.carryoverPaise !== undefined
          ? parsePaiseString(input.carryoverPaise)
          : nextRolloverEnabled
            ? existing.carryoverPaise
            : 0n;

      if (!nextRolloverEnabled && input.carryoverPaise !== undefined && nextCarryover > 0n) {
        throw new ValidationError(
          "carryoverPaise cannot be positive when rolloverEnabled is false.",
        );
      }

      const updated = await tx.budget.update({
        where: { id: existing.id },
        data: {
          ...(input.limitPaise !== undefined
            ? { limitPaise: parsePaiseString(input.limitPaise) }
            : {}),
          ...(input.alertAtPercent !== undefined ? { alertAtPercent: input.alertAtPercent } : {}),
          ...(input.rolloverEnabled !== undefined
            ? { rolloverEnabled: input.rolloverEnabled }
            : {}),
          carryoverPaise: nextRolloverEnabled ? nextCarryover : 0n,
        },
        include: { category: true },
      });

      const [serialized] = await this.enrichBudgetsWithUsage(userId, [updated], tx);
      if (!serialized) {
        throw new Error("Failed to compute updated budget summary.");
      }
      return serialized;
    });
  }

  async archiveBudget(userId: string, budgetId: string): Promise<SerializedBudgetUsage> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await this.repo.lockBudgetForUpdate(tx, userId, budgetId);
      if (!existing) {
        throw new NotFoundError("Budget not found.");
      }
      if (existing.isArchived) {
        throw new ConflictError("ALREADY_ARCHIVED", "Budget is already archived.");
      }

      const archived = await tx.budget.update({
        where: { id: existing.id },
        data: { isArchived: true },
        include: { category: true },
      });

      const [serialized] = await this.enrichBudgetsWithUsage(userId, [archived], tx);
      if (!serialized) {
        throw new Error("Failed to compute archived budget summary.");
      }
      return serialized;
    });
  }
}
