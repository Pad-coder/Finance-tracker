import { Router, type RequestHandler } from "express";
import {
  uuidParamSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.js";
import { SubscriptionsController } from "./subscriptions.controller.js";
import {
  createSubscriptionSchema,
  listSubscriptionsQuerySchema,
  recordSubscriptionPaymentSchema,
  updateSubscriptionSchema,
} from "./subscriptions.schema.js";

export function createSubscriptionsRouter(
  controller: SubscriptionsController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/", validateQuery(listSubscriptionsQuerySchema), controller.list);
  router.get("/:id", validateParams(uuidParamSchema), controller.getById);
  router.post("/", validateBody(createSubscriptionSchema), controller.create);
  router.patch(
    "/:id",
    validateParams(uuidParamSchema),
    validateBody(updateSubscriptionSchema),
    controller.update,
  );
  router.post("/:id/pause", validateParams(uuidParamSchema), controller.pause);
  router.post("/:id/cancel", validateParams(uuidParamSchema), controller.cancel);
  router.post(
    "/:id/record-payment",
    validateParams(uuidParamSchema),
    validateBody(recordSubscriptionPaymentSchema),
    controller.recordPayment,
  );

  return router;
}
