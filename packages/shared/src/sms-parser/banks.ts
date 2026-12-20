import type { BankCode } from "./types.js";

export interface BankDetectionResult {
  bankCode: BankCode;
  bankName: string;
  matchedBy: "SENDER" | "BODY" | "NONE";
}

const BANK_DISPLAY_NAMES: Record<BankCode, string> = {
  HDFC: "HDFC Bank",
  ICICI: "ICICI Bank",
  SBI: "State Bank of India",
  AXIS: "Axis Bank",
  KOTAK: "Kotak Mahindra Bank",
  AMEX: "American Express",
  CUB: "City Union Bank",
  GENERIC_UPI: "UPI",
  UNKNOWN: "Unknown Bank",
};

const BANK_SENDER_RULES: ReadonlyArray<{ bankCode: BankCode; pattern: RegExp }> = [
  { bankCode: "HDFC", pattern: /HDFC/i },
  { bankCode: "ICICI", pattern: /ICICI/i },
  { bankCode: "SBI", pattern: /SBI(?:INB|UPI|CRD|BNK)?/i },
  { bankCode: "AXIS", pattern: /AXIS/i },
  { bankCode: "KOTAK", pattern: /KOTAK|KMBL/i },
  { bankCode: "AMEX", pattern: /AMEX/i },
  { bankCode: "CUB", pattern: /(?:^|-)CUB(?:BNK|SMS|BK)?$/i },
];

const BANK_BODY_RULES: ReadonlyArray<{ bankCode: BankCode; pattern: RegExp }> = [
  { bankCode: "HDFC", pattern: /\bHDFC\s+Bank\b/i },
  { bankCode: "ICICI", pattern: /\bICICI\s+Bank\b/i },
  { bankCode: "SBI", pattern: /\b(?:State\s+Bank\s+of\s+India|SBI\s+(?:Card|Bank|A\/c|UPI))\b/i },
  { bankCode: "AXIS", pattern: /\bAxis\s+Bank\b/i },
  { bankCode: "KOTAK", pattern: /\bKotak(?:\s+Mahindra)?\s+Bank\b/i },
  { bankCode: "AMEX", pattern: /\b(?:American\s+Express|Amex)\b/i },
  {
    bankCode: "CUB",
    pattern: /(?:-\s*CUB(?:\b|$)|\bCity\s+Union\s+Bank\b|\bCUB\s+(?:Bank|A\/c|Card|UPI)\b)/i,
  },
  { bankCode: "GENERIC_UPI", pattern: /\bUPI\b|\bVPA\b/i },
];

const CARD_PRODUCT_PATTERNS: readonly RegExp[] = [
  /\b(?:HDFC\s+Bank|ICICI\s+Bank|State\s+Bank\s+of\s+India|SBI|Axis\s+Bank|Kotak(?:\s+Mahindra)?\s+Bank|American\s+Express|Amex|CUB)\s+([A-Za-z0-9][A-Za-z0-9\s+-]{1,32}?)\s+(?:Credit|Debit)?\s*Card\b/i,
];

const INVALID_CARD_PRODUCT_WORDS =
  /^(?:credit|debit|prepaid|corporate|business|your|the|my|a\/c|acct|account|ending|no\.?|number)$/i;

export function getBankDisplayName(bankCode: BankCode): string {
  return BANK_DISPLAY_NAMES[bankCode];
}

export function extractCardProductName(body: string): string | null {
  for (const re of CARD_PRODUCT_PATTERNS) {
    const match = re.exec(body);
    if (match?.[1]) {
      const candidate = match[1].trim().replace(/\s+/g, " ");
      if (candidate.length >= 2 && !INVALID_CARD_PRODUCT_WORDS.test(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function detectBankCode(
  senderId: string | null | undefined,
  body: string,
): BankDetectionResult {
  if (senderId) {
    for (const rule of BANK_SENDER_RULES) {
      if (rule.pattern.test(senderId)) {
        return {
          bankCode: rule.bankCode,
          bankName: BANK_DISPLAY_NAMES[rule.bankCode],
          matchedBy: "SENDER",
        };
      }
    }
  }
  for (const rule of BANK_BODY_RULES) {
    if (rule.pattern.test(body)) {
      return {
        bankCode: rule.bankCode,
        bankName: BANK_DISPLAY_NAMES[rule.bankCode],
        matchedBy: "BODY",
      };
    }
  }
  return {
    bankCode: "UNKNOWN",
    bankName: BANK_DISPLAY_NAMES.UNKNOWN,
    matchedBy: "NONE",
  };
}
