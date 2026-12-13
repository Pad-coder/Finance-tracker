import { Router, type RequestHandler } from "express";
import {
  uuidParamSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.js";
import { SavingsGoalsController } from "./savings-goals.controller.js";
import {
  createAllocationSchema,
  createSavingsGoalSchema,
  listSavingsGoalsQuerySchema,
  updateSavingsGoalSchema,
} from "./savings-goals.schema.js";

export function createSavingsGoalsRouter(
  controller: SavingsGoalsController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/", validateQuery(listSavingsGoalsQuerySchema), controller.list);
  router.get("/:id", validateParams(uuidParamSchema), controller.getById);
  router.post("/", validateBody(createSavingsGoalSchema), controller.create);
  router.patch(
    "/:id",
    validateParams(uuidParamSchema),
    validateBody(updateSavingsGoalSchema),
    controller.update,
  );
  router.delete("/:id", validateParams(uuidParamSchema), controller.archive);
  router.post(
    "/:id/allocations",
    validateParams(uuidParamSchema),
    validateBody(createAllocationSchema),
    controller.allocate,
  );

  return router;
}
