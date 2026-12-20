import type { Request, Response } from "express";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type { SyncPullQuery } from "./sync.schema.js";
import { SyncService } from "./sync.service.js";

export class SyncController {
  constructor(private readonly service: SyncService) {}

  pull = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as SyncPullQuery;
    const result = await this.service.pull(userId, query);
    sendSuccess(res, result, 200);
  };
}
