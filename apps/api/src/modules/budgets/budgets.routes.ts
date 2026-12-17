import { Router, type RequestHandler } from "express";
import {
  uuidParamSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.js";
import { BudgetsController } from "./budgets.controller.js";
import {
  budgetSummaryQuerySchema,
  createBudgetSchema,
  listBudgetsQuerySchema,
  updateBudgetSchema,
} from "./budgets.schema.js";

export function createBudgetsRouter(
  controller: BudgetsController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  // Static /summary route must precede /:id UUID routes
  router.get("/summary", validateQuery(budgetSummaryQuerySchema), controller.summaryAll);
  router.get("/", validateQuery(listBudgetsQuerySchema), controller.list);
  router.post("/", validateBody(createBudgetSchema), controller.create);

  router.get("/:id", validateParams(uuidParamSchema), controller.getById);
  router.get("/:id/summary", validateParams(uuidParamSchema), controller.summaryById);
  router.patch(
    "/:id",
    validateParams(uuidParamSchema),
    validateBody(updateBudgetSchema),
    controller.update,
  );
  router.delete("/:id", validateParams(uuidParamSchema), controller.archive);

  return router;
}
