import type {
  BankAccount,
  CreditCard,
  EmiCreationMode,
  EmiInstallment,
  EmiInstallmentPayment,
  EmiPlan,
  EmiSourceType,
  EmiStatus,
  JournalEntry,
  Prisma,
  PrismaClient,
} from "@prisma/client";

export type EmiInstallmentPaymentWithInst = EmiInstallmentPayment & {
  emiInstallment: { installmentNo: number };
};

export type EmiPlanWithDetails = EmiPlan & {
  installments: EmiInstallment[];
  principalLedgerAccount: { cachedBalancePaise: bigint };
};

export interface ListEmisFilter {
  status?: EmiStatus;
  sourceType?: EmiSourceType;
  creditCardId?: string;
  bankAccountId?: string;
  page: number;
  limit: number;
}

export class EmiRepository {
  constructor(private readonly prisma: PrismaClient) {}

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

  async lockEmiPlanForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    emiPlanId: string,
  ): Promise<EmiPlan | null> {
    const rows = await tx.$queryRaw<EmiPlan[]>`
      SELECT *
      FROM "EmiPlan"
      WHERE id = ${emiPlanId}::uuid
        AND "userId" = ${userId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async lockEmiInstallmentsForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    emiPlanId: string,
  ): Promise<EmiInstallment[]> {
    return tx.$queryRaw<EmiInstallment[]>`
      SELECT *
      FROM "EmiInstallment"
      WHERE "emiPlanId" = ${emiPlanId}::uuid
        AND "userId" = ${userId}::uuid
      ORDER BY "installmentNo" ASC
      FOR UPDATE
    `;
  }

  async lockEmiInstallmentPaymentsForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    emiPlanId: string,
  ): Promise<EmiInstallmentPayment[]> {
    return tx.$queryRaw<EmiInstallmentPayment[]>`
      SELECT *
      FROM "EmiInstallmentPayment"
      WHERE "emiPlanId" = ${emiPlanId}::uuid
        AND "userId" = ${userId}::uuid
      ORDER BY id ASC
      FOR UPDATE
    `;
  }

  async lockJournalEntryForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
    entryId: string,
  ): Promise<JournalEntry | null> {
    const rows = await tx.$queryRaw<JournalEntry[]>`
      SELECT *
      FROM "JournalEntry"
      WHERE id = ${entryId}::uuid
        AND "userId" = ${userId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async getActiveEmiPrincipalForCardInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    creditCardId: string,
  ): Promise<bigint> {
    const rows = await tx.$queryRaw<Array<{ remainingPrincipalPaise: bigint }>>`
      SELECT "remainingPrincipalPaise"
      FROM "EmiPlan"
      WHERE "userId" = ${userId}::uuid
        AND "creditCardId" = ${creditCardId}::uuid
        AND status = 'ACTIVE'
      ORDER BY id ASC
      FOR UPDATE
    `;
    let sum = 0n;
    for (const r of rows) {
      sum += r.remainingPrincipalPaise;
    }
    return sum;
  }

  async lockCardOutstandingPaise(
    tx: Prisma.TransactionClient,
    userId: string,
    cardLedgerAccountId: string,
  ): Promise<bigint> {
    const rows = await tx.$queryRaw<Array<{ cachedBalancePaise: bigint }>>`
      SELECT "cachedBalancePaise"
      FROM "LedgerAccount"
      WHERE id = ${cardLedgerAccountId}::uuid
        AND "userId" = ${userId}::uuid
      FOR UPDATE
    `;
    return rows[0]?.cachedBalancePaise ?? 0n;
  }

  async resolveSystemExpenseLedgerId(
    tx: Prisma.TransactionClient,
    userId: string,
    preferredNames: string[],
  ): Promise<string | null> {
    for (const name of preferredNames) {
      const cat = await tx.category.findFirst({
        where: {
          userId,
          kind: "EXPENSE",
          name,
          isArchived: false,
        },
        select: { ledgerAccountId: true },
      });
      if (cat) {
        return cat.ledgerAccountId;
      }
    }

    const fallback = await tx.category.findFirst({
      where: {
        userId,
        kind: "EXPENSE",
        isArchived: false,
      },
      orderBy: { isSystem: "desc" },
      select: { ledgerAccountId: true },
    });
    return fallback?.ledgerAccountId ?? null;
  }

  async resolveOpeningEquityLedgerId(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<string | null> {
    const eq = await tx.ledgerAccount.findFirst({
      where: {
        userId,
        systemCode: "OPENING_BALANCE_EQUITY",
        type: "EQUITY",
      },
      select: { id: true },
    });
    return eq?.id ?? null;
  }

  async createEmiPlanWithSchedule(
    tx: Prisma.TransactionClient,
    data: {
      userId: string;
      principalLedgerAcctId: string;
      sourceType: EmiSourceType;
      creationMode: EmiCreationMode;
      creditCardId: string | null;
      bankAccountId: string | null;
      convertedFromEntryId: string | null;
      initialEntryId: string | null;
      title: string;
      merchant: string | null;
      principalPaise: bigint;
      annualInterestBps: number;
      gstRateBps: number;
      processingFeePaise: bigint;
      tenureMonths: number;
      startDate: Date;
      emiDayOfMonth: number;
      installments: Array<{
        installmentNo: number;
        dueDate: Date;
        principalPaise: bigint;
        interestPaise: bigint;
        gstPaise: bigint;
        totalPaise: bigint;
      }>;
    },
  ): Promise<EmiPlanWithDetails> {
    const plan = await tx.emiPlan.create({
      data: {
        userId: data.userId,
        principalLedgerAcctId: data.principalLedgerAcctId,
        sourceType: data.sourceType,
        creationMode: data.creationMode,
        creditCardId: data.creditCardId,
        bankAccountId: data.bankAccountId,
        convertedFromEntryId: data.convertedFromEntryId,
        initialEntryId: data.initialEntryId,
        title: data.title,
        merchant: data.merchant,
        principalPaise: data.principalPaise,
        remainingPrincipalPaise: data.principalPaise,
        annualInterestBps: data.annualInterestBps,
        gstRateBps: data.gstRateBps,
        processingFeePaise: data.processingFeePaise,
        tenureMonths: data.tenureMonths,
        startDate: data.startDate,
        emiDayOfMonth: data.emiDayOfMonth,
        status: "ACTIVE",
      },
    });

    await tx.emiInstallment.createMany({
      data: data.installments.map((inst) => ({
        userId: data.userId,
        emiPlanId: plan.id,
        installmentNo: inst.installmentNo,
        dueDate: inst.dueDate,
        principalPaise: inst.principalPaise,
        interestPaise: inst.interestPaise,
        gstPaise: inst.gstPaise,
        totalPaise: inst.totalPaise,
        status: "SCHEDULED",
      })),
    });

    return tx.emiPlan.findFirstOrThrow({
      where: { id: plan.id, userId: data.userId },
      include: {
        installments: { orderBy: { installmentNo: "asc" } },
        principalLedgerAccount: { select: { cachedBalancePaise: true } },
      },
    });
  }

  async findById(
    userId: string,
    emiPlanId: string,
    db: PrismaClient | Prisma.TransactionClient = this.prisma,
  ): Promise<EmiPlanWithDetails | null> {
    return db.emiPlan.findFirst({
      where: { id: emiPlanId, userId },
      include: {
        installments: { orderBy: { installmentNo: "asc" } },
        principalLedgerAccount: { select: { cachedBalancePaise: true } },
      },
    });
  }

  async listPlans(
    userId: string,
    filter: ListEmisFilter,
  ): Promise<{ items: EmiPlanWithDetails[]; total: number }> {
    const where: Prisma.EmiPlanWhereInput = {
      userId,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.sourceType ? { sourceType: filter.sourceType } : {}),
      ...(filter.creditCardId ? { creditCardId: filter.creditCardId } : {}),
      ...(filter.bankAccountId ? { bankAccountId: filter.bankAccountId } : {}),
    };

    const skip = (filter.page - 1) * filter.limit;
    const [items, total] = await Promise.all([
      this.prisma.emiPlan.findMany({
        where,
        include: {
          installments: { orderBy: { installmentNo: "asc" } },
          principalLedgerAccount: { select: { cachedBalancePaise: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip,
        take: filter.limit,
      }),
      this.prisma.emiPlan.count({ where }),
    ]);

    return { items, total };
  }

  async createInstallmentPayment(
    tx: Prisma.TransactionClient,
    data: {
      userId: string;
      emiPlanId: string;
      emiInstallmentId: string;
      paymentSequence: number;
      amountPaise: bigint;
      gstAllocatedPaise: bigint;
      interestAllocatedPaise: bigint;
      principalAllocatedPaise: bigint;
      bankAccountId: string | null;
      creditCardId: string | null;
      journalEntryId: string;
      paidAt: Date;
    },
  ): Promise<EmiInstallmentPaymentWithInst> {
    return tx.emiInstallmentPayment.create({
      data: {
        userId: data.userId,
        emiPlanId: data.emiPlanId,
        emiInstallmentId: data.emiInstallmentId,
        paymentSequence: data.paymentSequence,
        amountPaise: data.amountPaise,
        gstAllocatedPaise: data.gstAllocatedPaise,
        interestAllocatedPaise: data.interestAllocatedPaise,
        principalAllocatedPaise: data.principalAllocatedPaise,
        bankAccountId: data.bankAccountId,
        creditCardId: data.creditCardId,
        journalEntryId: data.journalEntryId,
        paidAt: data.paidAt,
      },
      include: {
        emiInstallment: { select: { installmentNo: true } },
      },
    });
  }

  async listPaymentsByPlan(
    userId: string,
    emiPlanId: string,
    filter: {
      installmentNo?: number;
      includeReversed: boolean;
      page: number;
      limit: number;
    },
  ): Promise<{ items: EmiInstallmentPaymentWithInst[]; total: number }> {
    const where: Prisma.EmiInstallmentPaymentWhereInput = {
      userId,
      emiPlanId,
      ...(filter.includeReversed ? {} : { reversedByEntryId: null }),
      ...(filter.installmentNo !== undefined
        ? { emiInstallment: { installmentNo: filter.installmentNo } }
        : {}),
    };

    const skip = (filter.page - 1) * filter.limit;
    const [items, total] = await Promise.all([
      this.prisma.emiInstallmentPayment.findMany({
        where,
        include: {
          emiInstallment: { select: { installmentNo: true } },
        },
        orderBy: [{ paidAt: "desc" }, { paymentSequence: "desc" }, { id: "asc" }],
        skip,
        take: filter.limit,
      }),
      this.prisma.emiInstallmentPayment.count({ where }),
    ]);

    return { items, total };
  }

  async listPaymentsByInstallment(
    userId: string,
    emiPlanId: string,
    emiInstallmentId: string,
    includeReversed: boolean,
  ): Promise<EmiInstallmentPaymentWithInst[]> {
    return this.prisma.emiInstallmentPayment.findMany({
      where: {
        userId,
        emiPlanId,
        emiInstallmentId,
        ...(includeReversed ? {} : { reversedByEntryId: null }),
      },
      include: {
        emiInstallment: { select: { installmentNo: true } },
      },
      orderBy: [{ paymentSequence: "asc" }, { id: "asc" }],
    });
  }

  async findPaymentById(
    userId: string,
    emiPlanId: string,
    paymentId: string,
  ): Promise<EmiInstallmentPaymentWithInst | null> {
    return this.prisma.emiInstallmentPayment.findFirst({
      where: { id: paymentId, emiPlanId, userId },
      include: {
        emiInstallment: { select: { installmentNo: true } },
      },
    });
  }
}
