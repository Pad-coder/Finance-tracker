import type { Request, Response } from "express";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  AdjustmentTransactionInput,
  ExpenseTransactionInput,
  IncomeTransactionInput,
  ListLedgerEntriesQuery,
  ListTransactionsQuery,
  RefundTransactionInput,
  ReverseTransactionInput,
  TransferTransactionInput,
} from "./ledger.schema.js";
import { LedgerService } from "./ledger.service.js";

function readIdempotencyKey(req: Request): string | undefined {
  const raw = req.headers["idempotency-key"];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
}

export class LedgerController {
  constructor(private readonly ledgerService: LedgerService) {}

  createIncome = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as IncomeTransactionInput;
    const result = await this.ledgerService.recordIncome(userId, body, readIdempotencyKey(req));
    sendSuccess(res, result.entry, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  createExpense = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as ExpenseTransactionInput;
    const result = await this.ledgerService.recordExpense(userId, body, readIdempotencyKey(req));
    sendSuccess(res, result.entry, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  createTransfer = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as TransferTransactionInput;
    const result = await this.ledgerService.recordTransfer(userId, body, readIdempotencyKey(req));
    sendSuccess(res, result.entry, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  createRefund = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as RefundTransactionInput;
    const result = await this.ledgerService.recordRefund(userId, body, readIdempotencyKey(req));
    sendSuccess(res, result.entry, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  createAdjustment = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as AdjustmentTransactionInput;
    const result = await this.ledgerService.recordAdjustment(userId, body, readIdempotencyKey(req));
    sendSuccess(res, result.entry, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  listTransactions = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListTransactionsQuery;
    const result = await this.ledgerService.listTransactions(userId, query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  getTransaction = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const id = String(req.params.id);
    const result = await this.ledgerService.getTransactionById(userId, id);
    sendSuccess(res, result, 200);
  };

  reverseTransaction = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const id = String(req.params.id);
    const body = (req.body ?? {}) as ReverseTransactionInput;
    const result = await this.ledgerService.voidEntry(
      userId,
      id,
      body.reason,
      readIdempotencyKey(req),
    );
    sendSuccess(res, result.reversalEntry, result.replayed ? 200 : 201, {
      replayed: result.replayed,
    });
  };

  getLedgerAccountBalance = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const id = String(req.params.id);
    const result = await this.ledgerService.getLedgerAccountBalance(userId, id);
    sendSuccess(res, result, 200);
  };

  getLedgerAccountEntries = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const id = String(req.params.id);
    const query = res.locals.validatedQuery as ListLedgerEntriesQuery;
    const result = await this.ledgerService.getLedgerAccountEntries(userId, id, query);
    sendSuccess(res, result, 200);
  };

  reconcile = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const report = await this.ledgerService.reconcileUserLedger(userId);
    sendSuccess(res, report, 200);
  };
}
