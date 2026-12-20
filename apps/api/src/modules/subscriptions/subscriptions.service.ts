import { Prisma, type PrismaClient, type SubscriptionPayment } from "@prisma/client";
import {
  advanceSubscriptionDueDate,
  paiseToString,
  parseCalendarDateString,
  parsePositivePaiseString,
} from "@rupee-ledger/shared";
import { ConflictError, NotFoundError, ValidationError } from "../../common/errors/app-error.js";
import { CreditCardsService } from "../credit-cards/credit-cards.service.js";
import type { JournalEntryWithLines } from "../ledger/ledger.repository.js";
import { LedgerService, serializeJournalEntry } from "../ledger/ledger.service.js";
import type { SerializedJournalEntry } from "../ledger/ledger.types.js";
import {
  SubscriptionsRepository,
  type SubscriptionWithDetails,
} from "./subscriptions.repository.js";
import type {
  CreateSubscriptionInput,
  ListSubscriptionsQuery,
  RecordSubscriptionPaymentInput,
  UpdateSubscriptionInput,
} from "./subscriptions.schema.js";
import type {
  SerializedSubscriptionDetail,
  SerializedSubscriptionPayment,
  SerializedSubscriptionSummary,
} from "./subscriptions.types.js";

export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly repo: SubscriptionsRepository,
    private readonly ledgerService: LedgerService,
    private readonly creditCardsService: CreditCardsService,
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

  private serializePayment(payment: SubscriptionPayment): SerializedSubscriptionPayment {
    return {
      id: payment.id,
      subscriptionId: payment.subscriptionId,
      billingDate: payment.billingDate.toISOString().slice(0, 10),
      journalEntryId: payment.journalEntryId,
      reversedByEntryId: payment.reversedByEntryId,
      createdAt: payment.createdAt.toISOString(),
    };
  }

  private serializeSummary(sub: SubscriptionWithDetails): SerializedSubscriptionSummary {
    const activePayments = sub.payments.filter((p) => p.reversedByEntryId === null);
    const latestActive = activePayments[0] ?? null;

    return {
      id: sub.id,
      name: sub.name,
      amountPaise: paiseToString(sub.amountPaise),
      cadence: sub.cadence,
      customDays: sub.customDays,
      anchorDay: sub.anchorDay,
      nextDueDate: sub.nextDueDate.toISOString().slice(0, 10),
      categoryId: sub.categoryId,
      categoryName: sub.category.name,
      bankAccountId: sub.bankAccountId,
      creditCardId: sub.creditCardId,
      reminderLeadDays: sub.reminderLeadDays,
      status: sub.status,
      paymentsCount: activePayments.length,
      lastPaidBillingDate: latestActive
        ? latestActive.billingDate.toISOString().slice(0, 10)
        : null,
      currency: "INR",
      createdAt: sub.createdAt.toISOString(),
      updatedAt: sub.updatedAt.toISOString(),
    };
  }

  private serializeDetail(sub: SubscriptionWithDetails): SerializedSubscriptionDetail {
    return {
      ...this.serializeSummary(sub),
      payments: sub.payments.map((p) => this.serializePayment(p)),
    };
  }

  async listSubscriptions(userId: string, query: ListSubscriptionsQuery) {
    const result = await this.repo.listSubscriptions(userId, query);
    return {
      items: result.items.map((s) => this.serializeSummary(s)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total: result.total,
      },
    };
  }

  async getSubscriptionById(
    userId: string,
    subscriptionId: string,
  ): Promise<SerializedSubscriptionDetail> {
    const sub = await this.repo.findById(userId, subscriptionId);
    if (!sub) {
      throw new NotFoundError("Subscription not found.");
    }
    return this.serializeDetail(sub);
  }

  async createSubscription(
    userId: string,
    input: CreateSubscriptionInput,
    idempotencyKey?: string,
  ): Promise<{ subscription: SerializedSubscriptionDetail; replayed: boolean }> {
    const amountPaise = parsePositivePaiseString(input.amountPaise);
    const nextDueDate = this.parseDateOrThrow(input.nextDueDate, "nextDueDate");
    const anchorDay = input.anchorDay ?? nextDueDate.getUTCDate();

    const runInTx = async (tx: Prisma.TransactionClient) => {
      const category = await tx.category.findFirst({
        where: { id: input.categoryId, userId },
        select: { id: true, kind: true, isArchived: true },
      });
      if (!category) {
        throw new NotFoundError("Expense category not found.");
      }
      if (category.kind !== "EXPENSE") {
        throw new ValidationError("Subscriptions must use an EXPENSE category.");
      }
      if (category.isArchived) {
        throw new ConflictError(
          "CATEGORY_ARCHIVED",
          "Archived category cannot be linked to a new subscription.",
        );
      }

      if (input.bankAccountId) {
        const bank = await tx.bankAccount.findFirst({
          where: { id: input.bankAccountId, userId },
          select: { id: true, isArchived: true },
        });
        if (!bank) {
          throw new NotFoundError("Bank account not found.");
        }
        if (bank.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived bank account cannot be linked to a subscription.",
          );
        }
      }

      if (input.creditCardId) {
        const card = await tx.creditCard.findFirst({
          where: { id: input.creditCardId, userId },
          select: { id: true, isArchived: true },
        });
        if (!card) {
          throw new NotFoundError("Credit card not found.");
        }
        if (card.isArchived) {
          throw new ConflictError(
            "ACCOUNT_ARCHIVED",
            "Archived credit card cannot be linked to a subscription.",
          );
        }
      }

      const sub = await tx.subscription.create({
        data: {
          userId,
          name: input.name,
          amountPaise,
          cadence: input.cadence,
          customDays: input.cadence === "CUSTOM_DAYS" ? (input.customDays ?? null) : null,
          anchorDay,
          nextDueDate,
          categoryId: category.id,
          bankAccountId: input.bankAccountId ?? null,
          creditCardId: input.creditCardId ?? null,
          reminderLeadDays: input.reminderLeadDays,
          status: "ACTIVE",
        },
      });

      const hydrated = await this.repo.findById(userId, sub.id, tx);
      if (!hydrated) {
        throw new NotFoundError("Subscription not found after creation.");
      }
      return this.serializeDetail(hydrated);
    };

    if (idempotencyKey) {
      const res = await this.ledgerService.runIdempotent({
        userId,
        idempotencyKey,
        method: "POST",
        path: "/api/v1/subscriptions",
        requestBody: input,
        execute: async (tx) => {
          const subscription = await runInTx(tx);
          return { statusCode: 201, payload: subscription };
        },
      });
      return { subscription: res.payload, replayed: res.replayed };
    }

    const subscription = await this.prisma.$transaction(runInTx);
    return { subscription, replayed: false };
  }

  async updateSubscription(
    userId: string,
    subscriptionId: string,
    input: UpdateSubscriptionInput,
  ): Promise<SerializedSubscriptionDetail> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await this.repo.lockSubscriptionForUpdate(tx, userId, subscriptionId);
      if (!existing) {
        throw new NotFoundError("Subscription not found.");
      }
      if (existing.status === "CANCELLED") {
        throw new ConflictError(
          "SUBSCRIPTION_CANCELLED",
          "Cancelled subscription cannot be modified.",
        );
      }

      const nextCadence = input.cadence ?? existing.cadence;
      let nextCustomDays: number | null;
      if (nextCadence === "CUSTOM_DAYS") {
        nextCustomDays = input.customDays !== undefined ? input.customDays : existing.customDays;
        if (
          nextCustomDays === null ||
          nextCustomDays === undefined ||
          nextCustomDays < 1 ||
          nextCustomDays > 365
        ) {
          throw new ValidationError("customDays (1..365) is required when cadence is CUSTOM_DAYS.");
        }
      } else {
        if (input.customDays !== undefined && input.customDays !== null) {
          throw new ValidationError("customDays is only valid when cadence is CUSTOM_DAYS.");
        }
        nextCustomDays = null;
      }

      if (input.categoryId !== undefined) {
        const category = await tx.category.findFirst({
          where: { id: input.categoryId, userId },
          select: { id: true, kind: true, isArchived: true },
        });
        if (!category) {
          throw new NotFoundError("Expense category not found.");
        }
        if (category.kind !== "EXPENSE") {
          throw new ValidationError("Subscriptions must use an EXPENSE category.");
        }
        if (category.isArchived) {
          throw new ConflictError(
            "CATEGORY_ARCHIVED",
            "Archived category cannot be linked to a subscription.",
          );
        }
      }

      let nextBankAccountId = existing.bankAccountId;
      let nextCreditCardId = existing.creditCardId;

      if (input.bankAccountId !== undefined) {
        nextBankAccountId = input.bankAccountId;
        if (input.bankAccountId !== null) {
          const bank = await tx.bankAccount.findFirst({
            where: { id: input.bankAccountId, userId },
            select: { id: true, isArchived: true },
          });
          if (!bank) {
            throw new NotFoundError("Bank account not found.");
          }
          if (bank.isArchived) {
            throw new ConflictError(
              "ACCOUNT_ARCHIVED",
              "Archived bank account cannot be linked to a subscription.",
            );
          }
          if (input.creditCardId === undefined) {
            nextCreditCardId = null;
          }
        }
      }

      if (input.creditCardId !== undefined) {
        nextCreditCardId = input.creditCardId;
        if (input.creditCardId !== null) {
          const card = await tx.creditCard.findFirst({
            where: { id: input.creditCardId, userId },
            select: { id: true, isArchived: true },
          });
          if (!card) {
            throw new NotFoundError("Credit card not found.");
          }
          if (card.isArchived) {
            throw new ConflictError(
              "ACCOUNT_ARCHIVED",
              "Archived credit card cannot be linked to a subscription.",
            );
          }
          if (input.bankAccountId === undefined) {
            nextBankAccountId = null;
          }
        }
      }

      if (nextBankAccountId !== null && nextCreditCardId !== null) {
        throw new ValidationError("Provide either bankAccountId or creditCardId, not both.");
      }

      const nextAmountPaise =
        input.amountPaise !== undefined
          ? parsePositivePaiseString(input.amountPaise)
          : existing.amountPaise;
      const nextDueDate =
        input.nextDueDate !== undefined
          ? this.parseDateOrThrow(input.nextDueDate, "nextDueDate")
          : existing.nextDueDate;
      const nextAnchorDay = input.anchorDay ?? existing.anchorDay;
      const nextStatus = input.status ?? existing.status;

      await tx.subscription.update({
        where: { id: existing.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          amountPaise: nextAmountPaise,
          cadence: nextCadence,
          customDays: nextCustomDays,
          anchorDay: nextAnchorDay,
          nextDueDate,
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          bankAccountId: nextBankAccountId,
          creditCardId: nextCreditCardId,
          ...(input.reminderLeadDays !== undefined
            ? { reminderLeadDays: input.reminderLeadDays }
            : {}),
          status: nextStatus,
        },
      });

      if (input.status !== undefined && input.status !== existing.status) {
        await tx.auditLog.create({
          data: {
            userId,
            action: `SUBSCRIPTION_${input.status}`,
            entityType: "Subscription",
            entityId: existing.id,
            metadata: {
              previousStatus: existing.status,
              newStatus: input.status,
            },
          },
        });
      }

      const hydrated = await this.repo.findById(userId, existing.id, tx);
      if (!hydrated) {
        throw new NotFoundError("Subscription not found after update.");
      }
      return hydrated;
    });

    return this.serializeDetail(updated);
  }

  async pauseSubscription(
    userId: string,
    subscriptionId: string,
  ): Promise<SerializedSubscriptionDetail> {
    return this.updateSubscription(userId, subscriptionId, { status: "PAUSED" });
  }

  async cancelSubscription(
    userId: string,
    subscriptionId: string,
  ): Promise<SerializedSubscriptionDetail> {
    return this.updateSubscription(userId, subscriptionId, { status: "CANCELLED" });
  }

  async recordPayment(
    userId: string,
    subscriptionId: string,
    input: RecordSubscriptionPaymentInput,
    idempotencyKey?: string,
  ): Promise<{
    subscription: SerializedSubscriptionDetail;
    payment: SerializedSubscriptionPayment;
    entry: SerializedJournalEntry;
    replayed: boolean;
  }> {
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();
    const explicitBillingDate = input.billingDate
      ? this.parseDateOrThrow(input.billingDate, "billingDate")
      : null;

    try {
      const res = await this.ledgerService.runIdempotent<{
        subscription: SerializedSubscriptionDetail;
        payment: SerializedSubscriptionPayment;
        entry: SerializedJournalEntry;
      }>({
        userId,
        idempotencyKey,
        method: "POST",
        path: `/api/v1/subscriptions/${subscriptionId}/record-payment`,
        requestBody: input,
        execute: async (tx) => {
          const sub = await this.repo.lockSubscriptionForUpdate(tx, userId, subscriptionId);
          if (!sub) {
            throw new NotFoundError("Subscription not found.");
          }
          if (sub.status !== "ACTIVE") {
            throw new ConflictError(
              "SUBSCRIPTION_NOT_ACTIVE",
              `Cannot record payments for a subscription with status ${sub.status}.`,
            );
          }

          const category = await tx.category.findFirst({
            where: { id: sub.categoryId, userId },
            select: { id: true, kind: true, ledgerAccountId: true, isArchived: true },
          });
          if (!category) {
            throw new NotFoundError("Subscription expense category not found.");
          }
          if (category.kind !== "EXPENSE") {
            throw new ValidationError("Subscriptions must use an EXPENSE category.");
          }
          if (category.isArchived) {
            throw new ConflictError(
              "CATEGORY_ARCHIVED",
              "Archived category cannot be used for subscription payments.",
            );
          }

          const billingDate = explicitBillingDate ?? sub.nextDueDate;
          const billingDateIso = billingDate.toISOString().slice(0, 10);

          const existingOccurrence = await tx.subscriptionPayment.findFirst({
            where: {
              userId,
              subscriptionId: sub.id,
              billingDate,
              reversedByEntryId: null,
            },
            select: { id: true },
          });
          if (existingOccurrence) {
            throw new ConflictError(
              "SUBSCRIPTION_OCCURRENCE_ALREADY_PAID",
              `Billing occurrence ${billingDateIso} has already been paid for this subscription.`,
            );
          }

          const amountPaise = input.amountPaise
            ? parsePositivePaiseString(input.amountPaise)
            : sub.amountPaise;

          // Resolve payment instrument: explicit mutually-exclusive override OR stored instrument
          let targetBankId: string | null = null;
          let targetCardId: string | null = null;
          if (input.bankAccountId) {
            targetBankId = input.bankAccountId;
          } else if (input.creditCardId) {
            targetCardId = input.creditCardId;
          } else {
            targetBankId = sub.bankAccountId;
            targetCardId = sub.creditCardId;
          }

          if (!targetBankId && !targetCardId) {
            throw new ValidationError(
              "A bankAccountId or creditCardId is required to record a subscription payment.",
            );
          }

          const description = input.description ?? `${sub.name} (${billingDateIso})`;
          let entry: JournalEntryWithLines;

          if (targetCardId) {
            entry = await this.creditCardsService.recordPurchaseInTx(tx, {
              userId,
              creditCardId: targetCardId,
              categoryId: category.id,
              amountPaise,
              occurredAt,
              description,
              merchant: sub.name,
              notes: input.notes ?? null,
              referenceNumber: input.referenceNumber ?? null,
              idempotencyKey: idempotencyKey ?? null,
            });
          } else {
            const bank = await this.repo.lockBankAccountForUpdate(tx, userId, targetBankId!);
            if (!bank) {
              throw new NotFoundError("Source bank account not found.");
            }
            if (bank.isArchived) {
              throw new ConflictError(
                "ACCOUNT_ARCHIVED",
                "Archived bank account cannot fund subscription payments.",
              );
            }

            entry = await this.ledgerService.postEntryInTx(tx, {
              userId,
              kind: "EXPENSE",
              occurredAt,
              description,
              merchant: sub.name,
              notes: input.notes ?? null,
              referenceNumber: input.referenceNumber ?? null,
              idempotencyKey: idempotencyKey ?? null,
              lines: [
                {
                  ledgerAccountId: category.ledgerAccountId,
                  direction: "DEBIT",
                  amountPaise,
                },
                {
                  ledgerAccountId: bank.ledgerAccountId,
                  direction: "CREDIT",
                  amountPaise,
                },
              ],
            });
          }

          const createdPayment = await tx.subscriptionPayment.create({
            data: {
              userId,
              subscriptionId: sub.id,
              billingDate,
              journalEntryId: entry.id,
            },
          });

          // Advance nextDueDate ONLY when paying current or future occurrence (billingDate >= sub.nextDueDate).
          // Retroactive catch-up payments (billingDate < sub.nextDueDate) preserve sub.nextDueDate.
          if (billingDate.getTime() >= sub.nextDueDate.getTime()) {
            const nextDue = advanceSubscriptionDueDate({
              fromDate: billingDate,
              cadence: sub.cadence,
              anchorDay: sub.anchorDay,
              customDays: sub.customDays,
            });
            await tx.subscription.update({
              where: { id: sub.id },
              data: { nextDueDate: nextDue },
            });
          }

          const refreshed = await this.repo.findById(userId, sub.id, tx);
          if (!refreshed) {
            throw new NotFoundError("Subscription not found after recording payment.");
          }

          return {
            statusCode: 201,
            payload: {
              subscription: this.serializeDetail(refreshed),
              payment: this.serializePayment(createdPayment),
              entry: serializeJournalEntry(entry),
            },
            journalEntryId: entry.id,
          };
        },
      });

      return { ...res.payload, replayed: res.replayed };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new ConflictError(
          "SUBSCRIPTION_OCCURRENCE_ALREADY_PAID",
          "This subscription billing occurrence has already been paid.",
        );
      }
      throw err;
    }
  }

  /**
   * Pre-reversal lock hook acquiring Subscription row lock BEFORE postEntryInTx locks LedgerAccounts.
   */
  async handlePreReversalInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      originalEntryId: string;
    },
  ): Promise<void> {
    const subPayMeta = await tx.subscriptionPayment.findFirst({
      where: {
        userId: params.userId,
        journalEntryId: params.originalEntryId,
      },
      select: { subscriptionId: true },
    });
    if (!subPayMeta) {
      return;
    }
    await this.repo.lockSubscriptionForUpdate(tx, params.userId, subPayMeta.subscriptionId);
  }

  /**
   * Marks SubscriptionPayment reversed so the occurrence can be re-recorded cleanly,
   * and rolls back nextDueDate only if this reversed payment had directly bumped it forward.
   */
  async handleEntryReversalInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      originalEntryId: string;
      reversalEntryId: string;
    },
  ): Promise<void> {
    const subPayment = await tx.subscriptionPayment.findFirst({
      where: {
        userId: params.userId,
        journalEntryId: params.originalEntryId,
        reversedByEntryId: null,
      },
    });
    if (!subPayment) {
      return;
    }

    const sub = await this.repo.lockSubscriptionForUpdate(
      tx,
      params.userId,
      subPayment.subscriptionId,
    );

    await tx.subscriptionPayment.update({
      where: { id: subPayment.id },
      data: { reversedByEntryId: params.reversalEntryId },
    });

    if (sub && sub.status !== "CANCELLED") {
      const expectedNextFromReversed = advanceSubscriptionDueDate({
        fromDate: subPayment.billingDate,
        cadence: sub.cadence,
        anchorDay: sub.anchorDay,
        customDays: sub.customDays,
      });

      if (sub.nextDueDate.getTime() === expectedNextFromReversed.getTime()) {
        const newerActive = await tx.subscriptionPayment.findFirst({
          where: {
            userId: params.userId,
            subscriptionId: sub.id,
            reversedByEntryId: null,
            billingDate: { gt: subPayment.billingDate },
          },
          select: { id: true },
        });
        if (!newerActive) {
          await tx.subscription.update({
            where: { id: sub.id },
            data: { nextDueDate: subPayment.billingDate },
          });
        }
      }
    }
  }
}
