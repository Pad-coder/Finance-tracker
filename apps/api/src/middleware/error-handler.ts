import { Prisma } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import type pino from "pino";
import { AppError } from "../common/errors/app-error.js";
import { sendError } from "../common/utils/response.js";

function extractPgCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const maybeRecord = error as { code?: unknown; cause?: unknown };
  if (typeof maybeRecord.code === "string") {
    return maybeRecord.code;
  }
  if (typeof maybeRecord.cause === "object" && maybeRecord.cause !== null) {
    const causeCode = (maybeRecord.cause as { code?: unknown }).code;
    if (typeof causeCode === "string") {
      return causeCode;
    }
  }
  return undefined;
}

export function createErrorHandler(logger: pino.Logger) {
  return (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof AppError) {
      sendError(res, err.statusCode, err.code, err.message, err.details);
      return;
    }

    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === "P2002") {
        sendError(res, 409, "UNIQUE_CONFLICT", "A conflicting record already exists.");
        return;
      }
      if (err.code === "P2003") {
        sendError(
          res,
          400,
          "INVALID_REFERENCE",
          "Referenced record does not exist or is not accessible.",
        );
        return;
      }
      if (err.code === "P2025") {
        sendError(res, 404, "NOT_FOUND", "Requested record was not found.");
        return;
      }
    }

    const pgCode = extractPgCode(err);
    if (pgCode === "23505") {
      sendError(res, 409, "UNIQUE_CONFLICT", "A conflicting record already exists.");
      return;
    }
    if (pgCode === "23503" || pgCode === "23514") {
      sendError(
        res,
        422,
        "DATABASE_CONSTRAINT_VIOLATION",
        "Database integrity constraint rejected the operation.",
      );
      return;
    }
    if (pgCode === "P0001") {
      sendError(
        res,
        422,
        "LEDGER_INVARIANT_VIOLATION",
        "Ledger integrity trigger rejected the operation.",
      );
      return;
    }

    // Handle payload too large from express.json() / body-parser
    if (
      typeof err === "object" &&
      err !== null &&
      ((err as { type?: unknown }).type === "entity.too.large" ||
        (err as { status?: unknown }).status === 413)
    ) {
      sendError(res, 413, "PAYLOAD_TOO_LARGE", "Request payload exceeds the maximum allowed size.");
      return;
    }

    // Handle invalid JSON payload from express.json()
    if (err instanceof SyntaxError && "body" in err) {
      sendError(res, 400, "INVALID_JSON", "Malformed JSON request body.");
      return;
    }

    logger.error({ err }, "Unhandled server error");
    sendError(res, 500, "INTERNAL_SERVER_ERROR", "An unexpected error occurred.");
  };
}
