import type { PrismaClient, User } from "@prisma/client";
import {
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_INCOME_CATEGORIES,
  SYSTEM_EQUITY_ACCOUNTS,
} from "@rupee-ledger/shared";

export interface CreateUserWithDefaultsInput {
  fullName: string;
  email: string;
  passwordHash: string;
  refreshTokenHash: string;
  expiresAt: Date;
  deviceName?: string;
  devicePlatform?: string;
  userAgent?: string;
}

export interface SessionRecord {
  id: string;
  userId: string;
  refreshTokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export class AuthRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findUserByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async findUserById(userId: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id: userId } });
  }

  async registerUserWithDefaults(
    input: CreateUserWithDefaultsInput,
  ): Promise<{ user: User; sessionId: string }> {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          fullName: input.fullName,
          email: input.email,
          passwordHash: input.passwordHash,
          currency: "INR",
          timezone: "Asia/Kolkata",
        },
      });

      // Seed system EQUITY ledger accounts
      await tx.ledgerAccount.createMany({
        data: [
          {
            userId: user.id,
            name: SYSTEM_EQUITY_ACCOUNTS.OPENING_BALANCE,
            type: "EQUITY",
            isSystem: true,
            systemCode: "OPENING_BALANCE_EQUITY",
          },
          {
            userId: user.id,
            name: SYSTEM_EQUITY_ACCOUNTS.RECONCILIATION_ADJUSTMENT,
            type: "EQUITY",
            isSystem: true,
            systemCode: "RECONCILIATION_ADJUSTMENT_EQUITY",
          },
        ],
      });

      // Seed default EXPENSE categories + backing EXPENSE ledger accounts
      for (const name of DEFAULT_EXPENSE_CATEGORIES) {
        const ledgerAccount = await tx.ledgerAccount.create({
          data: {
            userId: user.id,
            name: `Expense: ${name}`,
            type: "EXPENSE",
            isSystem: true,
          },
        });
        await tx.category.create({
          data: {
            userId: user.id,
            ledgerAccountId: ledgerAccount.id,
            name,
            kind: "EXPENSE",
            isSystem: true,
          },
        });
      }

      // Seed default INCOME categories + backing INCOME ledger accounts
      for (const name of DEFAULT_INCOME_CATEGORIES) {
        const ledgerAccount = await tx.ledgerAccount.create({
          data: {
            userId: user.id,
            name: `Income: ${name}`,
            type: "INCOME",
            isSystem: true,
          },
        });
        await tx.category.create({
          data: {
            userId: user.id,
            ledgerAccountId: ledgerAccount.id,
            name,
            kind: "INCOME",
            isSystem: true,
          },
        });
      }

      const session = await tx.session.create({
        data: {
          userId: user.id,
          refreshTokenHash: input.refreshTokenHash,
          expiresAt: input.expiresAt,
          deviceName: input.deviceName,
          devicePlatform: input.devicePlatform,
          userAgent: input.userAgent,
        },
      });

      return { user, sessionId: session.id };
    });
  }

  async createSession(input: {
    userId: string;
    refreshTokenHash: string;
    expiresAt: Date;
    deviceName?: string;
    devicePlatform?: string;
    userAgent?: string;
  }): Promise<{ id: string }> {
    return this.prisma.session.create({
      data: {
        userId: input.userId,
        refreshTokenHash: input.refreshTokenHash,
        expiresAt: input.expiresAt,
        deviceName: input.deviceName,
        devicePlatform: input.devicePlatform,
        userAgent: input.userAgent,
      },
      select: { id: true },
    });
  }

  async rotateRefreshToken(input: {
    presentedTokenHash: string;
    newRefreshTokenHash: string;
    newExpiresAt: Date;
  }): Promise<
    | { status: "ROTATED"; sessionId: string; userId: string }
    | { status: "REUSE_DETECTED"; sessionId: string; userId: string }
    | { status: "INVALID" }
    | { status: "REVOKED_OR_EXPIRED" }
  > {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<SessionRecord[]>`
        SELECT id, "userId", "refreshTokenHash", "expiresAt", "revokedAt"
        FROM "Session"
        WHERE "refreshTokenHash" = ${input.presentedTokenHash}
        FOR UPDATE
      `;

      const session = lockedRows[0];
      if (session) {
        if (session.revokedAt !== null || session.expiresAt <= new Date()) {
          return { status: "REVOKED_OR_EXPIRED" };
        }

        await tx.refreshTokenHistory.create({
          data: {
            userId: session.userId,
            sessionId: session.id,
            tokenHash: input.presentedTokenHash,
          },
        });

        await tx.session.update({
          where: { id: session.id },
          data: {
            refreshTokenHash: input.newRefreshTokenHash,
            expiresAt: input.newExpiresAt,
            lastUsedAt: new Date(),
          },
        });

        return { status: "ROTATED", sessionId: session.id, userId: session.userId };
      }

      // Check whether this token was already rotated (reuse detection)
      const historical = await tx.refreshTokenHistory.findUnique({
        where: { tokenHash: input.presentedTokenHash },
        select: { sessionId: true, userId: true },
      });

      if (historical) {
        await tx.session.updateMany({
          where: {
            id: historical.sessionId,
            userId: historical.userId,
            revokedAt: null,
          },
          data: {
            revokedAt: new Date(),
            revokedReason: "REFRESH_TOKEN_REUSE_DETECTED",
          },
        });

        await tx.auditLog.create({
          data: {
            userId: historical.userId,
            action: "SESSION_REVOKED_TOKEN_REUSE",
            entityType: "Session",
            entityId: historical.sessionId,
            reason: "Previously rotated refresh token was replayed.",
          },
        });

        return {
          status: "REUSE_DETECTED",
          sessionId: historical.sessionId,
          userId: historical.userId,
        };
      }

      return { status: "INVALID" };
    });
  }

  async revokeSession(userId: string, sessionId: string, reason = "USER_LOGOUT"): Promise<void> {
    await this.prisma.session.updateMany({
      where: {
        id: sessionId,
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
        revokedReason: reason,
      },
    });
  }

  async revokeAllSessions(userId: string, reason = "USER_LOGOUT_ALL"): Promise<number> {
    const result = await this.prisma.session.updateMany({
      where: {
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
        revokedReason: reason,
      },
    });
    return result.count;
  }
}
