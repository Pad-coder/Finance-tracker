import type { Request, Response } from "express";
import { readIdempotencyKey } from "../../common/utils/idempotency.js";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  CreateAllocationInput,
  CreateSavingsGoalInput,
  ListSavingsGoalsQuery,
  UpdateSavingsGoalInput,
} from "./savings-goals.schema.js";
import { SavingsGoalsService } from "./savings-goals.service.js";

export class SavingsGoalsController {
  constructor(private readonly service: SavingsGoalsService) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListSavingsGoalsQuery;
    const result = await this.service.listGoals(userId, query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.getGoalById(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  create = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CreateSavingsGoalInput;
    const result = await this.service.createGoal(userId, body, readIdempotencyKey(req));
    sendSuccess(res, result.goal, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as UpdateSavingsGoalInput;
    const result = await this.service.updateGoal(userId, String(req.params.id), body);
    sendSuccess(res, result, 200);
  };

  archive = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.archiveGoal(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  allocate = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CreateAllocationInput;
    const result = await this.service.recordAllocation(
      userId,
      String(req.params.id),
      body,
      readIdempotencyKey(req),
    );
    sendSuccess(res, result.goal, result.replayed ? 200 : 201, { replayed: result.replayed });
  };
}
