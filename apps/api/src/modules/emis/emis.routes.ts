import { Router, type RequestHandler } from "express";
import {
  uuidParamSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.js";
import { EmiController } from "./emis.controller.js";
import {
  createEmiSchema,
  emiInstallmentParamsSchema,
  forecloseEmiSchema,
  listEmisQuerySchema,
  postEmiInstallmentSchema,
} from "./emis.schema.js";

export function createEmisRouter(controller: EmiController, requireAuth: RequestHandler): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/", validateQuery(listEmisQuerySchema), controller.list);
  router.get("/:id", validateParams(uuidParamSchema), controller.getById);
  router.post("/", validateBody(createEmiSchema), controller.create);

  router.post(
    "/:id/installments/:installmentNo/post",
    validateParams(emiInstallmentParamsSchema),
    validateBody(postEmiInstallmentSchema),
    controller.postInstallment,
  );
  router.post(
    "/:id/foreclose",
    validateParams(uuidParamSchema),
    validateBody(forecloseEmiSchema),
    controller.foreclose,
  );

  return router;
}
