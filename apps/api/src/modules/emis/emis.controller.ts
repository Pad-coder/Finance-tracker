import type { Request, Response } from "express";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  CreateEmiInput,
  ForecloseEmiInput,
  ListEmisQuery,
  PostEmiInstallmentInput,
} from "./emis.schema.js";
import { EmiService } from "./emis.service.js";

function readIdempotencyKey(req: Request): string | undefined {
  const raw = req.headers["idempotency-key"];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
}

export class EmiController {
  constructor(private readonly service: EmiService) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListEmisQuery;
    const result = await this.service.listEmiPlans(userId, query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.getEmiPlanById(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  create = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CreateEmiInput;
    const result = await this.service.createEmiPlan(userId, body, readIdempotencyKey(req));
    sendSuccess(res, result.emiPlan, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  postInstallment = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const emiId = String(req.params.id);
    const installmentNo = Number(req.params.installmentNo);
    const body = req.body as PostEmiInstallmentInput;
    const result = await this.service.postInstallment(
      userId,
      emiId,
      installmentNo,
      body,
      readIdempotencyKey(req),
    );
    sendSuccess(res, result, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  foreclose = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as ForecloseEmiInput;
    const result = await this.service.forecloseEmi(
      userId,
      String(req.params.id),
      body,
      readIdempotencyKey(req),
    );
    sendSuccess(res, result, result.replayed ? 200 : 201, { replayed: result.replayed });
  };
}
