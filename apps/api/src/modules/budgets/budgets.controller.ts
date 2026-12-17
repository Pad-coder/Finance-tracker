import type { Request, Response } from "express";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  BudgetSummaryQuery,
  CreateBudgetInput,
  ListBudgetsQuery,
  UpdateBudgetInput,
} from "./budgets.schema.js";
import { BudgetsService } from "./budgets.service.js";

function readIdempotencyKey(req: Request): string | undefined {
  const raw = req.headers["idempotency-key"];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
}

export class BudgetsController {
  constructor(private readonly service: BudgetsService) {}

  create = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CreateBudgetInput;
    const result = await this.service.createBudget(userId, body, readIdempotencyKey(req));
    sendSuccess(res, result.budget, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  list = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListBudgetsQuery;
    const result = await this.service.listBudgets(userId, query);
    sendSuccess(res, result.items, 200, {
      monthKey: result.monthKey,
      pagination: result.pagination,
    });
  };

  summaryAll = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as BudgetSummaryQuery;
    const result = await this.service.getMonthlySummary(userId, query);
    sendSuccess(res, result, 200);
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.getBudgetById(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  summaryById = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.getSingleBudgetSummary(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as UpdateBudgetInput;
    const result = await this.service.updateBudget(userId, String(req.params.id), body);
    sendSuccess(res, result, 200);
  };

  archive = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.archiveBudget(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };
}
