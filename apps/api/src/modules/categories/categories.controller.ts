import type { Request, Response } from "express";
import { readIdempotencyKey } from "../../common/utils/idempotency.js";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  CreateCategoryInput,
  ListCategoriesQuery,
  UpdateCategoryInput,
} from "./categories.schema.js";
import { CategoriesService } from "./categories.service.js";

export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListCategoriesQuery;
    const result = await this.categoriesService.listCategories(userId, query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const id = String(req.params.id);
    const result = await this.categoriesService.getCategoryById(userId, id);
    sendSuccess(res, result, 200);
  };

  create = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CreateCategoryInput;
    const result = await this.categoriesService.createCategory(
      userId,
      body,
      readIdempotencyKey(req),
    );
    sendSuccess(res, result.category, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const id = String(req.params.id);
    const body = req.body as UpdateCategoryInput;
    const result = await this.categoriesService.updateCategory(userId, id, body);
    sendSuccess(res, result, 200);
  };

  archive = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const id = String(req.params.id);
    const result = await this.categoriesService.archiveCategory(userId, id);
    sendSuccess(res, result, 200);
  };
}
