import type { PrismaClient } from "@prisma/client";
import { paiseToString } from "@rupee-ledger/shared";

export interface CursorBoundary {
  cursorTime: Date;
  cursorId: string;
}

export interface PageQueryParams {
  userId: string;
  snapshotAt: Date;
  cursor: CursorBoundary | null;
  limit: number;
  txSinceDate?: Date;
}

export interface SyncMetadataRow {
  generationId: string;
  serverNow: Date;
}

export interface RawAccountSyncRow {
  id: string;
  ledgerAccountId: string;
  accountType: string;
  bankName: string;
  nickname: string;
  last4: string | null;
  openingDate: Date;
  currency: string;
  isDefault: boolean;
  includeInNetWorth: boolean;
  isArchived: boolean;
  cachedBalancePaise: bigint;
  createdAt: Date;
  updatedAt: Date;
}

export class SyncRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getSyncMetadata(): Promise<SyncMetadataRow> {
    const rows = await this.prisma.$queryRaw<Array<{ generationId: string; serverNow: Date }>>`
      SELECT "generationId"::text AS "generationId", NOW() AS "serverNow"
      FROM "SyncMetadata"
      WHERE id = 1
    `;
    const row = rows[0];
    if (!row) {
      throw new Error("SyncMetadata singleton row (id = 1) is missing.");
    }
    return row;
  }

  private buildWhereCursor(cursor: CursorBoundary | null, tsField: "updatedAt" | "createdAt") {
    if (!cursor) {
      return {};
    }
    return {
      OR: [
        { [tsField]: { gt: cursor.cursorTime } },
        {
          [tsField]: cursor.cursorTime,
          id: { gt: cursor.cursorId },
        },
      ],
    };
  }

  async pullAccounts(params: PageQueryParams) {
    const rows = await this.prisma.bankAccount.findMany({
      where: {
        userId: params.userId,
        updatedAt: { lte: params.snapshotAt },
        ...this.buildWhereCursor(params.cursor, "updatedAt"),
      },
      include: {
        ledgerAccount: {
          select: { cachedBalancePaise: true },
        },
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: params.limit + 1,
    });

    return rows.map((r) => ({
      id: r.id,
      ledgerAccountId: r.ledgerAccountId,
      accountType: r.accountType,
      bankName: r.bankName,
      nickname: r.nickname,
      last4: r.last4,
      openingDate: r.openingDate.toISOString().slice(0, 10),
      currency: r.currency,
      isDefault: r.isDefault,
      includeInNetWorth: r.includeInNetWorth,
      isArchived: r.isArchived,
      cachedBalancePaise: paiseToString(r.ledgerAccount.cachedBalancePaise),
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async pullCreditCards(params: PageQueryParams) {
    const rows = await this.prisma.creditCard.findMany({
      where: {
        userId: params.userId,
        updatedAt: { lte: params.snapshotAt },
        ...this.buildWhereCursor(params.cursor, "updatedAt"),
      },
      include: {
        ledgerAccount: {
          select: { cachedBalancePaise: true },
        },
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: params.limit + 1,
    });

    return rows.map((r) => ({
      id: r.id,
      ledgerAccountId: r.ledgerAccountId,
      issuerBank: r.issuerBank,
      cardName: r.cardName,
      last4: r.last4,
      network: r.network,
      currency: r.currency,
      colorHex: r.colorHex,
      creditLimitPaise: paiseToString(r.creditLimitPaise),
      outstandingPaise: paiseToString(r.ledgerAccount.cachedBalancePaise),
      statementCycleDay: r.statementCycleDay,
      gracePeriodDays: r.gracePeriodDays,
      minDuePercentBps: r.minDuePercentBps,
      minDueFloorPaise: paiseToString(r.minDueFloorPaise),
      openingDate: r.openingDate.toISOString().slice(0, 10),
      isArchived: r.isArchived,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async pullStatements(params: PageQueryParams) {
    const rows = await this.prisma.creditCardStatement.findMany({
      where: {
        userId: params.userId,
        updatedAt: { lte: params.snapshotAt },
        ...this.buildWhereCursor(params.cursor, "updatedAt"),
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: params.limit + 1,
    });

    return rows.map((r) => ({
      id: r.id,
      creditCardId: r.creditCardId,
      cycleStartDate: r.cycleStartDate.toISOString().slice(0, 10),
      cycleEndDate: r.cycleEndDate.toISOString().slice(0, 10),
      dueDate: r.dueDate.toISOString().slice(0, 10),
      openingBalancePaise: paiseToString(r.openingBalancePaise),
      debitsPaise: paiseToString(r.debitsPaise),
      creditsPaise: paiseToString(r.creditsPaise),
      paymentsWithinCyclePaise: paiseToString(r.paymentsWithinCyclePaise),
      closingBalancePaise: paiseToString(r.closingBalancePaise),
      minimumDuePaise: paiseToString(r.minimumDuePaise),
      paymentsAppliedPaise: paiseToString(r.paymentsAppliedPaise),
      creditsAppliedPaise: paiseToString(r.creditsAppliedPaise),
      status: r.status,
      generatedAt: r.generatedAt.toISOString(),
      paidAt: r.paidAt ? r.paidAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async pullCategories(params: PageQueryParams) {
    const rows = await this.prisma.category.findMany({
      where: {
        userId: params.userId,
        updatedAt: { lte: params.snapshotAt },
        ...this.buildWhereCursor(params.cursor, "updatedAt"),
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: params.limit + 1,
    });

    return rows.map((r) => ({
      id: r.id,
      ledgerAccountId: r.ledgerAccountId,
      name: r.name,
      kind: r.kind,
      icon: r.icon,
      colorHex: r.colorHex,
      isSystem: r.isSystem,
      isArchived: r.isArchived,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async pullSavingsGoals(params: PageQueryParams) {
    const rows = await this.prisma.savingsGoal.findMany({
      where: {
        userId: params.userId,
        updatedAt: { lte: params.snapshotAt },
        ...this.buildWhereCursor(params.cursor, "updatedAt"),
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: params.limit + 1,
    });

    const ids = rows.slice(0, params.limit).map((r) => r.id);
    const allocatedMap = new Map<string, bigint>();
    if (ids.length > 0) {
      const agg = await this.prisma.$queryRaw<
        Array<{ savingsGoalId: string; allocatedPaise: bigint }>
      >`
        SELECT
          "savingsGoalId",
          COALESCE(
            SUM(CASE WHEN direction = 'ALLOCATE' THEN "amountPaise" ELSE -"amountPaise" END),
            0
          )::bigint AS "allocatedPaise"
        FROM "SavingsGoalAllocation"
        WHERE "userId" = ${params.userId}::uuid
          AND "savingsGoalId" = ANY(${ids}::uuid[])
        GROUP BY "savingsGoalId"
      `;
      for (const a of agg) {
        allocatedMap.set(a.savingsGoalId, a.allocatedPaise);
      }
    }

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      targetAmountPaise: paiseToString(r.targetAmountPaise),
      allocatedAmountPaise: paiseToString(allocatedMap.get(r.id) ?? 0n),
      targetDate: r.targetDate ? r.targetDate.toISOString().slice(0, 10) : null,
      description: r.description,
      linkedAccountId: r.linkedAccountId,
      isArchived: r.isArchived,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async pullTransactions(params: PageQueryParams) {
    const rows = await this.prisma.journalEntry.findMany({
      where: {
        userId: params.userId,
        createdAt: { lte: params.snapshotAt },
        ...(params.txSinceDate && !params.cursor
          ? { postedDateIst: { gte: params.txSinceDate } }
          : {}),
        ...this.buildWhereCursor(params.cursor, "createdAt"),
      },
      include: {
        lines: {
          orderBy: { createdAt: "asc" },
          include: {
            ledgerAccount: {
              select: { id: true, name: true, type: true },
            },
          },
        },
        reversedBy: {
          select: { id: true },
        },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: params.limit + 1,
    });

    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      occurredAt: r.occurredAt.toISOString(),
      postedDateIst: r.postedDateIst.toISOString().slice(0, 10),
      description: r.description,
      merchant: r.merchant,
      notes: r.notes,
      referenceNumber: r.referenceNumber,
      adjustmentReason: r.adjustmentReason,
      reversesEntryId: r.reversesEntryId,
      reversedByEntryId: r.reversedBy?.id ?? null,
      linkedRefundForId: r.linkedRefundForId,
      lines: r.lines.map((l) => ({
        id: l.id,
        ledgerAccountId: l.ledgerAccountId,
        ledgerAccountName: l.ledgerAccount.name,
        ledgerAccountType: l.ledgerAccount.type,
        direction: l.direction,
        amountPaise: paiseToString(l.amountPaise),
      })),
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.createdAt.toISOString(),
    }));
  }

  async pullBudgets(params: PageQueryParams) {
    const rows = await this.prisma.budget.findMany({
      where: {
        userId: params.userId,
        updatedAt: { lte: params.snapshotAt },
        ...this.buildWhereCursor(params.cursor, "updatedAt"),
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: params.limit + 1,
    });

    return rows.map((r) => ({
      id: r.id,
      categoryId: r.categoryId,
      monthKey: r.monthKey,
      limitPaise: paiseToString(r.limitPaise),
      alertAtPercent: r.alertAtPercent,
      rolloverEnabled: r.rolloverEnabled,
      carryoverPaise: paiseToString(r.carryoverPaise),
      isArchived: r.isArchived,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async pullEmiPlans(params: PageQueryParams) {
    const rows = await this.prisma.emiPlan.findMany({
      where: {
        userId: params.userId,
        updatedAt: { lte: params.snapshotAt },
        ...this.buildWhereCursor(params.cursor, "updatedAt"),
      },
      include: {
        installments: {
          orderBy: { installmentNo: "asc" },
        },
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: params.limit + 1,
    });

    return rows.map((r) => ({
      id: r.id,
      principalLedgerAcctId: r.principalLedgerAcctId,
      sourceType: r.sourceType,
      creationMode: r.creationMode,
      creditCardId: r.creditCardId,
      bankAccountId: r.bankAccountId,
      convertedFromEntryId: r.convertedFromEntryId,
      title: r.title,
      merchant: r.merchant,
      principalPaise: paiseToString(r.principalPaise),
      remainingPrincipalPaise: paiseToString(r.remainingPrincipalPaise),
      annualInterestBps: r.annualInterestBps,
      gstRateBps: r.gstRateBps,
      tenureMonths: r.tenureMonths,
      processingFeePaise: paiseToString(r.processingFeePaise),
      status: r.status,
      startDate: r.startDate.toISOString().slice(0, 10),
      installments: r.installments.map((inst) => ({
        id: inst.id,
        installmentNo: inst.installmentNo,
        dueDate: inst.dueDate.toISOString().slice(0, 10),
        principalPaise: paiseToString(inst.principalPaise),
        interestPaise: paiseToString(inst.interestPaise),
        gstPaise: paiseToString(inst.gstPaise),
        totalPaise: paiseToString(inst.totalPaise),
        paidPrincipalPaise: paiseToString(inst.paidPrincipalPaise),
        paidInterestPaise: paiseToString(inst.paidInterestPaise),
        paidGstPaise: paiseToString(inst.paidGstPaise),
        paidTotalPaise: paiseToString(inst.paidTotalPaise),
        status: inst.status,
      })),
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async pullSubscriptions(params: PageQueryParams) {
    const rows = await this.prisma.subscription.findMany({
      where: {
        userId: params.userId,
        updatedAt: { lte: params.snapshotAt },
        ...this.buildWhereCursor(params.cursor, "updatedAt"),
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: params.limit + 1,
    });

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      amountPaise: paiseToString(r.amountPaise),
      cadence: r.cadence,
      customDays: r.customDays,
      anchorDay: r.anchorDay,
      nextDueDate: r.nextDueDate.toISOString().slice(0, 10),
      categoryId: r.categoryId,
      bankAccountId: r.bankAccountId,
      creditCardId: r.creditCardId,
      reminderLeadDays: r.reminderLeadDays,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async pullReminders(params: PageQueryParams) {
    const rows = await this.prisma.reminder.findMany({
      where: {
        userId: params.userId,
        updatedAt: { lte: params.snapshotAt },
        ...this.buildWhereCursor(params.cursor, "updatedAt"),
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: params.limit + 1,
    });

    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      body: r.body,
      relatedEntityType: r.relatedEntityType,
      relatedId: r.relatedId,
      dueDate: r.dueDate.toISOString().slice(0, 10),
      remindAt: r.remindAt.toISOString(),
      dedupKey: r.dedupKey,
      status: r.status,
      completedAt: r.completedAt ? r.completedAt.toISOString() : null,
      cancellationSeq: r.cancellationSeq !== null ? r.cancellationSeq.toString() : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }
}
