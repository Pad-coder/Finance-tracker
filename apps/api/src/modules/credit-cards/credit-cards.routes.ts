import { Router, type RequestHandler } from "express";
import {
  uuidParamSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.js";
import { CreditCardsController } from "./credit-cards.controller.js";
import {
  cardAdjustmentSchema,
  cardPaymentSchema,
  cardPurchaseSchema,
  cardRefundSchema,
  cardStatementParamsSchema,
  createCreditCardSchema,
  generateStatementsSchema,
  listCardTransactionsQuerySchema,
  listCreditCardsQuerySchema,
  updateCreditCardSchema,
} from "./credit-cards.schema.js";

export function createCreditCardsRouter(
  controller: CreditCardsController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/", validateQuery(listCreditCardsQuerySchema), controller.list);
  router.get("/:id", validateParams(uuidParamSchema), controller.getById);
  router.post("/", validateBody(createCreditCardSchema), controller.create);
  router.patch(
    "/:id",
    validateParams(uuidParamSchema),
    validateBody(updateCreditCardSchema),
    controller.update,
  );
  router.delete("/:id", validateParams(uuidParamSchema), controller.archive);

  router.post(
    "/:id/purchases",
    validateParams(uuidParamSchema),
    validateBody(cardPurchaseSchema),
    controller.purchase,
  );
  router.post(
    "/:id/refunds",
    validateParams(uuidParamSchema),
    validateBody(cardRefundSchema),
    controller.refund,
  );
  router.post(
    "/:id/adjustments",
    validateParams(uuidParamSchema),
    validateBody(cardAdjustmentSchema),
    controller.adjustment,
  );
  router.post(
    "/:id/payments",
    validateParams(uuidParamSchema),
    validateBody(cardPaymentSchema),
    controller.payment,
  );
  router.get(
    "/:id/transactions",
    validateParams(uuidParamSchema),
    validateQuery(listCardTransactionsQuerySchema),
    controller.listTransactions,
  );

  router.post(
    "/:id/statements/generate",
    validateParams(uuidParamSchema),
    validateBody(generateStatementsSchema),
    controller.generateStatements,
  );
  router.get("/:id/statements", validateParams(uuidParamSchema), controller.listStatements);
  router.get(
    "/:id/statements/:statementId",
    validateParams(cardStatementParamsSchema),
    controller.getStatement,
  );

  return router;
}
