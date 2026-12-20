import type { DetectedTransactionKind, SmsSourceType } from "./types.js";

const IST_OFFSET_MS = 330 * 60 * 1000;
const FIVE_MIN_MS = 5 * 60 * 1000;

/**
 * Floors an instant to a 5-minute bucket in Asia/Kolkata (IST) formatted deterministically.
 */
export function floorTo5MinBucketIst(instant: Date): string {
  const istMs = instant.getTime() + IST_OFFSET_MS;
  const bucketedMs = Math.floor(istMs / FIVE_MIN_MS) * FIVE_MIN_MS;
  const d = new Date(bucketedMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const hour = String(d.getUTCHours()).padStart(2, "0");
  const minute = String(d.getUTCMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hour}:${minute}+05:30`;
}

export function normalizeMerchant(merchant: string | null | undefined): string {
  if (!merchant) {
    return "UNKNOWN";
  }
  return merchant
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface DedupCanonicalInput {
  userId: string;
  sourceType: SmsSourceType;
  amountPaise: bigint;
  accountLast4?: string | null;
  detectedKind: DetectedTransactionKind;
  referenceNumber?: string | null;
  occurredAt: Date;
  merchant?: string | null;
}

/**
 * Builds the deterministic canonical string to be hashed with platform SHA-256
 * (`node:crypto` on API, `expo-crypto` on mobile) while keeping packages/shared pure.
 */
export function buildDedupCanonicalString(input: DedupCanonicalInput): string {
  const normalizedRef = input.referenceNumber?.trim().toUpperCase();
  const temporalOrRef =
    normalizedRef && normalizedRef.length > 0
      ? normalizedRef
      : floorTo5MinBucketIst(input.occurredAt);
  const last4 = input.accountLast4?.trim() ? input.accountLast4.trim() : "NONE";

  return [
    input.userId.trim(),
    input.sourceType,
    input.amountPaise.toString(10),
    last4,
    input.detectedKind,
    temporalOrRef,
    normalizeMerchant(input.merchant),
  ].join("|");
}
