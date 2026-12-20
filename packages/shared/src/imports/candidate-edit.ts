import {
  MoneyValidationError,
  paiseToString,
  parseInrStringToPaise,
  parsePositivePaiseString,
} from "../money/paise.js";
import { parseCalendarDateString } from "../types/date.js";

export type EditableImportEventType =
  "EXPENSE" | "INCOME" | "CREDIT_CARD_PURCHASE" | "TRANSFER" | "CC_PAYMENT" | "REFUND" | "REVERSAL";

export type LedgerStorageKind =
  "EXPENSE" | "INCOME" | "TRANSFER" | "CC_PAYMENT" | "REFUND" | "REVERSAL";

export interface CandidateEditValidationInput {
  eventType: EditableImportEventType;
  /** Either INR string ("1,250.50") or positive integer paise string when `amountIsPaise: true` */
  amountInput: string;
  amountIsPaise?: boolean;
  description: string;
  merchant?: string | null;
  /** YYYY-MM-DD (IST) or full ISO timestamp if `occurredAtIso` is given */
  dateYmd?: string;
  /** HH:mm (24h IST) */
  timeHm?: string;
  occurredAtIso?: string;
  bankAccountId?: string | null;
  toBankAccountId?: string | null;
  creditCardId?: string | null;
  categoryId?: string | null;
  categoryKind?: "EXPENSE" | "INCOME" | null;
  originalTransactionId?: string | null;
  notes?: string | null;
}

export interface NormalizedCandidateEdit {
  eventType: EditableImportEventType;
  ledgerKind: LedgerStorageKind;
  amountPaise: string;
  description: string;
  merchant: string | null;
  occurredAtIso: string;
  bankAccountId: string | null;
  toBankAccountId: string | null;
  creditCardId: string | null;
  categoryId: string | null;
  originalTransactionId: string | null;
  notes: string | null;
}

export type CandidateEditValidationResult =
  | { valid: true; normalized: NormalizedCandidateEdit }
  | { valid: false; errors: Record<string, string>; message: string };

const TIME_HM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Combines IST calendar date (YYYY-MM-DD) + IST time (HH:mm) into a UTC ISO-8601
 * string with explicit +05:30 offset, validating real calendar bounds (no Feb 30, etc.).
 */
export function buildIstOccurredAtIso(dateYmd: string, timeHm = "09:00"): string | null {
  const trimmedDate = dateYmd.trim();
  const trimmedTime = timeHm.trim() || "09:00";

  try {
    parseCalendarDateString(trimmedDate);
  } catch {
    return null;
  }

  const timeMatch = TIME_HM_REGEX.exec(trimmedTime);
  if (!timeMatch) {
    return null;
  }

  const candidate = `${trimmedDate}T${timeMatch[1]}:${timeMatch[2]}:00.000+05:30`;
  const parsed = new Date(candidate);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
}

export function mapEditableEventToLedgerKind(
  eventType: EditableImportEventType,
): LedgerStorageKind {
  if (eventType === "CREDIT_CARD_PURCHASE") {
    return "EXPENSE";
  }
  return eventType;
}

export function mapStorageKindToEditableEvent(
  kind: string,
  hasCreditCard: boolean,
): EditableImportEventType {
  switch (kind) {
    case "EXPENSE":
      return hasCreditCard ? "CREDIT_CARD_PURCHASE" : "EXPENSE";
    case "INCOME":
      return "INCOME";
    case "TRANSFER":
      return "TRANSFER";
    case "CC_PAYMENT":
      return "CC_PAYMENT";
    case "REFUND":
      return "REFUND";
    case "REVERSAL":
      return "REVERSAL";
    default:
      return hasCreditCard ? "CREDIT_CARD_PURCHASE" : "EXPENSE";
  }
}

export function validateImportCandidateEdit(
  input: CandidateEditValidationInput,
): CandidateEditValidationResult {
  const errors: Record<string, string> = {};

  // 1. BigInt money validation (zero floating point)
  let amountPaiseStr = "";
  try {
    const parsedPaise = input.amountIsPaise
      ? parsePositivePaiseString(input.amountInput.trim())
      : parseInrStringToPaise(input.amountInput.trim());
    if (parsedPaise <= 0n) {
      errors.amount = "Amount must be greater than ₹0.00.";
    } else {
      amountPaiseStr = paiseToString(parsedPaise);
    }
  } catch (err) {
    if (err instanceof MoneyValidationError) {
      errors.amount = err.message;
    } else {
      errors.amount = "Enter a valid INR amount with at most 2 decimal places.";
    }
  }

  // 2. Description validation
  const description = input.description.trim();
  if (description.length === 0) {
    errors.description = "Description is required.";
  } else if (description.length > 255) {
    errors.description = "Description cannot exceed 255 characters.";
  }

  // 3. Date & time validation
  let occurredAtIso: string | null = null;
  if (input.occurredAtIso !== undefined) {
    const trimmed = input.occurredAtIso.trim();
    const dt = new Date(trimmed);
    if (trimmed.length === 0 || Number.isNaN(dt.getTime())) {
      errors.date = "Enter a valid transaction date and time.";
    } else {
      occurredAtIso = dt.toISOString();
    }
  } else if (input.dateYmd !== undefined) {
    occurredAtIso = buildIstOccurredAtIso(input.dateYmd, input.timeHm ?? "09:00");
    if (!occurredAtIso) {
      errors.date = "Enter a valid date (YYYY-MM-DD) and 24h time (HH:mm).";
    }
  } else {
    errors.date = "Transaction date is required.";
  }

  // 4. Conditional event-type validation
  const bankAccountId = input.bankAccountId?.trim() || null;
  const toBankAccountId = input.toBankAccountId?.trim() || null;
  const creditCardId = input.creditCardId?.trim() || null;
  const categoryId = input.categoryId?.trim() || null;
  const originalTransactionId = input.originalTransactionId?.trim() || null;

  switch (input.eventType) {
    case "EXPENSE":
      if (!bankAccountId) {
        errors.bankAccountId = "Select a bank account for this expense.";
      }
      if (creditCardId) {
        errors.creditCardId =
          "Bank expense cannot target a credit card. Use Card Purchase instead.";
      }
      if (toBankAccountId) {
        errors.toBankAccountId = "Destination account applies only to transfers.";
      }
      if (!categoryId) {
        errors.categoryId = "Select an expense category.";
      } else if (input.categoryKind && input.categoryKind !== "EXPENSE") {
        errors.categoryId = "Selected category must be an EXPENSE category.";
      }
      break;

    case "INCOME":
      if (!bankAccountId) {
        errors.bankAccountId = "Select a receiving bank account for income.";
      }
      if (creditCardId) {
        errors.creditCardId = "Income cannot target a credit card.";
      }
      if (toBankAccountId) {
        errors.toBankAccountId = "Destination account applies only to transfers.";
      }
      if (!categoryId) {
        errors.categoryId = "Select an income category.";
      } else if (input.categoryKind && input.categoryKind !== "INCOME") {
        errors.categoryId = "Selected category must be an INCOME category.";
      }
      break;

    case "CREDIT_CARD_PURCHASE":
      if (!creditCardId) {
        errors.creditCardId = "Select a credit card for this purchase.";
      }
      if (bankAccountId) {
        errors.bankAccountId = "Card purchase cannot select a bank account directly.";
      }
      if (toBankAccountId) {
        errors.toBankAccountId = "Destination account applies only to transfers.";
      }
      if (!categoryId) {
        errors.categoryId = "Select an expense category.";
      } else if (input.categoryKind && input.categoryKind !== "EXPENSE") {
        errors.categoryId = "Card purchase requires an EXPENSE category.";
      }
      break;

    case "TRANSFER":
      if (!bankAccountId) {
        errors.bankAccountId = "Select a source bank account.";
      }
      if (!toBankAccountId) {
        errors.toBankAccountId = "Select a destination bank account.";
      } else if (bankAccountId && toBankAccountId === bankAccountId) {
        errors.toBankAccountId = "Source and destination accounts must be different.";
      }
      if (creditCardId) {
        errors.creditCardId =
          "Account transfers cannot use a credit card. Use Card Repayment instead.";
      }
      if (categoryId) {
        errors.categoryId = "Transfers do not use expense/income categories.";
      }
      break;

    case "CC_PAYMENT":
      if (!bankAccountId) {
        errors.bankAccountId = "Select the paying bank account.";
      }
      if (!creditCardId) {
        errors.creditCardId = "Select the credit card being paid.";
      }
      if (toBankAccountId) {
        errors.toBankAccountId = "Destination bank account cannot be set on card repayment.";
      }
      if (categoryId) {
        errors.categoryId = "Card repayments do not create an expense category line.";
      }
      break;

    case "REFUND":
      if (!bankAccountId && !creditCardId) {
        errors.bankAccountId = "Select the refunded bank account or credit card.";
      }
      if (bankAccountId && creditCardId) {
        errors.creditCardId =
          "Choose either a bank account or a credit card for a refund, not both.";
      }
      if (toBankAccountId) {
        errors.toBankAccountId = "Destination account applies only to transfers.";
      }
      if (!categoryId && !originalTransactionId) {
        errors.categoryId =
          "Select an expense category or original expense transaction for this refund.";
      } else if (categoryId && input.categoryKind && input.categoryKind !== "EXPENSE") {
        errors.categoryId = "Refund category must be an EXPENSE category.";
      }
      break;

    case "REVERSAL":
      if (!originalTransactionId) {
        errors.originalTransactionId =
          "Select the original transaction to reverse (or choose Refund if not in ledger).";
      }
      if (toBankAccountId) {
        errors.toBankAccountId = "Destination account applies only to transfers.";
      }
      break;
  }

  const firstError = Object.values(errors)[0];
  if (firstError || !occurredAtIso) {
    return {
      valid: false,
      errors,
      message: firstError ?? "Validation failed.",
    };
  }

  const merchantRaw = input.merchant?.trim() || null;
  const notesRaw = input.notes?.trim() || null;

  return {
    valid: true,
    normalized: {
      eventType: input.eventType,
      ledgerKind: mapEditableEventToLedgerKind(input.eventType),
      amountPaise: amountPaiseStr,
      description: description.slice(0, 255),
      merchant: merchantRaw ? merchantRaw.slice(0, 120) : null,
      occurredAtIso,
      bankAccountId:
        input.eventType === "CREDIT_CARD_PURCHASE" || input.eventType === "REVERSAL"
          ? null
          : bankAccountId,
      toBankAccountId: input.eventType === "TRANSFER" ? toBankAccountId : null,
      creditCardId:
        input.eventType === "EXPENSE" ||
        input.eventType === "INCOME" ||
        input.eventType === "TRANSFER" ||
        input.eventType === "REVERSAL"
          ? null
          : creditCardId,
      categoryId:
        input.eventType === "TRANSFER" ||
        input.eventType === "CC_PAYMENT" ||
        input.eventType === "REVERSAL"
          ? null
          : categoryId,
      originalTransactionId:
        input.eventType === "REFUND" || input.eventType === "REVERSAL"
          ? originalTransactionId
          : null,
      notes: notesRaw ? notesRaw.slice(0, 500) : null,
    },
  };
}
