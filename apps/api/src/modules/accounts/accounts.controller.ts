import type { Request, Response } from "express";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  CreateAccountInput,
  ListAccountsQuery,
  UpdateAccountInput,
} from "./accounts.schema.js";
import { AccountsService } from "./accounts.service.js";

export class AccountsController {
  constructor(private readonly accountsService: AccountsService) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListAccountsQuery;
    const result = await this.accountsService.listAccounts(userId, query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const id = String(req.params.id);
    const result = await this.accountsService.getAccountById(userId, id);
    sendSuccess(res, result, 200);
  };

  create = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CreateAccountInput;
    const rawKey = req.headers["idempotency-key"];
    const idempotencyKey =
      typeof rawKey === "string" && rawKey.trim().length > 0 ? rawKey.trim() : undefined;
    const result = await this.accountsService.createAccount(userId, body, idempotencyKey);
    sendSuccess(res, result.account, result.replayed ? 200 : 201, {
      replayed: result.replayed,
    });
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const id = String(req.params.id);
    const body = req.body as UpdateAccountInput;
    const result = await this.accountsService.updateAccount(userId, id, body);
    sendSuccess(res, result, 200);
  };

  archive = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const id = String(req.params.id);
    const result = await this.accountsService.archiveAccount(userId, id);
    sendSuccess(res, result, 200);
  };
}
