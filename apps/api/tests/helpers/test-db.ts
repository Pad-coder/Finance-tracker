import "dotenv/config";
import type { Express } from "express";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { loadEnv } from "../../src/config/env.js";
import { createDatabase, type DatabaseHandle } from "../../src/database/prisma.js";

export interface TestContext {
  db: DatabaseHandle;
  app: Express;
}

export function createTestContext(): TestContext {
  const testDbUrl =
    process.env.TEST_DATABASE_URL ??
    "postgresql://rupee:rupee_dev_password@localhost:5432/rupee_ledger_test?schema=public";

  const env = loadEnv({
    NODE_ENV: "test",
    DATABASE_URL: testDbUrl,
    JWT_ACCESS_SECRET: "test-secret-key-at-least-32-characters-long-2026",
    JWT_ACCESS_TTL_SECONDS: "900",
    REFRESH_TOKEN_TTL_DAYS: "30",
    CORS_ALLOWED_ORIGINS: "http://localhost:8081",
  });

  const db = createDatabase(env.DATABASE_URL);
  const app = createApp({
    prisma: db.prisma,
    pool: db.pool,
    env,
    authRateLimitMax: 1000,
  });

  return { db, app };
}

export async function cleanTestDatabase(db: DatabaseHandle): Promise<void> {
  await db.pool.query(`
    TRUNCATE TABLE
      "AuditLog",
      "IdempotencyRecord",
      "MerchantCategoryRule",
      "DiscoveredCardCandidate",
      "ImportCandidate",
      "ImportBatch",
      "NetWorthSnapshot",
      "ReminderDeviceCursor",
      "Reminder",
      "SubscriptionPayment",
      "Subscription",
      "EmiInstallmentPayment",
      "EmiInstallment",
      "EmiPlan",
      "Budget",
      "StatementCreditAllocation",
      "StatementPaymentAllocation",
      "CreditCardStatementLine",
      "CreditCardStatement",
      "CreditCard",
      "JournalLine",
      "JournalEntry",
      "SavingsGoalAllocation",
      "SavingsGoal",
      "BankAccount",
      "Category",
      "LedgerAccount",
      "RefreshTokenHistory",
      "Session",
      "User"
    RESTART IDENTITY CASCADE;
  `);
}

export async function registerTestUser(
  app: Express,
  params: { fullName: string; email: string; password?: string },
) {
  const res = await request(app)
    .post("/api/v1/auth/register")
    .send({
      fullName: params.fullName,
      email: params.email,
      password: params.password ?? "StrongPass123",
      deviceName: "Pixel 8 Test",
      devicePlatform: "android",
    });

  if (res.status !== 201) {
    throw new Error(`Failed to register test user: ${res.status} ${JSON.stringify(res.body)}`);
  }

  return res.body.data as {
    user: { id: string; fullName: string; email: string };
    accessToken: string;
    refreshToken: string;
    sessionId: string;
  };
}
