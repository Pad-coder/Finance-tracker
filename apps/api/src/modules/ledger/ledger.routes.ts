import { Router, type RequestHandler } from "express";
import {
  uuidParamSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.js";
import { LedgerController } from "./ledger.controller.js";
import {
  adjustmentTransactionSchema,
  expenseTransactionSchema,
  incomeTransactionSchema,
  listLedgerEntriesQuerySchema,
  listTransactionsQuerySchema,
  refundTransactionSchema,
  reverseTransactionSchema,
  transferTransactionSchema,
} from "./ledger.schema.js";

export function createTransactionRouter(
  controller: LedgerController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.post("/income", validateBody(incomeTransactionSchema), controller.createIncome);
  router.post("/expense", validateBody(expenseTransactionSchema), controller.createExpense);
  router.post("/transfer", validateBody(transferTransactionSchema), controller.createTransfer);
  router.post("/refund", validateBody(refundTransactionSchema), controller.createRefund);
  router.post(
    "/adjustment",
    validateBody(adjustmentTransactionSchema),
    controller.createAdjustment,
  );

  router.get("/", validateQuery(listTransactionsQuerySchema), controller.listTransactions);
  router.get("/:id", validateParams(uuidParamSchema), controller.getTransaction);
  router.post(
    "/:id/reverse",
    validateParams(uuidParamSchema),
    validateBody(reverseTransactionSchema),
    controller.reverseTransaction,
  );

  return router;
}

export function createLedgerRouter(
  controller: LedgerController,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get(
    "/accounts/:id/balance",
    validateParams(uuidParamSchema),
    controller.getLedgerAccountBalance,
  );
  router.get(
    "/accounts/:id/entries",
    validateParams(uuidParamSchema),
    validateQuery(listLedgerEntriesQuerySchema),
    controller.getLedgerAccountEntries,
  );
  router.post("/reconcile", controller.reconcile);

  return router;
}
