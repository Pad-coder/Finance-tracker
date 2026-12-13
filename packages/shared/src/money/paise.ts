/**
 * Exact BigInt paise money utilities.
 * All financial arithmetic uses integer paise (1 INR = 100 paise).
 * Zero floating-point arithmetic is permitted.
 */

export const PAISE_PER_INR = 100n;

const DECIMAL_INR_REGEX = /^(-)?(\d+)(?:\.(\d+))?$/;
const INTEGER_PAISE_STRING_REGEX = /^-?\d+$/;
const POSITIVE_PAISE_STRING_REGEX = /^[1-9]\d*$/;

export class MoneyValidationError extends Error {
  public readonly code = "INVALID_MONEY_FORMAT";

  constructor(message: string) {
    super(message);
    this.name = "MoneyValidationError";
  }
}

/**
 * Parses a decimal INR string (e.g., "1250.75", "₹1,250.75", "-500") into exact BigInt paise.
 * Rejects floating-point numbers and > 2 decimal places.
 */
export function parseInrStringToPaise(input: string): bigint {
  if (typeof input !== "string") {
    throw new MoneyValidationError("INR amount must be a string.");
  }
  const cleaned = input
    .trim()
    .replace(/^[₹\s]+/, "")
    .replace(/,/g, "");
  if (cleaned.length === 0) {
    throw new MoneyValidationError("INR amount cannot be empty.");
  }

  const match = DECIMAL_INR_REGEX.exec(cleaned);
  if (!match) {
    throw new MoneyValidationError(`Invalid INR monetary format: "${input}".`);
  }

  const isNegative = Boolean(match[1]);
  const wholePart = match[2] ?? "0";
  const fracPart = match[3] ?? "";

  if (fracPart.length > 2) {
    throw new MoneyValidationError(
      `INR amount "${input}" has more than 2 decimal places (sub-paise precision not allowed).`,
    );
  }

  const paddedFrac = fracPart.padEnd(2, "0");
  const absPaise = BigInt(wholePart) * PAISE_PER_INR + BigInt(paddedFrac);
  if (absPaise === 0n) {
    return 0n;
  }
  return isNegative ? -absPaise : absPaise;
}

/**
 * Parses an integer paise string (e.g., "125075", "-50000") into BigInt.
 */
export function parsePaiseString(input: string): bigint {
  if (typeof input !== "string") {
    throw new MoneyValidationError("Paise amount must be a decimal integer string.");
  }
  const trimmed = input.trim();
  if (!INTEGER_PAISE_STRING_REGEX.test(trimmed)) {
    throw new MoneyValidationError(`Invalid paise integer string: "${input}".`);
  }
  return BigInt(trimmed);
}

/**
 * Parses a strictly positive (> 0) integer paise string into BigInt.
 */
export function parsePositivePaiseString(input: string): bigint {
  if (typeof input !== "string") {
    throw new MoneyValidationError("Paise amount must be a positive integer string.");
  }
  const trimmed = input.trim();
  if (!POSITIVE_PAISE_STRING_REGEX.test(trimmed)) {
    throw new MoneyValidationError(
      `Amount must be a strictly positive integer paise string (> 0): "${input}".`,
    );
  }
  const value = BigInt(trimmed);
  if (value <= 0n) {
    throw new MoneyValidationError("Amount must be greater than zero paise.");
  }
  return value;
}

/**
 * Serializes BigInt paise into canonical base-10 integer string for JSON APIs.
 */
export function paiseToString(paise: bigint): string {
  return paise.toString(10);
}

/**
 * Formats integer paise into Indian numbering format (e.g., 125075n -> "₹1,250.75").
 * Implemented with pure string/BigInt manipulation (no Number conversion).
 */
export function formatPaiseToInr(paise: bigint, includeSymbol = true): string {
  const isNegative = paise < 0n;
  const absVal = isNegative ? -paise : paise;
  const whole = absVal / PAISE_PER_INR;
  const frac = absVal % PAISE_PER_INR;

  const wholeStr = whole.toString(10);
  const groupedWhole = formatIndianIntegerGrouping(wholeStr);
  const fracStr = frac.toString(10).padStart(2, "0");

  const prefix = `${isNegative ? "-" : ""}${includeSymbol ? "₹" : ""}`;
  return `${prefix}${groupedWhole}.${fracStr}`;
}

function formatIndianIntegerGrouping(digits: string): string {
  if (digits.length <= 3) {
    return digits;
  }
  const lastThree = digits.slice(-3);
  const remaining = digits.slice(0, -3);
  const groups: string[] = [];
  for (let i = remaining.length; i > 0; i -= 2) {
    const start = Math.max(0, i - 2);
    groups.unshift(remaining.slice(start, i));
  }
  return `${groups.join(",")},${lastThree}`;
}

/**
 * Splits a BigInt paise amount into `parts` equal buckets, distributing
 * remainder paise deterministically (+1 paise to the first `rem` parts).
 */
export function allocatePaiseEqually(totalPaise: bigint, parts: number): bigint[] {
  if (!Number.isInteger(parts) || parts <= 0) {
    throw new MoneyValidationError("Parts must be a positive integer.");
  }
  const divisor = BigInt(parts);
  const base = totalPaise / divisor;
  const remainder = totalPaise % divisor;
  const absRem = remainder < 0n ? -remainder : remainder;
  const sign = totalPaise < 0n ? -1n : 1n;

  const result: bigint[] = [];
  for (let i = 0; i < parts; i++) {
    result.push(BigInt(i) < absRem ? base + sign : base);
  }
  return result;
}
