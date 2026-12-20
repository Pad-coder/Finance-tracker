import { describe, expect, it } from "vitest";
import { getCurrentIstMonthKey, useUiStore } from "../src/store/useUiStore.js";
import {
  buildBigIntBarData,
  buildOutboxMutationFromQuickAdd,
  formatPaiseSafe,
  generateMutationId,
  parseNonNegativeInrInputToPaiseString,
  parsePositiveInrInputToPaiseString,
} from "../src/utils/money-ui.js";

describe("Phase 4.4: Mobile UI Helpers, Quick-Add Outbox Mapping & BigInt Charts", () => {
  it("parses Indian INR input strings to exact positive paise strings without floating-point math", () => {
    expect(parsePositiveInrInputToPaiseString("₹1,250.75")).toBe("125075");
    expect(parsePositiveInrInputToPaiseString("999999999999.01")).toBe("99999999999901");
    expect(() => parsePositiveInrInputToPaiseString("0")).toThrow();
    expect(() => parsePositiveInrInputToPaiseString("-50")).toThrow();
    expect(() => parsePositiveInrInputToPaiseString("12.345")).toThrow();

    expect(parseNonNegativeInrInputToPaiseString("")).toBe("0");
    expect(parseNonNegativeInrInputToPaiseString("0")).toBe("0");
    expect(parseNonNegativeInrInputToPaiseString("₹2,500.50")).toBe("250050");
    expect(() => parseNonNegativeInrInputToPaiseString("-10")).toThrow();

    expect(formatPaiseSafe("125075", false)).toBe("₹1,250.75");
    expect(formatPaiseSafe("125075", true)).toBe("₹•••••");
    expect(formatPaiseSafe("not-a-number", false)).toBe("₹0.00");
  });

  it("builds exact backend-compatible outbox mutations for all Quick Add kinds", () => {
    const exp = buildOutboxMutationFromQuickAdd({
      kind: "EXPENSE",
      amountInr: "450.50",
      description: "Coffee",
      accountId: "acc-1",
      categoryId: "cat-1",
      occurredAtIso: "2026-12-20T10:00:00.000Z",
    });
    expect(exp.endpoint).toBe("/api/v1/transactions/expense");
    expect(exp.payload).toMatchObject({
      accountId: "acc-1",
      categoryId: "cat-1",
      amountPaise: "45050",
      description: "Coffee",
    });

    const xfer = buildOutboxMutationFromQuickAdd({
      kind: "TRANSFER",
      amountInr: "1000",
      description: "Load wallet",
      accountId: "acc-1",
      toAccountId: "acc-2",
    });
    expect(xfer.endpoint).toBe("/api/v1/transactions/transfer");
    expect(xfer.payload.fromAccountId).toBe("acc-1");
    expect(xfer.payload.toAccountId).toBe("acc-2");

    expect(() =>
      buildOutboxMutationFromQuickAdd({
        kind: "TRANSFER",
        amountInr: "100",
        description: "Same acc",
        accountId: "acc-1",
        toAccountId: "acc-1",
      }),
    ).toThrow();

    const ccPay = buildOutboxMutationFromQuickAdd({
      kind: "CC_PAYMENT",
      amountInr: "5,000",
      description: "Bill pay",
      accountId: "acc-1",
      creditCardId: "card-1",
    });
    expect(ccPay.endpoint).toBe("/api/v1/credit-cards/card-1/payments");
    expect(ccPay.payload.bankAccountId).toBe("acc-1");
    expect(ccPay.payload.amountPaise).toBe("500000");

    expect(() =>
      buildOutboxMutationFromQuickAdd({
        kind: "EXPENSE",
        amountInr: "50",
        description: "Egg",
      }),
    ).toThrow("Select an account and expense category.");

    expect(() =>
      buildOutboxMutationFromQuickAdd({
        kind: "EXPENSE",
        amountInr: "50",
        description: "Egg",
        categoryId: "cat-1",
      }),
    ).toThrow("Select an account.");

    expect(() =>
      buildOutboxMutationFromQuickAdd({
        kind: "EXPENSE",
        amountInr: "50",
        description: "Egg",
        accountId: "acc-1",
      }),
    ).toThrow("Select an expense category.");

    const id = generateMutationId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it("computes BigInt-safe bar chart widths and handles IST month + privacy mask store state", () => {
    const bars = buildBigIntBarData([
      { label: "Max", valuePaise: "100000000000000" },
      { label: "Half", valuePaise: "50000000000000" },
      { label: "Tiny", valuePaise: "1" },
      { label: "Zero", valuePaise: "0" },
    ]);
    expect(bars[0]!.widthPercent).toBe(100);
    expect(bars[1]!.widthPercent).toBe(50);
    expect(bars[2]!.widthPercent).toBe(4);
    expect(bars[3]!.widthPercent).toBe(0);

    // 2026-12-31T19:00:00Z is already 2027-01-01 00:30 IST!
    expect(getCurrentIstMonthKey(new Date("2026-12-31T19:00:00.000Z"))).toBe("2027-01");

    useUiStore.getState().togglePrivacyMask();
    expect(useUiStore.getState().privacyMaskEnabled).toBe(true);
    useUiStore.getState().togglePrivacyMask();
    expect(useUiStore.getState().privacyMaskEnabled).toBe(false);
  });
});
