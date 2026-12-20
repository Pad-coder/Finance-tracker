import { Prisma, type EmiInstallment, type PrismaClient } from "@prisma/client";
import {
  EmiScheduleValidationError,
  paiseToString,
  parseCalendarDateString,
  parsePaiseString,
  parsePositivePaiseString,
  simulateAndValidateEmiSchedule,
  toIstCalendarDate,
} from "@rupee-ledger/shared";
import {
  AppError,
  ConflictError,
  LedgerInvariantError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error.js";
import {
  CreditCardsService,
  CreditLimitExceededError,
} from "../credit-cards/credit-cards.service.js";
import { LedgerService, serializeJournalEntry } from "../ledger/ledger.service.js";
import type { SerializedJournalEntry } from "../ledger/ledger.types.js";
import {
  EmiRepository,
  type EmiInstallmentPaymentWithInst,
  type EmiPlanWithDetails,
} from "./emis.repository.js";
import type {
  CreateEmiInput,
  ForecloseEmiInput,
  ListEmiPaymentsQuery,
  ListEmisQuery,
  ListInstallmentPaymentsQuery,
  PostEmiInstallmentInput,
  RecordInstallmentPaymentInput,
} from "./emis.schema.js";
import type {
  SerializedEmiInstallment,
  SerializedEmiInstallmentPayment,
  SerializedEmiPlanDetail,
  SerializedEmiPlanSummary,
} from "./emis.types.js";

export class EmiService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly repo: EmiRepository,
    private readonly ledgerService: LedgerService,
    private readonly creditCardsService: CreditCardsService,
  ) {}

  private parseStartDate(startDateStr: string): Date {
    try {
      return parseCalendarDateString(startDateStr);
    } catch (err) {
      throw new ValidationError(
        err instanceof Error ? err.message : "Invalid startDate calendar date.",
      );
    }
  }

  private serializeInstallment(inst: EmiInstallment): SerializedEmiInstallment {
    const remainingPrincipalPaise = inst.principalPaise - inst.paidPrincipalPaise;
    const remainingInterestPaise = inst.interestPaise - inst.paidInterestPaise;
    const remainingGstPaise = inst.gstPaise - inst.paidGstPaise;
    const remainingPayablePaise = inst.totalPaise - inst.paidTotalPaise;

    return {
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
      remainingPrincipalPaise: paiseToString(remainingPrincipalPaise),
      remainingInterestPaise: paiseToString(remainingInterestPaise),
      remainingGstPaise: paiseToString(remainingGstPaise),
      remainingPayablePaise: paiseToString(remainingPayablePaise),
      status: inst.status,
      journalEntryId: inst.journalEntryId,
      postedAt: inst.postedAt ? inst.postedAt.toISOString() : null,
    };
  }

  private serializePayment(
    payment: EmiInstallmentPaymentWithInst,
  ): SerializedEmiInstallmentPayment {
    return {
      id: payment.id,
      emiPlanId: payment.emiPlanId,
      emiInstallmentId: payment.emiInstallmentId,
      installmentNo: payment.emiInstallment.installmentNo,
      paymentSequence: payment.paymentSequence,
      amountPaise: paiseToString(payment.amountPaise),
      gstAllocatedPaise: paiseToString(payment.gstAllocatedPaise),
      interestAllocatedPaise: paiseToString(payment.interestAllocatedPaise),
      principalAllocatedPaise: paiseToString(payment.principalAllocatedPaise),
      bankAccountId: payment.bankAccountId,
      creditCardId: payment.creditCardId,
      journalEntryId: payment.journalEntryId,
      reversedByEntryId: payment.reversedByEntryId,
      paidAt: payment.paidAt.toISOString(),
      createdAt: payment.createdAt.toISOString(),
    };
  }

  private serializeSummary(plan: EmiPlanWithDetails): SerializedEmiPlanSummary {
    let totalInterest = 0n;
    let totalGst = 0n;
    let totalPayable = 0n;
    let postedCount = 0;
    let remainingCount = 0;

    for (const inst of plan.installments) {
      totalInterest += inst.interestPaise;
      totalGst += inst.gstPaise;
      totalPayable += inst.totalPaise;
      if (inst.status === "POSTED") {
        postedCount += 1;
      } else if (inst.status === "SCHEDULED" || inst.status === "PARTIALLY_PAID") {
        remainingCount += 1;
      }
    }

    const baseEmiPaise = plan.installments[0]?.totalPaise ?? 0n;

    return {
      id: plan.id,
      sourceType: plan.sourceType,
      creationMode: plan.creationMode,
      principalLedgerAcctId: plan.principalLedgerAcctId,
      creditCardId: plan.creditCardId,
      bankAccountId: plan.bankAccountId,
      convertedFromEntryId: plan.convertedFromEntryId,
      initialEntryId: plan.initialEntryId,
      foreclosureEntryId: plan.foreclosureEntryId,
      title: plan.title,
      merchant: plan.merchant,
      principalPaise: paiseToString(plan.principalPaise),
      remainingPrincipalPaise: paiseToString(plan.remainingPrincipalPaise),
      foreclosedPrincipalPaise:
        plan.foreclosedPrincipalPaise !== null
          ? paiseToString(plan.foreclosedPrincipalPaise)
          : null,
      foreclosedInterestPaise:
        plan.foreclosedInterestPaise !== null ? paiseToString(plan.foreclosedInterestPaise) : null,
      foreclosedGstPaise:
        plan.foreclosedGstPaise !== null ? paiseToString(plan.foreclosedGstPaise) : null,
      annualInterestBps: plan.annualInterestBps,
      gstRateBps: plan.gstRateBps,
      processingFeePaise: paiseToString(plan.processingFeePaise),
      foreclosureFeePaise:
        plan.foreclosureFeePaise !== null ? paiseToString(plan.foreclosureFeePaise) : null,
      tenureMonths: plan.tenureMonths,
      startDate: plan.startDate.toISOString().slice(0, 10),
      emiDayOfMonth: plan.emiDayOfMonth,
      status: plan.status,
      foreclosedAt: plan.foreclosedAt ? plan.foreclosedAt.toISOString() : null,
      baseEmiPaise: paiseToString(baseEmiPaise),
      scheduledTotalInterestPaise: paiseToString(totalInterest),
      scheduledTotalGstPaise: paiseToString(totalGst),
      scheduledTotalPayablePaise: paiseToString(totalPayable),
      postedInstallmentsCount: postedCount,
      remainingInstallmentsCount: remainingCount,
      currency: "INR",
      createdAt: plan.createdAt.toISOString(),
      updatedAt: plan.updatedAt.toISOString(),
    };
  }

  private serializeDetail(plan: EmiPlanWithDetails): SerializedEmiPlanDetail {
    return {
      ...this.serializeSummary(plan),
      installments: plan.installments.map((inst) => this.serializeInstallment(inst)),
    };
  }

  async listEmiPlans(userId: string, query: ListEmisQuery) {
    const result = await this.repo.listPlans(userId, query);
    return {
      items: result.items.map((plan) => this.serializeSummary(plan)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total: result.total,
      },
    };
  }

  async getEmiPlanById(userId: string, emiPlanId: string): Promise<SerializedEmiPlanDetail> {
    const plan = await this.repo.findById(userId, emiPlanId);
    if (!plan) {
      throw new NotFoundError("EMI plan not found.");
    }
    return this.serializeDetail(plan);
  }

  async createEmiPlan(
    userId: string,
    input: CreateEmiInput,
    idempotencyKey?: string,
  ): Promise<{ emiPlan: SerializedEmiPlanDetail; replayed: boolean }> {
    const principalPaise = parsePositivePaiseString(input.principalPaise);
    const processingFeePaise = parsePaiseString(input.processingFeePaise);
    const startDate = this.parseStartDate(input.startDate);
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();

    let schedule;
    try {
      schedule = simulateAndValidateEmiSchedule({
        principalPaise,
        annualInterestBps: input.annualInterestBps,
        gstRateBps: input.gstRateBps,
        tenureMonths: input.tenureMonths,
        startDate,
        emiDayOfMonth: input.emiDayOfMonth,
      });
    } catch (err) {
      if (err instanceof EmiScheduleValidationError) {
        throw new AppError(422, err.code, err.message, err.details);
      }
      throw err;
    }

    try {
      const res = await this.ledgerService.runIdempotent<SerializedEmiPlanDetail>({
        userId,
        idempotencyKey,
        method: "POST",
        path: "/api/v1/emis",
        requestBody: input,
        execute: async (tx) => {
          // Lock target instrument first in canonical hierarchy:
          // CreditCard -> BankAccount -> EmiPlan -> EmiInstallment -> JournalEntry -> CreditCardStatement -> LedgerAccount
          let lockedCard = null;
          let lockedBank = null;

          if (input.sourceType === "CREDIT_CARD" && input.creditCardId) {
            lockedCard = await this.repo.lockCreditCardForUpdate(tx, userId, input.creditCardId);
            if (!lockedCard) {
              throw new NotFoundError("Credit card not found.");
            }
            if (lockedCard.isArchived) {
              throw new ConflictError(
                "ACCOUNT_ARCHIVED",
                "Archived credit card cannot create new EMI plans.",
              );
            }
          }

          if (input.sourceType === "BANK_LOAN" && input.bankAccountId) {
            lockedBank = await this.repo.lockBankAccountForUpdate(tx, userId, input.bankAccountId);
            if (!lockedBank) {
              throw new NotFoundError("Bank account not found.");
            }
            if (lockedBank.isArchived) {
              throw new ConflictError(
                "ACCOUNT_ARCHIVED",
                "Archived bank account cannot create new EMI plans.",
              );
            }
          }

          let bankChargesLedgerId: string | null = null;
          if (processingFeePaise > 0n) {
            bankChargesLedgerId = await this.repo.resolveSystemExpenseLedgerId(tx, userId, [
              "Bank Charges",
              "EMI Interest",
              "Other Expenses",
            ]);
            if (!bankChargesLedgerId) {
              throw new LedgerInvariantError(
                "MISSING_EXPENSE_CATEGORY",
                "No expense category available to book processing fee.",
              );
            }
          }

          // Create dedicated LIABILITY LedgerAccount for this EMI plan
          const principalLedgerAccount = await tx.ledgerAccount.create({
            data: {
              userId,
              name: `EMI: ${input.title.slice(0, 100)}`,
              type: "LIABILITY",
              isSystem: false,
            },
          });

          let initialEntryId: string;
          let feeInstrumentLedgerId: string;
          let billedStatementCycleEndDate: Date | null = null;

          if (input.creationMode === "NEW_PURCHASE") {
            if (!lockedCard || !input.categoryId) {
              throw new ValidationError("Invalid NEW_PURCHASE parameters.");
            }
            const category = await tx.category.findFirst({
              where: { id: input.categoryId, userId },
              select: { id: true, kind: true, ledgerAccountId: true, isArchived: true },
            });
            if (!category) {
              throw new NotFoundError("Expense category not found.");
            }
            if (category.kind !== "EXPENSE") {
              throw new ValidationError("EMI purchase must use an EXPENSE category.");
            }
            if (category.isArchived) {
              throw new ConflictError(
                "CATEGORY_ARCHIVED",
                "Archived category cannot be used for new transactions.",
              );
            }

            const activeEmiPrincipal = await this.repo.getActiveEmiPrincipalForCardInTx(
              tx,
              userId,
              lockedCard.id,
            );
            const currentOutstanding = await this.repo.lockCardOutstandingPaise(
              tx,
              userId,
              lockedCard.ledgerAccountId,
            );

            const totalRequiredCredit = principalPaise + processingFeePaise;
            const rawAvailable =
              lockedCard.creditLimitPaise - currentOutstanding - activeEmiPrincipal;
            const availableCredit = rawAvailable > 0n ? rawAvailable : 0n;

            if (
              currentOutstanding + activeEmiPrincipal + totalRequiredCredit >
              lockedCard.creditLimitPaise
            ) {
              throw new CreditLimitExceededError(availableCredit, totalRequiredCredit);
            }

            const initialEntry = await this.ledgerService.postEntryInTx(tx, {
              userId,
              kind: "EXPENSE",
              occurredAt,
              description: input.title,
              merchant: input.merchant ?? null,
              idempotencyKey: idempotencyKey ?? null,
              lines: [
                {
                  ledgerAccountId: category.ledgerAccountId,
                  direction: "DEBIT",
                  amountPaise: principalPaise,
                },
                {
                  ledgerAccountId: principalLedgerAccount.id,
                  direction: "CREDIT",
                  amountPaise: principalPaise,
                },
              ],
            });

            initialEntryId = initialEntry.id;
            feeInstrumentLedgerId = lockedCard.ledgerAccountId;
          } else if (input.creationMode === "CONVERT_CARD_PURCHASE") {
            if (!lockedCard || !input.convertedFromEntryId) {
              throw new ValidationError("Invalid CONVERT_CARD_PURCHASE parameters.");
            }

            const activeEmiPrincipal = await this.repo.getActiveEmiPrincipalForCardInTx(
              tx,
              userId,
              lockedCard.id,
            );

            const originalEntry = await this.repo.lockJournalEntryForUpdate(
              tx,
              userId,
              input.convertedFromEntryId,
            );
            if (!originalEntry) {
              throw new NotFoundError("Original credit card purchase transaction not found.");
            }
            if (originalEntry.kind !== "EXPENSE") {
              throw new ValidationError(
                "Only EXPENSE transactions can be converted into a card EMI.",
              );
            }

            const originalWithDetails = await tx.journalEntry.findFirst({
              where: { id: originalEntry.id, userId },
              include: {
                lines: {
                  include: {
                    statementLine: {
                      include: {
                        statement: {
                          select: { id: true, cycleEndDate: true },
                        },
                      },
                    },
                  },
                },
                reversedBy: { select: { id: true } },
              },
            });
            if (!originalWithDetails) {
              throw new NotFoundError("Original credit card purchase transaction not found.");
            }
            if (originalWithDetails.reversedBy) {
              throw new ConflictError(
                "EXPENSE_ALREADY_REVERSED",
                "Cannot convert a reversed purchase transaction into an EMI.",
              );
            }

            const existingConversion = await tx.emiPlan.findFirst({
              where: {
                userId,
                convertedFromEntryId: originalEntry.id,
                status: { not: "CANCELLED" },
              },
              select: { id: true },
            });
            if (existingConversion) {
              throw new ConflictError(
                "EMI_ALREADY_CONVERTED",
                "This purchase transaction already has an active or completed EMI conversion.",
              );
            }

            const activeRefunds = await tx.journalEntry.count({
              where: {
                userId,
                linkedRefundForId: originalEntry.id,
                kind: "REFUND",
                reversedBy: null,
              },
            });
            if (activeRefunds > 0) {
              throw new ConflictError(
                "EXPENSE_HAS_ACTIVE_REFUNDS",
                "Cannot convert a purchase transaction that has active refunds into an EMI.",
              );
            }

            const cardCreditLine = originalWithDetails.lines.find(
              (l) => l.ledgerAccountId === lockedCard.ledgerAccountId && l.direction === "CREDIT",
            );
            if (!cardCreditLine) {
              throw new ValidationError(
                "Original transaction does not belong to the specified credit card.",
              );
            }
            if (cardCreditLine.amountPaise !== principalPaise) {
              throw new ValidationError(
                `EMI principalPaise (${paiseToString(principalPaise)}) must match original card purchase amount (${paiseToString(cardCreditLine.amountPaise)}).`,
              );
            }

            if (cardCreditLine.statementLine?.statement) {
              billedStatementCycleEndDate = cardCreditLine.statementLine.statement.cycleEndDate;
            }

            const currentOutstanding = await this.repo.lockCardOutstandingPaise(
              tx,
              userId,
              lockedCard.ledgerAccountId,
            );
            // Principal shifts from card revolving liability to EMI liability (net 0 principal delta);
            // only processingFeePaise draws additional credit limit.
            const rawAvailable =
              lockedCard.creditLimitPaise - currentOutstanding - activeEmiPrincipal;
            const availableCredit = rawAvailable > 0n ? rawAvailable : 0n;
            if (
              processingFeePaise > 0n &&
              currentOutstanding + activeEmiPrincipal + processingFeePaise >
                lockedCard.creditLimitPaise
            ) {
              throw new CreditLimitExceededError(availableCredit, processingFeePaise);
            }

            const initialEntry = await this.ledgerService.postEntryInTx(tx, {
              userId,
              kind: "EMI_CONVERSION",
              occurredAt,
              description: `EMI conversion: ${input.title}`,
              merchant: input.merchant ?? originalWithDetails.merchant ?? null,
              idempotencyKey: idempotencyKey ?? null,
              lines: [
                {
                  ledgerAccountId: lockedCard.ledgerAccountId,
                  direction: "DEBIT",
                  amountPaise: principalPaise,
                },
                {
                  ledgerAccountId: principalLedgerAccount.id,
                  direction: "CREDIT",
                  amountPaise: principalPaise,
                },
              ],
            });

            initialEntryId = initialEntry.id;
            feeInstrumentLedgerId = lockedCard.ledgerAccountId;

            if (billedStatementCycleEndDate) {
              const occurredDateIst = toIstCalendarDate(occurredAt);
              const maxCycleEndDateInclusive =
                billedStatementCycleEndDate > occurredDateIst
                  ? billedStatementCycleEndDate
                  : occurredDateIst;
              await this.creditCardsService.allocateCreditForEntryInTx(tx, {
                userId,
                creditCardId: lockedCard.id,
                journalEntryId: initialEntry.id,
                amountPaise: principalPaise,
                maxCycleEndDateInclusive,
              });
            }
          } else if (input.creationMode === "NEW_LOAN_DISBURSEMENT") {
            if (!lockedBank) {
              throw new ValidationError("Invalid NEW_LOAN_DISBURSEMENT parameters.");
            }

            const initialEntry = await this.ledgerService.postEntryInTx(tx, {
              userId,
              kind: "TRANSFER",
              occurredAt,
              description: `Loan disbursement: ${input.title}`,
              merchant: input.merchant ?? null,
              idempotencyKey: idempotencyKey ?? null,
              lines: [
                {
                  ledgerAccountId: lockedBank.ledgerAccountId,
                  direction: "DEBIT",
                  amountPaise: principalPaise,
                },
                {
                  ledgerAccountId: principalLedgerAccount.id,
                  direction: "CREDIT",
                  amountPaise: principalPaise,
                },
              ],
            });

            initialEntryId = initialEntry.id;
            feeInstrumentLedgerId = lockedBank.ledgerAccountId;
          } else {
            // OPENING_EXISTING
            if (input.sourceType === "CREDIT_CARD") {
              if (!lockedCard) {
                throw new ValidationError(
                  "creditCardId required for OPENING_EXISTING CREDIT_CARD EMI.",
                );
              }
              const activeEmiPrincipal = await this.repo.getActiveEmiPrincipalForCardInTx(
                tx,
                userId,
                lockedCard.id,
              );
              const currentOutstanding = await this.repo.lockCardOutstandingPaise(
                tx,
                userId,
                lockedCard.ledgerAccountId,
              );
              const totalRequiredCredit = principalPaise + processingFeePaise;
              const rawAvailable =
                lockedCard.creditLimitPaise - currentOutstanding - activeEmiPrincipal;
              const availableCredit = rawAvailable > 0n ? rawAvailable : 0n;

              if (
                currentOutstanding + activeEmiPrincipal + totalRequiredCredit >
                lockedCard.creditLimitPaise
              ) {
                throw new CreditLimitExceededError(availableCredit, totalRequiredCredit);
              }
              feeInstrumentLedgerId = lockedCard.ledgerAccountId;
            } else {
              if (!lockedBank) {
                throw new ValidationError(
                  "bankAccountId required for OPENING_EXISTING BANK_LOAN EMI.",
                );
              }
              feeInstrumentLedgerId = lockedBank.ledgerAccountId;
            }

            const openingEquityLedgerId = await this.repo.resolveOpeningEquityLedgerId(tx, userId);
            if (!openingEquityLedgerId) {
              throw new LedgerInvariantError(
                "MISSING_OPENING_EQUITY",
                "System OPENING_BALANCE_EQUITY ledger account not found.",
              );
            }

            const initialEntry = await this.ledgerService.postEntryInTx(tx, {
              userId,
              kind: "OPENING_BALANCE",
              occurredAt,
              description: `Opening balance EMI: ${input.title}`,
              merchant: input.merchant ?? null,
              idempotencyKey: idempotencyKey ?? null,
              lines: [
                {
                  ledgerAccountId: openingEquityLedgerId,
                  direction: "DEBIT",
                  amountPaise: principalPaise,
                },
                {
                  ledgerAccountId: principalLedgerAccount.id,
                  direction: "CREDIT",
                  amountPaise: principalPaise,
                },
              ],
            });

            initialEntryId = initialEntry.id;
          }

          if (processingFeePaise > 0n && bankChargesLedgerId) {
            await this.ledgerService.postEntryInTx(tx, {
              userId,
              kind: "EXPENSE",
              occurredAt,
              description: `EMI processing fee: ${input.title}`,
              merchant: input.merchant ?? null,
              idempotencyKey: null,
              lines: [
                {
                  ledgerAccountId: bankChargesLedgerId,
                  direction: "DEBIT",
                  amountPaise: processingFeePaise,
                },
                {
                  ledgerAccountId: feeInstrumentLedgerId,
                  direction: "CREDIT",
                  amountPaise: processingFeePaise,
                },
              ],
            });
          }

          const createdPlan = await this.repo.createEmiPlanWithSchedule(tx, {
            userId,
            principalLedgerAcctId: principalLedgerAccount.id,
            sourceType: input.sourceType,
            creationMode: input.creationMode,
            creditCardId: lockedCard ? lockedCard.id : null,
            bankAccountId: lockedBank ? lockedBank.id : null,
            convertedFromEntryId: input.convertedFromEntryId ?? null,
            initialEntryId,
            title: input.title,
            merchant: input.merchant ?? null,
            principalPaise,
            annualInterestBps: input.annualInterestBps,
            gstRateBps: input.gstRateBps,
            processingFeePaise,
            tenureMonths: input.tenureMonths,
            startDate,
            emiDayOfMonth: input.emiDayOfMonth,
            installments: schedule.installments,
          });

          return {
            statusCode: 201,
            payload: this.serializeDetail(createdPlan),
            journalEntryId: initialEntryId,
          };
        },
      });

      return { emiPlan: res.payload, replayed: res.replayed };
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002" &&
        input.creationMode === "CONVERT_CARD_PURCHASE"
      ) {
        throw new ConflictError(
          "EMI_ALREADY_CONVERTED",
          "This purchase transaction already has an active or completed EMI conversion.",
        );
      }
      throw err;
    }
  }

  async listPlanPayments(userId: string, emiPlanId: string, query: ListEmiPaymentsQuery) {
    const plan = await this.prisma.emiPlan.findFirst({
      where: { id: emiPlanId, userId },
      select: { id: true },
    });
    if (!plan) {
      throw new NotFoundError("EMI plan not found.");
    }

    const result = await this.repo.listPaymentsByPlan(userId, emiPlanId, {
      installmentNo: query.installmentNo,
      includeReversed: query.includeReversed,
      page: query.page,
      limit: query.limit,
    });

    return {
      items: result.items.map((p) => this.serializePayment(p)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total: result.total,
      },
    };
  }

  async listInstallmentPayments(
    userId: string,
    emiPlanId: string,
    installmentNo: number,
    query: ListInstallmentPaymentsQuery,
  ) {
    const plan = await this.prisma.emiPlan.findFirst({
      where: { id: emiPlanId, userId },
      select: { id: true },
    });
    if (!plan) {
      throw new NotFoundError("EMI plan not found.");
    }

    const installment = await this.prisma.emiInstallment.findFirst({
      where: { userId, emiPlanId, installmentNo },
    });
    if (!installment) {
      throw new NotFoundError(`Installment #${installmentNo} not found on this EMI plan.`);
    }

    const payments = await this.repo.listPaymentsByInstallment(
      userId,
      emiPlanId,
      installment.id,
      query.includeReversed,
    );

    return {
      installment: this.serializeInstallment(installment),
      payments: payments.map((p) => this.serializePayment(p)),
    };
  }

  async getPaymentById(
    userId: string,
    emiPlanId: string,
    paymentId: string,
  ): Promise<SerializedEmiInstallmentPayment> {
    const payment = await this.repo.findPaymentById(userId, emiPlanId, paymentId);
    if (!payment) {
      throw new NotFoundError("EMI installment payment not found.");
    }
    return this.serializePayment(payment);
  }

  private async executeInstallmentPaymentInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      emiPlanId: string;
      installmentNo: number;
      requestedAmountPaise: bigint | null;
      bankAccountId?: string;
      occurredAt: Date;
      notes?: string;
      referenceNumber?: string;
      idempotencyKey?: string;
    },
  ): Promise<{
    emiPlan: SerializedEmiPlanDetail;
    installment: SerializedEmiInstallment;
    payment: SerializedEmiInstallmentPayment;
    entry: SerializedJournalEntry;
  }> {
    // Non-locking discovery so canonical lock order holds:
    // CreditCard -> BankAccount -> EmiPlan -> EmiInstallment -> EmiInstallmentPayment -> LedgerAccount
    const meta = await tx.emiPlan.findFirst({
      where: { id: params.emiPlanId, userId: params.userId },
      select: { id: true, sourceType: true, creditCardId: true, bankAccountId: true },
    });
    if (!meta) {
      throw new NotFoundError("EMI plan not found.");
    }

    let settlementLedgerAccountId: string;
    let paymentCreditCardId: string | null = null;
    let paymentBankAccountId: string | null = null;

    if (meta.sourceType === "CREDIT_CARD") {
      if (params.bankAccountId) {
        throw new ValidationError(
          "bankAccountId override is not valid when paying a CREDIT_CARD EMI installment.",
        );
      }
      if (!meta.creditCardId) {
        throw new LedgerInvariantError(
          "EMI_MISSING_CARD",
          "Credit card EMI missing card reference.",
        );
      }
      const card = await this.repo.lockCreditCardForUpdate(tx, params.userId, meta.creditCardId);
      if (!card) {
        throw new NotFoundError("Credit card not found.");
      }
      if (card.isArchived) {
        throw new ConflictError(
          "ACCOUNT_ARCHIVED",
          "Archived credit card cannot accept EMI installment postings.",
        );
      }
      settlementLedgerAccountId = card.ledgerAccountId;
      paymentCreditCardId = card.id;
    } else {
      if (!meta.bankAccountId) {
        throw new LedgerInvariantError("EMI_MISSING_BANK", "Bank loan EMI missing bank reference.");
      }
      if (params.bankAccountId && params.bankAccountId !== meta.bankAccountId) {
        throw new AppError(
          400,
          "INVALID_EMI_INSTRUMENT",
          "Payment bankAccountId must match the EMI plan's linked bank account.",
        );
      }
      const bank = await this.repo.lockBankAccountForUpdate(tx, params.userId, meta.bankAccountId);
      if (!bank) {
        throw new NotFoundError("Bank account not found.");
      }
      if (bank.isArchived) {
        throw new ConflictError(
          "ACCOUNT_ARCHIVED",
          "Archived bank account cannot pay EMI installments.",
        );
      }
      settlementLedgerAccountId = bank.ledgerAccountId;
      paymentBankAccountId = bank.id;
    }

    const plan = await this.repo.lockEmiPlanForUpdate(tx, params.userId, params.emiPlanId);
    if (!plan) {
      throw new NotFoundError("EMI plan not found.");
    }
    const installments = await this.repo.lockEmiInstallmentsForUpdate(tx, params.userId, plan.id);
    const allPayments = await this.repo.lockEmiInstallmentPaymentsForUpdate(
      tx,
      params.userId,
      plan.id,
    );

    if (plan.status !== "ACTIVE") {
      throw new ConflictError(
        "EMI_NOT_ACTIVE",
        `Cannot pay installments for an EMI plan with status ${plan.status}.`,
      );
    }

    const target = installments.find((i) => i.installmentNo === params.installmentNo);
    if (!target) {
      throw new NotFoundError(`Installment #${params.installmentNo} not found on this EMI plan.`);
    }
    if (target.status === "POSTED") {
      throw new ConflictError(
        "INSTALLMENT_ALREADY_POSTED",
        `Installment #${params.installmentNo} has already been posted.`,
      );
    }
    if (target.status !== "SCHEDULED" && target.status !== "PARTIALLY_PAID") {
      throw new ConflictError(
        "INSTALLMENT_NOT_SCHEDULED",
        `Installment #${params.installmentNo} has status ${target.status} and cannot receive payments.`,
      );
    }

    const firstOpen = installments.find(
      (i) => i.status === "SCHEDULED" || i.status === "PARTIALLY_PAID",
    );
    if (!firstOpen || firstOpen.installmentNo !== target.installmentNo) {
      throw new ConflictError(
        "EMI_INSTALLMENT_OUT_OF_ORDER",
        `Installments must be settled sequentially. Next expected installment is #${firstOpen?.installmentNo ?? "?"}.`,
      );
    }

    const remGst = target.gstPaise - target.paidGstPaise;
    const remInterest = target.interestPaise - target.paidInterestPaise;
    const remPrincipal = target.principalPaise - target.paidPrincipalPaise;
    const remTotal = remGst + remInterest + remPrincipal;

    const amountPaise = params.requestedAmountPaise ?? remTotal;
    if (amountPaise <= 0n) {
      throw new ConflictError(
        "INSTALLMENT_ALREADY_POSTED",
        `Installment #${params.installmentNo} has no remaining payable amount.`,
      );
    }
    if (amountPaise > remTotal) {
      throw new AppError(
        409,
        "EMI_INSTALLMENT_OVERPAYMENT",
        `Payment of ${paiseToString(amountPaise)} paise exceeds remaining payable amount of ${paiseToString(remTotal)} paise.`,
        { remainingPayablePaise: paiseToString(remTotal) },
      );
    }

    // Waterfall allocation order: 1. GST -> 2. Interest -> 3. Principal
    const gstAllocatedPaise = amountPaise < remGst ? amountPaise : remGst;
    const afterGst = amountPaise - gstAllocatedPaise;
    const interestAllocatedPaise = afterGst < remInterest ? afterGst : remInterest;
    const principalAllocatedPaise = afterGst - interestAllocatedPaise;

    const interestPlusGst = interestAllocatedPaise + gstAllocatedPaise;
    let emiInterestLedgerId: string | null = null;
    if (interestPlusGst > 0n) {
      emiInterestLedgerId = await this.repo.resolveSystemExpenseLedgerId(tx, params.userId, [
        "EMI Interest",
        "Bank Charges",
        "Other Expenses",
      ]);
      if (!emiInterestLedgerId) {
        throw new LedgerInvariantError(
          "MISSING_EXPENSE_CATEGORY",
          "No expense category available to book EMI interest and GST.",
        );
      }
    }

    const lines: Array<{
      ledgerAccountId: string;
      direction: "DEBIT" | "CREDIT";
      amountPaise: bigint;
    }> = [];

    if (principalAllocatedPaise > 0n) {
      lines.push({
        ledgerAccountId: plan.principalLedgerAcctId,
        direction: "DEBIT",
        amountPaise: principalAllocatedPaise,
      });
    }

    if (emiInterestLedgerId && interestPlusGst > 0n) {
      lines.push({
        ledgerAccountId: emiInterestLedgerId,
        direction: "DEBIT",
        amountPaise: interestPlusGst,
      });
    }

    lines.push({
      ledgerAccountId: settlementLedgerAccountId,
      direction: "CREDIT",
      amountPaise,
    });

    const targetPayments = allPayments.filter((p) => p.emiInstallmentId === target.id);
    const nextSequence = targetPayments.reduce((max, p) => Math.max(max, p.paymentSequence), 0) + 1;
    const isFullInstallment = amountPaise === remTotal && target.paidTotalPaise === 0n;
    const description = isFullInstallment
      ? `${plan.title} - Installment #${target.installmentNo}/${plan.tenureMonths}`
      : `${plan.title} - Installment #${target.installmentNo}/${plan.tenureMonths} (Payment #${nextSequence})`;

    const entry = await this.ledgerService.postEntryInTx(tx, {
      userId: params.userId,
      kind: "EMI_INSTALLMENT",
      occurredAt: params.occurredAt,
      description,
      merchant: plan.merchant ?? null,
      notes: params.notes ?? null,
      referenceNumber: params.referenceNumber ?? null,
      idempotencyKey: params.idempotencyKey ?? null,
      lines,
    });

    const createdPayment = await this.repo.createInstallmentPayment(tx, {
      userId: params.userId,
      emiPlanId: plan.id,
      emiInstallmentId: target.id,
      paymentSequence: nextSequence,
      amountPaise,
      gstAllocatedPaise,
      interestAllocatedPaise,
      principalAllocatedPaise,
      bankAccountId: paymentBankAccountId,
      creditCardId: paymentCreditCardId,
      journalEntryId: entry.id,
      paidAt: params.occurredAt,
    });

    const nextPaidPrincipal = target.paidPrincipalPaise + principalAllocatedPaise;
    const nextPaidInterest = target.paidInterestPaise + interestAllocatedPaise;
    const nextPaidGst = target.paidGstPaise + gstAllocatedPaise;
    const nextPaidTotal = target.paidTotalPaise + amountPaise;
    const isFullySettled = nextPaidTotal === target.totalPaise;

    const updatedInstallment = await tx.emiInstallment.update({
      where: { id: target.id },
      data: {
        paidPrincipalPaise: nextPaidPrincipal,
        paidInterestPaise: nextPaidInterest,
        paidGstPaise: nextPaidGst,
        paidTotalPaise: nextPaidTotal,
        status: isFullySettled ? "POSTED" : "PARTIALLY_PAID",
        journalEntryId: isFullySettled ? entry.id : null,
        postedAt: isFullySettled ? params.occurredAt : null,
      },
    });

    const nextRemainingPrincipal = plan.remainingPrincipalPaise - principalAllocatedPaise;
    const hasMoreOpen =
      !isFullySettled ||
      installments.some(
        (i) =>
          i.installmentNo !== target.installmentNo &&
          (i.status === "SCHEDULED" || i.status === "PARTIALLY_PAID"),
      );
    const nextStatus = nextRemainingPrincipal === 0n && !hasMoreOpen ? "COMPLETED" : "ACTIVE";

    await tx.emiPlan.update({
      where: { id: plan.id },
      data: {
        remainingPrincipalPaise: nextRemainingPrincipal,
        status: nextStatus,
      },
    });

    const refreshed = await this.repo.findById(params.userId, plan.id, tx);
    if (!refreshed) {
      throw new NotFoundError("EMI plan not found after installment payment.");
    }

    return {
      emiPlan: this.serializeDetail(refreshed),
      installment: this.serializeInstallment(updatedInstallment),
      payment: this.serializePayment(createdPayment),
      entry: serializeJournalEntry(entry),
    };
  }

  async postInstallment(
    userId: string,
    emiPlanId: string,
    installmentNo: number,
    input: PostEmiInstallmentInput,
    idempotencyKey?: string,
  ): Promise<{
    emiPlan: SerializedEmiPlanDetail;
    installment: SerializedEmiInstallment;
    payment: SerializedEmiInstallmentPayment;
    entry: SerializedJournalEntry;
    replayed: boolean;
  }> {
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();

    const res = await this.ledgerService.runIdempotent<{
      emiPlan: SerializedEmiPlanDetail;
      installment: SerializedEmiInstallment;
      payment: SerializedEmiInstallmentPayment;
      entry: SerializedJournalEntry;
    }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/emis/${emiPlanId}/installments/${installmentNo}/post`,
      requestBody: input,
      execute: async (tx) => {
        const result = await this.executeInstallmentPaymentInTx(tx, {
          userId,
          emiPlanId,
          installmentNo,
          requestedAmountPaise: null,
          bankAccountId: input.bankAccountId,
          occurredAt,
          notes: input.notes,
          referenceNumber: input.referenceNumber,
          idempotencyKey,
        });

        return {
          statusCode: 201,
          payload: result,
          journalEntryId: result.entry.id,
        };
      },
    });

    return {
      ...res.payload,
      replayed: res.replayed,
    };
  }

  async recordInstallmentPayment(
    userId: string,
    emiPlanId: string,
    installmentNo: number,
    input: RecordInstallmentPaymentInput,
    idempotencyKey?: string,
  ): Promise<{
    emiPlan: SerializedEmiPlanDetail;
    installment: SerializedEmiInstallment;
    payment: SerializedEmiInstallmentPayment;
    entry: SerializedJournalEntry;
    replayed: boolean;
  }> {
    const requestedAmountPaise = parsePositivePaiseString(input.amountPaise);
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();

    const res = await this.ledgerService.runIdempotent<{
      emiPlan: SerializedEmiPlanDetail;
      installment: SerializedEmiInstallment;
      payment: SerializedEmiInstallmentPayment;
      entry: SerializedJournalEntry;
    }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/emis/${emiPlanId}/installments/${installmentNo}/payments`,
      requestBody: input,
      execute: async (tx) => {
        const result = await this.executeInstallmentPaymentInTx(tx, {
          userId,
          emiPlanId,
          installmentNo,
          requestedAmountPaise,
          bankAccountId: input.bankAccountId,
          occurredAt,
          notes: input.notes,
          referenceNumber: input.referenceNumber,
          idempotencyKey,
        });

        return {
          statusCode: 201,
          payload: result,
          journalEntryId: result.entry.id,
        };
      },
    });

    return {
      ...res.payload,
      replayed: res.replayed,
    };
  }

  async forecloseEmi(
    userId: string,
    emiPlanId: string,
    input: ForecloseEmiInput,
    idempotencyKey?: string,
  ): Promise<{
    emiPlan: SerializedEmiPlanDetail;
    entry: SerializedJournalEntry;
    replayed: boolean;
  }> {
    const foreclosureFeePaise = parsePaiseString(input.foreclosureFeePaise);
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();

    const res = await this.ledgerService.runIdempotent<{
      emiPlan: SerializedEmiPlanDetail;
      entry: SerializedJournalEntry;
    }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/emis/${emiPlanId}/foreclose`,
      requestBody: input,
      execute: async (tx) => {
        const meta = await tx.emiPlan.findFirst({
          where: { id: emiPlanId, userId },
          select: { id: true, sourceType: true, creditCardId: true, bankAccountId: true },
        });
        if (!meta) {
          throw new NotFoundError("EMI plan not found.");
        }

        let settlementLedgerAccountId: string;
        let lockedCard = null;

        if (meta.sourceType === "CREDIT_CARD" && !input.bankAccountId) {
          if (!meta.creditCardId) {
            throw new LedgerInvariantError(
              "EMI_MISSING_CARD",
              "Credit card EMI missing card reference.",
            );
          }
          lockedCard = await this.repo.lockCreditCardForUpdate(tx, userId, meta.creditCardId);
          if (!lockedCard) {
            throw new NotFoundError("Credit card not found.");
          }
          if (lockedCard.isArchived) {
            throw new ConflictError(
              "ACCOUNT_ARCHIVED",
              "Archived credit card cannot foreclose EMI onto card balance.",
            );
          }
          settlementLedgerAccountId = lockedCard.ledgerAccountId;
        } else {
          const bankId = input.bankAccountId ?? meta.bankAccountId;
          if (!bankId) {
            throw new ValidationError("A bankAccountId is required to settle foreclosure.");
          }
          const bank = await this.repo.lockBankAccountForUpdate(tx, userId, bankId);
          if (!bank) {
            throw new NotFoundError("Bank account not found.");
          }
          if (bank.isArchived) {
            throw new ConflictError(
              "ACCOUNT_ARCHIVED",
              "Archived bank account cannot fund EMI foreclosure.",
            );
          }
          settlementLedgerAccountId = bank.ledgerAccountId;
        }

        const plan = await this.repo.lockEmiPlanForUpdate(tx, userId, emiPlanId);
        if (!plan) {
          throw new NotFoundError("EMI plan not found.");
        }
        const installments = await this.repo.lockEmiInstallmentsForUpdate(tx, userId, plan.id);
        await this.repo.lockEmiInstallmentPaymentsForUpdate(tx, userId, plan.id);

        if (plan.status !== "ACTIVE") {
          throw new ConflictError(
            "EMI_NOT_ACTIVE",
            `Cannot foreclose an EMI plan with status ${plan.status}.`,
          );
        }
        if (plan.remainingPrincipalPaise <= 0n) {
          throw new ConflictError(
            "EMI_NO_REMAINING_PRINCIPAL",
            "EMI plan has no remaining principal to foreclose.",
          );
        }

        // Option F1: Include accrued unpaid interest & GST from any PARTIALLY_PAID installment;
        // forgive all future SCHEDULED installments' interest & GST.
        const partialInst = installments.find((i) => i.status === "PARTIALLY_PAID");
        const accruedUnpaidInterestPaise = partialInst
          ? partialInst.interestPaise - partialInst.paidInterestPaise
          : 0n;
        const accruedUnpaidGstPaise = partialInst
          ? partialInst.gstPaise - partialInst.paidGstPaise
          : 0n;
        const totalFinancingArrearsPaise = accruedUnpaidInterestPaise + accruedUnpaidGstPaise;

        if (lockedCard) {
          // Moves remainingPrincipalPaise from active EMI liability to card liability (net 0);
          // only accrued financing arrears + foreclosureFeePaise draw additional credit limit.
          const activeEmiPrincipal = await this.repo.getActiveEmiPrincipalForCardInTx(
            tx,
            userId,
            lockedCard.id,
          );
          const currentOutstanding = await this.repo.lockCardOutstandingPaise(
            tx,
            userId,
            lockedCard.ledgerAccountId,
          );
          const additionalCreditNeeded = totalFinancingArrearsPaise + foreclosureFeePaise;
          const rawAvailable =
            lockedCard.creditLimitPaise - currentOutstanding - activeEmiPrincipal;
          const availableCredit = rawAvailable > 0n ? rawAvailable : 0n;
          if (
            additionalCreditNeeded > 0n &&
            currentOutstanding + activeEmiPrincipal + additionalCreditNeeded >
              lockedCard.creditLimitPaise
          ) {
            throw new CreditLimitExceededError(availableCredit, additionalCreditNeeded);
          }
        }

        let emiInterestLedgerId: string | null = null;
        if (totalFinancingArrearsPaise > 0n) {
          emiInterestLedgerId = await this.repo.resolveSystemExpenseLedgerId(tx, userId, [
            "EMI Interest",
            "Bank Charges",
            "Other Expenses",
          ]);
          if (!emiInterestLedgerId) {
            throw new LedgerInvariantError(
              "MISSING_EXPENSE_CATEGORY",
              "No expense category available to book accrued EMI interest and GST.",
            );
          }
        }

        let bankChargesLedgerId: string | null = null;
        if (foreclosureFeePaise > 0n) {
          bankChargesLedgerId = await this.repo.resolveSystemExpenseLedgerId(tx, userId, [
            "Bank Charges",
            "EMI Interest",
            "Other Expenses",
          ]);
          if (!bankChargesLedgerId) {
            throw new LedgerInvariantError(
              "MISSING_EXPENSE_CATEGORY",
              "No expense category available to book foreclosure fee.",
            );
          }
        }

        const totalSettlementPaise =
          plan.remainingPrincipalPaise + totalFinancingArrearsPaise + foreclosureFeePaise;
        const lines: Array<{
          ledgerAccountId: string;
          direction: "DEBIT" | "CREDIT";
          amountPaise: bigint;
        }> = [
          {
            ledgerAccountId: plan.principalLedgerAcctId,
            direction: "DEBIT",
            amountPaise: plan.remainingPrincipalPaise,
          },
        ];

        if (emiInterestLedgerId && totalFinancingArrearsPaise > 0n) {
          lines.push({
            ledgerAccountId: emiInterestLedgerId,
            direction: "DEBIT",
            amountPaise: totalFinancingArrearsPaise,
          });
        }

        if (bankChargesLedgerId && foreclosureFeePaise > 0n) {
          lines.push({
            ledgerAccountId: bankChargesLedgerId,
            direction: "DEBIT",
            amountPaise: foreclosureFeePaise,
          });
        }

        lines.push({
          ledgerAccountId: settlementLedgerAccountId,
          direction: "CREDIT",
          amountPaise: totalSettlementPaise,
        });

        const entry = await this.ledgerService.postEntryInTx(tx, {
          userId,
          kind: "EMI_FORECLOSURE",
          occurredAt,
          description: `EMI foreclosure: ${plan.title}`,
          merchant: plan.merchant ?? null,
          notes: input.notes ?? null,
          referenceNumber: input.referenceNumber ?? null,
          idempotencyKey: idempotencyKey ?? null,
          lines,
        });

        const toForecloseIds = installments
          .filter((i) => i.status === "SCHEDULED" || i.status === "PARTIALLY_PAID")
          .map((i) => i.id);
        if (toForecloseIds.length > 0) {
          await tx.emiInstallment.updateMany({
            where: { id: { in: toForecloseIds }, userId },
            data: { status: "FORECLOSED", journalEntryId: null },
          });
        }

        await tx.emiPlan.update({
          where: { id: plan.id },
          data: {
            status: "FORECLOSED",
            foreclosedPrincipalPaise: plan.remainingPrincipalPaise,
            foreclosedInterestPaise: accruedUnpaidInterestPaise,
            foreclosedGstPaise: accruedUnpaidGstPaise,
            foreclosureFeePaise,
            remainingPrincipalPaise: 0n,
            foreclosureEntryId: entry.id,
            foreclosedAt: occurredAt,
          },
        });

        await tx.auditLog.create({
          data: {
            userId,
            action: "EMI_FORECLOSED",
            entityType: "EmiPlan",
            entityId: plan.id,
            metadata: {
              foreclosureEntryId: entry.id,
              foreclosedPrincipalPaise: paiseToString(plan.remainingPrincipalPaise),
              foreclosedInterestPaise: paiseToString(accruedUnpaidInterestPaise),
              foreclosedGstPaise: paiseToString(accruedUnpaidGstPaise),
              foreclosureFeePaise: paiseToString(foreclosureFeePaise),
              foreclosedInstallmentsCount: toForecloseIds.length,
            },
          },
        });

        const refreshed = await this.repo.findById(userId, plan.id, tx);
        if (!refreshed) {
          throw new NotFoundError("EMI plan not found after foreclosure.");
        }

        return {
          statusCode: 201,
          payload: {
            emiPlan: this.serializeDetail(refreshed),
            entry: serializeJournalEntry(entry),
          },
          journalEntryId: entry.id,
        };
      },
    });

    return {
      ...res.payload,
      replayed: res.replayed,
    };
  }

  /**
   * Pre-reversal lock & guard hook executed BEFORE LedgerService.voidEntry calls postEntryInTx,
   * ensuring canonical lock order EmiPlan -> EmiInstallment -> EmiInstallmentPayment -> LedgerAccount.
   */
  async handlePreReversalInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      originalEntryId: string;
    },
  ): Promise<void> {
    // 1. Protect purchase backing a non-cancelled EMI conversion
    const convertedPlan = await tx.emiPlan.findFirst({
      where: {
        userId: params.userId,
        convertedFromEntryId: params.originalEntryId,
        status: { not: "CANCELLED" },
      },
      select: { id: true },
    });
    if (convertedPlan) {
      throw new ConflictError(
        "HAS_ACTIVE_EMI_CONVERSION",
        "Cannot reverse an expense purchase while an EMI conversion is active. Reverse the EMI conversion entry first.",
      );
    }

    // 2. Initial creation / conversion entry lock & guard
    const initialPlanMeta = await tx.emiPlan.findFirst({
      where: { userId: params.userId, initialEntryId: params.originalEntryId },
      select: { id: true },
    });
    if (initialPlanMeta) {
      const plan = await this.repo.lockEmiPlanForUpdate(tx, params.userId, initialPlanMeta.id);
      if (!plan) {
        return;
      }
      const installments = await this.repo.lockEmiInstallmentsForUpdate(tx, params.userId, plan.id);
      const payments = await this.repo.lockEmiInstallmentPaymentsForUpdate(
        tx,
        params.userId,
        plan.id,
      );
      if (
        plan.status === "FORECLOSED" ||
        installments.some(
          (i) =>
            i.status === "POSTED" || i.status === "PARTIALLY_PAID" || i.status === "FORECLOSED",
        ) ||
        payments.some((p) => p.reversedByEntryId === null)
      ) {
        throw new ConflictError(
          "EMI_HAS_POSTED_INSTALLMENTS",
          "Cannot reverse EMI creation or conversion while installments or payments are active or the plan is foreclosed. Reverse them first.",
        );
      }
      return;
    }

    // 3. Payment / installment entry lock & global LIFO guard
    const paymentMeta = await tx.emiInstallmentPayment.findFirst({
      where: {
        userId: params.userId,
        journalEntryId: params.originalEntryId,
      },
      select: { id: true, emiPlanId: true },
    });
    if (paymentMeta) {
      const plan = await this.repo.lockEmiPlanForUpdate(tx, params.userId, paymentMeta.emiPlanId);
      if (!plan) {
        return;
      }
      const installments = await this.repo.lockEmiInstallmentsForUpdate(tx, params.userId, plan.id);
      const payments = await this.repo.lockEmiInstallmentPaymentsForUpdate(
        tx,
        params.userId,
        plan.id,
      );

      if (plan.status === "FORECLOSED") {
        throw new ConflictError(
          "EMI_ALREADY_FORECLOSED",
          "Cannot reverse an EMI installment payment after foreclosure. Reverse the foreclosure entry first.",
        );
      }

      const instNoById = new Map(installments.map((i) => [i.id, i.installmentNo]));
      const activePayments = payments
        .filter((p) => p.reversedByEntryId === null)
        .sort((a, b) => {
          const instDiff =
            (instNoById.get(a.emiInstallmentId) ?? 0) - (instNoById.get(b.emiInstallmentId) ?? 0);
          return instDiff !== 0 ? instDiff : a.paymentSequence - b.paymentSequence;
        });

      const latestActive = activePayments[activePayments.length - 1];
      if (!latestActive || latestActive.id !== paymentMeta.id) {
        const latestInstNo = latestActive
          ? (instNoById.get(latestActive.emiInstallmentId) ?? "?")
          : "?";
        throw new ConflictError(
          "EMI_REVERSAL_OUT_OF_ORDER",
          `Only the latest active EMI payment (installment #${latestInstNo}, payment #${latestActive?.paymentSequence ?? "?"}) can be reversed (LIFO order).`,
        );
      }
      return;
    }

    // 4. Foreclosure entry lock & guard
    const foreclosedPlanMeta = await tx.emiPlan.findFirst({
      where: { userId: params.userId, foreclosureEntryId: params.originalEntryId },
      select: { id: true },
    });
    if (foreclosedPlanMeta) {
      const plan = await this.repo.lockEmiPlanForUpdate(tx, params.userId, foreclosedPlanMeta.id);
      if (!plan) {
        return;
      }
      await this.repo.lockEmiInstallmentsForUpdate(tx, params.userId, plan.id);
      await this.repo.lockEmiInstallmentPaymentsForUpdate(tx, params.userId, plan.id);

      if (plan.status !== "FORECLOSED" || plan.foreclosedPrincipalPaise === null) {
        throw new ConflictError(
          "INVALID_FORECLOSURE_REVERSAL",
          "EMI plan is not in FORECLOSED state.",
        );
      }
    }
  }

  /**
   * Post-entry reversal state updater registered with LedgerService.voidEntry inside the same DB transaction.
   * Domain row locks and ordering validations were already executed in handlePreReversalInTx.
   */
  async handleEntryReversalInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      originalEntryId: string;
      reversalEntryId: string;
    },
  ): Promise<void> {
    // 1. Reversing initial creation / conversion
    const initialPlanMeta = await tx.emiPlan.findFirst({
      where: {
        userId: params.userId,
        initialEntryId: params.originalEntryId,
      },
      select: { id: true },
    });
    if (initialPlanMeta) {
      const plan = await this.repo.lockEmiPlanForUpdate(tx, params.userId, initialPlanMeta.id);
      if (!plan) {
        return;
      }
      await tx.emiInstallment.updateMany({
        where: { emiPlanId: plan.id, userId: params.userId },
        data: { status: "CANCELLED", journalEntryId: null, postedAt: null },
      });

      await tx.emiPlan.update({
        where: { id: plan.id },
        data: {
          status: "CANCELLED",
          remainingPrincipalPaise: 0n,
        },
      });
      return;
    }

    // 2. Reversing an EmiInstallmentPayment entry
    const targetPayment = await tx.emiInstallmentPayment.findFirst({
      where: {
        userId: params.userId,
        journalEntryId: params.originalEntryId,
      },
    });
    if (targetPayment) {
      const plan = await this.repo.lockEmiPlanForUpdate(tx, params.userId, targetPayment.emiPlanId);
      if (!plan) {
        return;
      }
      const installments = await this.repo.lockEmiInstallmentsForUpdate(tx, params.userId, plan.id);
      const targetInst = installments.find((i) => i.id === targetPayment.emiInstallmentId);
      if (!targetInst) {
        throw new NotFoundError("Installment for reversed EMI payment not found.");
      }

      await tx.emiInstallmentPayment.update({
        where: { id: targetPayment.id },
        data: { reversedByEntryId: params.reversalEntryId },
      });

      const nextPaidGst = targetInst.paidGstPaise - targetPayment.gstAllocatedPaise;
      const nextPaidInterest = targetInst.paidInterestPaise - targetPayment.interestAllocatedPaise;
      const nextPaidPrincipal =
        targetInst.paidPrincipalPaise - targetPayment.principalAllocatedPaise;
      const nextPaidTotal = targetInst.paidTotalPaise - targetPayment.amountPaise;
      const nextInstStatus = nextPaidTotal === 0n ? "SCHEDULED" : "PARTIALLY_PAID";

      await tx.emiInstallment.update({
        where: { id: targetInst.id },
        data: {
          paidGstPaise: nextPaidGst,
          paidInterestPaise: nextPaidInterest,
          paidPrincipalPaise: nextPaidPrincipal,
          paidTotalPaise: nextPaidTotal,
          status: nextInstStatus,
          journalEntryId: null,
          postedAt: null,
        },
      });

      await tx.emiPlan.update({
        where: { id: plan.id },
        data: {
          status: "ACTIVE",
          remainingPrincipalPaise:
            plan.remainingPrincipalPaise + targetPayment.principalAllocatedPaise,
        },
      });
      return;
    }

    // 3. Reversing an EmiPlan foreclosureEntryId
    const foreclosedPlanMeta = await tx.emiPlan.findFirst({
      where: {
        userId: params.userId,
        foreclosureEntryId: params.originalEntryId,
      },
      select: { id: true },
    });
    if (foreclosedPlanMeta) {
      const plan = await this.repo.lockEmiPlanForUpdate(tx, params.userId, foreclosedPlanMeta.id);
      if (!plan) {
        return;
      }
      const installments = await this.repo.lockEmiInstallmentsForUpdate(tx, params.userId, plan.id);

      const restoredPrincipal = plan.foreclosedPrincipalPaise;
      if (plan.status !== "FORECLOSED" || restoredPrincipal === null) {
        throw new ConflictError(
          "INVALID_FORECLOSURE_REVERSAL",
          "EMI plan is not in FORECLOSED state.",
        );
      }

      const foreclosedInsts = installments.filter((i) => i.status === "FORECLOSED");
      const toPartiallyPaidIds = foreclosedInsts
        .filter((i) => i.paidTotalPaise > 0n)
        .map((i) => i.id);
      const toScheduledIds = foreclosedInsts
        .filter((i) => i.paidTotalPaise === 0n)
        .map((i) => i.id);

      if (toPartiallyPaidIds.length > 0) {
        await tx.emiInstallment.updateMany({
          where: { id: { in: toPartiallyPaidIds }, userId: params.userId },
          data: { status: "PARTIALLY_PAID", journalEntryId: null },
        });
      }
      if (toScheduledIds.length > 0) {
        await tx.emiInstallment.updateMany({
          where: { id: { in: toScheduledIds }, userId: params.userId },
          data: { status: "SCHEDULED", journalEntryId: null },
        });
      }

      await tx.emiPlan.update({
        where: { id: plan.id },
        data: {
          status: "ACTIVE",
          remainingPrincipalPaise: restoredPrincipal,
          foreclosedPrincipalPaise: null,
          foreclosedInterestPaise: null,
          foreclosedGstPaise: null,
          foreclosureFeePaise: null,
          foreclosureEntryId: null,
          foreclosedAt: null,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: params.userId,
          action: "EMI_FORECLOSURE_REVERSED",
          entityType: "EmiPlan",
          entityId: plan.id,
          metadata: {
            reversalEntryId: params.reversalEntryId,
            restoredPrincipalPaise: paiseToString(restoredPrincipal),
            restoredInstallmentsCount: foreclosedInsts.length,
          },
        },
      });
    }
  }
}
