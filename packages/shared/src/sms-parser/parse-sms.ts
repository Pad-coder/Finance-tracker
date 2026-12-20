import { extractTransactionAmount } from "./amount-parser.js";
import { detectBankCode } from "./banks.js";
import { checkPreParseFilter } from "./otp-filter.js";
import {
  SMS_PARSER_VERSION,
  type ConfidenceReason,
  type DetectedTransactionKind,
  type SmsParseInput,
  type SmsParseResult,
} from "./types.js";

const CARD_PAYMENT_REGEX =
  /\bpayment\s+(?:of\s+)?(?:₹|\bINR\b|\bRs\.?)?\s*[0-9,.]+\s+(?:has\s+been\s+)?(?:received|credited)\s+(?:towards|for)\s+(?:your\s+)?.*card/i;
const CARD_PAYMENT_ALT_REGEX =
  /\b(?:thank\s+you\s+for|we\s+have\s+received)\s+(?:your\s+)?payment\s+(?:of\s+)?(?:₹|\bINR\b|\bRs\.?)?\s*[0-9,.]+\s+(?:towards|for|on)\s+(?:your\s+)?.*card/i;
const REFUND_REGEX = /\b(?:refund(?:ed)?|reversed|reversal|credit\s+back|cashback\s+credited)\b/i;
const STATEMENT_ALERT_REGEX =
  /\b(?:e-?statement|statement\s+generated|total\s+(?:amt\s+)?due|min(?:imum)?\s+(?:amt\s+)?due)\b/i;
const EMI_INFO_REGEX = /\bemi\s+(?:plan|conversion|schedule|due\s+on|installment)\b/i;

const DEBIT_VERB_REGEX = /\b(?:debited|spent|sent|paid|withdrawn|charged|used\s+for|purchase)\b/i;
const CREDIT_VERB_REGEX = /\b(?:credited|received|deposited|salary\s+credited)\b/i;
const CARD_HINT_REGEX = /\b(?:credit\s+card|card\s+(?:ending|no\.?|xx|\*+)|amex\s+card)/i;

const LAST4_PATTERNS: readonly RegExp[] = [
  /(?:a\/c|acct|account)\s*(?:no\.?|number|#)?\s*(?:ending(?:\s+with)?|xx+|\*+|-|\s)*([0-9]{4})\b/i,
  /(?:credit\s+)?card\s*(?:no\.?|number|ending(?:\s+with|\s+in)?|xx+|\*+|-|\s)*([0-9]{4})\b/i,
  /(?:xx|\*{2,})([0-9]{4})\b/i,
];

const REFERENCE_PATTERNS: readonly RegExp[] = [
  /\bUPI\s*(?:Ref(?:\s*No\.?)?|ID|#|:)?\s*[:#-]?[ \t]*([0-9]{12})\b/i,
  /\bRef(?:\s*No\.?|\s*#)?\s*[:#-]?[ \t]*([A-Z0-9]{8,22})\b/i,
  /\bUTR\s*(?:No\.?|#|:)?\s*[:#-]?[ \t]*([A-Z0-9]{10,22})\b/i,
  /\bRRN\s*(?:No\.?|#|:)?\s*[:#-]?[ \t]*([0-9]{10,16})\b/i,
  /\b(?:IMPS|NEFT|RTGS)\s*(?:Ref(?:\s*No\.?)?)?\s*[:#-]?[ \t]*([A-Z0-9]{10,22})\b/i,
];

const MERCHANT_PATTERNS: readonly RegExp[] = [
  /\bat\s+([A-Za-z0-9][A-Za-z0-9\s&'.\-_/]{1,40}?)(?:\s+on\s|\s+via\s|\s+ref\b|\.|,|$)/i,
  /\bto\s+(?:VPA\s+)?([A-Za-z0-9@][A-Za-z0-9\s@&'.\-_]{1,40}?)(?:\s+on\s|\s+via\s|\s+ref\b|\.|,|$)/i,
  /\bfrom\s+([A-Za-z0-9][A-Za-z0-9\s&'.\-_]{1,40}?)(?:\s+on\s|\s+via\s|\s+ref\b|\.|,|$)/i,
  /\bInfo\s*:\s*([A-Za-z0-9][A-Za-z0-9\s&'.\-_/]{1,40}?)(?:\s+on\s|\.|,|$)/i,
];

function extractLast4(body: string): string | null {
  for (const re of LAST4_PATTERNS) {
    const match = re.exec(body);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

function extractReference(body: string): string | null {
  for (const re of REFERENCE_PATTERNS) {
    const match = re.exec(body);
    if (match?.[1]) {
      const candidate = match[1].trim();
      // Reject pure short words accidentally matching "Ref"
      if (/\d/.test(candidate)) {
        return candidate.toUpperCase();
      }
    }
  }
  return null;
}

function extractMerchant(body: string): string | null {
  for (const re of MERCHANT_PATTERNS) {
    const match = re.exec(body);
    if (match?.[1]) {
      const cleaned = match[1].trim().replace(/\s+/g, " ");
      if (cleaned.length >= 2 && !/^(?:your|the|a\/c|acct|account|rs|inr)$/i.test(cleaned)) {
        return cleaned.slice(0, 80);
      }
    }
  }
  return null;
}

function classifyKind(body: string): DetectedTransactionKind | null {
  if (CARD_PAYMENT_REGEX.test(body) || CARD_PAYMENT_ALT_REGEX.test(body)) {
    return "CC_PAYMENT";
  }
  if (STATEMENT_ALERT_REGEX.test(body) && !DEBIT_VERB_REGEX.test(body)) {
    return "STATEMENT_ALERT";
  }
  if (REFUND_REGEX.test(body)) {
    return "REFUND";
  }
  if (EMI_INFO_REGEX.test(body) && !DEBIT_VERB_REGEX.test(body)) {
    return "EMI_INFO";
  }

  const hasDebit = DEBIT_VERB_REGEX.test(body);
  const hasCredit = CREDIT_VERB_REGEX.test(body);

  if (hasDebit && hasCredit) {
    // e.g. "Debited from A/c xx1234 and credited to merchant VPA" -> EXPENSE
    if (/\bdebited\b.*\bcredited\b/i.test(body)) {
      return "EXPENSE";
    }
    return null;
  }

  if (hasDebit) {
    return "EXPENSE";
  }
  if (hasCredit) {
    return "INCOME";
  }
  return null;
}

/**
 * Deterministic, pure-TypeScript Indian bank/UPI/card SMS parser.
 * Never logs or persists raw SMS bodies or OTP values.
 * Never auto-posts transactions to the ledger.
 */
export function parseBankSms(input: SmsParseInput): SmsParseResult {
  const normalizedBody = input.body.replace(/\s+/g, " ").trim();
  const senderId = input.senderId?.trim() || null;

  const filterHit = checkPreParseFilter(normalizedBody, senderId, input.requireDltSender ?? false);
  if (filterHit) {
    return {
      status: "IGNORED",
      parserVersion: SMS_PARSER_VERSION,
      reason: filterHit.reason,
      detail: filterHit.detail,
    };
  }

  const amountResult = extractTransactionAmount(normalizedBody, {
    allowTotalDue: STATEMENT_ALERT_REGEX.test(normalizedBody),
  });
  if (!amountResult.ok) {
    return {
      status: "IGNORED",
      parserVersion: SMS_PARSER_VERSION,
      reason: amountResult.reason,
      detail: amountResult.detail,
    };
  }

  const detectedKind = classifyKind(normalizedBody);
  if (!detectedKind) {
    return {
      status: "IGNORED",
      parserVersion: SMS_PARSER_VERSION,
      reason: "AMBIGUOUS_DIRECTION",
      detail: "Could not unambiguously determine transaction direction.",
    };
  }

  const bank = detectBankCode(senderId, normalizedBody);
  const accountLast4 = extractLast4(normalizedBody);
  const referenceNumber = extractReference(normalizedBody);
  const merchant = extractMerchant(normalizedBody);
  const isCardInstrument = CARD_HINT_REGEX.test(normalizedBody);

  const confidenceReasons: ConfidenceReason[] = [];
  let score = 0;

  score += 40;
  confidenceReasons.push({
    code: "AMOUNT_EXTRACTED",
    points: 40,
    detail: "Exact integer paise amount extracted.",
  });

  score += 25;
  confidenceReasons.push({
    code: "DIRECTION_CLEAR",
    points: 25,
    detail: `Classified as ${detectedKind}.`,
  });

  if (accountLast4) {
    score += 15;
    confidenceReasons.push({
      code: "LAST4_EXTRACTED",
      points: 15,
      detail: "Account or card last 4 digits extracted.",
    });
  }

  if (referenceNumber) {
    score += 10;
    confidenceReasons.push({
      code: "REFERENCE_EXTRACTED",
      points: 10,
      detail: "Reference/UTR identifier extracted.",
    });
  }

  if (merchant) {
    score += 5;
    confidenceReasons.push({
      code: "MERCHANT_EXTRACTED",
      points: 5,
      detail: "Merchant or counterparty extracted.",
    });
  }

  if (bank.bankCode !== "UNKNOWN") {
    score += 5;
    confidenceReasons.push({
      code: "BANK_RULE_MATCHED",
      points: 5,
      detail: `Matched ${bank.bankCode} (${bank.matchedBy}).`,
    });
  }

  const finalScore = Math.min(100, Math.max(0, score));

  return {
    status: "PARSED",
    parserVersion: SMS_PARSER_VERSION,
    candidate: {
      parserVersion: SMS_PARSER_VERSION,
      bankCode: bank.bankCode,
      senderId,
      detectedKind,
      amountPaise: amountResult.value.amountPaise,
      accountLast4,
      merchant,
      referenceNumber,
      occurredAt: input.occurredAt,
      confidenceScore: finalScore,
      needsReview: finalScore < 70,
      confidenceReasons,
      isCardInstrument,
    },
  };
}
