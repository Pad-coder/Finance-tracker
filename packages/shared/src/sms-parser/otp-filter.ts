import type { SmsFilterReason } from "./types.js";

const DLT_SENDER_REGEX = /^(?:[A-Z]{2}-[A-Z0-9]{3,9}|[A-Z]{3,9})$/i;

const OTP_SECURITY_PATTERNS: readonly RegExp[] = [
  /\botp\b/i,
  /\bone[\s-]?time[\s-]?password\b/i,
  /\bverification\s+code\b/i,
  /\bsecurity\s+code\b/i,
  /\bpasscode\b/i,
  /\bcvv\b/i,
  /\bmpin\b/i,
  /\bupi\s+pin\b/i,
  /\bdo\s+not\s+share\b/i,
  /\bnever\s+share\b/i,
  /\bvalid\s+for\s+\d+\s*(?:min|mins|minute|minutes|sec|secs|seconds)\b/i,
  /\bsecret\s+code\b/i,
  /\b2fa\b/i,
  /\blogin\s+alert\b/i,
  /\blogged\s+in\s+from\b/i,
];

const PROMOTIONAL_PATTERNS: readonly RegExp[] = [
  /\bpre[\s-]?approved\b/i,
  /\blimit\s+(?:increase|enhanced|upgrade)\b/i,
  /\beligible\s+for\b/i,
  /\bapply\s+now\b/i,
  /\binstant\s+loan\b/i,
  /\bget\s+up\s*to\b/i,
  /\bcashback\s+offer\b/i,
  /\bclick\s+here\b/i,
  /\bspecial\s+offer\b/i,
  /\bcongratulations\b/i,
];

const DECLINED_FAILED_PATTERNS: readonly RegExp[] = [
  /\bdeclined\b/i,
  /\bfailed\b/i,
  /\bunsuccessful\b/i,
  /\bnot\s+completed\b/i,
  /\bcould\s+not\s+be\s+processed\b/i,
  /\btransaction\s+error\b/i,
  /\binsufficient\s+funds?\b/i,
  /\bwrong\s+pin\b/i,
  /\bincorrect\s+pin\b/i,
  /\bblocked\b/i,
  /\bexceeds?\s+(?:your\s+)?(?:card\s+)?limit\b/i,
];

const PENDING_PATTERNS: readonly RegExp[] = [
  /\bis\s+pending\b/i,
  /\bstatus\s*[:-]?\s*pending\b/i,
  /\bunder\s+process(?:ing)?\b/i,
  /\bwill\s+be\s+(?:credited|debited|processed)\b/i,
  /\bawaiting\s+confirmation\b/i,
  /\breceived\s+request\s+for\b/i,
];

export function isValidDltSender(senderId: string): boolean {
  const trimmed = senderId.trim();
  if (!trimmed) {
    return false;
  }
  // Reject numeric personal mobile numbers explicitly
  if (/^\+?\d{6,}$/.test(trimmed.replace(/[\s-]/g, ""))) {
    return false;
  }
  return DLT_SENDER_REGEX.test(trimmed);
}

export function checkPreParseFilter(
  body: string,
  senderId: string | null | undefined,
  requireDltSender: boolean,
): { reason: SmsFilterReason; detail: string } | null {
  if (!body || body.trim().length === 0) {
    return { reason: "EMPTY_MESSAGE", detail: "SMS body is empty." };
  }

  if (requireDltSender) {
    if (!senderId || !isValidDltSender(senderId)) {
      return {
        reason: "NON_DLT_SENDER",
        detail: "Sender ID does not match an Indian DLT header format.",
      };
    }
  }

  for (const re of OTP_SECURITY_PATTERNS) {
    if (re.test(body)) {
      return {
        reason: "OTP_OR_SECURITY",
        detail: "Message matches OTP or security-alert filter.",
      };
    }
  }

  for (const re of DECLINED_FAILED_PATTERNS) {
    if (re.test(body)) {
      return {
        reason: "DECLINED_OR_FAILED",
        detail: "Message indicates a declined or failed transaction.",
      };
    }
  }

  for (const re of PENDING_PATTERNS) {
    if (re.test(body)) {
      return {
        reason: "PENDING_TRANSACTION",
        detail: "Message indicates a pending/unsettled transaction.",
      };
    }
  }

  for (const re of PROMOTIONAL_PATTERNS) {
    if (re.test(body)) {
      return {
        reason: "PROMOTIONAL",
        detail: "Message matches promotional/offer filter.",
      };
    }
  }

  return null;
}
