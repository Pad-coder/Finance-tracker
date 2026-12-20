export const SMS_PARSER_VERSION = "1.0.0" as const;

export type SmsSourceType = "ANDROID_SMS" | "SHARE_TEXT" | "CSV_BANK" | "CSV_CREDIT_CARD";

export type BankCode =
  "HDFC" | "ICICI" | "SBI" | "AXIS" | "KOTAK" | "AMEX" | "GENERIC_UPI" | "UNKNOWN";

export type DetectedTransactionKind =
  "EXPENSE" | "INCOME" | "REFUND" | "CC_PAYMENT" | "TRANSFER" | "STATEMENT_ALERT" | "EMI_INFO";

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
    | "AMBIGUOUS_PENALTY";
  points: number;
  detail: string;
}

export interface ParsedSmsCandidate {
  parserVersion: typeof SMS_PARSER_VERSION;
  bankCode: BankCode;
  senderId: string | null;
  detectedKind: DetectedTransactionKind;
  amountPaise: bigint;
  accountLast4: string | null;
  merchant: string | null;
  referenceNumber: string | null;
  occurredAt: Date;
  confidenceScore: number;
  needsReview: boolean;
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
