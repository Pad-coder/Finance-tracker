import express, { Router, type RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import { getAuthPrincipal } from "../../middleware/auth.js";
import {
  uuidParamSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.js";
import { ImportsController } from "./imports.controller.js";
import {
  confirmCandidateSchema,
  csvCommitSchema,
  csvPreviewSchema,
  editCandidateSchema,
  linkCandidateSchema,
  listBatchesQuerySchema,
  listCandidatesQuerySchema,
  rejectCandidateSchema,
  smsBatchIngestSchema,
} from "./imports.schema.js";

export function createImportsRouter(
  controller: ImportsController,
  requireAuth: RequestHandler,
  importsRateLimitMax = 30,
): Router {
  const router = Router();
  router.use(requireAuth);

  // Per-user rate limiter (30 requests/minute) for imports
  const importsLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: importsRateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      try {
        return getAuthPrincipal(req).userId;
      } catch {
        return req.ip ?? "unknown";
      }
    },
    message: {
      success: false,
      error: {
        code: "RATE_LIMIT_EXCEEDED",
        message: "Too many import requests. Please wait a minute and try again.",
      },
    },
  });

  router.use(importsLimiter);

  // Dedicated 2 MB JSON limit scoped strictly to CSV preview & commit routes
  const csvJsonParser = express.json({ limit: "2mb" });

  router.post("/sms/batch", validateBody(smsBatchIngestSchema), controller.ingestSmsBatch);
  router.post("/csv/preview", csvJsonParser, validateBody(csvPreviewSchema), controller.previewCsv);
  router.post("/csv/commit", csvJsonParser, validateBody(csvCommitSchema), controller.commitCsv);

  router.get("/batches", validateQuery(listBatchesQuerySchema), controller.listBatches);
  router.get("/batches/:id", validateParams(uuidParamSchema), controller.getBatchById);

  router.get("/candidates", validateQuery(listCandidatesQuerySchema), controller.listCandidates);
  router.patch(
    "/candidates/:id",
    validateParams(uuidParamSchema),
    validateBody(editCandidateSchema),
    controller.editCandidate,
  );
  router.post(
    "/candidates/:id/confirm",
    validateParams(uuidParamSchema),
    validateBody(confirmCandidateSchema),
    controller.confirmCandidate,
  );
  router.post(
    "/candidates/:id/link",
    validateParams(uuidParamSchema),
    validateBody(linkCandidateSchema),
    controller.linkCandidate,
  );
  router.post(
    "/candidates/:id/reject",
    validateParams(uuidParamSchema),
    validateBody(rejectCandidateSchema),
    controller.rejectCandidate,
  );

  return router;
}
