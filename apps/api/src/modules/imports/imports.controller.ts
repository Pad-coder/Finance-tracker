import type { Request, Response } from "express";
import { readIdempotencyKey } from "../../common/utils/idempotency.js";
import { sendSuccess } from "../../common/utils/response.js";
import { getAuthPrincipal } from "../../middleware/auth.js";
import type {
  ConfirmCandidateInput,
  CsvCommitInput,
  CsvPreviewInput,
  EditCandidateInput,
  LinkCandidateInput,
  ListBatchesQuery,
  ListCandidatesQuery,
  RejectCandidateInput,
  SmsBatchIngestInput,
} from "./imports.schema.js";
import { ImportsService } from "./imports.service.js";

export class ImportsController {
  constructor(private readonly service: ImportsService) {}

  ingestSmsBatch = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as SmsBatchIngestInput;
    const result = await this.service.ingestSmsBatch(userId, body, readIdempotencyKey(req));
    sendSuccess(
      res,
      { batch: result.batch, candidates: result.candidates },
      result.replayed ? 200 : 201,
      {
        replayed: result.replayed,
      },
    );
  };

  previewCsv = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CsvPreviewInput;
    const result = await this.service.previewCsv(userId, body);
    sendSuccess(res, result, 200);
  };

  commitCsv = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as CsvCommitInput;
    const result = await this.service.commitCsv(userId, body, readIdempotencyKey(req));
    sendSuccess(
      res,
      { batch: result.batch, candidates: result.candidates },
      result.replayed ? 200 : 201,
      {
        replayed: result.replayed,
      },
    );
  };

  listBatches = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListBatchesQuery;
    const result = await this.service.listBatches(userId, query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  getBatchById = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const result = await this.service.getBatchById(userId, String(req.params.id));
    sendSuccess(res, result, 200);
  };

  listCandidates = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const query = res.locals.validatedQuery as ListCandidatesQuery;
    const result = await this.service.listCandidates(userId, query);
    sendSuccess(res, result.items, 200, { pagination: result.pagination });
  };

  editCandidate = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as EditCandidateInput;
    const result = await this.service.editCandidate(userId, String(req.params.id), body);
    sendSuccess(res, result, 200);
  };

  confirmCandidate = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as ConfirmCandidateInput;
    const result = await this.service.confirmCandidate(
      userId,
      String(req.params.id),
      body,
      readIdempotencyKey(req),
    );
    sendSuccess(
      res,
      { candidate: result.candidate, transaction: result.transaction },
      result.replayed ? 200 : 201,
      { replayed: result.replayed },
    );
  };

  linkCandidate = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = req.body as LinkCandidateInput;
    const result = await this.service.linkCandidate(userId, String(req.params.id), body);
    sendSuccess(res, result, 200);
  };

  rejectCandidate = async (req: Request, res: Response): Promise<void> => {
    const { userId } = getAuthPrincipal(req);
    const body = (req.body ?? {}) as RejectCandidateInput;
    const result = await this.service.rejectCandidate(userId, String(req.params.id), body);
    sendSuccess(res, result, 200);
  };
}
