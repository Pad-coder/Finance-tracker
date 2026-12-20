import type { Request } from "express";

/**
 * Extracts an idempotency key from the `Idempotency-Key` HTTP header,
 * falling back to an optional body-provided key for backward compatibility.
 */
export function readIdempotencyKey(req: Request, bodyKey?: unknown): string | undefined {
  const headerVal = req.headers["idempotency-key"];
  if (typeof headerVal === "string" && headerVal.trim().length > 0) {
    return headerVal.trim();
  }
  if (typeof bodyKey === "string" && bodyKey.trim().length > 0) {
    return bodyKey.trim();
  }
  return undefined;
}
