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
  approveDiscoveredCardSchema,
  confirmCandidateSchema,
  csvCommitSchema,
  csvPreviewSchema,
  editCandidateSchema,
  linkCandidateSchema,
  linkDiscoveredCardSchema,
  listBatchesQuerySchema,
  listCandidatesQuerySchema,
  listCategoryRulesQuerySchema,
  listDiscoveredCardsQuerySchema,
  purgePendingCandidatesSchema,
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
  // Register /candidates/pending BEFORE /candidates/:id so "pending" never hits uuidParamSchema
  router.delete(
    "/candidates/pending",
    validateBody(purgePendingCandidatesSchema),
    controller.purgePendingCandidates,
  );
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

  router.get(
    "/discovered-cards",
    validateQuery(listDiscoveredCardsQuerySchema),
    controller.listDiscoveredCards,
  );
  router.post(
    "/discovered-cards/:id/approve",
    validateParams(uuidParamSchema),
    validateBody(approveDiscoveredCardSchema),
    controller.approveDiscoveredCard,
  );
  router.post(
    "/discovered-cards/:id/link",
    validateParams(uuidParamSchema),
    validateBody(linkDiscoveredCardSchema),
    controller.linkDiscoveredCard,
  );
  router.post(
    "/discovered-cards/:id/ignore",
    validateParams(uuidParamSchema),
    controller.ignoreDiscoveredCard,
  );

  router.get(
    "/category-rules",
    validateQuery(listCategoryRulesQuerySchema),
    controller.listCategoryRules,
  );
  router.delete(
    "/category-rules/:id",
    validateParams(uuidParamSchema),
    controller.deleteCategoryRule,
  );

  return router;
}
