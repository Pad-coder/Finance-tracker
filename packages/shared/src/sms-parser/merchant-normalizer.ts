import { normalizeMerchant } from "./dedup-hash.js";
import type { MerchantKind } from "./types.js";

export interface MerchantAnalysis {
  /** Exact extracted merchant/VPA preserved verbatim, or null if absent */
  originalMerchant: string | null;
  merchantKind: MerchantKind;
  /** True when merchant is an opaque numeric/QR/mobile VPA rather than a human-readable business name */
  isOpaqueMerchant: boolean;
  /** Stable canonical identifier for deduplication and future user-correction rule matching */
  normalizedIdentifier: string;
}

const VPA_REGEX = /^[a-z0-9._-]+@[a-z0-9.-]+$/i;
const AGGREGATOR_VPA_PREFIX_REGEX =
  /^(?:vyapar|bharatpe|paytmqr|paytm|pinelabs|razorpay|cashfree|easebuzz|mobikwik|gpay|phonepe|q\d*|upi)[._-]*/i;

/**
 * Classifies and deterministically normalizes merchant names and UPI VPAs.
 * Preserves original values and never invents a business name from an opaque VPA.
 */
export function analyzeMerchantIdentifier(merchant: string | null | undefined): MerchantAnalysis {
  const trimmed = merchant?.trim();
  if (!trimmed) {
    return {
      originalMerchant: null,
      merchantKind: "UNKNOWN",
      isOpaqueMerchant: true,
      normalizedIdentifier: "UNKNOWN",
    };
  }

  if (VPA_REGEX.test(trimmed)) {
    const lowerVpa = trimmed.toLowerCase();
    const [localPart = ""] = lowerVpa.split("@");
    const strippedLocal = localPart.replace(AGGREGATOR_VPA_PREFIX_REGEX, "");

    const digitCount = (localPart.match(/\d/g) ?? []).length;
    const strippedLetterCount = (strippedLocal.match(/[a-z]/g) ?? []).length;
    const hasLongNumericRun = /\d{5,}/.test(localPart);

    const isOpaque =
      strippedLocal.length === 0 ||
      hasLongNumericRun ||
      (digitCount >= 4 && strippedLetterCount < 3) ||
      /^\d+$/.test(strippedLocal);

    return {
      originalMerchant: trimmed,
      merchantKind: isOpaque ? "OPAQUE_VPA" : "NAMED_VPA",
      isOpaqueMerchant: isOpaque,
      normalizedIdentifier: `vpa:${lowerVpa}`,
    };
  }

  const normalized = normalizeMerchant(trimmed);
  return {
    originalMerchant: trimmed,
    merchantKind: normalized === "UNKNOWN" ? "UNKNOWN" : "NAMED_MERCHANT",
    isOpaqueMerchant: normalized === "UNKNOWN",
    normalizedIdentifier: normalized,
  };
}
