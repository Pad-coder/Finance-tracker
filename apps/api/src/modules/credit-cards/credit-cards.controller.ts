import type { Request, Response } from "express";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  CardAdjustmentInput,
  CardPaymentInput,
  CardPurchaseInput,
  CardRefundInput,
  CreateCreditCardInput,
  GenerateStatementsInput,
  ListCardTransactionsQuery,
  ListCreditCardsQuery,
  UpdateCreditCardInput,
} from "./credit-cards.schema.js";
import { CreditCardsService } from "./credit-cards.service.js";

function readIdempotencyKey(req: Request): string | undefined {
  const raw = req.headers["idempotency-key"];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
}

export class CreditCardsController {
  constructor(private readonly service: CreditCardsService) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListCreditCardsQuery;
    const result = await this.service.listCards(userId, query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.getCardById(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  create = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CreateCreditCardInput;
    const result = await this.service.createCard(userId, body, readIdempotencyKey(req));
    sendSuccess(res, result.card, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as UpdateCreditCardInput;
    const result = await this.service.updateCard(userId, String(req.params.id), body);
    sendSuccess(res, result, 200);
  };

  archive = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.archiveCard(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  purchase = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CardPurchaseInput;
    const result = await this.service.recordPurchase(
      userId,
      String(req.params.id),
      body,
      readIdempotencyKey(req),
    );
    sendSuccess(res, result.entry, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  refund = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CardRefundInput;
    const result = await this.service.recordCardRefund(
      userId,
      String(req.params.id),
      body,
      readIdempotencyKey(req),
    );
    sendSuccess(res, result.entry, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  adjustment = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CardAdjustmentInput;
    const result = await this.service.recordCardAdjustment(
      userId,
      String(req.params.id),
      body,
      readIdempotencyKey(req),
    );
    sendSuccess(res, result.entry, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  payment = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CardPaymentInput;
    const result = await this.service.recordPayment(
      userId,
      String(req.params.id),
      body,
      readIdempotencyKey(req),
    );
    sendSuccess(res, result.entry, result.replayed ? 200 : 201, { replayed: result.replayed });
  };

  listTransactions = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListCardTransactionsQuery;
    const result = await this.service.listCardTransactions(userId, String(req.params.id), query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  generateStatements = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = (req.body ?? {}) as GenerateStatementsInput;
    const result = await this.service.generateStatements(
      userId,
      String(req.params.id),
      body.asOfDate,
    );
    sendSuccess(res, result, 200);
  };

  listStatements = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.listStatements(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  getStatement = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.getStatementById(
      userId,
      String(req.params.id),
      String(req.params.statementId),
    );
    sendSuccess(res, result, 200);
  };
}
