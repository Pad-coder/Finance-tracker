import type { PrismaClient } from "@prisma/client";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type pg from "pg";
import type { AppEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { createRequireAuth } from "./middleware/auth.js";
import { createErrorHandler } from "./middleware/error-handler.js";
import { AccountsController } from "./modules/accounts/accounts.controller.js";
import { createAccountsRouter } from "./modules/accounts/accounts.routes.js";
import { AccountsService } from "./modules/accounts/accounts.service.js";
import { AnalyticsController } from "./modules/analytics/analytics.controller.js";
import { AnalyticsRepository } from "./modules/analytics/analytics.repository.js";
import { createAnalyticsRouter } from "./modules/analytics/analytics.routes.js";
import { AnalyticsService } from "./modules/analytics/analytics.service.js";
import { AuthController } from "./modules/auth/auth.controller.js";
import { AuthRepository } from "./modules/auth/auth.repository.js";
import { createAuthRouter } from "./modules/auth/auth.routes.js";
import { AuthService } from "./modules/auth/auth.service.js";
import { CategoriesController } from "./modules/categories/categories.controller.js";
import { createCategoriesRouter } from "./modules/categories/categories.routes.js";
import { CategoriesService } from "./modules/categories/categories.service.js";
import { BudgetsController } from "./modules/budgets/budgets.controller.js";
import { BudgetsRepository } from "./modules/budgets/budgets.repository.js";
import { createBudgetsRouter } from "./modules/budgets/budgets.routes.js";
import { BudgetsService } from "./modules/budgets/budgets.service.js";
import { CreditCardsController } from "./modules/credit-cards/credit-cards.controller.js";
import { CreditCardsRepository } from "./modules/credit-cards/credit-cards.repository.js";
import { createCreditCardsRouter } from "./modules/credit-cards/credit-cards.routes.js";
import { CreditCardsService } from "./modules/credit-cards/credit-cards.service.js";
import { EmiController } from "./modules/emis/emis.controller.js";
import { EmiRepository } from "./modules/emis/emis.repository.js";
import { createEmisRouter } from "./modules/emis/emis.routes.js";
import { EmiService } from "./modules/emis/emis.service.js";
import { ImportsController } from "./modules/imports/imports.controller.js";
import { ImportsRepository } from "./modules/imports/imports.repository.js";
import { createImportsRouter } from "./modules/imports/imports.routes.js";
import { ImportsService } from "./modules/imports/imports.service.js";
import { LedgerController } from "./modules/ledger/ledger.controller.js";
import { LedgerRepository } from "./modules/ledger/ledger.repository.js";
import { createLedgerRouter, createTransactionRouter } from "./modules/ledger/ledger.routes.js";
import { LedgerService } from "./modules/ledger/ledger.service.js";
import { NoopLocalNotificationDispatcher } from "./modules/reminders/notification-dispatcher.js";
import { RemindersController } from "./modules/reminders/reminders.controller.js";
import { RemindersRepository } from "./modules/reminders/reminders.repository.js";
import { createRemindersRouter } from "./modules/reminders/reminders.routes.js";
import { RemindersService } from "./modules/reminders/reminders.service.js";
import { SavingsGoalsController } from "./modules/savings-goals/savings-goals.controller.js";
import { createSavingsGoalsRouter } from "./modules/savings-goals/savings-goals.routes.js";
import { SavingsGoalsService } from "./modules/savings-goals/savings-goals.service.js";
import { SubscriptionsController } from "./modules/subscriptions/subscriptions.controller.js";
import { SubscriptionsRepository } from "./modules/subscriptions/subscriptions.repository.js";
import { createSubscriptionsRouter } from "./modules/subscriptions/subscriptions.routes.js";
import { SubscriptionsService } from "./modules/subscriptions/subscriptions.service.js";
import { SyncController } from "./modules/sync/sync.controller.js";
import { SyncRepository } from "./modules/sync/sync.repository.js";
import { createSyncRouter } from "./modules/sync/sync.routes.js";
import { SyncService } from "./modules/sync/sync.service.js";

export interface AppOptions {
  prisma: PrismaClient;
  pool?: pg.Pool;
  env: AppEnv;
  authRateLimitMax?: number;
  importsRateLimitMax?: number;
}

export function createApp(options: AppOptions): Express {
  const { prisma, pool, env } = options;
  const logger = createLogger(env.NODE_ENV);
  const app = express();

  app.disable("x-powered-by");
  if (env.NODE_ENV === "production") {
    // Behind Render / Railway / Fly HTTPS reverse proxies, trust the first proxy hop
    // so express-rate-limit identifies individual clients accurately.
    app.set("trust proxy", 1);
  }
  app.use(helmet());

  const allowedOrigins = env.CORS_ALLOWED_ORIGINS.split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        // Mobile native requests often have no Origin header
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: false,
    }),
  );

  const defaultJsonParser = express.json({ limit: "100kb" });
  app.use((req, res, next) => {
    // Allow dedicated 2 MB JSON parser strictly on CSV preview/commit endpoints
    if (req.path === "/api/v1/imports/csv/preview" || req.path === "/api/v1/imports/csv/commit") {
      next();
      return;
    }
    defaultJsonParser(req, res, next);
  });

  // Public health check
  const handleHealth = async (_req: express.Request, res: express.Response): Promise<void> => {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({
      success: true,
      data: {
        status: "ok",
        database: "connected",
        timestamp: new Date().toISOString(),
      },
    });
  };
  app.get("/health", handleHealth);
  app.get("/api/v1/health", handleHealth);

  // Composition root
  const requireAuth = createRequireAuth(prisma, env.JWT_ACCESS_SECRET);

  const authRepo = new AuthRepository(prisma);
  const authService = new AuthService(authRepo, {
    jwtAccessSecret: env.JWT_ACCESS_SECRET,
    jwtAccessTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
    refreshTokenTtlDays: env.REFRESH_TOKEN_TTL_DAYS,
  });
  const authController = new AuthController(authService);

  const ledgerRepo = new LedgerRepository(prisma);
  const ledgerService = new LedgerService(prisma, ledgerRepo);
  const ledgerController = new LedgerController(ledgerService);

  const accountsService = new AccountsService(prisma, ledgerService);
  const accountsController = new AccountsController(accountsService);

  const categoriesService = new CategoriesService(prisma, ledgerService);
  const categoriesController = new CategoriesController(categoriesService);

  const savingsGoalsService = new SavingsGoalsService(prisma, ledgerService);
  const savingsGoalsController = new SavingsGoalsController(savingsGoalsService);

  const budgetsRepo = new BudgetsRepository(prisma);
  const budgetsService = new BudgetsService(prisma, budgetsRepo, ledgerService);
  const budgetsController = new BudgetsController(budgetsService);

  const creditCardsRepo = new CreditCardsRepository(prisma);
  const creditCardsService = new CreditCardsService(prisma, creditCardsRepo, ledgerService);
  const creditCardsController = new CreditCardsController(creditCardsService);

  const emiRepo = new EmiRepository(prisma);
  const emiService = new EmiService(prisma, emiRepo, ledgerService, creditCardsService);
  const emiController = new EmiController(emiService);

  const subscriptionsRepo = new SubscriptionsRepository(prisma);
  const subscriptionsService = new SubscriptionsService(
    prisma,
    subscriptionsRepo,
    ledgerService,
    creditCardsService,
  );
  const subscriptionsController = new SubscriptionsController(subscriptionsService);

  const remindersRepo = new RemindersRepository(prisma);
  const remindersService = new RemindersService(
    prisma,
    remindersRepo,
    new NoopLocalNotificationDispatcher(),
    ledgerService,
  );
  const remindersController = new RemindersController(remindersService);

  const analyticsRepo = new AnalyticsRepository(prisma, pool);
  const analyticsService = new AnalyticsService(analyticsRepo, budgetsService);
  const analyticsController = new AnalyticsController(analyticsService);

  const syncRepo = new SyncRepository(prisma);
  const syncService = new SyncService(syncRepo);
  const syncController = new SyncController(syncService);

  const importsRepo = new ImportsRepository(prisma);
  const importsService = new ImportsService(prisma, importsRepo, ledgerService, creditCardsService);
  const importsController = new ImportsController(importsService);

  ledgerService.registerPreReversalHandler(async (tx, params) => {
    await emiService.handlePreReversalInTx(tx, params);
    await subscriptionsService.handlePreReversalInTx(tx, params);
  });

  ledgerService.registerReversalSideEffectHandler(async (tx, params) => {
    await emiService.handleEntryReversalInTx(tx, params);
    await subscriptionsService.handleEntryReversalInTx(tx, params);
  });

  ledgerService.registerReversalSideEffectHandler(async (tx, params) => {
    await creditCardsService.handleEntryReversalInTx(tx, params);
  });

  // Register after credit cards, EMIs & subscriptions update their states in the reversal TX
  ledgerService.registerReversalSideEffectHandler(async (tx, params) => {
    await remindersService.handleEntryReversalInTx(tx, params);
  });

  app.use("/api/v1/auth", createAuthRouter(authController, requireAuth, options.authRateLimitMax));
  app.use("/api/v1/accounts", createAccountsRouter(accountsController, requireAuth));
  app.use("/api/v1/credit-cards", createCreditCardsRouter(creditCardsController, requireAuth));
  app.use("/api/v1/emis", createEmisRouter(emiController, requireAuth));
  app.use("/api/v1/subscriptions", createSubscriptionsRouter(subscriptionsController, requireAuth));
  app.use("/api/v1/reminders", createRemindersRouter(remindersController, requireAuth));
  app.use("/api/v1/analytics", createAnalyticsRouter(analyticsController, requireAuth));
  app.use("/api/v1/sync", createSyncRouter(syncController, requireAuth));
  app.use(
    "/api/v1/imports",
    createImportsRouter(importsController, requireAuth, options.importsRateLimitMax),
  );
  app.use("/api/v1/categories", createCategoriesRouter(categoriesController, requireAuth));
  app.use("/api/v1/budgets", createBudgetsRouter(budgetsController, requireAuth));
  app.use("/api/v1/savings-goals", createSavingsGoalsRouter(savingsGoalsController, requireAuth));
  app.use("/api/v1/transactions", createTransactionRouter(ledgerController, requireAuth));
  app.use("/api/v1/ledger", createLedgerRouter(ledgerController, requireAuth));

  // 404 fallback
  app.use((_req, res) => {
    res.status(404).json({
      success: false,
      error: {
        code: "ROUTE_NOT_FOUND",
        message: "Endpoint not found.",
      },
    });
  });

  app.use(createErrorHandler(logger));

  return app;
}
