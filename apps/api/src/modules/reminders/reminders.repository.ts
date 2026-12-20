import { randomUUID } from "node:crypto";
import type {
  Prisma,
  PrismaClient,
  Reminder,
  ReminderDeviceCursor,
  ReminderStatus,
  ReminderType,
} from "@prisma/client";
import { ConflictError, NotFoundError } from "../../common/errors/app-error.js";
import type { ReminderRelatedEntityType } from "./reminders.types.js";

export interface ListRemindersFilter {
  status?: ReminderStatus;
  type?: ReminderType;
  overdue?: boolean;
  todayIst?: Date;
  relatedEntityType?: ReminderRelatedEntityType;
  relatedId?: string;
  fromDueDate?: Date;
  toDueDate?: Date;
  page: number;
  limit: number;
}

export interface DesiredReminderSeed {
  userId: string;
  type: ReminderType;
  title: string;
  body: string | null;
  relatedEntityType: ReminderRelatedEntityType | null;
  relatedId: string | null;
  dueDate: Date;
  remindAt: Date;
  dedupKey: string;
}

export class RemindersRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async acquireSyncLock(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext('reminders_sync:' || ${userId}))
    `;
  }

  async lockReminderForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    reminderId: string,
  ): Promise<Reminder | null> {
    const rows = await tx.$queryRaw<Reminder[]>`
      SELECT *
      FROM "Reminder"
      WHERE id = ${reminderId}::uuid
        AND "userId" = ${userId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  /**
   * Validates existence, tenant ownership (FOR SHARE), and active obligation lifecycle
   * for polymorphic Reminder target references inside the active database transaction.
   */
  async validatePolymorphicTargetInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    relatedEntityType: ReminderRelatedEntityType,
    relatedId: string,
  ): Promise<void> {
    if (relatedEntityType === "CreditCardStatement") {
      const rows = await tx.$queryRaw<Array<{ id: string; status: string; isArchived: boolean }>>`
        SELECT s.id, s.status::text AS status, cc."isArchived" AS "isArchived"
        FROM "CreditCardStatement" s
        INNER JOIN "CreditCard" cc
          ON cc.id = s."creditCardId" AND cc."userId" = s."userId"
        WHERE s.id = ${relatedId}::uuid
          AND s."userId" = ${userId}::uuid
        FOR SHARE OF s
      `;
      const row = rows[0];
      if (!row) {
        throw new NotFoundError("Referenced credit card statement not found.");
      }
      if (row.isArchived) {
        throw new ConflictError(
          "ACCOUNT_ARCHIVED",
          "Cannot link active reminder to an archived credit card statement.",
        );
      }
      if (row.status === "PAID") {
        throw new ConflictError(
          "OBLIGATION_ALREADY_SETTLED",
          "Cannot link active reminder to an already PAID credit card statement.",
        );
      }
      return;
    }

    if (relatedEntityType === "EmiInstallment") {
      const rows = await tx.$queryRaw<
        Array<{ id: string; instStatus: string; planStatus: string }>
      >`
        SELECT ei.id, ei.status::text AS "instStatus", ep.status::text AS "planStatus"
        FROM "EmiInstallment" ei
        INNER JOIN "EmiPlan" ep
          ON ep.id = ei."emiPlanId" AND ep."userId" = ei."userId"
        WHERE ei.id = ${relatedId}::uuid
          AND ei."userId" = ${userId}::uuid
        FOR SHARE OF ei
      `;
      const row = rows[0];
      if (!row) {
        throw new NotFoundError("Referenced EMI installment not found.");
      }
      if (row.planStatus !== "ACTIVE") {
        throw new ConflictError(
          "EMI_NOT_ACTIVE",
          `Cannot link active reminder to an EMI plan with status ${row.planStatus}.`,
        );
      }
      if (row.instStatus !== "SCHEDULED" && row.instStatus !== "PARTIALLY_PAID") {
        throw new ConflictError(
          "INSTALLMENT_NOT_ACTIVE",
          `Cannot link active reminder to an EMI installment with status ${row.instStatus}.`,
        );
      }
      return;
    }

    // Subscription
    const subRows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT id, status::text AS status
      FROM "Subscription"
      WHERE id = ${relatedId}::uuid
        AND "userId" = ${userId}::uuid
      FOR SHARE
    `;
    const sub = subRows[0];
    if (!sub) {
      throw new NotFoundError("Referenced subscription not found.");
    }
    if (sub.status !== "ACTIVE") {
      throw new ConflictError(
        "SUBSCRIPTION_NOT_ACTIVE",
        `Cannot link active reminder to a subscription with status ${sub.status}.`,
      );
    }
  }

  async insertDedupBatchInTx(
    tx: Prisma.TransactionClient,
    seeds: DesiredReminderSeed[],
  ): Promise<number> {
    if (seeds.length === 0) {
      return 0;
    }
    const result = await tx.reminder.createMany({
      data: seeds.map((s) => ({
        userId: s.userId,
        type: s.type,
        title: s.title,
        body: s.body,
        relatedEntityType: s.relatedEntityType,
        relatedId: s.relatedId,
        dueDate: s.dueDate,
        remindAt: s.remindAt,
        dedupKey: s.dedupKey,
        status: "PENDING",
      })),
      skipDuplicates: true,
    });
    return result.count;
  }

  async findById(userId: string, reminderId: string): Promise<Reminder | null> {
    return this.prisma.reminder.findFirst({
      where: { id: reminderId, userId },
    });
  }

  async listReminders(
    userId: string,
    filter: ListRemindersFilter,
  ): Promise<{ items: Reminder[]; total: number }> {
    const dueDateFilter: Prisma.DateTimeFilter<"Reminder"> = {
      ...(filter.fromDueDate ? { gte: filter.fromDueDate } : {}),
      ...(filter.toDueDate ? { lte: filter.toDueDate } : {}),
    };

    if (filter.overdue === true && filter.todayIst) {
      dueDateFilter.lt =
        dueDateFilter.lt && dueDateFilter.lt < filter.todayIst ? dueDateFilter.lt : filter.todayIst;
    } else if (filter.overdue === false && filter.todayIst) {
      dueDateFilter.gte =
        dueDateFilter.gte && dueDateFilter.gte > filter.todayIst
          ? dueDateFilter.gte
          : filter.todayIst;
    }

    const statusFilter: Prisma.ReminderWhereInput =
      filter.status !== undefined
        ? { status: filter.status }
        : filter.overdue === true
          ? { status: { in: ["PENDING", "SENT"] } }
          : {};

    const where: Prisma.ReminderWhereInput = {
      userId,
      ...statusFilter,
      ...(filter.type ? { type: filter.type } : {}),
      ...(filter.relatedEntityType ? { relatedEntityType: filter.relatedEntityType } : {}),
      ...(filter.relatedId ? { relatedId: filter.relatedId } : {}),
      ...(Object.keys(dueDateFilter).length > 0 ? { dueDate: dueDateFilter } : {}),
    };

    const skip = (filter.page - 1) * filter.limit;
    const [items, total] = await Promise.all([
      this.prisma.reminder.findMany({
        where,
        orderBy: [{ dueDate: "asc" }, { remindAt: "asc" }, { id: "asc" }],
        skip,
        take: filter.limit,
      }),
      this.prisma.reminder.count({ where }),
    ]);

    return { items, total };
  }

  async getOrCreateDeviceCursorInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    sessionId: string,
  ): Promise<ReminderDeviceCursor> {
    const id = randomUUID();
    await tx.$executeRaw`
      INSERT INTO "ReminderDeviceCursor" ("id", "userId", "sessionId", "lastAckSeq", "createdAt", "updatedAt")
      VALUES (${id}::uuid, ${userId}::uuid, ${sessionId}::uuid, 0, NOW(), NOW())
      ON CONFLICT ("userId", "sessionId") DO NOTHING
    `;
    const cursor = await tx.reminderDeviceCursor.findUnique({
      where: { userId_sessionId: { userId, sessionId } },
    });
    if (!cursor) {
      throw new NotFoundError("Device session cursor not found.");
    }
    return cursor;
  }

  async queryCancellationEventsInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      afterSeq: bigint;
      limit: number;
    },
  ) {
    const where: Prisma.ReminderWhereInput = {
      userId: params.userId,
      status: { in: ["CANCELLED", "COMPLETED", "DISMISSED"] },
      cancellationSeq: { gt: params.afterSeq },
    };

    const [rowsPlusOne, totalUnacknowledgedCount] = await Promise.all([
      tx.reminder.findMany({
        where,
        select: {
          id: true,
          status: true,
          type: true,
          relatedEntityType: true,
          relatedId: true,
          updatedAt: true,
          cancellationSeq: true,
        },
        orderBy: [{ cancellationSeq: "asc" }, { id: "asc" }],
        take: params.limit + 1,
      }),
      tx.reminder.count({ where }),
    ]);

    const hasMore = rowsPlusOne.length > params.limit;
    const items = hasMore ? rowsPlusOne.slice(0, params.limit) : rowsPlusOne;
    return { items, hasMore, totalUnacknowledgedCount };
  }

  async advanceDeviceCursorInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      sessionId: string;
      seq: bigint;
      reminderId: string;
    },
  ): Promise<{
    cursor: ReminderDeviceCursor;
    advanced: boolean;
  }> {
    await this.getOrCreateDeviceCursorInTx(tx, params.userId, params.sessionId);
    const lockedRows = await tx.$queryRaw<ReminderDeviceCursor[]>`
      SELECT *
      FROM "ReminderDeviceCursor"
      WHERE "userId" = ${params.userId}::uuid
        AND "sessionId" = ${params.sessionId}::uuid
      FOR UPDATE
    `;
    const existing = lockedRows[0];
    if (!existing) {
      throw new NotFoundError("Device session cursor not found.");
    }

    if (params.seq <= existing.lastAckSeq) {
      return { cursor: existing, advanced: false };
    }

    const targetReminder = await tx.reminder.findFirst({
      where: { id: params.reminderId, userId: params.userId },
      select: { updatedAt: true },
    });
    const ackUpdatedAt = targetReminder?.updatedAt ?? new Date();
    const nowInstant = new Date();

    const updated = await tx.reminderDeviceCursor.update({
      where: { id: existing.id },
      data: {
        lastAckSeq: params.seq,
        lastAckReminderId: params.reminderId,
        lastAckUpdatedAt: ackUpdatedAt,
        acknowledgedAt: nowInstant,
      },
    });

    return { cursor: updated, advanced: true };
  }
}
