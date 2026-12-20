import type { BankCode } from "./types.js";

export interface BankDetectionResult {
  bankCode: BankCode;
  matchedBy: "SENDER" | "BODY" | "NONE";
}

const BANK_SENDER_RULES: ReadonlyArray<{ bankCode: BankCode; pattern: RegExp }> = [
  { bankCode: "HDFC", pattern: /HDFC/i },
  { bankCode: "ICICI", pattern: /ICICI/i },
  { bankCode: "SBI", pattern: /SBI(?:INB|UPI|CRD|BNK)?/i },
  { bankCode: "AXIS", pattern: /AXIS/i },
  { bankCode: "KOTAK", pattern: /KOTAK|KMBL/i },
  { bankCode: "AMEX", pattern: /AMEX/i },
];

const BANK_BODY_RULES: ReadonlyArray<{ bankCode: BankCode; pattern: RegExp }> = [
  { bankCode: "HDFC", pattern: /\bHDFC\s+Bank\b/i },
  { bankCode: "ICICI", pattern: /\bICICI\s+Bank\b/i },
  { bankCode: "SBI", pattern: /\b(?:State\s+Bank\s+of\s+India|SBI\s+(?:Card|Bank|A\/c|UPI))\b/i },
  { bankCode: "AXIS", pattern: /\bAxis\s+Bank\b/i },
  { bankCode: "KOTAK", pattern: /\bKotak(?:\s+Mahindra)?\s+Bank\b/i },
  { bankCode: "AMEX", pattern: /\b(?:American\s+Express|Amex)\b/i },
  { bankCode: "GENERIC_UPI", pattern: /\bUPI\b|\bVPA\b/i },
];

export function detectBankCode(
  senderId: string | null | undefined,
  body: string,
): BankDetectionResult {
  if (senderId) {
    for (const rule of BANK_SENDER_RULES) {
      if (rule.pattern.test(senderId)) {
        return { bankCode: rule.bankCode, matchedBy: "SENDER" };
      }
    }
  }
  for (const rule of BANK_BODY_RULES) {
    if (rule.pattern.test(body)) {
      return { bankCode: rule.bankCode, matchedBy: "BODY" };
    }
  }
  return { bankCode: "UNKNOWN", matchedBy: "NONE" };
}
