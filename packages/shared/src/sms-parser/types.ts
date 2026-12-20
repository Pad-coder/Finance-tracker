export const SMS_PARSER_VERSION = "2.0.0" as const;

export type SmsSourceType = "ANDROID_SMS" | "SHARE_TEXT" | "CSV_BANK" | "CSV_CREDIT_CARD";

export type BankCode =
  "HDFC" | "ICICI" | "SBI" | "AXIS" | "KOTAK" | "AMEX" | "CUB" | "GENERIC_UPI" | "UNKNOWN";

export type DetectedTransactionKind =
  | "EXPENSE"
  | "INCOME"
  | "REFUND"
  | "CC_PAYMENT"
  | "TRANSFER"
  | "STATEMENT_ALERT"
  | "EMI_INFO"
  | "UNKNOWN";

export type SmsFinancialEventType =
  | "EXPENSE"
  | "INCOME"
  | "ACCOUNT_TRANSFER"
  | "CREDIT_CARD_PURCHASE"
  | "CREDIT_CARD_REPAYMENT"
  | "REFUND"
  | "REVERSAL"
  | "UNKNOWN";

export type MerchantKind = "NAMED_MERCHANT" | "NAMED_VPA" | "OPAQUE_VPA" | "UNKNOWN";

export type CandidateReviewReason =
  | "SOURCE_ACCOUNT_OWNERSHIP_UNKNOWN"
  | "AMBIGUOUS_CARD_SUFFIX"
  | "AMBIGUOUS_DIRECTION"
  | "LOW_CONFIDENCE";

export interface CategorySuggestion {
  categoryName: string;
  kind: "INCOME" | "EXPENSE";
  confidence: "HIGH" | "MEDIUM" | "LOW";
  matchedKeyword: string | null;
}

export type SmsFilterReason =
  | "EMPTY_MESSAGE"
  | "NON_DLT_SENDER"
  | "OTP_OR_SECURITY"
  | "PROMOTIONAL"
  | "DECLINED_OR_FAILED"
  | "PENDING_TRANSACTION"
  | "NO_AMOUNT_FOUND"
  | "INVALID_AMOUNT_PRECISION"
  | "AMBIGUOUS_AMOUNT"
  | "AMBIGUOUS_DIRECTION"
  | "NON_TRANSACTIONAL";

export interface ConfidenceReason {
  code:
    | "AMOUNT_EXTRACTED"
    | "DIRECTION_CLEAR"
    | "LAST4_EXTRACTED"
    | "REFERENCE_EXTRACTED"
    | "MERCHANT_EXTRACTED"
    | "BANK_RULE_MATCHED"
    | "CARD_PRODUCT_EXTRACTED"
    | "TIMESTAMP_EXTRACTED"
    | "AMBIGUOUS_PENALTY";
  points: number;
  detail: string;
}

export interface ParsedSmsCandidate {
  parserVersion: typeof SMS_PARSER_VERSION;
  bankCode: BankCode;
  bankName: string;
  senderId: string | null;
  detectedKind: DetectedTransactionKind;
  eventType: SmsFinancialEventType;
  possibleEventTypes: SmsFinancialEventType[];
  amountPaise: bigint;
  accountLast4: string | null;
  sourceAccountLast4: string | null;
  destinationAccountLast4: string | null;
  ambiguousCardSuffixes: string[];
  cardProductName: string | null;
  merchant: string | null;
  normalizedMerchant: string;
  merchantKind: MerchantKind;
  isOpaqueMerchant: boolean;
  referenceNumber: string | null;
  occurredAt: Date;
  transactionDateIst: string | null;
  transactionTimeIst: string | null;
  suggestedCategoryName: string | null;
  suggestedCategoryReason: string | null;
  confidenceScore: number;
  needsReview: boolean;
  reviewReason: CandidateReviewReason | null;
  confidenceReasons: ConfidenceReason[];
  isCardInstrument: boolean;
}

export interface SmsParseInput {
  body: string;
  senderId?: string | null;
  occurredAt: Date;
  /**
   * When true (e.g., Android inbox/receiver mode), enforces DLT alphanumeric sender format.
   * Should be false for pasted/shared alert text where sender ID may be unavailable.
   */
  requireDltSender?: boolean;
}

export type SmsParseResult =
  | {
      status: "PARSED";
      parserVersion: typeof SMS_PARSER_VERSION;
      candidate: ParsedSmsCandidate;
    }
  | {
      status: "IGNORED";
      parserVersion: typeof SMS_PARSER_VERSION;
      reason: SmsFilterReason;
      detail: string;
    };
