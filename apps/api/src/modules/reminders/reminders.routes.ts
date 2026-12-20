import { Router, type RequestHandler } from "express";
import {
  uuidParamSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.js";
import { RemindersController } from "./reminders.controller.js";
import {
  ackCancellationEventsSchema,
  createReminderSchema,
  listCancellationEventsQuerySchema,
  listRemindersQuerySchema,
  snoozeReminderSchema,
  syncRemindersSchema,
  updateReminderSchema,
} from "./reminders.schema.js";

export function createRemindersRouter(
  controller: RemindersController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  // Static routes must precede /:id UUID routes
  router.post("/sync", validateBody(syncRemindersSchema), controller.sync);
  router.get(
    "/cancellations",
    validateQuery(listCancellationEventsQuerySchema),
    controller.listCancellations,
  );
  router.post(
    "/cancellations/ack",
    validateBody(ackCancellationEventsSchema),
    controller.ackCancellations,
  );

  router.get("/", validateQuery(listRemindersQuerySchema), controller.list);
  router.post("/", validateBody(createReminderSchema), controller.create);
  router.get("/:id", validateParams(uuidParamSchema), controller.getById);
  router.patch(
    "/:id",
    validateParams(uuidParamSchema),
    validateBody(updateReminderSchema),
    controller.update,
  );
  router.post("/:id/complete", validateParams(uuidParamSchema), controller.complete);
  router.post("/:id/dismiss", validateParams(uuidParamSchema), controller.dismiss);
  router.post("/:id/cancel", validateParams(uuidParamSchema), controller.cancel);
  router.post(
    "/:id/snooze",
    validateParams(uuidParamSchema),
    validateBody(snoozeReminderSchema),
    controller.snooze,
  );

  return router;
}
