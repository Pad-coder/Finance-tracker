import { Router, type RequestHandler } from "express";
import { validateBody, validateQuery } from "../../middleware/validate.js";
import { AnalyticsController } from "./analytics.controller.js";
import {
  budgetsAnalyticsQuerySchema,
  cashFlowQuerySchema,
  categoriesAnalyticsQuerySchema,
  createNetWorthSnapshotSchema,
  dashboardQuerySchema,
  expensesQuerySchema,
  incomeQuerySchema,
  netWorthHistoryQuerySchema,
} from "./analytics.schema.js";

export function createAnalyticsRouter(
  controller: AnalyticsController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/dashboard", validateQuery(dashboardQuerySchema), controller.dashboard);
  router.get("/income", validateQuery(incomeQuerySchema), controller.income);
  router.get("/expenses", validateQuery(expensesQuerySchema), controller.expenses);
  router.get("/cash-flow", validateQuery(cashFlowQuerySchema), controller.cashFlow);
  router.get("/categories", validateQuery(categoriesAnalyticsQuerySchema), controller.categories);
  router.get("/budgets", validateQuery(budgetsAnalyticsQuerySchema), controller.budgets);
  router.get("/net-worth", controller.netWorth);
  router.get(
    "/net-worth/history",
    validateQuery(netWorthHistoryQuerySchema),
    controller.netWorthHistory,
  );
  router.post(
    "/net-worth/snapshots",
    validateBody(createNetWorthSnapshotSchema),
    controller.createSnapshots,
  );

  return router;
}
