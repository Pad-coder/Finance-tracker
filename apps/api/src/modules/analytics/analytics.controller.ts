import type { Request, Response } from "express";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  BudgetsAnalyticsQuery,
  CashFlowAnalyticsQuery,
  CategoriesAnalyticsQuery,
  CreateNetWorthSnapshotInput,
  DashboardQuery,
  ExpenseAnalyticsQuery,
  IncomeAnalyticsQuery,
  NetWorthHistoryQuery,
} from "./analytics.schema.js";
import { AnalyticsService } from "./analytics.service.js";

export class AnalyticsController {
  constructor(private readonly service: AnalyticsService) {}

  dashboard = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as DashboardQuery;
    const result = await this.service.getDashboardAnalytics(userId, query);
    sendSuccess(res, result, 200);
  };

  income = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as IncomeAnalyticsQuery;
    const result = await this.service.getIncomeAnalytics(userId, query);
    sendSuccess(res, result, 200);
  };

  expenses = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ExpenseAnalyticsQuery;
    const result = await this.service.getExpenseAnalytics(userId, query);
    sendSuccess(res, result, 200);
  };

  cashFlow = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as CashFlowAnalyticsQuery;
    const result = await this.service.getCashFlowAnalytics(userId, query);
    sendSuccess(res, result, 200);
  };

  categories = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as CategoriesAnalyticsQuery;
    const result = await this.service.getCategoryAnalytics(userId, query);
    sendSuccess(res, result.items, 200, {
      period: result.period,
      kind: result.kind,
      currency: result.currency,
      totalNetPaise: result.totalNetPaise,
      pagination: result.pagination,
    });
  };

  budgets = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as BudgetsAnalyticsQuery;
    const result = await this.service.getBudgetAnalytics(userId, query);
    sendSuccess(res, result, 200);
  };

  netWorth = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.getNetWorthSummary(userId);
    sendSuccess(res, result, 200);
  };

  netWorthHistory = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as NetWorthHistoryQuery;
    const result = await this.service.getNetWorthHistory(userId, query);
    sendSuccess(res, result, 200);
  };

  createSnapshots = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CreateNetWorthSnapshotInput;
    const result = await this.service.generateNetWorthSnapshots(userId, body);
    sendSuccess(res, result, 200);
  };
}
