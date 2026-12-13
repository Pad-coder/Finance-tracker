import { describe, expect, it } from "vitest";
import {
  allocatePaiseEqually,
  formatIstDateString,
  formatPaiseToInr,
  MoneyValidationError,
  paiseToString,
  parseCalendarDateString,
  parseInrStringToPaise,
  parsePaiseString,
  parsePositivePaiseString,
  positivePaiseStringSchema,
  toIstCalendarDate,
} from "../src/index.js";

describe("paise money utilities", () => {
  it("parses exact INR decimal strings to BigInt paise", () => {
    expect(parseInrStringToPaise("0.01")).toBe(1n);
    expect(parseInrStringToPaise("1.00")).toBe(100n);
    expect(parseInrStringToPaise("1250.75")).toBe(125075n);
    expect(parseInrStringToPaise("₹99,999.99")).toBe(9999999n);
    expect(parseInrStringToPaise("85000")).toBe(8500000n);
    expect(parseInrStringToPaise("-500.5")).toBe(-50050n);
    expect(parseInrStringToPaise("0.00")).toBe(0n);
  });

  it("handles large valid BigInt values without Number precision loss", () => {
    const hugePaise = "9007199254740993123"; // > Number.MAX_SAFE_INTEGER
    const parsed = parsePositivePaiseString(hugePaise);
    expect(parsed).toBe(9007199254740993123n);
    expect(paiseToString(parsed)).toBe(hugePaise);
    expect(formatPaiseToInr(parsed)).toBe("₹90,07,19,92,54,74,09,931.23");
  });

  it("formats INR with Indian lakh/crore grouping", () => {
    expect(formatPaiseToInr(1n)).toBe("₹0.01");
    expect(formatPaiseToInr(100n)).toBe("₹1.00");
    expect(formatPaiseToInr(125075n)).toBe("₹1,250.75");
    expect(formatPaiseToInr(9999999n)).toBe("₹99,999.99");
    expect(formatPaiseToInr(8500000n)).toBe("₹85,000.00");
    expect(formatPaiseToInr(123456789n)).toBe("₹12,34,567.89");
    expect(formatPaiseToInr(-50000n)).toBe("-₹500.00");
  });

  it("rejects invalid numeric strings and sub-paise decimal precision", () => {
    expect(() => parseInrStringToPaise("12.345")).toThrow(MoneyValidationError);
    expect(() => parseInrStringToPaise("abc")).toThrow(MoneyValidationError);
    expect(() => parseInrStringToPaise("")).toThrow(MoneyValidationError);
    expect(() => parseInrStringToPaise("12.34.56")).toThrow(MoneyValidationError);
    expect(() => parsePaiseString("12.50")).toThrow(MoneyValidationError);
    expect(() => parsePaiseString("100abc")).toThrow(MoneyValidationError);
  });

  it("rejects zero and negative amounts in parsePositivePaiseString and schema", () => {
    expect(() => parsePositivePaiseString("0")).toThrow(MoneyValidationError);
    expect(() => parsePositivePaiseString("-100")).toThrow(MoneyValidationError);
    expect(() => parsePositivePaiseString("000")).toThrow(MoneyValidationError);
    expect(positivePaiseStringSchema.safeParse("0").success).toBe(false);
    expect(positivePaiseStringSchema.safeParse("-1").success).toBe(false);
    expect(positivePaiseStringSchema.safeParse("100.5").success).toBe(false);
    expect(positivePaiseStringSchema.safeParse("125075").success).toBe(true);
  });

  it("allocates remainder paise without losing or creating paise", () => {
    const parts = allocatePaiseEqually(10000n, 3);
    expect(parts).toEqual([3334n, 3333n, 3333n]);
    expect(parts.reduce((a, b) => a + b, 0n)).toBe(10000n);
  });

  it("normalizes UTC instants to Asia/Kolkata calendar dates", () => {
    // 2026-12-06T18:35:00.000Z is 2026-12-07 00:05:00 IST
    const instant = new Date("2026-12-06T18:35:00.000Z");
    expect(formatIstDateString(instant)).toBe("2026-12-07");
    expect(toIstCalendarDate(instant).toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(parseCalendarDateString("2026-02-28").toISOString()).toBe("2026-02-28T00:00:00.000Z");
    expect(() => parseCalendarDateString("2026-02-30")).toThrow();
  });
});
