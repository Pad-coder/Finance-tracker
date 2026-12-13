import type { BankAccount, LedgerAccount, PrismaClient } from "@prisma/client";
import {
  formatIstDateString,
  paiseToString,
  parseCalendarDateString,
  parsePaiseString,
  toIstCalendarDate,
} from "@rupee-ledger/shared";
import { ConflictError, NotFoundError } from "../../common/errors/app-error.js";
import { LedgerService } from "../ledger/ledger.service.js";
import type {
  CreateAccountInput,
  ListAccountsQuery,
  UpdateAccountInput,
} from "./accounts.schema.js";

export interface SerializedAccount {
  id: string;
  ledgerAccountId: string;
  accountType: string;
  bankName: string;
  nickname: string;
  last4: string | null;
  openingDate: string;
  currency: string;
  isDefault: boolean;
  includeInNetWorth: boolean;
  isArchived: boolean;
  balancePaise: string;
  cachedBalancePaise: string;
  balanceVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

export class AccountsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly ledgerService: LedgerService,
  ) {}

  private serializeAccount(
    account: BankAccount & { ledgerAccount: LedgerAccount },
    computedBalancePaise: bigint,
  ): SerializedAccount {
    return {
      id: account.id,
      ledgerAccountId: account.ledgerAccountId,
      accountType: account.accountType,
      bankName: account.bankName,
      nickname: account.nickname,
      last4: account.last4,
      openingDate: account.openingDate.toISOString().slice(0, 10),
      currency: account.currency,
      isDefault: account.isDefault,
      includeInNetWorth: account.includeInNetWorth,
      isArchived: account.isArchived,
      balancePaise: paiseToString(computedBalancePaise),
      cachedBalancePaise: paiseToString(account.ledgerAccount.cachedBalancePaise),
      balanceVerified: computedBalancePaise === account.ledgerAccount.cachedBalancePaise,
      createdAt: account.createdAt.toISOString(),
      updatedAt: account.updatedAt.toISOString(),
    };
  }

  private async computeLedgerBalancesMap(
    userId: string,
    ledgerAccountIds: string[],
  ): Promise<Map<string, bigint>> {
    if (ledgerAccountIds.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.$queryRaw<
      Array<{ ledgerAccountId: string; netBalance: bigint }>
    >`
      SELECT
        "ledgerAccountId",
        COALESCE(
          SUM(CASE WHEN direction = 'DEBIT' THEN "amountPaise" ELSE -"amountPaise" END),
          0
        )::bigint AS "netBalance"
      FROM "JournalLine"
      WHERE "userId" = ${userId}::uuid
        AND "ledgerAccountId" = ANY(${ledgerAccountIds}::uuid[])
      GROUP BY "ledgerAccountId"
    `;
    return new Map(rows.map((r) => [r.ledgerAccountId, r.netBalance]));
  }

  async listAccounts(userId: string, query: ListAccountsQuery) {
    const where = {
      userId,
      ...(query.includeArchived ? {} : { isArchived: false }),
    };
    const skip = (query.page - 1) * query.limit;

    const [accounts, total] = await Promise.all([
      this.prisma.bankAccount.findMany({
        where,
        include: { ledgerAccount: true },
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
        skip,
        take: query.limit,
      }),
      this.prisma.bankAccount.count({ where }),
    ]);

    const balanceMap = await this.computeLedgerBalancesMap(
      userId,
      accounts.map((a) => a.ledgerAccountId),
    );

    return {
      items: accounts.map((a) => this.serializeAccount(a, balanceMap.get(a.ledgerAccountId) ?? 0n)),
      pagination: { page: query.page, limit: query.limit, total },
    };
  }

  async getAccountById(userId: string, accountId: string): Promise<SerializedAccount> {
    const account = await this.prisma.bankAccount.findFirst({
      where: { id: accountId, userId },
      include: { ledgerAccount: true },
    });
    if (!account) {
      throw new NotFoundError("Account not found.");
    }

    const balanceMap = await this.computeLedgerBalancesMap(userId, [account.ledgerAccountId]);
    return this.serializeAccount(account, balanceMap.get(account.ledgerAccountId) ?? 0n);
  }

  async createAccount(
    userId: string,
    input: CreateAccountInput,
    idempotencyKey?: string,
  ): Promise<{ account: SerializedAccount; replayed: boolean }> {
    const openingDate = input.openingDate
      ? parseCalendarDateString(input.openingDate)
      : toIstCalendarDate(new Date());

    const openingBalancePaise = input.openingBalancePaise
      ? parsePaiseString(input.openingBalancePaise)
      : 0n;

    const res = await this.ledgerService.runIdempotent<SerializedAccount>({
      userId,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/accounts",
      requestBody: input,
      execute: async (tx) => {
        if (input.isDefault) {
          await tx.bankAccount.updateMany({
            where: { userId, isDefault: true },
            data: { isDefault: false },
          });
        }

        const ledgerAccount = await tx.ledgerAccount.create({
          data: {
            userId,
            name: `${input.bankName} - ${input.nickname}`,
            type: "ASSET",
            isSystem: false,
          },
        });

        const account = await tx.bankAccount.create({
          data: {
            userId,
            ledgerAccountId: ledgerAccount.id,
            accountType: input.accountType,
            bankName: input.bankName,
            nickname: input.nickname,
            last4: input.last4 ?? null,
            openingDate,
            currency: "INR",
            isDefault: input.isDefault ?? false,
            includeInNetWorth: input.includeInNetWorth ?? true,
          },
          include: { ledgerAccount: true },
        });

        let openingEntryId: string | undefined;
        if (openingBalancePaise > 0n) {
          const openingEntry = await this.ledgerService.recordOpeningBalanceInTx(tx, {
            userId,
            bankLedgerAccountId: ledgerAccount.id,
            amountPaise: openingBalancePaise,
            openingDate,
            accountNickname: input.nickname,
            idempotencyKey,
          });
          openingEntryId = openingEntry.id;
        }

        const refreshedLedger = await tx.ledgerAccount.findFirstOrThrow({
          where: { id: ledgerAccount.id, userId },
        });

        return {
          statusCode: 201,
          payload: this.serializeAccount(
            { ...account, ledgerAccount: refreshedLedger },
            openingBalancePaise,
          ),
          journalEntryId: openingEntryId,
        };
      },
    });

    return { account: res.payload, replayed: res.replayed };
  }

  async updateAccount(
    userId: string,
    accountId: string,
    input: UpdateAccountInput,
  ): Promise<SerializedAccount> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.bankAccount.findFirst({
        where: { id: accountId, userId },
        include: { ledgerAccount: true },
      });
      if (!existing) {
        throw new NotFoundError("Account not found.");
      }

      if (input.isDefault === true) {
        await tx.bankAccount.updateMany({
          where: { userId, isDefault: true, id: { not: accountId } },
          data: { isDefault: false },
        });
      }

      const nextBankName = input.bankName ?? existing.bankName;
      const nextNickname = input.nickname ?? existing.nickname;

      if (input.bankName !== undefined || input.nickname !== undefined) {
        await tx.ledgerAccount.update({
          where: { id: existing.ledgerAccountId },
          data: { name: `${nextBankName} - ${nextNickname}` },
        });
      }

      return tx.bankAccount.update({
        where: { id: existing.id },
        data: {
          ...(input.accountType !== undefined ? { accountType: input.accountType } : {}),
          ...(input.bankName !== undefined ? { bankName: input.bankName } : {}),
          ...(input.nickname !== undefined ? { nickname: input.nickname } : {}),
          ...(input.last4 !== undefined ? { last4: input.last4 } : {}),
          ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
          ...(input.includeInNetWorth !== undefined
            ? { includeInNetWorth: input.includeInNetWorth }
            : {}),
        },
        include: { ledgerAccount: true },
      });
    });

    const balanceMap = await this.computeLedgerBalancesMap(userId, [updated.ledgerAccountId]);
    return this.serializeAccount(updated, balanceMap.get(updated.ledgerAccountId) ?? 0n);
  }

  async archiveAccount(userId: string, accountId: string): Promise<SerializedAccount> {
    const archived = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.bankAccount.findFirst({
        where: { id: accountId, userId },
        include: { ledgerAccount: true },
      });
      if (!existing) {
        throw new NotFoundError("Account not found.");
      }
      if (existing.isArchived) {
        throw new ConflictError("ALREADY_ARCHIVED", "Account is already archived.");
      }

      await tx.ledgerAccount.update({
        where: { id: existing.ledgerAccountId },
        data: { isArchived: true },
      });

      const updated = await tx.bankAccount.update({
        where: { id: existing.id },
        data: { isArchived: true, isDefault: false },
        include: { ledgerAccount: true },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: "ACCOUNT_ARCHIVED",
          entityType: "BankAccount",
          entityId: existing.id,
          metadata: { archivedAtIst: formatIstDateString(new Date()) },
        },
      });

      return updated;
    });

    const balanceMap = await this.computeLedgerBalancesMap(userId, [archived.ledgerAccountId]);
    return this.serializeAccount(archived, balanceMap.get(archived.ledgerAccountId) ?? 0n);
  }
}
