import { extractTransactionAmount } from "./amount-parser.js";
import { detectBankCode, extractCardProductName } from "./banks.js";
import { suggestCategoryForSms } from "./category-suggester.js";
import { extractTransactionDateTimeIst } from "./date-time.js";
import { analyzeMerchantIdentifier } from "./merchant-normalizer.js";
import { checkPreParseFilter } from "./otp-filter.js";
import {
  SMS_PARSER_VERSION,
  type CandidateReviewReason,
  type ConfidenceReason,
  type DetectedTransactionKind,
  type ParsedSmsCandidate,
  type SmsFinancialEventType,
  type SmsParseInput,
  type SmsParseResult,
} from "./types.js";

const CARD_PAYMENT_REGEX =
  /\bpayment\s+(?:of\s+)?(?:₹|\bINR\b|\bRs\.?)?\s*[0-9,.]+\s+(?:has\s+been\s+)?(?:received|credited)\s+(?:towards|for)\s+(?:your\s+)?.*card/i;
const CARD_PAYMENT_ALT_REGEX =
  /\b(?:thank\s+you\s+for|we\s+have\s+received)\s+(?:your\s+)?payment\s+(?:of\s+)?(?:₹|\bINR\b|\bRs\.?)?\s*[0-9,.]+\s+(?:towards|for|on)\s+(?:your\s+)?.*card/i;
const REFUND_REGEX = /\b(?:refund(?:ed)?|reversed|reversal|credit\s+back|cashback\s+credited)\b/i;
const REVERSAL_SPECIFIC_REGEX = /\b(?:reversed|reversal|auto[\s-]?reversal)\b/i;
const STATEMENT_ALERT_REGEX =
  /\b(?:e-?statement|statement\s+generated|total\s+(?:amt\s+)?due|min(?:imum)?\s+(?:amt\s+)?due)\b/i;
const EMI_INFO_REGEX = /\bemi\s+(?:plan|conversion|schedule|due\s+on|installment)\b/i;

const DEBIT_VERB_REGEX = /\b(?:debited|spent|sent|paid|withdrawn|charged|used\s+for|purchase)\b/i;
const TRANSACTION_MADE_REGEX =
  /\b(?:transaction\s+of\b.*\bmade\s+using\b|\bmade\s+using\s+your\b.*card|\bspent\s+on\b.*card)/i;
const CREDIT_VERB_REGEX = /\b(?:credited|received|deposited|salary\s+credited)\b/i;
const CARD_HINT_REGEX = /\b(?:credit\s+card|card\s+(?:ending|no\.?|xx|\*+)|amex\s+card)/i;

// Dual-account patterns (e.g. CUB SMS alerts)
const CREDITED_DEBITED_FROM_AC_REGEX =
  /(?:a\/c|acct|account)\s*(?:no\.?|number|#)?\s*(?:xx+|\*+|x+)*([0-9]{4})\b.*\bis\s+credited\b.*\bdebited\s+from\s+(?:a\/c|acct|account)\s*(?:no\.?|number|#)?\s*(?:xx+|\*+|x+)*([0-9]{4})\b/i;
const DEBITED_CREDITED_TO_AC_REGEX =
  /(?:a\/c|acct|account)\s*(?:no\.?|number|#)?\s*(?:xx+|\*+|x+)*([0-9]{4})\b.*\bis\s+debited\b.*\bcredited\s+to\s+(?:a\/c|acct|account)\s*(?:no\.?|number|#)?\s*(?:xx+|\*+|x+)*([0-9]{4})\b/i;
const GENERIC_AC_TRANSFER_REGEX =
  /\b(?:debited\s+from|transferred\s+from)\s+(?:a\/c|acct|account)\b.*\b(?:credited\s+to|to)\s+(?:a\/c|acct|account)\b/i;

// Ambiguous review routing guard: executed-transaction context without reminder wording
const AMBIGUOUS_TXN_REVIEW_REGEX =
  /\b(?:transaction|txn|upi|ref|utr|rrn|transfer|processed|executed|completed)\b/i;
const REMINDER_OR_DUE_REGEX = /\b(?:reminder|due\s+on|upcoming)\b/i;

const ACCOUNT_SUFFIX_GLOBAL_REGEX =
  /(?:a\/c|acct|account)\s*(?:no\.?|number|#)?\s*(?:ending(?:\s+with)?|xx+|\*+|-|\s)*([0-9]{4})\b(?!\d)/gi;
const CARD_SUFFIX_GLOBAL_REGEX =
  /(?:credit|debit|prepaid)?\s*card\s*(?:no\.?|number|ending(?:\s+(?:with|in))?|xx+|\*+|-|\s)*(?:xx+|\*+)?([0-9]{4})\b(?!\d)/gi;
const SMS_BLOCK_SUFFIX_GLOBAL_REGEX = /\bSMS\s+BLOCK(?:[A-Z0-9]{0,6})?\s+([0-9]{4})\b(?!\d)/gi;
const GENERIC_MASKED_SUFFIX_GLOBAL_REGEX = /(?:xx|\*{2,})([0-9]{4})\b(?!\d)/gi;

const REFERENCE_PATTERNS: readonly RegExp[] = [
  /\bUPI\s*(?:Ref(?:\s*No\.?)?|ID|#|:)?\s*[:#-]?[ \t]*([0-9]{12})\b/i,
  /\bRef(?:\s*No\.?|\s*#)?\s*[:#-]?[ \t]*([A-Z0-9]{8,22})\b/i,
  /\bUTR\s*(?:No\.?|#|:)?\s*[:#-]?[ \t]*([A-Z0-9]{10,22})\b/i,
  /\bRRN\s*(?:No\.?|#|:)?\s*[:#-]?[ \t]*([0-9]{10,16})\b/i,
  /\b(?:IMPS|NEFT|RTGS)\s*(?:Ref(?:\s*No\.?)?)?\s*[:#-]?[ \t]*([A-Z0-9]{10,22})\b/i,
];

const UPI_MERCHANT_REGEX =
  /\bfor\s+UPI-([0-9]{12})-([A-Za-z0-9][A-Za-z0-9\s&'._/-]{1,60}?)(?=\.\s+To\s+dispute|[.,;](?:\s|$)|$)/i;

const MERCHANT_PATTERNS: readonly RegExp[] = [
  /\bat\s+([A-Za-z0-9][A-Za-z0-9\s&'._/@-]{1,64}?)(?=\s+(?:on|via|for|using)\s|\s+ref\b|[.,;](?:\s|$)|$)/i,
  /\bto\s+(?:VPA\s+)?([A-Za-z0-9@][A-Za-z0-9\s@&'._-]{1,64}?)(?=\s+(?:on|via|for|using)\s|\s+ref\b|[.,;](?:\s|$)|$)/i,
  /\bfrom\s+([A-Za-z0-9][A-Za-z0-9\s&'._-]{1,64}?)(?=\s+(?:on|via|for|using)\s|\s+ref\b|[.,;](?:\s|$)|$)/i,
  /\bInfo\s*:\s*([A-Za-z0-9][A-Za-z0-9\s&'._/-]{1,64}?)(?=\s+on\s|[.,;](?:\s|$)|$)/i,
];

function collectMatches(regex: RegExp, body: string): Array<{ suffix: string; index: number }> {
  const results: Array<{ suffix: string; index: number }> = [];
  regex.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(body)) !== null) {
    if (m[1]) {
      results.push({ suffix: m[1], index: m.index });
    }
  }
  return results;
}

function uniqueOrdered(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

interface ExtractedInstruments {
  last4: string | null;
  ambiguousCardSuffixes: string[];
  hasAmbiguousCardSuffix: boolean;
}

function extractInstrumentSuffixes(
  body: string,
  isCardInstrument: boolean,
  isDualAccountMovement: boolean,
): ExtractedInstruments {
  const accountMatches = collectMatches(ACCOUNT_SUFFIX_GLOBAL_REGEX, body);
  const cardMatches = collectMatches(CARD_SUFFIX_GLOBAL_REGEX, body);
  const blockMatches = collectMatches(SMS_BLOCK_SUFFIX_GLOBAL_REGEX, body);
  const genericMasked = collectMatches(GENERIC_MASKED_SUFFIX_GLOBAL_REGEX, body);

  if (isCardInstrument) {
    const accountOnlySuffixes = new Set(accountMatches.map((m) => m.suffix));
    const explicitCardValues = uniqueOrdered([
      ...cardMatches.map((m) => m.suffix),
      ...blockMatches.map((m) => m.suffix),
    ]);

    // Also inspect generic masked suffixes (e.g. "Card xx4321 / xx9859") excluding account matches
    const extraMaskedCardValues = genericMasked
      .filter((m) => {
        const prefix = body.slice(Math.max(0, m.index - 24), m.index);
        return !/(?:a\/c|acct|account)\b/i.test(prefix) && !accountOnlySuffixes.has(m.suffix);
      })
      .map((m) => m.suffix);

    const combinedCardSuffixes = uniqueOrdered([...explicitCardValues, ...extraMaskedCardValues]);

    if (combinedCardSuffixes.length > 1) {
      return {
        last4: null,
        ambiguousCardSuffixes: combinedCardSuffixes,
        hasAmbiguousCardSuffix: true,
      };
    }

    if (combinedCardSuffixes.length === 1) {
      return {
        last4: combinedCardSuffixes[0]!,
        ambiguousCardSuffixes: [],
        hasAmbiguousCardSuffix: false,
      };
    }

    if (accountMatches.length === 1) {
      return {
        last4: accountMatches[0]!.suffix,
        ambiguousCardSuffixes: [],
        hasAmbiguousCardSuffix: false,
      };
    }

    return { last4: null, ambiguousCardSuffixes: [], hasAmbiguousCardSuffix: false };
  }

  // Non-card account instrument
  const uniqueAccounts = uniqueOrdered(accountMatches.map((m) => m.suffix));
  if (isDualAccountMovement) {
    return {
      last4: uniqueAccounts[0] ?? null,
      ambiguousCardSuffixes: [],
      hasAmbiguousCardSuffix: false,
    };
  }

  const allCandidates = uniqueOrdered([
    ...uniqueAccounts,
    ...blockMatches.map((m) => m.suffix),
    ...genericMasked.map((m) => m.suffix),
  ]);

  if (allCandidates.length > 1) {
    return {
      last4: null,
      ambiguousCardSuffixes: allCandidates,
      hasAmbiguousCardSuffix: true,
    };
  }

  return {
    last4: allCandidates[0] ?? null,
    ambiguousCardSuffixes: [],
    hasAmbiguousCardSuffix: false,
  };
}

function extractReference(body: string): string | null {
  for (const re of REFERENCE_PATTERNS) {
    const match = re.exec(body);
    if (match?.[1]) {
      const candidate = match[1].trim();
      if (/\d/.test(candidate)) {
        return candidate.toUpperCase();
      }
    }
  }
  return null;
}

function extractMerchant(body: string): string | null {
  const upiNamedMatch = UPI_MERCHANT_REGEX.exec(body);
  if (upiNamedMatch?.[2]) {
    const cleaned = upiNamedMatch[2].trim().replace(/\s+/g, " ");
    if (cleaned.length >= 2) {
      return cleaned.slice(0, 80);
    }
  }

  for (const re of MERCHANT_PATTERNS) {
    const match = re.exec(body);
    if (match?.[1]) {
      const cleaned = match[1].trim().replace(/\s+/g, " ");
      if (
        cleaned.length >= 2 &&
        !/^(?:your|the|a\/c|acct|account|rs|inr)\b/i.test(cleaned) &&
        !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(cleaned)
      ) {
        return cleaned.slice(0, 80);
      }
    }
  }
  return null;
}

interface ClassificationOutcome {
  detectedKind: DetectedTransactionKind;
  eventType: SmsFinancialEventType;
  possibleEventTypes: SmsFinancialEventType[];
  sourceAccountLast4: string | null;
  destinationAccountLast4: string | null;
  isDualAccountMovement: boolean;
  reviewReason: CandidateReviewReason | null;
}

function classifyTransactionEvent(
  body: string,
  isCardInstrument: boolean,
): ClassificationOutcome | null {
  if (CARD_PAYMENT_REGEX.test(body) || CARD_PAYMENT_ALT_REGEX.test(body)) {
    return {
      detectedKind: "CC_PAYMENT",
      eventType: "CREDIT_CARD_REPAYMENT",
      possibleEventTypes: ["CREDIT_CARD_REPAYMENT"],
      sourceAccountLast4: null,
      destinationAccountLast4: null,
      isDualAccountMovement: false,
      reviewReason: null,
    };
  }

  const hasDebit = DEBIT_VERB_REGEX.test(body) || TRANSACTION_MADE_REGEX.test(body);
  const hasCredit = CREDIT_VERB_REGEX.test(body);

  if (STATEMENT_ALERT_REGEX.test(body) && !hasDebit) {
    return {
      detectedKind: "STATEMENT_ALERT",
      eventType: "UNKNOWN",
      possibleEventTypes: ["UNKNOWN"],
      sourceAccountLast4: null,
      destinationAccountLast4: null,
      isDualAccountMovement: false,
      reviewReason: null,
    };
  }

  if (REFUND_REGEX.test(body)) {
    const ev: SmsFinancialEventType = REVERSAL_SPECIFIC_REGEX.test(body) ? "REVERSAL" : "REFUND";
    return {
      detectedKind: "REFUND",
      eventType: ev,
      possibleEventTypes: [ev],
      sourceAccountLast4: null,
      destinationAccountLast4: null,
      isDualAccountMovement: false,
      reviewReason: null,
    };
  }

  if (EMI_INFO_REGEX.test(body) && !hasDebit) {
    return {
      detectedKind: "EMI_INFO",
      eventType: "UNKNOWN",
      possibleEventTypes: ["UNKNOWN"],
      sourceAccountLast4: null,
      destinationAccountLast4: null,
      isDualAccountMovement: false,
      reviewReason: null,
    };
  }

  // Dual-account incoming credit (e.g. CUB: "Your a/c X is credited ... and debited from a/c Y")
  // Ownership of source account Y is unknown in parser layer -> requires review (TRANSFER vs INCOME)
  const creditedFromAc = CREDITED_DEBITED_FROM_AC_REGEX.exec(body);
  if (creditedFromAc?.[1] && creditedFromAc[2]) {
    return {
      detectedKind: "UNKNOWN",
      eventType: "UNKNOWN",
      possibleEventTypes: ["ACCOUNT_TRANSFER", "INCOME"],
      sourceAccountLast4: creditedFromAc[2],
      destinationAccountLast4: creditedFromAc[1],
      isDualAccountMovement: true,
      reviewReason: "SOURCE_ACCOUNT_OWNERSHIP_UNKNOWN",
    };
  }

  // Dual-account outgoing transfer: "Your a/c X is debited ... and credited to a/c Y" -> ACCOUNT_TRANSFER
  const debitedToAc = DEBITED_CREDITED_TO_AC_REGEX.exec(body);
  if (debitedToAc?.[1] && debitedToAc[2]) {
    return {
      detectedKind: "TRANSFER",
      eventType: "ACCOUNT_TRANSFER",
      possibleEventTypes: ["ACCOUNT_TRANSFER"],
      sourceAccountLast4: debitedToAc[1],
      destinationAccountLast4: debitedToAc[2],
      isDualAccountMovement: true,
      reviewReason: null,
    };
  }
  if (GENERIC_AC_TRANSFER_REGEX.test(body)) {
    return {
      detectedKind: "TRANSFER",
      eventType: "ACCOUNT_TRANSFER",
      possibleEventTypes: ["ACCOUNT_TRANSFER"],
      sourceAccountLast4: null,
      destinationAccountLast4: null,
      isDualAccountMovement: true,
      reviewReason: null,
    };
  }

  if (hasDebit && hasCredit) {
    if (/\bdebited\b.*\bcredited\b/i.test(body)) {
      const ev: SmsFinancialEventType = isCardInstrument ? "CREDIT_CARD_PURCHASE" : "EXPENSE";
      return {
        detectedKind: "EXPENSE",
        eventType: ev,
        possibleEventTypes: [ev],
        sourceAccountLast4: null,
        destinationAccountLast4: null,
        isDualAccountMovement: false,
        reviewReason: null,
      };
    }
    return null;
  }

  if (hasDebit) {
    const ev: SmsFinancialEventType = isCardInstrument ? "CREDIT_CARD_PURCHASE" : "EXPENSE";
    return {
      detectedKind: "EXPENSE",
      eventType: ev,
      possibleEventTypes: [ev],
      sourceAccountLast4: null,
      destinationAccountLast4: null,
      isDualAccountMovement: false,
      reviewReason: null,
    };
  }

  if (hasCredit) {
    return {
      detectedKind: "INCOME",
      eventType: "INCOME",
      possibleEventTypes: ["INCOME"],
      sourceAccountLast4: null,
      destinationAccountLast4: null,
      isDualAccountMovement: false,
      reviewReason: null,
    };
  }

  return null;
}

/**
 * Resolves a dual-account incoming credit candidate once user account ownership is known
 * (e.g. from PostgreSQL BankAccount or mobile SQLite cache). Pure function with zero DB/API coupling.
 */
export function resolveAccountMovementEvent(
  candidate: Pick<
    ParsedSmsCandidate,
    | "eventType"
    | "detectedKind"
    | "possibleEventTypes"
    | "sourceAccountLast4"
    | "suggestedCategoryName"
  >,
  ownedAccountLast4s: ReadonlySet<string> | readonly string[],
): {
  eventType: SmsFinancialEventType;
  detectedKind: DetectedTransactionKind;
  suggestedCategoryName: string | null;
} {
  if (candidate.eventType !== "UNKNOWN") {
    return {
      eventType: candidate.eventType,
      detectedKind: candidate.detectedKind,
      suggestedCategoryName: candidate.suggestedCategoryName,
    };
  }

  const owned =
    ownedAccountLast4s instanceof Set ? ownedAccountLast4s : new Set(ownedAccountLast4s);

  if (
    candidate.possibleEventTypes.includes("ACCOUNT_TRANSFER") &&
    candidate.sourceAccountLast4 &&
    owned.has(candidate.sourceAccountLast4)
  ) {
    return {
      eventType: "ACCOUNT_TRANSFER",
      detectedKind: "TRANSFER",
      suggestedCategoryName: null,
    };
  }

  if (candidate.possibleEventTypes.includes("INCOME")) {
    return {
      eventType: "INCOME",
      detectedKind: "INCOME",
      suggestedCategoryName: null,
    };
  }

  return {
    eventType: "UNKNOWN",
    detectedKind: "UNKNOWN",
    suggestedCategoryName: null,
  };
}

/**
 * Deterministic, pure-TypeScript Indian bank/UPI/card SMS parser & intelligence classifier.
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

  const bank = detectBankCode(senderId, normalizedBody);
  const cardProductName = extractCardProductName(normalizedBody);
  const isCardInstrument = CARD_HINT_REGEX.test(normalizedBody) || cardProductName !== null;
  const referenceNumber = extractReference(normalizedBody);
  const rawMerchant = extractMerchant(normalizedBody);
  const merchantAnalysis = analyzeMerchantIdentifier(rawMerchant);
  const dateTime = extractTransactionDateTimeIst(normalizedBody, input.occurredAt);

  let classification = classifyTransactionEvent(normalizedBody, isCardInstrument);

  if (!classification) {
    const preScanLast4 = extractInstrumentSuffixes(normalizedBody, isCardInstrument, false).last4;
    const looksLikeTransactionalEvent =
      AMBIGUOUS_TXN_REVIEW_REGEX.test(normalizedBody) &&
      !REMINDER_OR_DUE_REGEX.test(normalizedBody) &&
      (bank.bankCode !== "UNKNOWN" ||
        preScanLast4 !== null ||
        referenceNumber !== null ||
        isCardInstrument);

    if (!looksLikeTransactionalEvent) {
      return {
        status: "IGNORED",
        parserVersion: SMS_PARSER_VERSION,
        reason: "AMBIGUOUS_DIRECTION",
        detail: "Could not unambiguously determine transaction direction.",
      };
    }

    classification = {
      detectedKind: "UNKNOWN",
      eventType: "UNKNOWN",
      possibleEventTypes: ["UNKNOWN"],
      sourceAccountLast4: null,
      destinationAccountLast4: null,
      isDualAccountMovement: false,
      reviewReason: "AMBIGUOUS_DIRECTION",
    };
  }

  const instruments = extractInstrumentSuffixes(
    normalizedBody,
    isCardInstrument,
    classification.isDualAccountMovement,
  );

  const accountLast4 = instruments.hasAmbiguousCardSuffix
    ? null
    : classification.eventType === "ACCOUNT_TRANSFER"
      ? (classification.sourceAccountLast4 ?? instruments.last4)
      : classification.destinationAccountLast4
        ? classification.destinationAccountLast4
        : instruments.last4;

  const sourceAccountLast4 =
    classification.sourceAccountLast4 ??
    (classification.eventType === "EXPENSE" ||
    classification.eventType === "ACCOUNT_TRANSFER" ||
    classification.eventType === "CREDIT_CARD_PURCHASE"
      ? accountLast4
      : null);

  const destinationAccountLast4 =
    classification.destinationAccountLast4 ??
    (classification.eventType === "INCOME" ? accountLast4 : null);

  const categorySuggestion = suggestCategoryForSms({
    eventType: classification.eventType,
    merchant: merchantAnalysis.isOpaqueMerchant ? null : merchantAnalysis.originalMerchant,
    body: normalizedBody,
  });

  const confidenceReasons: ConfidenceReason[] = [];
  let score = 0;

  score += 40;
  confidenceReasons.push({
    code: "AMOUNT_EXTRACTED",
    points: 40,
    detail: "Exact integer paise amount extracted.",
  });

  if (classification.eventType === "UNKNOWN") {
    const penaltyDetail =
      classification.reviewReason === "SOURCE_ACCOUNT_OWNERSHIP_UNKNOWN"
        ? "Incoming credit references a source account; ownership must be verified (transfer vs income)."
        : "Transaction direction or classification is ambiguous; requires manual review.";
    score -= 20;
    confidenceReasons.push({
      code: "AMBIGUOUS_PENALTY",
      points: -20,
      detail: penaltyDetail,
    });
  } else {
    score += 25;
    confidenceReasons.push({
      code: "DIRECTION_CLEAR",
      points: 25,
      detail: `Classified as ${classification.eventType}.`,
    });
  }

  if (instruments.hasAmbiguousCardSuffix) {
    score -= 25;
    confidenceReasons.push({
      code: "AMBIGUOUS_PENALTY",
      points: -25,
      detail: `Multiple conflicting card/account suffixes found (${instruments.ambiguousCardSuffixes.join(", ")}); manual selection required.`,
    });
  } else if (accountLast4) {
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

  if (merchantAnalysis.originalMerchant && !merchantAnalysis.isOpaqueMerchant) {
    score += 5;
    confidenceReasons.push({
      code: "MERCHANT_EXTRACTED",
      points: 5,
      detail: "Merchant or named counterparty extracted.",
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

  if (cardProductName) {
    score += 5;
    confidenceReasons.push({
      code: "CARD_PRODUCT_EXTRACTED",
      points: 5,
      detail: `Identified card product: ${cardProductName}.`,
    });
  }

  if (dateTime.hasExplicitDate) {
    score += 5;
    confidenceReasons.push({
      code: "TIMESTAMP_EXTRACTED",
      points: 5,
      detail: dateTime.hasExplicitTime
        ? `Extracted IST date (${dateTime.dateIst}) and time (${dateTime.timeIst}).`
        : `Extracted IST date (${dateTime.dateIst}).`,
    });
  }

  const hasHardReviewCondition =
    classification.eventType === "UNKNOWN" || instruments.hasAmbiguousCardSuffix;

  const finalScore = Math.min(hasHardReviewCondition ? 65 : 100, Math.max(0, score));
  const needsReview = hasHardReviewCondition || finalScore < 70;

  const reviewReason: CandidateReviewReason | null = instruments.hasAmbiguousCardSuffix
    ? "AMBIGUOUS_CARD_SUFFIX"
    : (classification.reviewReason ?? (needsReview ? "LOW_CONFIDENCE" : null));

  return {
    status: "PARSED",
    parserVersion: SMS_PARSER_VERSION,
    candidate: {
      parserVersion: SMS_PARSER_VERSION,
      bankCode: bank.bankCode,
      bankName: bank.bankName,
      senderId,
      detectedKind: classification.detectedKind,
      eventType: classification.eventType,
      possibleEventTypes: classification.possibleEventTypes,
      amountPaise: amountResult.value.amountPaise,
      accountLast4,
      sourceAccountLast4,
      destinationAccountLast4,
      ambiguousCardSuffixes: instruments.ambiguousCardSuffixes,
      cardProductName,
      merchant: merchantAnalysis.originalMerchant,
      normalizedMerchant: merchantAnalysis.normalizedIdentifier,
      merchantKind: merchantAnalysis.merchantKind,
      isOpaqueMerchant: merchantAnalysis.isOpaqueMerchant,
      referenceNumber,
      occurredAt: dateTime.occurredAt,
      transactionDateIst: dateTime.dateIst,
      transactionTimeIst: dateTime.timeIst,
      suggestedCategoryName: categorySuggestion?.categoryName ?? null,
      suggestedCategoryReason: categorySuggestion
        ? categorySuggestion.matchedKeyword
          ? `Matched keyword ${categorySuggestion.matchedKeyword}`
          : `Default category for ${classification.eventType}`
        : null,
      confidenceScore: finalScore,
      needsReview,
      reviewReason,
      confidenceReasons,
      isCardInstrument,
    },
  };
}
