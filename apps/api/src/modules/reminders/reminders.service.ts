import type { Prisma, PrismaClient, Reminder } from "@prisma/client";
import {
  addCalendarDays,
  computeInitialCycleRange,
  computeNextCycleRange,
  istDateAtTimeToUtc,
  paiseToString,
  parseCalendarDateString,
  toIstCalendarDate,
} from "@rupee-ledger/shared";
import { ConflictError, NotFoundError, ValidationError } from "../../common/errors/app-error.js";
import type { LedgerService } from "../ledger/ledger.service.js";
import {
  NoopLocalNotificationDispatcher,
  type ReminderNotificationDispatcher,
} from "./notification-dispatcher.js";
import { RemindersRepository, type DesiredReminderSeed } from "./reminders.repository.js";
import type {
  AckCancellationEventsInput,
  CreateReminderInput,
  ListCancellationEventsQuery,
  ListRemindersQuery,
  SnoozeReminderInput,
  SyncRemindersInput,
  UpdateReminderInput,
} from "./reminders.schema.js";
import type {
  CancellationAckResult,
  CancellationPageResult,
  NotificationCancellationItem,
  ReminderRelatedEntityType,
  ReminderSyncSummary,
  SerializedReminder,
} from "./reminders.types.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class RemindersService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly repo: RemindersRepository,
    private readonly notificationDispatcher: ReminderNotificationDispatcher = new NoopLocalNotificationDispatcher(),
    private readonly ledgerService?: LedgerService,
  ) {}

  private parseDateOrThrow(dateStr: string, fieldName: string): Date {
    try {
      return parseCalendarDateString(dateStr);
    } catch (err) {
      throw new ValidationError(
        err instanceof Error ? err.message : `Invalid ${fieldName} calendar date.`,
      );
    }
  }

  private encodeCancellationCursor(seq: bigint, reminderId: string): string {
    return Buffer.from(JSON.stringify({ v: 1, s: seq.toString(), r: reminderId }), "utf8").toString(
      "base64url",
    );
  }

  private decodeCancellationCursor(token: string): { seq: bigint; reminderId: string } {
    try {
      const parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as unknown;
      if (!parsed || typeof parsed !== "object") {
        throw new Error("bad shape");
      }
      const obj = parsed as Record<string, unknown>;
      if (
        obj.v !== 1 ||
        typeof obj.s !== "string" ||
        !/^[1-9][0-9]*$/.test(obj.s) ||
        typeof obj.r !== "string" ||
        !UUID_REGEX.test(obj.r)
      ) {
        throw new Error("bad fields");
      }
      return { seq: BigInt(obj.s), reminderId: obj.r };
    } catch {
      throw new ValidationError("Invalid cancellation cursor.");
    }
  }

  private async buildCancellationPageInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      sessionId: string;
      cursorParam?: string;
      limit: number;
    },
  ): Promise<CancellationPageResult> {
    const deviceCursor = await this.repo.getOrCreateDeviceCursorInTx(
      tx,
      params.userId,
      params.sessionId,
    );
    const ackSeq = deviceCursor.lastAckSeq;
    const acknowledgedCursor =
      ackSeq > 0n && deviceCursor.lastAckReminderId
        ? this.encodeCancellationCursor(ackSeq, deviceCursor.lastAckReminderId)
        : null;

    const afterSeq =
      params.cursorParam !== undefined
        ? this.decodeCancellationCursor(params.cursorParam).seq
        : ackSeq;

    const page = await this.repo.queryCancellationEventsInTx(tx, {
      userId: params.userId,
      afterSeq,
      limit: params.limit,
    });

    const totalUnackedFromDevice =
      params.cursorParam === undefined
        ? page.totalUnacknowledgedCount
        : await tx.reminder.count({
            where: {
              userId: params.userId,
              status: { in: ["CANCELLED", "COMPLETED", "DISMISSED"] },
              cancellationSeq: { gt: ackSeq },
            },
          });

    const cancellationItems: NotificationCancellationItem[] = page.items.map((r) => ({
      reminderId: r.id,
      notificationId: r.id,
      status: r.status as "CANCELLED" | "COMPLETED" | "DISMISSED",
      type: r.type,
      relatedEntityType: r.relatedEntityType as ReminderRelatedEntityType | null,
      relatedId: r.relatedId,
      cursor: this.encodeCancellationCursor(r.cancellationSeq ?? 0n, r.id),
    }));
    const lastItem = page.items[page.items.length - 1];
    const nextCursor =
      lastItem && lastItem.cancellationSeq !== null
        ? this.encodeCancellationCursor(lastItem.cancellationSeq, lastItem.id)
        : null;

    return {
      cancelNotificationIds: cancellationItems.map((c) => c.notificationId),
      cancellationItems,
      cancellationReconciliation: {
        deviceSessionId: params.sessionId,
        limit: params.limit,
        returnedCount: cancellationItems.length,
        totalUnacknowledgedCount: page.totalUnacknowledgedCount,
        hasMore: page.hasMore,
        nextCursor,
        acknowledgedCursor,
        acknowledgedAt: deviceCursor.acknowledgedAt
          ? deviceCursor.acknowledgedAt.toISOString()
          : null,
        cancellationsAcknowledged: totalUnackedFromDevice === 0,
      },
    };
  }

  private computeCardOpenCycle(
    card: { statementCycleDay: number; gracePeriodDays: number; openingDate: Date },
    latestStmt: { cycleEndDate: Date } | null,
  ) {
    return latestStmt
      ? computeNextCycleRange(latestStmt.cycleEndDate, card.statementCycleDay, card.gracePeriodDays)
      : computeInitialCycleRange(card.openingDate, card.statementCycleDay, card.gracePeriodDays);
  }

  private serializeReminder(reminder: Reminder, todayIst: Date): SerializedReminder {
    const isOverdue =
      (reminder.status === "PENDING" || reminder.status === "SENT") &&
      reminder.dueDate.getTime() < todayIst.getTime();

    return {
      id: reminder.id,
      type: reminder.type,
      title: reminder.title,
      body: reminder.body,
      relatedEntityType: reminder.relatedEntityType as ReminderRelatedEntityType | null,
      relatedId: reminder.relatedId,
      dueDate: reminder.dueDate.toISOString().slice(0, 10),
      remindAt: reminder.remindAt.toISOString(),
      dedupKey: reminder.dedupKey,
      status: reminder.status,
      isOverdue,
      completedAt: reminder.completedAt ? reminder.completedAt.toISOString() : null,
      createdAt: reminder.createdAt.toISOString(),
      updatedAt: reminder.updatedAt.toISOString(),
    };
  }

  private buildScheduleDates(
    dueDate: Date,
    leadDaysList: number[],
    todayIst: Date,
  ): Array<{ leadDays: number; remindAt: Date }> {
    const results: Array<{ leadDays: number; remindAt: Date }> = [];
    const seenLeads = new Set<number>();

    for (const lead of leadDaysList) {
      if (seenLeads.has(lead)) {
        continue;
      }
      seenLeads.add(lead);

      const triggerDate = lead === 0 ? dueDate : addCalendarDays(dueDate, -lead);
      // Skip past advance-lead reminders once within that window, but always emit lead=0 (including overdue items)
      if (lead > 0 && triggerDate.getTime() < todayIst.getTime()) {
        continue;
      }
      results.push({
        leadDays: lead,
        remindAt: istDateAtTimeToUtc(triggerDate, 9, 0),
      });
    }

    return results;
  }

  async listReminders(userId: string, query: ListRemindersQuery) {
    const todayIst = toIstCalendarDate(new Date());
    const fromDueDate = query.fromDueDate
      ? this.parseDateOrThrow(query.fromDueDate, "fromDueDate")
      : undefined;
    const toDueDate = query.toDueDate
      ? this.parseDateOrThrow(query.toDueDate, "toDueDate")
      : undefined;

    const result = await this.repo.listReminders(userId, {
      status: query.status,
      type: query.type,
      overdue: query.overdue,
      todayIst,
      relatedEntityType: query.relatedEntityType,
      relatedId: query.relatedId,
      fromDueDate,
      toDueDate,
      page: query.page,
      limit: query.limit,
    });

    return {
      items: result.items.map((r) => this.serializeReminder(r, todayIst)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total: result.total,
      },
    };
  }

  async getReminderById(userId: string, reminderId: string): Promise<SerializedReminder> {
    const todayIst = toIstCalendarDate(new Date());
    const reminder = await this.repo.findById(userId, reminderId);
    if (!reminder) {
      throw new NotFoundError("Reminder not found.");
    }
    return this.serializeReminder(reminder, todayIst);
  }

  async createReminder(
    userId: string,
    input: CreateReminderInput,
    idempotencyKey?: string,
  ): Promise<{ reminder: SerializedReminder; replayed: boolean }> {
    const todayIst = toIstCalendarDate(new Date());
    const dueDate = this.parseDateOrThrow(input.dueDate, "dueDate");
    const remindAt = input.remindAt ? new Date(input.remindAt) : istDateAtTimeToUtc(dueDate, 9, 0);

    const runInTx = async (tx: Prisma.TransactionClient) => {
      if (input.relatedEntityType && input.relatedId) {
        await this.repo.validatePolymorphicTargetInTx(
          tx,
          userId,
          input.relatedEntityType,
          input.relatedId,
        );
      }

      const reminder = await tx.reminder.create({
        data: {
          userId,
          type: input.type,
          title: input.title,
          body: input.body ?? null,
          relatedEntityType: input.relatedEntityType ?? null,
          relatedId: input.relatedId ?? null,
          dueDate,
          remindAt,
          status: "PENDING",
        },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "REMINDER_CREATED",
          entityType: "Reminder",
          entityId: reminder.id,
          metadata: {
            type: reminder.type,
            relatedEntityType: reminder.relatedEntityType,
            relatedId: reminder.relatedId,
            dueDate: reminder.dueDate.toISOString().slice(0, 10),
          },
        },
      });

      return this.serializeReminder(reminder, todayIst);
    };

    if (idempotencyKey && this.ledgerService) {
      const res = await this.ledgerService.runIdempotent({
        userId,
        idempotencyKey,
        method: "POST",
        path: "/api/v1/reminders",
        requestBody: input,
        execute: async (tx) => {
          const reminder = await runInTx(tx);
          return { statusCode: 201, payload: reminder };
        },
      });
      return { reminder: res.payload, replayed: res.replayed };
    }

    const reminder = await this.prisma.$transaction(runInTx);
    return { reminder, replayed: false };
  }

  async updateReminder(
    userId: string,
    reminderId: string,
    input: UpdateReminderInput,
  ): Promise<SerializedReminder> {
    const todayIst = toIstCalendarDate(new Date());
    const nextDueDate =
      input.dueDate !== undefined ? this.parseDateOrThrow(input.dueDate, "dueDate") : undefined;
    const nextRemindAt = input.remindAt !== undefined ? new Date(input.remindAt) : undefined;

    const updated = await this.prisma.$transaction(async (tx) => {
      await this.repo.acquireSyncLock(tx, userId);
      const existing = await this.repo.lockReminderForUpdate(tx, userId, reminderId);
      if (!existing) {
        throw new NotFoundError("Reminder not found.");
      }

      if (
        existing.status === "COMPLETED" ||
        existing.status === "DISMISSED" ||
        existing.status === "CANCELLED"
      ) {
        throw new ConflictError(
          "INVALID_REMINDER_TRANSITION",
          `Cannot modify a reminder that is already ${existing.status}.`,
        );
      }

      if (input.status !== undefined) {
        const isAllowedTarget =
          input.status === "PENDING" ||
          input.status === "SENT" ||
          input.status === "COMPLETED" ||
          input.status === "DISMISSED" ||
          input.status === "CANCELLED";
        if (!isAllowedTarget) {
          throw new ConflictError(
            "INVALID_REMINDER_TRANSITION",
            `Invalid reminder transition from ${existing.status} to ${input.status}.`,
          );
        }
      }

      const nextStatus = input.status ?? existing.status;
      const completedAt = nextStatus === "COMPLETED" ? (existing.completedAt ?? new Date()) : null;

      const saved = await tx.reminder.update({
        where: { id: existing.id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.body !== undefined ? { body: input.body } : {}),
          ...(nextDueDate !== undefined ? { dueDate: nextDueDate } : {}),
          ...(nextRemindAt !== undefined ? { remindAt: nextRemindAt } : {}),
          status: nextStatus,
          completedAt,
        },
      });

      if (input.status !== undefined && input.status !== existing.status) {
        await tx.auditLog.create({
          data: {
            userId,
            action: `REMINDER_${input.status}`,
            entityType: "Reminder",
            entityId: existing.id,
            metadata: {
              previousStatus: existing.status,
              newStatus: input.status,
            },
          },
        });
      }

      return saved;
    });

    return this.serializeReminder(updated, todayIst);
  }

  async completeReminder(userId: string, reminderId: string): Promise<SerializedReminder> {
    return this.updateReminder(userId, reminderId, { status: "COMPLETED" });
  }

  async dismissReminder(userId: string, reminderId: string): Promise<SerializedReminder> {
    return this.updateReminder(userId, reminderId, { status: "DISMISSED" });
  }

  async cancelReminder(userId: string, reminderId: string): Promise<SerializedReminder> {
    return this.updateReminder(userId, reminderId, { status: "CANCELLED" });
  }

  async snoozeReminder(
    userId: string,
    reminderId: string,
    input: SnoozeReminderInput,
  ): Promise<SerializedReminder> {
    const nowInstant = new Date();
    const todayIst = toIstCalendarDate(nowInstant);

    if (input.remindAt !== undefined) {
      const explicitRemindAt = new Date(input.remindAt);
      if (
        Number.isNaN(explicitRemindAt.getTime()) ||
        explicitRemindAt.getTime() <= nowInstant.getTime()
      ) {
        throw new ValidationError("Snooze remindAt must be a future timestamp.");
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await this.repo.acquireSyncLock(tx, userId);
      const existing = await this.repo.lockReminderForUpdate(tx, userId, reminderId);
      if (!existing) {
        throw new NotFoundError("Reminder not found.");
      }

      if (existing.status !== "PENDING" && existing.status !== "SENT") {
        throw new ConflictError(
          "INVALID_REMINDER_TRANSITION",
          `Cannot snooze a reminder with status ${existing.status}.`,
        );
      }

      let nextRemindAt: Date;
      if (input.remindAt !== undefined) {
        nextRemindAt = new Date(input.remindAt);
      } else {
        const baseMs = Math.max(existing.remindAt.getTime(), nowInstant.getTime());
        if (input.snoozeDays !== undefined) {
          nextRemindAt = new Date(baseMs + input.snoozeDays * 86_400_000);
        } else {
          nextRemindAt = new Date(baseMs + (input.snoozeMinutes ?? 60) * 60_000);
        }
      }

      if (Number.isNaN(nextRemindAt.getTime()) || nextRemindAt.getTime() <= nowInstant.getTime()) {
        throw new ValidationError("Snooze remindAt must be a future timestamp.");
      }

      const saved = await tx.reminder.update({
        where: { id: existing.id },
        data: {
          remindAt: nextRemindAt,
          status: "PENDING",
        },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "REMINDER_SNOOZED",
          entityType: "Reminder",
          entityId: existing.id,
          metadata: {
            previousRemindAt: existing.remindAt.toISOString(),
            newRemindAt: nextRemindAt.toISOString(),
          },
        },
      });

      return saved;
    });

    return this.serializeReminder(updated, todayIst);
  }

  /**
   * Synchronizes reminders idempotently for upcoming & overdue obligations:
   * - Acquires pg_advisory_xact_lock per user
   * - Auto-completes settled obligations and cancels obsolete/stale reminders
   * - Generates dedupKey-protected reminders for EMI due dates, CC payment due dates,
   *   CC statement generation dates, and active Subscriptions
   * - Prepares zero-cost local Android scheduling payloads without emitting fake push deliveries
   */
  async syncReminders(
    userId: string,
    sessionId: string,
    input: SyncRemindersInput,
  ): Promise<ReminderSyncSummary> {
    if (input.cancellationCursor !== undefined) {
      this.decodeCancellationCursor(input.cancellationCursor);
    }
    const nowInstant = new Date();
    const realTodayIst = toIstCalendarDate(nowInstant);
    const todayIst = input.asOfDate
      ? this.parseDateOrThrow(input.asOfDate, "asOfDate")
      : realTodayIst;
    const windowDays = input.windowDays ?? 30;
    const windowEndIst = addCalendarDays(todayIst, windowDays);
    const windowEndUtc = new Date(
      istDateAtTimeToUtc(addCalendarDays(windowEndIst, 1), 0, 0).getTime() - 1,
    );
    const referenceInstant =
      input.asOfDate && todayIst.getTime() !== realTodayIst.getTime()
        ? istDateAtTimeToUtc(todayIst, 0, 0)
        : nowInstant;

    const txResult = await this.prisma.$transaction(async (tx) => {
      await this.repo.acquireSyncLock(tx, userId);

      // 1. Inspect existing active auto-generated reminders (dedupKey IS NOT NULL)
      const activeAutoReminders = await tx.reminder.findMany({
        where: {
          userId,
          status: { in: ["PENDING", "SENT"] },
          dedupKey: { not: null },
        },
      });

      const toCompleteIds: string[] = [];
      const toCancelIds: string[] = [];

      if (activeAutoReminders.length > 0) {
        const stmtIds = activeAutoReminders
          .filter((r) => r.relatedEntityType === "CreditCardStatement" && r.relatedId)
          .map((r) => r.relatedId!);
        const instIds = activeAutoReminders
          .filter((r) => r.relatedEntityType === "EmiInstallment" && r.relatedId)
          .map((r) => r.relatedId!);
        const subIds = activeAutoReminders
          .filter((r) => r.relatedEntityType === "Subscription" && r.relatedId)
          .map((r) => r.relatedId!);

        const [stmts, insts, subs, cardsWithLatestStmt] = await Promise.all([
          stmtIds.length > 0
            ? tx.creditCardStatement.findMany({
                where: { userId, id: { in: stmtIds } },
                include: { creditCard: { select: { isArchived: true } } },
              })
            : Promise.resolve([]),
          instIds.length > 0
            ? tx.emiInstallment.findMany({
                where: { userId, id: { in: instIds } },
                include: {
                  emiPlan: {
                    select: {
                      status: true,
                      creditCard: { select: { isArchived: true } },
                      bankAccount: { select: { isArchived: true } },
                    },
                  },
                },
              })
            : Promise.resolve([]),
          subIds.length > 0
            ? tx.subscription.findMany({
                where: { userId, id: { in: subIds } },
                include: {
                  creditCard: { select: { isArchived: true } },
                  bankAccount: { select: { isArchived: true } },
                  payments: {
                    where: { reversedByEntryId: null },
                    select: { billingDate: true },
                  },
                },
              })
            : Promise.resolve([]),
          tx.creditCard.findMany({
            where: { userId },
            select: {
              id: true,
              isArchived: true,
              statementCycleDay: true,
              gracePeriodDays: true,
              openingDate: true,
              statements: {
                select: { cycleEndDate: true },
                orderBy: { cycleEndDate: "desc" },
              },
            },
          }),
        ]);

        const stmtMap = new Map(stmts.map((s) => [s.id, s]));
        const instMap = new Map(insts.map((i) => [i.id, i]));
        const subMap = new Map(subs.map((s) => [s.id, s]));
        const cardMap = new Map(cardsWithLatestStmt.map((c) => [c.id, c]));

        for (const rem of activeAutoReminders) {
          if (rem.relatedEntityType === "CreditCardStatement" && rem.relatedId) {
            const stmt = stmtMap.get(rem.relatedId);
            if (!stmt || stmt.creditCard.isArchived) {
              toCancelIds.push(rem.id);
            } else if (stmt.status === "PAID") {
              toCompleteIds.push(rem.id);
            }
            continue;
          }

          if (rem.relatedEntityType === "EmiInstallment" && rem.relatedId) {
            const inst = instMap.get(rem.relatedId);
            if (
              !inst ||
              inst.emiPlan.status !== "ACTIVE" ||
              inst.emiPlan.creditCard?.isArchived ||
              inst.emiPlan.bankAccount?.isArchived ||
              inst.status === "FORECLOSED" ||
              inst.status === "CANCELLED"
            ) {
              toCancelIds.push(rem.id);
            } else if (inst.status === "POSTED") {
              toCompleteIds.push(rem.id);
            }
            continue;
          }

          if (rem.relatedEntityType === "Subscription" && rem.relatedId) {
            const sub = subMap.get(rem.relatedId);
            if (
              !sub ||
              sub.status !== "ACTIVE" ||
              sub.creditCard?.isArchived ||
              sub.bankAccount?.isArchived
            ) {
              toCancelIds.push(rem.id);
            } else {
              const remDueIso = rem.dueDate.toISOString().slice(0, 10);
              const subDueIso = sub.nextDueDate.toISOString().slice(0, 10);
              const paidForDue = sub.payments.some(
                (p) => p.billingDate.toISOString().slice(0, 10) === remDueIso,
              );
              if (paidForDue) {
                toCompleteIds.push(rem.id);
              } else if (remDueIso !== subDueIso) {
                toCancelIds.push(rem.id);
              }
            }
            continue;
          }

          if (rem.dedupKey?.startsWith("CC_STATEMENT_GEN:")) {
            const parts = rem.dedupKey.split(":");
            const cardId = parts[1];
            const cycleEndIso = parts[2];
            const card = cardId ? cardMap.get(cardId) : undefined;
            if (!card || card.isArchived) {
              toCancelIds.push(rem.id);
            } else if (
              cycleEndIso &&
              card.statements.some((s) => s.cycleEndDate.toISOString().slice(0, 10) === cycleEndIso)
            ) {
              toCompleteIds.push(rem.id);
            } else if (cycleEndIso) {
              const latestStmt = card.statements[0] ?? null;
              const expectedOpenCycle = this.computeCardOpenCycle(card, latestStmt);
              const expectedCycleEndIso = expectedOpenCycle.cycleEndDate.toISOString().slice(0, 10);
              if (cycleEndIso !== expectedCycleEndIso) {
                toCancelIds.push(rem.id);
              }
            }
          }
        }
      }

      if (toCompleteIds.length > 0) {
        await tx.reminder.updateMany({
          where: { userId, id: { in: toCompleteIds } },
          data: { status: "COMPLETED", completedAt: nowInstant },
        });
      }
      if (toCancelIds.length > 0) {
        await tx.reminder.updateMany({
          where: { userId, id: { in: toCancelIds } },
          data: { status: "CANCELLED" },
        });
      }

      // 2. Collect desired upcoming & overdue obligation reminders within windowEndIst
      const seeds: DesiredReminderSeed[] = [];

      const [unpaidStatements, activeCards, openInstallments, activeSubscriptions] =
        await Promise.all([
          tx.creditCardStatement.findMany({
            where: {
              userId,
              status: { in: ["GENERATED", "PARTIALLY_PAID", "OVERDUE"] },
              dueDate: { lte: windowEndIst },
              creditCard: { isArchived: false },
            },
            include: {
              creditCard: { select: { id: true, cardName: true, last4: true } },
            },
          }),
          tx.creditCard.findMany({
            where: { userId, isArchived: false },
            include: {
              statements: {
                orderBy: { cycleEndDate: "desc" },
                take: 1,
              },
            },
          }),
          tx.emiInstallment.findMany({
            where: {
              userId,
              status: { in: ["SCHEDULED", "PARTIALLY_PAID"] },
              dueDate: { lte: windowEndIst },
              emiPlan: {
                status: "ACTIVE",
              },
            },
            include: {
              emiPlan: {
                select: {
                  id: true,
                  title: true,
                  tenureMonths: true,
                  creditCard: { select: { isArchived: true } },
                  bankAccount: { select: { isArchived: true } },
                },
              },
            },
          }),
          tx.subscription.findMany({
            where: {
              userId,
              status: "ACTIVE",
              nextDueDate: { lte: windowEndIst },
            },
            include: {
              creditCard: { select: { isArchived: true } },
              bankAccount: { select: { isArchived: true } },
            },
          }),
        ]);

      // A. Unpaid Credit Card Payment Due Reminders
      for (const stmt of unpaidStatements) {
        const remainingDue =
          stmt.closingBalancePaise - stmt.paymentsAppliedPaise - stmt.creditsAppliedPaise;
        if (remainingDue <= 0n) {
          continue;
        }
        const schedules = this.buildScheduleDates(stmt.dueDate, [5, 1, 0], todayIst);
        const dueIso = stmt.dueDate.toISOString().slice(0, 10);

        for (const s of schedules) {
          seeds.push({
            userId,
            type: "CC_BILL_DUE",
            title: `${stmt.creditCard.cardName} (${stmt.creditCard.last4}) bill due`,
            body: `Statement balance due on ${dueIso}: ${paiseToString(remainingDue)} paise.`,
            relatedEntityType: "CreditCardStatement",
            relatedId: stmt.id,
            dueDate: stmt.dueDate,
            remindAt: s.remindAt,
            dedupKey: `CC_BILL_DUE:${stmt.id}:${s.leadDays}`,
          });
        }
      }

      // B. Open Credit Card Statement Generation Reminders
      for (const card of activeCards) {
        const latestStmt = card.statements[0] ?? null;
        const openCycle = this.computeCardOpenCycle(card, latestStmt);

        if (openCycle.cycleEndDate.getTime() <= windowEndIst.getTime()) {
          const cycleEndIso = openCycle.cycleEndDate.toISOString().slice(0, 10);
          const schedules = this.buildScheduleDates(openCycle.cycleEndDate, [2, 0], todayIst);
          for (const s of schedules) {
            seeds.push({
              userId,
              type: "CC_BILL_DUE",
              title: `${card.cardName} (${card.last4}) statement generation`,
              body: `Billing cycle closes on ${cycleEndIso} (payment due ${openCycle.dueDate.toISOString().slice(0, 10)}).`,
              relatedEntityType: null,
              relatedId: null,
              dueDate: openCycle.cycleEndDate,
              remindAt: s.remindAt,
              dedupKey: `CC_STATEMENT_GEN:${card.id}:${cycleEndIso}:${s.leadDays}`,
            });
          }
        }
      }

      // C. Active EMI Installment Due Reminders
      for (const inst of openInstallments) {
        if (inst.emiPlan.creditCard?.isArchived || inst.emiPlan.bankAccount?.isArchived) {
          continue;
        }
        const remPayable = inst.totalPaise - inst.paidTotalPaise;
        if (remPayable <= 0n) {
          continue;
        }
        const dueIso = inst.dueDate.toISOString().slice(0, 10);
        const schedules = this.buildScheduleDates(inst.dueDate, [3, 0], todayIst);

        for (const s of schedules) {
          seeds.push({
            userId,
            type: "EMI_DUE",
            title: `${inst.emiPlan.title} - Installment #${inst.installmentNo}/${inst.emiPlan.tenureMonths}`,
            body: `EMI installment payable on ${dueIso}: ${paiseToString(remPayable)} paise.`,
            relatedEntityType: "EmiInstallment",
            relatedId: inst.id,
            dueDate: inst.dueDate,
            remindAt: s.remindAt,
            dedupKey: `EMI_DUE:${inst.emiPlan.id}:${inst.installmentNo}:${s.leadDays}`,
          });
        }
      }

      // D. Active Subscription Renewal Reminders
      for (const sub of activeSubscriptions) {
        if (sub.creditCard?.isArchived || sub.bankAccount?.isArchived) {
          continue;
        }
        const dueIso = sub.nextDueDate.toISOString().slice(0, 10);
        const leads = sub.reminderLeadDays > 0 ? [sub.reminderLeadDays, 0] : [0];
        const schedules = this.buildScheduleDates(sub.nextDueDate, leads, todayIst);

        for (const s of schedules) {
          seeds.push({
            userId,
            type: "SUBSCRIPTION_RENEWAL",
            title: `${sub.name} renewal due`,
            body: `Subscription payment of ${paiseToString(sub.amountPaise)} paise due on ${dueIso}.`,
            relatedEntityType: "Subscription",
            relatedId: sub.id,
            dueDate: sub.nextDueDate,
            remindAt: s.remindAt,
            dedupKey: `SUBSCRIPTION_RENEWAL:${sub.id}:${dueIso}:${s.leadDays}`,
          });
        }
      }

      const createdCount = await this.repo.insertDedupBatchInTx(tx, seeds);

      const [allActive, cancellationPage] = await Promise.all([
        tx.reminder.findMany({
          where: {
            userId,
            status: { in: ["PENDING", "SENT"] },
          },
          orderBy: [{ remindAt: "asc" }, { id: "asc" }],
        }),
        this.buildCancellationPageInTx(tx, {
          userId,
          sessionId,
          cursorParam: input.cancellationCursor,
          limit: input.cancellationLimit ?? 100,
        }),
      ]);

      const activeReminderIds = allActive.map((r) => r.id);
      const pendingInWindow = allActive.filter(
        (r) =>
          r.status === "PENDING" &&
          (r.dueDate.getTime() <= windowEndIst.getTime() ||
            r.remindAt.getTime() <= windowEndUtc.getTime()),
      );

      return {
        createdCount,
        autoCompletedCount: toCompleteIds.length,
        staleCancelledCount: toCancelIds.length,
        pendingInWindow,
        activeReminderIds,
        cancellationPage,
      };
    });

    const dispatch = await this.notificationDispatcher.prepareLocalSchedules(
      txResult.pendingInWindow,
      {
        todayIst,
        referenceInstant,
      },
    );

    return {
      asOfDateIst: todayIst.toISOString().slice(0, 10),
      windowEndDateIst: windowEndIst.toISOString().slice(0, 10),
      createdCount: txResult.createdCount,
      autoCompletedCount: txResult.autoCompletedCount,
      staleCancelledCount: txResult.staleCancelledCount,
      deliveredRemotely: dispatch.deliveredRemotely,
      localNotificationScheduleCount: dispatch.preparedCount,
      localNotificationSchedules: dispatch.schedules,
      activeReminderIds: txResult.activeReminderIds,
      cancelNotificationIds: txResult.cancellationPage.cancelNotificationIds,
      cancellationItems: txResult.cancellationPage.cancellationItems,
      cancellationReconciliation: txResult.cancellationPage.cancellationReconciliation,
    };
  }

  async listCancellationEvents(
    userId: string,
    sessionId: string,
    query: ListCancellationEventsQuery,
  ): Promise<CancellationPageResult> {
    if (query.cursor !== undefined) {
      this.decodeCancellationCursor(query.cursor);
    }

    return this.prisma.$transaction(async (tx) => {
      await this.repo.acquireSyncLock(tx, userId);
      return this.buildCancellationPageInTx(tx, {
        userId,
        sessionId,
        cursorParam: query.cursor,
        limit: query.limit ?? 100,
      });
    });
  }

  async ackCancellationEvents(
    userId: string,
    sessionId: string,
    input: AckCancellationEventsInput,
  ): Promise<CancellationAckResult> {
    const decoded = this.decodeCancellationCursor(input.cursor);

    return this.prisma.$transaction(async (tx) => {
      await this.repo.acquireSyncLock(tx, userId);

      const anchorReminder = await tx.reminder.findFirst({
        where: { id: decoded.reminderId, userId },
        select: { id: true, cancellationSeq: true },
      });
      if (!anchorReminder) {
        throw new ValidationError("Cancellation cursor references an unknown reminder.");
      }
      if (
        anchorReminder.cancellationSeq !== null &&
        decoded.seq !== anchorReminder.cancellationSeq
      ) {
        throw new ValidationError("Invalid cancellation cursor sequence.");
      }

      const { cursor: savedCursor, advanced } = await this.repo.advanceDeviceCursorInTx(tx, {
        userId,
        sessionId,
        seq: decoded.seq,
        reminderId: decoded.reminderId,
      });

      const remainingUnacknowledgedCount = await tx.reminder.count({
        where: {
          userId,
          status: { in: ["CANCELLED", "COMPLETED", "DISMISSED"] },
          cancellationSeq: { gt: savedCursor.lastAckSeq },
        },
      });

      const acknowledgedCursor = this.encodeCancellationCursor(
        savedCursor.lastAckSeq,
        savedCursor.lastAckReminderId ?? decoded.reminderId,
      );

      return {
        deviceSessionId: sessionId,
        acknowledgedCursor,
        acknowledgedAt: (savedCursor.acknowledgedAt ?? new Date()).toISOString(),
        advanced,
        remainingUnacknowledgedCount,
      };
    });
  }

  /**
   * Reversal side-effect registered on LedgerService.voidEntry:
   * - Restores COMPLETED auto-reminders back to PENDING when a bill/EMI/subscription payment reversal reopens the obligation
   * - Cancels PENDING/SENT reminders for EMI installments when the parent EMI plan creation/conversion is reversed
   */
  async handleEntryReversalInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      originalEntryId: string;
      reversalEntryId: string;
    },
  ): Promise<void> {
    await this.repo.acquireSyncLock(tx, params.userId);

    // 1. Reversed card payment or credit allocation reopening CreditCardStatement(s)
    const reversedAllocStmts = await tx.$queryRaw<Array<{ statementId: string }>>`
      SELECT DISTINCT s.id AS "statementId"
      FROM "CreditCardStatement" s
      WHERE s."userId" = ${params.userId}::uuid
        AND s.status IN ('GENERATED', 'PARTIALLY_PAID', 'OVERDUE')
        AND (
          EXISTS (
            SELECT 1 FROM "StatementPaymentAllocation" spa
            WHERE spa."statementId" = s.id
              AND spa."userId" = ${params.userId}::uuid
              AND spa."reversedByEntryId" = ${params.reversalEntryId}::uuid
          )
          OR EXISTS (
            SELECT 1 FROM "StatementCreditAllocation" sca
            WHERE sca."statementId" = s.id
              AND sca."userId" = ${params.userId}::uuid
              AND sca."reversedByEntryId" = ${params.reversalEntryId}::uuid
          )
        )
    `;
    if (reversedAllocStmts.length > 0) {
      await tx.reminder.updateMany({
        where: {
          userId: params.userId,
          relatedEntityType: "CreditCardStatement",
          relatedId: { in: reversedAllocStmts.map((r) => r.statementId) },
          status: "COMPLETED",
        },
        data: { status: "PENDING", completedAt: null },
      });
    }

    // 2. Cancelled EMI plan via initialEntryId reversal -> cancel open reminders on its installments
    const cancelledPlan = await tx.emiPlan.findFirst({
      where: {
        userId: params.userId,
        initialEntryId: params.originalEntryId,
        status: "CANCELLED",
      },
      select: {
        installments: { select: { id: true } },
      },
    });
    if (cancelledPlan && cancelledPlan.installments.length > 0) {
      await tx.reminder.updateMany({
        where: {
          userId: params.userId,
          relatedEntityType: "EmiInstallment",
          relatedId: { in: cancelledPlan.installments.map((i) => i.id) },
          status: { in: ["PENDING", "SENT"] },
        },
        data: { status: "CANCELLED" },
      });
      return;
    }

    // 3. Reversed EMI installment payment or foreclosure reopening EMI installments -> restore COMPLETED to PENDING
    const reversedEmiPay = await tx.emiInstallmentPayment.findFirst({
      where: {
        userId: params.userId,
        journalEntryId: params.originalEntryId,
        reversedByEntryId: params.reversalEntryId,
      },
      select: { emiInstallmentId: true },
    });
    if (reversedEmiPay) {
      await tx.reminder.updateMany({
        where: {
          userId: params.userId,
          relatedEntityType: "EmiInstallment",
          relatedId: reversedEmiPay.emiInstallmentId,
          status: "COMPLETED",
        },
        data: { status: "PENDING", completedAt: null },
      });
      return;
    }

    // Exact DB-side lookup on EMI_FORECLOSURE_REVERSED AuditLog matching reversalEntryId
    const forecloseLogs = await tx.$queryRaw<Array<{ emiPlanId: string }>>`
      SELECT "entityId" AS "emiPlanId"
      FROM "AuditLog"
      WHERE "userId" = ${params.userId}::uuid
        AND "action" = 'EMI_FORECLOSURE_REVERSED'
        AND "entityType" = 'EmiPlan'
        AND "entityId" IS NOT NULL
        AND "metadata"->>'reversalEntryId' = ${params.reversalEntryId}
      LIMIT 1
    `;
    const reversedPlanId = forecloseLogs[0]?.emiPlanId;
    if (reversedPlanId) {
      const reopenedInsts = await tx.emiInstallment.findMany({
        where: {
          userId: params.userId,
          emiPlanId: reversedPlanId,
          status: { in: ["SCHEDULED", "PARTIALLY_PAID"] },
          emiPlan: { userId: params.userId, status: "ACTIVE" },
        },
        select: { id: true },
      });
      if (reopenedInsts.length > 0) {
        const reopenedInstIds = reopenedInsts.map((i) => i.id);
        const candidateReminders = await tx.reminder.findMany({
          where: {
            userId: params.userId,
            relatedEntityType: "EmiInstallment",
            relatedId: { in: reopenedInstIds },
            status: { in: ["COMPLETED", "CANCELLED"] },
          },
          select: { id: true, status: true, dedupKey: true },
        });

        const cancelledIds = candidateReminders
          .filter((r) => r.status === "CANCELLED")
          .map((r) => r.id);
        let manuallyCancelledIds = new Set<string>();
        if (cancelledIds.length > 0) {
          const manualCancelLogs = await tx.auditLog.findMany({
            where: {
              userId: params.userId,
              action: "REMINDER_CANCELLED",
              entityType: "Reminder",
              entityId: { in: cancelledIds },
            },
            select: { entityId: true },
          });
          manuallyCancelledIds = new Set(
            manualCancelLogs.map((l) => l.entityId).filter((id): id is string => id !== null),
          );
        }

        const restoreIds = candidateReminders
          .filter((r) => {
            if (r.status === "COMPLETED") {
              return true;
            }
            return (
              r.status === "CANCELLED" && r.dedupKey !== null && !manuallyCancelledIds.has(r.id)
            );
          })
          .map((r) => r.id);

        if (restoreIds.length > 0) {
          await tx.reminder.updateMany({
            where: {
              userId: params.userId,
              id: { in: restoreIds },
            },
            data: { status: "PENDING", completedAt: null },
          });
        }
      }
      return;
    }

    // 4. Reversed SubscriptionPayment reopening that billingDate occurrence -> restore COMPLETED to PENDING
    const reversedSubPay = await tx.subscriptionPayment.findFirst({
      where: {
        userId: params.userId,
        journalEntryId: params.originalEntryId,
        reversedByEntryId: params.reversalEntryId,
      },
      include: {
        subscription: { select: { status: true } },
      },
    });
    if (reversedSubPay && reversedSubPay.subscription.status === "ACTIVE") {
      await tx.reminder.updateMany({
        where: {
          userId: params.userId,
          relatedEntityType: "Subscription",
          relatedId: reversedSubPay.subscriptionId,
          dueDate: reversedSubPay.billingDate,
          status: "COMPLETED",
        },
        data: { status: "PENDING", completedAt: null },
      });
    }
  }
}
