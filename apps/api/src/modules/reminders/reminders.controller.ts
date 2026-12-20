import type { Request, Response } from "express";
import { readIdempotencyKey } from "../../common/utils/idempotency.js";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  AckCancellationEventsInput,
  CreateReminderInput,
  ListCancellationEventsQuery,
  ListRemindersQuery,
  SnoozeReminderInput,
  SyncRemindersInput,
  UpdateReminderInput,
} from "./reminders.schema.js";
import { RemindersService } from "./reminders.service.js";

export class RemindersController {
  constructor(private readonly service: RemindersService) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListRemindersQuery;
    const result = await this.service.listReminders(userId, query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.getReminderById(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  create = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CreateReminderInput;
    const result = await this.service.createReminder(userId, body, readIdempotencyKey(req));
    sendSuccess(res, result.reminder, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  sync = async (req: Request, res: Response): Promise<void> => {
    const { userId, sessionId } = getAuthPrincipal(req);
    const body = req.body as SyncRemindersInput;
    const result = await this.service.syncReminders(userId, sessionId, body);
    sendSuccess(res, result, 200);
  };

  listCancellations = async (req: Request, res: Response): Promise<void> => {
    const { userId, sessionId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListCancellationEventsQuery;
    const result = await this.service.listCancellationEvents(userId, sessionId, query);
    sendSuccess(res, result, 200);
  };

  ackCancellations = async (req: Request, res: Response): Promise<void> => {
    const { userId, sessionId } = getAuthPrincipal(req);
    const body = req.body as AckCancellationEventsInput;
    const result = await this.service.ackCancellationEvents(userId, sessionId, body);
    sendSuccess(res, result, 200);
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as UpdateReminderInput;
    const result = await this.service.updateReminder(userId, String(req.params.id), body);
    sendSuccess(res, result, 200);
  };

  complete = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.completeReminder(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  dismiss = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.dismissReminder(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  cancel = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.cancelReminder(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  snooze = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as SnoozeReminderInput;
    const result = await this.service.snoozeReminder(userId, String(req.params.id), body);
    sendSuccess(res, result, 200);
  };
}
