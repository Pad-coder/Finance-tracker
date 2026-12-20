import type { Prisma, PrismaClient, SavingsGoal } from "@prisma/client";
import {
  paiseToString,
  parseCalendarDateString,
  parsePositivePaiseString,
} from "@rupee-ledger/shared";
import {
  ConflictError,
  InsufficientBalanceError,
  NotFoundError,
} from "../../common/errors/app-error.js";
import type { LedgerService } from "../ledger/ledger.service.js";
import type {
  CreateAllocationInput,
  CreateSavingsGoalInput,
  ListSavingsGoalsQuery,
  UpdateSavingsGoalInput,
} from "./savings-goals.schema.js";

export interface SerializedSavingsGoal {
  id: string;
  name: string;
  targetAmountPaise: string;
  allocatedAmountPaise: string;
  progressPercent: number;
  targetDate: string | null;
  description: string | null;
  linkedAccountId: string | null;
  isArchived: boolean;
  currency: "INR";
  createdAt: string;
  updatedAt: string;
}

export class SavingsGoalsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly ledgerService?: LedgerService,
  ) {}

  private serializeGoal(goal: SavingsGoal, allocatedPaise: bigint): SerializedSavingsGoal {
    const clampedBps =
      goal.targetAmountPaise <= 0n
        ? 0
        : allocatedPaise >= goal.targetAmountPaise
          ? 10_000
          : Number((allocatedPaise * 10_000n) / goal.targetAmountPaise);

    return {
      id: goal.id,
      name: goal.name,
      targetAmountPaise: paiseToString(goal.targetAmountPaise),
      allocatedAmountPaise: paiseToString(allocatedPaise),
      progressPercent: Math.min(100, clampedBps / 100),
      targetDate: goal.targetDate ? goal.targetDate.toISOString().slice(0, 10) : null,
      description: goal.description,
      linkedAccountId: goal.linkedAccountId,
      isArchived: goal.isArchived,
      currency: "INR",
      createdAt: goal.createdAt.toISOString(),
      updatedAt: goal.updatedAt.toISOString(),
    };
  }

  private async getAllocatedMap(userId: string, goalIds: string[]): Promise<Map<string, bigint>> {
    if (goalIds.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.$queryRaw<
      Array<{ savingsGoalId: string; allocatedPaise: bigint }>
    >`
      SELECT
        "savingsGoalId",
        COALESCE(
          SUM(CASE WHEN direction = 'ALLOCATE' THEN "amountPaise" ELSE -"amountPaise" END),
          0
        )::bigint AS "allocatedPaise"
      FROM "SavingsGoalAllocation"
      WHERE "userId" = ${userId}::uuid
        AND "savingsGoalId" = ANY(${goalIds}::uuid[])
      GROUP BY "savingsGoalId"
    `;
    return new Map(rows.map((r) => [r.savingsGoalId, r.allocatedPaise]));
  }

  async listGoals(userId: string, query: ListSavingsGoalsQuery) {
    const where = {
      userId,
      ...(query.includeArchived ? {} : { isArchived: false }),
    };
    const skip = (query.page - 1) * query.limit;

    const [goals, total] = await Promise.all([
      this.prisma.savingsGoal.findMany({
        where,
        orderBy: { createdAt: "asc" },
        skip,
        take: query.limit,
      }),
      this.prisma.savingsGoal.count({ where }),
    ]);

    const allocatedMap = await this.getAllocatedMap(
      userId,
      goals.map((g) => g.id),
    );

    return {
      items: goals.map((g) => this.serializeGoal(g, allocatedMap.get(g.id) ?? 0n)),
      pagination: { page: query.page, limit: query.limit, total },
    };
  }

  async getGoalById(userId: string, goalId: string): Promise<SerializedSavingsGoal> {
    const goal = await this.prisma.savingsGoal.findFirst({
      where: { id: goalId, userId },
    });
    if (!goal) {
      throw new NotFoundError("Savings goal not found.");
    }
    const allocatedMap = await this.getAllocatedMap(userId, [goal.id]);
    return this.serializeGoal(goal, allocatedMap.get(goal.id) ?? 0n);
  }

  async createGoal(
    userId: string,
    input: CreateSavingsGoalInput,
    idempotencyKey?: string,
  ): Promise<{ goal: SerializedSavingsGoal; replayed: boolean }> {
    const targetAmountPaise = parsePositivePaiseString(input.targetAmountPaise);
    const targetDate = input.targetDate ? parseCalendarDateString(input.targetDate) : null;

    const runInTx = async (tx: Prisma.TransactionClient) => {
      if (input.linkedAccountId) {
        const account = await tx.bankAccount.findFirst({
          where: { id: input.linkedAccountId, userId },
          select: { id: true, isArchived: true },
        });
        if (!account) {
          throw new NotFoundError("Linked bank account not found.");
        }
        if (account.isArchived) {
          throw new ConflictError("ACCOUNT_ARCHIVED", "Cannot link goal to an archived account.");
        }
      }

      const goal = await tx.savingsGoal.create({
        data: {
          userId,
          name: input.name,
          targetAmountPaise,
          targetDate,
          description: input.description ?? null,
          linkedAccountId: input.linkedAccountId ?? null,
        },
      });

      return this.serializeGoal(goal, 0n);
    };

    if (idempotencyKey && this.ledgerService) {
      const res = await this.ledgerService.runIdempotent({
        userId,
        idempotencyKey,
        method: "POST",
        path: "/api/v1/savings-goals",
        requestBody: input,
        execute: async (tx) => {
          const goal = await runInTx(tx);
          return { statusCode: 201, payload: goal };
        },
      });
      return { goal: res.payload, replayed: res.replayed };
    }

    const goal = await this.prisma.$transaction(runInTx);
    return { goal, replayed: false };
  }

  async updateGoal(
    userId: string,
    goalId: string,
    input: UpdateSavingsGoalInput,
  ): Promise<SerializedSavingsGoal> {
    const existing = await this.prisma.savingsGoal.findFirst({
      where: { id: goalId, userId },
    });
    if (!existing) {
      throw new NotFoundError("Savings goal not found.");
    }

    if (input.linkedAccountId) {
      const account = await this.prisma.bankAccount.findFirst({
        where: { id: input.linkedAccountId, userId },
        select: { id: true, isArchived: true },
      });
      if (!account) {
        throw new NotFoundError("Linked bank account not found.");
      }
      if (account.isArchived) {
        throw new ConflictError("ACCOUNT_ARCHIVED", "Cannot link goal to an archived account.");
      }
    }

    const updated = await this.prisma.savingsGoal.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.targetAmountPaise !== undefined
          ? { targetAmountPaise: parsePositivePaiseString(input.targetAmountPaise) }
          : {}),
        ...(input.targetDate !== undefined
          ? { targetDate: input.targetDate ? parseCalendarDateString(input.targetDate) : null }
          : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.linkedAccountId !== undefined ? { linkedAccountId: input.linkedAccountId } : {}),
      },
    });

    const allocatedMap = await this.getAllocatedMap(userId, [updated.id]);
    return this.serializeGoal(updated, allocatedMap.get(updated.id) ?? 0n);
  }

  async archiveGoal(userId: string, goalId: string): Promise<SerializedSavingsGoal> {
    const existing = await this.prisma.savingsGoal.findFirst({
      where: { id: goalId, userId },
    });
    if (!existing) {
      throw new NotFoundError("Savings goal not found.");
    }
    if (existing.isArchived) {
      throw new ConflictError("ALREADY_ARCHIVED", "Savings goal is already archived.");
    }

    const updated = await this.prisma.savingsGoal.update({
      where: { id: existing.id },
      data: { isArchived: true },
    });

    const allocatedMap = await this.getAllocatedMap(userId, [updated.id]);
    return this.serializeGoal(updated, allocatedMap.get(updated.id) ?? 0n);
  }

  async recordAllocation(
    userId: string,
    goalId: string,
    input: CreateAllocationInput,
    idempotencyKey?: string,
  ): Promise<{ goal: SerializedSavingsGoal; replayed: boolean }> {
    const amountPaise = parsePositivePaiseString(input.amountPaise);

    const runInTx = async (tx: Prisma.TransactionClient) => {
      const lockedGoals = await tx.$queryRaw<SavingsGoal[]>`
        SELECT *
        FROM "SavingsGoal"
        WHERE id = ${goalId}::uuid
          AND "userId" = ${userId}::uuid
        FOR UPDATE
      `;
      const existing = lockedGoals[0];
      if (!existing) {
        throw new NotFoundError("Savings goal not found.");
      }
      if (existing.isArchived) {
        throw new ConflictError("GOAL_ARCHIVED", "Archived savings goal cannot be modified.");
      }

      const effectiveAccountId = input.bankAccountId ?? existing.linkedAccountId;
      if (effectiveAccountId) {
        const account = await tx.bankAccount.findFirst({
          where: { id: effectiveAccountId, userId },
          include: { ledgerAccount: true },
        });
        if (!account) {
          throw new NotFoundError("Bank account not found.");
        }
        if (account.isArchived) {
          throw new ConflictError("ACCOUNT_ARCHIVED", "Archived account cannot be referenced.");
        }
        if (
          input.direction === "ALLOCATE" &&
          account.ledgerAccount.cachedBalancePaise < amountPaise
        ) {
          throw new InsufficientBalanceError(
            "Insufficient balance in the linked bank account for this allocation.",
          );
        }
      }

      const agg = await tx.$queryRaw<Array<{ allocatedPaise: bigint }>>`
        SELECT
          COALESCE(
            SUM(CASE WHEN direction = 'ALLOCATE' THEN "amountPaise" ELSE -"amountPaise" END),
            0
          )::bigint AS "allocatedPaise"
        FROM "SavingsGoalAllocation"
        WHERE "userId" = ${userId}::uuid
          AND "savingsGoalId" = ${goalId}::uuid
      `;
      const currentAllocated = agg[0]?.allocatedPaise ?? 0n;

      if (input.direction === "RELEASE" && currentAllocated < amountPaise) {
        throw new InsufficientBalanceError(
          "Cannot release more than the currently allocated savings goal amount.",
        );
      }

      await tx.savingsGoalAllocation.create({
        data: {
          userId,
          savingsGoalId: existing.id,
          bankAccountId: effectiveAccountId ?? null,
          direction: input.direction,
          amountPaise,
          note: input.note ?? null,
        },
      });

      // Touch parent goal updatedAt so incremental /sync/pull detects allocated balance changes
      const touchedGoal = await tx.savingsGoal.update({
        where: { id: existing.id },
        data: { updatedAt: new Date() },
      });

      const updatedTotal =
        input.direction === "ALLOCATE"
          ? currentAllocated + amountPaise
          : currentAllocated - amountPaise;

      return this.serializeGoal(touchedGoal, updatedTotal);
    };

    if (idempotencyKey && this.ledgerService) {
      const res = await this.ledgerService.runIdempotent({
        userId,
        idempotencyKey,
        method: "POST",
        path: `/api/v1/savings-goals/${goalId}/allocations`,
        requestBody: input,
        execute: async (tx) => {
          const goal = await runInTx(tx);
          return { statusCode: 201, payload: goal };
        },
      });
      return { goal: res.payload, replayed: res.replayed };
    }

    const goal = await this.prisma.$transaction(runInTx);
    return { goal, replayed: false };
  }
}
