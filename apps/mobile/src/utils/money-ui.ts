import { formatPaiseToInr, paiseToString, parseInrStringToPaise } from "@rupee-ledger/shared";

export type QuickAddKind = "EXPENSE" | "INCOME" | "TRANSFER" | "CC_PURCHASE" | "CC_PAYMENT";

export interface QuickAddFormValues {
  kind: QuickAddKind;
  amountInr: string;
  description: string;
  accountId?: string;
  toAccountId?: string;
  creditCardId?: string;
  categoryId?: string;
  occurredAtIso?: string;
}

export interface BuiltOutboxMutation {
  mutationType: string;
  entityType: string;
  httpMethod: "POST";
  endpoint: string;
  payload: Record<string, unknown>;
}

/**
 * Parses user-entered INR text (e.g. "1,250.75" or "₹500") into a strictly positive
 * integer paise string using @rupee-ledger/shared (zero floating-point math).
 */
export function parsePositiveInrInputToPaiseString(input: string): string {
  const paise = parseInrStringToPaise(input);
  if (paise <= 0n) {
    throw new Error("Amount must be greater than ₹0.00.");
  }
  return paiseToString(paise);
}

/**
 * Parses user-entered INR text (e.g. "0", "1,250.75") into a non-negative
 * integer paise string using @rupee-ledger/shared (zero floating-point math).
 */
export function parseNonNegativeInrInputToPaiseString(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return "0";
  }
  const paise = parseInrStringToPaise(trimmed);
  if (paise < 0n) {
    throw new Error("Amount cannot be negative.");
  }
  return paiseToString(paise);
}

export function formatPaiseSafe(paiseText: string, masked = false): string {
  if (masked) {
    return "₹•••••";
  }
  if (!/^-?\d+$/.test(paiseText)) {
    return "₹0.00";
  }
  return formatPaiseToInr(BigInt(paiseText));
}

export function buildOutboxMutationFromQuickAdd(values: QuickAddFormValues): BuiltOutboxMutation {
  const amountPaise = parsePositiveInrInputToPaiseString(values.amountInr);
  const description = values.description.trim();
  const occurredAt = values.occurredAtIso ?? new Date().toISOString();

  if (description.length === 0) {
    throw new Error("Description is required.");
  }

  switch (values.kind) {
    case "EXPENSE":
      if (!values.accountId && !values.categoryId) {
        throw new Error("Select an account and expense category.");
      }
      if (!values.accountId) {
        throw new Error("Select an account.");
      }
      if (!values.categoryId) {
        throw new Error("Select an expense category.");
      }
      return {
        mutationType: "transaction.expense",
        entityType: "transaction",
        httpMethod: "POST",
        endpoint: "/api/v1/transactions/expense",
        payload: {
          accountId: values.accountId,
          categoryId: values.categoryId,
          amountPaise,
          description,
          occurredAt,
        },
      };
    case "INCOME":
      if (!values.accountId && !values.categoryId) {
        throw new Error("Select an account and income category.");
      }
      if (!values.accountId) {
        throw new Error("Select an account.");
      }
      if (!values.categoryId) {
        throw new Error("Select an income category.");
      }
      return {
        mutationType: "transaction.income",
        entityType: "transaction",
        httpMethod: "POST",
        endpoint: "/api/v1/transactions/income",
        payload: {
          accountId: values.accountId,
          categoryId: values.categoryId,
          amountPaise,
          description,
          occurredAt,
        },
      };
    case "TRANSFER":
      if (!values.accountId || !values.toAccountId) {
        throw new Error("Select both source and destination accounts.");
      }
      if (values.accountId === values.toAccountId) {
        throw new Error("Source and destination accounts must be different.");
      }
      return {
        mutationType: "transaction.transfer",
        entityType: "transaction",
        httpMethod: "POST",
        endpoint: "/api/v1/transactions/transfer",
        payload: {
          fromAccountId: values.accountId,
          toAccountId: values.toAccountId,
          amountPaise,
          description,
          occurredAt,
        },
      };
    case "CC_PURCHASE":
      if (!values.creditCardId || !values.categoryId) {
        throw new Error("Select a credit card and expense category.");
      }
      return {
        mutationType: "creditCard.purchase",
        entityType: "transaction",
        httpMethod: "POST",
        endpoint: `/api/v1/credit-cards/${values.creditCardId}/purchases`,
        payload: {
          categoryId: values.categoryId,
          amountPaise,
          description,
          occurredAt,
        },
      };
    case "CC_PAYMENT":
      if (!values.creditCardId || !values.accountId) {
        throw new Error("Select a credit card and source bank account.");
      }
      return {
        mutationType: "creditCard.payment",
        entityType: "transaction",
        httpMethod: "POST",
        endpoint: `/api/v1/credit-cards/${values.creditCardId}/payments`,
        payload: {
          bankAccountId: values.accountId,
          amountPaise,
          occurredAt,
        },
      };
  }
}

export interface BarDatum {
  label: string;
  valuePaise: string;
  widthPercent: number;
}

/**
 * Computes bar chart percentages using pure BigInt scaling (0..100 integer).
 */
export function buildBigIntBarData(
  items: ReadonlyArray<{ label: string; valuePaise: string }>,
): BarDatum[] {
  let maxAbs = 0n;
  for (const item of items) {
    const val = /^-?\d+$/.test(item.valuePaise) ? BigInt(item.valuePaise) : 0n;
    const abs = val < 0n ? -val : val;
    if (abs > maxAbs) {
      maxAbs = abs;
    }
  }

  return items.map((item) => {
    const val = /^-?\d+$/.test(item.valuePaise) ? BigInt(item.valuePaise) : 0n;
    const abs = val < 0n ? -val : val;
    const pct = maxAbs > 0n ? Number((abs * 100n) / maxAbs) : 0;
    return {
      label: item.label,
      valuePaise: item.valuePaise,
      widthPercent: Math.max(pct, abs > 0n ? 4 : 0),
    };
  });
}

export function generateMutationId(): string {
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
