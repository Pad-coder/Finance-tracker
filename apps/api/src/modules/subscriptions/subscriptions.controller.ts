import type { Request, Response } from "express";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  CreateSubscriptionInput,
  ListSubscriptionsQuery,
  RecordSubscriptionPaymentInput,
  UpdateSubscriptionInput,
} from "./subscriptions.schema.js";
import { SubscriptionsService } from "./subscriptions.service.js";

function readIdempotencyKey(req: Request): string | undefined {
  const raw = req.headers["idempotency-key"];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
}

export class SubscriptionsController {
  constructor(private readonly service: SubscriptionsService) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListSubscriptionsQuery;
    const result = await this.service.listSubscriptions(userId, query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.getSubscriptionById(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  create = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CreateSubscriptionInput;
    const result = await this.service.createSubscription(userId, body);
    sendSuccess(res, result, 201);
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as UpdateSubscriptionInput;
    const result = await this.service.updateSubscription(userId, String(req.params.id), body);
    sendSuccess(res, result, 200);
  };

  pause = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.pauseSubscription(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  cancel = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.cancelSubscription(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  recordPayment = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as RecordSubscriptionPaymentInput;
    const result = await this.service.recordPayment(
      userId,
      String(req.params.id),
      body,
      readIdempotencyKey(req),
    );
    sendSuccess(res, result, result.replayed ? 200 : 201, { replayed: result.replayed });
  };
}
