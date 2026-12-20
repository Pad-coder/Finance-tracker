import { Router, type RequestHandler } from "express";
import { validateQuery } from "../../middleware/validate.js";
import { SyncController } from "./sync.controller.js";
import { syncPullQuerySchema } from "./sync.schema.js";

export function createSyncRouter(controller: SyncController, requireAuth: RequestHandler): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/pull", validateQuery(syncPullQuerySchema), controller.pull);

  return router;
}
