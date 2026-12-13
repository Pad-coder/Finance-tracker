import { Router, type RequestHandler } from "express";
import {
  uuidParamSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.js";
import { AccountsController } from "./accounts.controller.js";
import {
  createAccountSchema,
  listAccountsQuerySchema,
  updateAccountSchema,
} from "./accounts.schema.js";

export function createAccountsRouter(
  controller: AccountsController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/", validateQuery(listAccountsQuerySchema), controller.list);
  router.get("/:id", validateParams(uuidParamSchema), controller.getById);
  router.post("/", validateBody(createAccountSchema), controller.create);
  router.patch(
    "/:id",
    validateParams(uuidParamSchema),
    validateBody(updateAccountSchema),
    controller.update,
  );
  router.delete("/:id", validateParams(uuidParamSchema), controller.archive);

  return router;
}
