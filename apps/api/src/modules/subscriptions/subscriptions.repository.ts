import type {
  BankAccount,
  CreditCard,
  Prisma,
  PrismaClient,
  RecurrenceCadence,
  Subscription,
  SubscriptionPayment,
  SubscriptionStatus,
} from "@prisma/client";

export type SubscriptionWithDetails = Subscription & {
  category: { name: string };
  payments: SubscriptionPayment[];
};

export interface ListSubscriptionsFilter {
  status?: SubscriptionStatus;
  cadence?: RecurrenceCadence;
  categoryId?: string;
  bankAccountId?: string;
  creditCardId?: string;
  page: number;
  limit: number;
}

export class SubscriptionsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async lockSubscriptionForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    subscriptionId: string,
  ): Promise<Subscription | null> {
    const rows = await tx.$queryRaw<Subscription[]>`
      SELECT *
      FROM "Subscription"
      WHERE id = ${subscriptionId}::uuid
        AND "userId" = ${userId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async lockBankAccountForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    bankAccountId: string,
  ): Promise<BankAccount | null> {
    const rows = await tx.$queryRaw<BankAccount[]>`
      SELECT *
      FROM "BankAccount"
      WHERE id = ${bankAccountId}::uuid
        AND "userId" = ${userId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async lockCreditCardForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    creditCardId: string,
  ): Promise<CreditCard | null> {
    const rows = await tx.$queryRaw<CreditCard[]>`
      SELECT *
      FROM "CreditCard"
      WHERE id = ${creditCardId}::uuid
        AND "userId" = ${userId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async findById(
    userId: string,
    subscriptionId: string,
    db: PrismaClient | Prisma.TransactionClient = this.prisma,
  ): Promise<SubscriptionWithDetails | null> {
    return db.subscription.findFirst({
      where: { id: subscriptionId, userId },
      include: {
        category: { select: { name: true } },
        payments: {
          orderBy: [{ billingDate: "desc" }, { createdAt: "desc" }],
        },
      },
    });
  }

  async listSubscriptions(
    userId: string,
    filter: ListSubscriptionsFilter,
  ): Promise<{ items: SubscriptionWithDetails[]; total: number }> {
    const where: Prisma.SubscriptionWhereInput = {
      userId,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.cadence ? { cadence: filter.cadence } : {}),
      ...(filter.categoryId ? { categoryId: filter.categoryId } : {}),
      ...(filter.bankAccountId ? { bankAccountId: filter.bankAccountId } : {}),
      ...(filter.creditCardId ? { creditCardId: filter.creditCardId } : {}),
    };

    const skip = (filter.page - 1) * filter.limit;
    const [items, total] = await Promise.all([
      this.prisma.subscription.findMany({
        where,
        include: {
          category: { select: { name: true } },
          payments: {
            orderBy: [{ billingDate: "desc" }, { createdAt: "desc" }],
          },
        },
        orderBy: [{ nextDueDate: "asc" }, { createdAt: "asc" }],
        skip,
        take: filter.limit,
      }),
      this.prisma.subscription.count({ where }),
    ]);

    return { items, total };
  }

  async listPayments(
    userId: string,
    subscriptionId: string,
    page: number,
    limit: number,
  ): Promise<{ items: SubscriptionPayment[]; total: number }> {
    const where: Prisma.SubscriptionPaymentWhereInput = { userId, subscriptionId };
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      this.prisma.subscriptionPayment.findMany({
        where,
        orderBy: [{ billingDate: "desc" }, { createdAt: "desc" }],
        skip,
        take: limit,
      }),
      this.prisma.subscriptionPayment.count({ where }),
    ]);
    return { items, total };
  }
}
