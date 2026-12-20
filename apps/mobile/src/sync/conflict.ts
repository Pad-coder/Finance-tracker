import { ApiClientError } from "../api/client";

export type ConflictDisposition = "RETRYABLE" | "PERMANENT_CONFLICT" | "AUTH_FAILURE";

export type ConflictCategory =
  | "NETWORK"
  | "TIMEOUT"
  | "RATE_LIMIT"
  | "SERVER_ERROR"
  | "IN_PROGRESS"
  | "AUTH"
  | "VALIDATION"
  | "PERMISSION"
  | "NOT_FOUND"
  | "BUSINESS_RULE"
  | "CONFLICT"
  | "DEPENDENCY_FAILED"
  | "UNKNOWN";

export interface ClassifiedSyncError {
  disposition: ConflictDisposition;
  category: ConflictCategory;
  code: string;
  message: string;
  retryAfterMs?: number;
}

const RETRYABLE_409_CODES = new Set(["IDEMPOTENCY_IN_PROGRESS", "IDEMPOTENCY_RETRY"]);

/**
 * Classifies backend/network errors deterministically.
 * Never treats all 409 responses identically and never silently discards conflicts.
 */
export function classifySyncError(err: unknown): ClassifiedSyncError {
  if (err instanceof ApiClientError) {
    if (err.isTimeoutError) {
      return {
        disposition: "RETRYABLE",
        category: "TIMEOUT",
        code: err.code,
        message: err.message,
      };
    }

    if (err.isNetworkError || err.status === 0) {
      return {
        disposition: "RETRYABLE",
        category: "NETWORK",
        code: err.code,
        message: err.message,
      };
    }

    if (err.status === 401) {
      return {
        disposition: "AUTH_FAILURE",
        category: "AUTH",
        code: err.code,
        message: err.message,
      };
    }

    if (err.status === 429) {
      return {
        disposition: "RETRYABLE",
        category: "RATE_LIMIT",
        code: err.code,
        message: err.message,
        retryAfterMs: err.retryAfterMs,
      };
    }

    if (err.status >= 500) {
      return {
        disposition: "RETRYABLE",
        category: "SERVER_ERROR",
        code: err.code,
        message: err.message,
      };
    }

    if (err.status === 409) {
      if (RETRYABLE_409_CODES.has(err.code)) {
        return {
          disposition: "RETRYABLE",
          category: "IN_PROGRESS",
          code: err.code,
          message: err.message,
        };
      }
      return {
        disposition: "PERMANENT_CONFLICT",
        category: "CONFLICT",
        code: err.code,
        message: err.message,
      };
    }

    if (err.status === 400) {
      return {
        disposition: "PERMANENT_CONFLICT",
        category: "VALIDATION",
        code: err.code,
        message: err.message,
      };
    }

    if (err.status === 403) {
      return {
        disposition: "PERMANENT_CONFLICT",
        category: "PERMISSION",
        code: err.code,
        message: err.message,
      };
    }

    if (err.status === 404) {
      return {
        disposition: "PERMANENT_CONFLICT",
        category: "NOT_FOUND",
        code: err.code,
        message: err.message,
      };
    }

    if (err.status === 422) {
      return {
        disposition: "PERMANENT_CONFLICT",
        category: "BUSINESS_RULE",
        code: err.code,
        message: err.message,
      };
    }

    return {
      disposition: "PERMANENT_CONFLICT",
      category: "UNKNOWN",
      code: err.code,
      message: err.message,
    };
  }

  return {
    disposition: "RETRYABLE",
    category: "NETWORK",
    code: "UNKNOWN_NETWORK_ERROR",
    message: err instanceof Error ? err.message : "Unexpected synchronization error.",
  };
}

export function computeBackoffDelayMs(
  attemptCount: number,
  options?: {
    baseDelayMs?: number;
    maxDelayMs?: number;
    retryAfterMs?: number;
    randomFn?: () => number;
  },
): number {
  const base = options?.baseDelayMs ?? 5_000;
  const max = options?.maxDelayMs ?? 15 * 60 * 1000;
  if (options?.retryAfterMs !== undefined && options.retryAfterMs > 0) {
    return Math.min(options.retryAfterMs, max);
  }
  const exp = Math.min(max, base * 2 ** Math.max(0, attemptCount - 1));
  const rand = options?.randomFn ? options.randomFn() : Math.random();
  // Bounded jitter: 80%..100% of exponential delay
  return Math.round(exp * (0.8 + rand * 0.2));
}
