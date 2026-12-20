import { MoneyValidationError, parseInrStringToPaise } from "../money/paise.js";

/**
 * Matches Indian currency expressions like:
 *   Rs. 1,24,500.50 | Rs 500 | INR 12,345.00 | ₹999 | ₹ 0.01 | INR 10.123 (caught as invalid precision)
 */
const CURRENCY_AMOUNT_REGEX = /(?:₹|\bINR\b|\bRs\.?)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/gi;

/**
 * Matches trailing context labels that indicate a balance/limit rather than the tx amount.
 */
const BALANCE_CONTEXT_BEFORE_REGEX =
  /(?:avl\.?\s*bal(?:ance)?|avbl\.?\s*bal(?:ance)?|available\s+(?:bal(?:ance)?|limit|credit)|curr(?:ent)?\s*bal(?:ance)?|bal(?:ance)?|lmt|limit|total\s+due|min\.?\s*due|minimum\s+due)\s*(?:is|:|-|of|=)?\s*$/i;

export interface ExtractedAmount {
  amountPaise: bigint;
  rawMatch: string;
}

export type AmountExtractionResult =
  | { ok: true; value: ExtractedAmount }
  | {
      ok: false;
      reason: "NO_AMOUNT_FOUND" | "INVALID_AMOUNT_PRECISION" | "AMBIGUOUS_AMOUNT";
      detail: string;
    };

/**
 * Extracts the primary transaction amount from an SMS using exact string->BigInt paise parsing.
 * Zero floating-point arithmetic or `parseFloat` is used.
 */
export function extractTransactionAmount(
  body: string,
  options?: { allowTotalDue?: boolean },
): AmountExtractionResult {
  const candidates: Array<{
    amountPaise: bigint;
    rawMatch: string;
    isBalanceLike: boolean;
    isTotalDue: boolean;
  }> = [];
  let sawInvalidPrecision = false;

  CURRENCY_AMOUNT_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CURRENCY_AMOUNT_REGEX.exec(body)) !== null) {
    const rawNumber = match[1];
    if (!rawNumber) {
      continue;
    }

    const prefixSlice = body.slice(Math.max(0, match.index - 32), match.index);
    const isBalanceLike = BALANCE_CONTEXT_BEFORE_REGEX.test(prefixSlice);
    const isTotalDue = /\btotal\s+(?:amt\.?\s*)?due\s*(?:is|:|-|of|=)?\s*$/i.test(prefixSlice);

    try {
      const amountPaise = parseInrStringToPaise(rawNumber);
      if (amountPaise > 0n) {
        candidates.push({
          amountPaise,
          rawMatch: match[0].trim(),
          isBalanceLike,
          isTotalDue,
        });
      }
    } catch (err) {
      if (err instanceof MoneyValidationError && !isBalanceLike) {
        sawInvalidPrecision = true;
      }
    }
  }

  let primary = candidates.filter((c) => !c.isBalanceLike);
  if (primary.length === 0 && options?.allowTotalDue) {
    primary = candidates.filter((c) => c.isTotalDue);
  }

  if (primary.length === 0) {
    if (sawInvalidPrecision) {
      return {
        ok: false,
        reason: "INVALID_AMOUNT_PRECISION",
        detail: "Amount has invalid format or more than 2 decimal places.",
      };
    }
    return {
      ok: false,
      reason: "NO_AMOUNT_FOUND",
      detail: "No currency amount found in message.",
    };
  }

  // If multiple non-balance distinct amounts appear (e.g., ambiguous wording), refuse to guess
  const uniqueAmounts = new Set(primary.map((c) => c.amountPaise.toString(10)));
  if (uniqueAmounts.size > 1) {
    return {
      ok: false,
      reason: "AMBIGUOUS_AMOUNT",
      detail: "Multiple distinct transaction amounts detected; refusing to guess.",
    };
  }

  const chosen = primary[0]!;
  return {
    ok: true,
    value: {
      amountPaise: chosen.amountPaise,
      rawMatch: chosen.rawMatch,
    },
  };
}
