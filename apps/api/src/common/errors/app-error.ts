export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(400, "VALIDATION_ERROR", message, details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(code = "UNAUTHORIZED", message = "Authentication required.") {
    super(401, code, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(code = "FORBIDDEN", message = "You do not have access to this resource.") {
    super(403, code, message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Resource not found.") {
    super(404, "NOT_FOUND", message);
  }
}

export class ConflictError extends AppError {
  constructor(code = "CONFLICT", message = "Resource conflict.") {
    super(409, code, message);
  }
}

export class InsufficientBalanceError extends AppError {
  constructor(message = "The source account does not have sufficient balance.") {
    super(422, "INSUFFICIENT_BALANCE", message);
  }
}

export class LedgerInvariantError extends AppError {
  constructor(
    code = "LEDGER_INVARIANT_VIOLATION",
    message = "Ledger accounting invariant failed.",
  ) {
    super(422, code, message);
  }
}

export class IdempotencyConflictError extends AppError {
  constructor(
    message = "The provided Idempotency-Key was already used with a different request payload.",
  ) {
    super(409, "IDEMPOTENCY_CONFLICT", message);
  }
}
