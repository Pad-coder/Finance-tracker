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
import { EmiRepository, type EmiPlanWithDetails } from "./emis.repository.js";
import type {
  CreateEmiInput,
  ForecloseEmiInput,
  ListEmisQuery,
  PostEmiInstallmentInput,
} from "./emis.schema.js";
import type {
  SerializedEmiInstallment,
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
    return {
      id: inst.id,
      installmentNo: inst.installmentNo,
      dueDate: inst.dueDate.toISOString().slice(0, 10),
      principalPaise: paiseToString(inst.principalPaise),
      interestPaise: paiseToString(inst.interestPaise),
      gstPaise: paiseToString(inst.gstPaise),
      totalPaise: paiseToString(inst.totalPaise),
      status: inst.status,
      journalEntryId: inst.journalEntryId,
      postedAt: inst.postedAt ? inst.postedAt.toISOString() : null,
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
      } else if (inst.status === "SCHEDULED") {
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

  async postInstallment(
    userId: string,
    emiPlanId: string,
    installmentNo: number,
    input: PostEmiInstallmentInput,
    idempotencyKey?: string,
  ): Promise<{
    emiPlan: SerializedEmiPlanDetail;
    installment: SerializedEmiInstallment;
    entry: SerializedJournalEntry;
    replayed: boolean;
  }> {
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();

    const res = await this.ledgerService.runIdempotent<{
      emiPlan: SerializedEmiPlanDetail;
      installment: SerializedEmiInstallment;
      entry: SerializedJournalEntry;
    }>({
      userId,
      idempotencyKey,
      method: "POST",
      path: `/api/v1/emis/${emiPlanId}/installments/${installmentNo}/post`,
      requestBody: input,
      execute: async (tx) => {
        // Non-locking discovery so lock order CreditCard -> BankAccount -> EmiPlan -> EmiInstallment holds cleanly
        const meta = await tx.emiPlan.findFirst({
          where: { id: emiPlanId, userId },
          select: { id: true, sourceType: true, creditCardId: true, bankAccountId: true },
        });
        if (!meta) {
          throw new NotFoundError("EMI plan not found.");
        }

        if (meta.sourceType === "CREDIT_CARD" && input.bankAccountId) {
          throw new ValidationError(
            "bankAccountId override is not valid when posting a CREDIT_CARD EMI installment.",
          );
        }

        let settlementLedgerAccountId: string;
        if (meta.sourceType === "CREDIT_CARD") {
          if (!meta.creditCardId) {
            throw new LedgerInvariantError(
              "EMI_MISSING_CARD",
              "Credit card EMI missing card reference.",
            );
          }
          const card = await this.repo.lockCreditCardForUpdate(tx, userId, meta.creditCardId);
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
        } else {
          const bankId = input.bankAccountId ?? meta.bankAccountId;
          if (!bankId) {
            throw new LedgerInvariantError(
              "EMI_MISSING_BANK",
              "Bank loan EMI missing bank reference.",
            );
          }
          const bank = await this.repo.lockBankAccountForUpdate(tx, userId, bankId);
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
        }

        const plan = await this.repo.lockEmiPlanForUpdate(tx, userId, emiPlanId);
        if (!plan) {
          throw new NotFoundError("EMI plan not found.");
        }
        const installments = await this.repo.lockEmiInstallmentsForUpdate(tx, userId, plan.id);

        if (plan.status !== "ACTIVE") {
          throw new ConflictError(
            "EMI_NOT_ACTIVE",
            `Cannot post installments for an EMI plan with status ${plan.status}.`,
          );
        }

        const target = installments.find((i) => i.installmentNo === installmentNo);
        if (!target) {
          throw new NotFoundError(`Installment #${installmentNo} not found on this EMI plan.`);
        }
        if (target.status === "POSTED") {
          throw new ConflictError(
            "INSTALLMENT_ALREADY_POSTED",
            `Installment #${installmentNo} has already been posted.`,
          );
        }
        if (target.status !== "SCHEDULED") {
          throw new ConflictError(
            "INSTALLMENT_NOT_SCHEDULED",
            `Installment #${installmentNo} has status ${target.status} and cannot be posted.`,
          );
        }

        const firstScheduled = installments.find((i) => i.status === "SCHEDULED");
        if (!firstScheduled || firstScheduled.installmentNo !== target.installmentNo) {
          throw new ConflictError(
            "EMI_INSTALLMENT_OUT_OF_ORDER",
            `Installments must be posted sequentially. Next expected installment is #${firstScheduled?.installmentNo ?? "?"}.`,
          );
        }

        const interestPlusGst = target.interestPaise + target.gstPaise;
        let emiInterestLedgerId: string | null = null;
        if (interestPlusGst > 0n) {
          emiInterestLedgerId = await this.repo.resolveSystemExpenseLedgerId(tx, userId, [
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
        }> = [
          {
            ledgerAccountId: plan.principalLedgerAcctId,
            direction: "DEBIT",
            amountPaise: target.principalPaise,
          },
        ];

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
          amountPaise: target.totalPaise,
        });

        const entry = await this.ledgerService.postEntryInTx(tx, {
          userId,
          kind: "EMI_INSTALLMENT",
          occurredAt,
          description: `${plan.title} - Installment #${target.installmentNo}/${plan.tenureMonths}`,
          merchant: plan.merchant ?? null,
          notes: input.notes ?? null,
          referenceNumber: input.referenceNumber ?? null,
          idempotencyKey: idempotencyKey ?? null,
          lines,
        });

        const updatedInstallment = await tx.emiInstallment.update({
          where: { id: target.id },
          data: {
            status: "POSTED",
            journalEntryId: entry.id,
            postedAt: occurredAt,
          },
        });

        const nextRemainingPrincipal = plan.remainingPrincipalPaise - target.principalPaise;
        const hasMoreScheduled = installments.some(
          (i) => i.installmentNo !== target.installmentNo && i.status === "SCHEDULED",
        );
        const nextStatus =
          nextRemainingPrincipal === 0n && !hasMoreScheduled ? "COMPLETED" : "ACTIVE";

        await tx.emiPlan.update({
          where: { id: plan.id },
          data: {
            remainingPrincipalPaise: nextRemainingPrincipal,
            status: nextStatus,
          },
        });

        const refreshed = await this.repo.findById(userId, plan.id, tx);
        if (!refreshed) {
          throw new NotFoundError("EMI plan not found after installment posting.");
        }

        return {
          statusCode: 201,
          payload: {
            emiPlan: this.serializeDetail(refreshed),
            installment: this.serializeInstallment(updatedInstallment),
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

        if (lockedCard) {
          // Moves remainingPrincipalPaise from active EMI liability to card liability (net 0);
          // only foreclosureFeePaise consumes additional credit limit.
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
          const rawAvailable =
            lockedCard.creditLimitPaise - currentOutstanding - activeEmiPrincipal;
          const availableCredit = rawAvailable > 0n ? rawAvailable : 0n;
          if (
            foreclosureFeePaise > 0n &&
            currentOutstanding + activeEmiPrincipal + foreclosureFeePaise >
              lockedCard.creditLimitPaise
          ) {
            throw new CreditLimitExceededError(availableCredit, foreclosureFeePaise);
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

        const totalSettlementPaise = plan.remainingPrincipalPaise + foreclosureFeePaise;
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

        const scheduledIds = installments.filter((i) => i.status === "SCHEDULED").map((i) => i.id);
        if (scheduledIds.length > 0) {
          await tx.emiInstallment.updateMany({
            where: { id: { in: scheduledIds }, userId },
            data: { status: "FORECLOSED" },
          });
        }

        await tx.emiPlan.update({
          where: { id: plan.id },
          data: {
            status: "FORECLOSED",
            foreclosedPrincipalPaise: plan.remainingPrincipalPaise,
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
              foreclosureFeePaise: paiseToString(foreclosureFeePaise),
              foreclosedInstallmentsCount: scheduledIds.length,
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
   * Side-effect handler registered with LedgerService.voidEntry inside the same database transaction.
   * Enforces:
   * 1. Converted card purchase cannot be reversed while EMI is active.
   * 2. Initial EMI creation/conversion cannot be reversed if installments are posted or foreclosed.
   * 3. Posted installments can only be reversed in strict LIFO order, and never after foreclosure.
   * 4. Foreclosure reversal restores the EMI plan from FORECLOSED back to ACTIVE.
   */
  async handleEntryReversalInTx(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      originalEntryId: string;
      reversalEntryId: string;
    },
  ): Promise<void> {
    // 1. Protect purchase that currently backs a non-cancelled EMI conversion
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

    // 2. Check if reversing an EmiPlan's initialEntryId (creation/conversion)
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
      const installments = await this.repo.lockEmiInstallmentsForUpdate(tx, params.userId, plan.id);
      if (
        plan.status === "FORECLOSED" ||
        installments.some((i) => i.status === "POSTED" || i.status === "FORECLOSED")
      ) {
        throw new ConflictError(
          "EMI_HAS_POSTED_INSTALLMENTS",
          "Cannot reverse EMI creation or conversion while installments are posted or the plan is foreclosed. Reverse them first.",
        );
      }

      await tx.emiInstallment.updateMany({
        where: { emiPlanId: plan.id, userId: params.userId },
        data: { status: "CANCELLED" },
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

    // 3. Check if reversing a posted EmiInstallment's journalEntryId
    const postedInstMeta = await tx.emiInstallment.findFirst({
      where: {
        userId: params.userId,
        journalEntryId: params.originalEntryId,
      },
      select: { id: true, emiPlanId: true, installmentNo: true },
    });
    if (postedInstMeta) {
      const plan = await this.repo.lockEmiPlanForUpdate(
        tx,
        params.userId,
        postedInstMeta.emiPlanId,
      );
      if (!plan) {
        return;
      }
      const installments = await this.repo.lockEmiInstallmentsForUpdate(tx, params.userId, plan.id);

      if (plan.status === "FORECLOSED") {
        throw new ConflictError(
          "EMI_ALREADY_FORECLOSED",
          "Cannot reverse an EMI installment after foreclosure. Reverse the foreclosure entry first.",
        );
      }

      const postedInstallments = installments.filter((i) => i.status === "POSTED");
      const highestPosted = postedInstallments[postedInstallments.length - 1];
      if (!highestPosted || highestPosted.id !== postedInstMeta.id) {
        throw new ConflictError(
          "EMI_REVERSAL_OUT_OF_ORDER",
          `Only the latest posted EMI installment (#${highestPosted?.installmentNo ?? "?"}) can be reversed (LIFO order).`,
        );
      }

      await tx.emiInstallment.update({
        where: { id: highestPosted.id },
        data: {
          status: "SCHEDULED",
          journalEntryId: null,
          postedAt: null,
        },
      });

      await tx.emiPlan.update({
        where: { id: plan.id },
        data: {
          status: "ACTIVE",
          remainingPrincipalPaise: plan.remainingPrincipalPaise + highestPosted.principalPaise,
        },
      });
      return;
    }

    // 4. Check if reversing an EmiPlan's foreclosureEntryId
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

      const foreclosedIds = installments.filter((i) => i.status === "FORECLOSED").map((i) => i.id);
      if (foreclosedIds.length > 0) {
        await tx.emiInstallment.updateMany({
          where: { id: { in: foreclosedIds }, userId: params.userId },
          data: { status: "SCHEDULED" },
        });
      }

      await tx.emiPlan.update({
        where: { id: plan.id },
        data: {
          status: "ACTIVE",
          remainingPrincipalPaise: restoredPrincipal,
          foreclosedPrincipalPaise: null,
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
            restoredInstallmentsCount: foreclosedIds.length,
          },
        },
      });
    }
  }
}
