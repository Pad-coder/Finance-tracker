import { Router, type RequestHandler } from "express";
import {
  uuidParamSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.js";
import { CategoriesController } from "./categories.controller.js";
import {
  createCategorySchema,
  listCategoriesQuerySchema,
  updateCategorySchema,
} from "./categories.schema.js";

export function createCategoriesRouter(
  controller: CategoriesController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/", validateQuery(listCategoriesQuerySchema), controller.list);
  router.get("/:id", validateParams(uuidParamSchema), controller.getById);
  router.post("/", validateBody(createCategorySchema), controller.create);
  router.patch(
    "/:id",
    validateParams(uuidParamSchema),
    validateBody(updateCategorySchema),
    controller.update,
  );
  router.delete("/:id", validateParams(uuidParamSchema), controller.archive);

  return router;
}
