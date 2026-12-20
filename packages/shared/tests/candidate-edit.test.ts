import { describe, expect, it } from "vitest";
import {
  buildIstOccurredAtIso,
  mapEditableEventToLedgerKind,
  mapStorageKindToEditableEvent,
  validateImportCandidateEdit,
} from "../src/imports/candidate-edit.js";

describe("Imported Transaction Editing & Conditional Validation", () => {
  it("parses valid BigInt INR amounts and rejects zero, negative, or >2 decimal inputs", () => {
    const ok = validateImportCandidateEdit({
      eventType: "EXPENSE",
      amountInput: "₹1,250.75",
      description: "Grocery order",
      dateYmd: "2026-12-20",
      timeHm: "14:30",
      bankAccountId: "acc-1",
      categoryId: "cat-exp",
      categoryKind: "EXPENSE",
    });
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.normalized.amountPaise).toBe("125075");
      expect(ok.normalized.ledgerKind).toBe("EXPENSE");
      expect(ok.normalized.occurredAtIso).toBe("2026-12-20T09:00:00.000Z");
    }

    for (const badAmount of ["0", "-50", "10.123", "abc", ""]) {
      const res = validateImportCandidateEdit({
        eventType: "EXPENSE",
        amountInput: badAmount,
        description: "Test",
        dateYmd: "2026-12-20",
        bankAccountId: "acc-1",
        categoryId: "cat-exp",
      });
      expect(res.valid).toBe(false);
      if (!res.valid) {
        expect(res.errors.amount).toBeTruthy();
      }
    }
  });

  it("rejects invalid calendar dates and invalid 24h times", () => {
    expect(buildIstOccurredAtIso("2026-02-30", "09:00")).toBeNull();
    expect(buildIstOccurredAtIso("2026-12-20", "25:10")).toBeNull();

    const invalidDateRes = validateImportCandidateEdit({
      eventType: "EXPENSE",
      amountInput: "500",
      description: "Bad date",
      dateYmd: "2026-02-30",
      timeHm: "10:00",
      bankAccountId: "acc-1",
      categoryId: "cat-exp",
    });
    expect(invalidDateRes.valid).toBe(false);
    if (!invalidDateRes.valid) {
      expect(invalidDateRes.errors.date).toBeTruthy();
    }
  });

  it("enforces conditional rules per financial event type", () => {
    // Bank expense missing account & category
    const bankMissing = validateImportCandidateEdit({
      eventType: "EXPENSE",
      amountInput: "100",
      description: "Coffee",
      dateYmd: "2026-12-20",
    });
    expect(bankMissing.valid).toBe(false);
    if (!bankMissing.valid) {
      expect(bankMissing.errors.bankAccountId).toBeTruthy();
      expect(bankMissing.errors.categoryId).toBeTruthy();
    }

    // Credit card purchase requires card + EXPENSE category, forbids bank account
    const cardPurchase = validateImportCandidateEdit({
      eventType: "CREDIT_CARD_PURCHASE",
      amountInput: "2499",
      description: "Amazon",
      dateYmd: "2026-12-20",
      creditCardId: "card-1",
      categoryId: "cat-exp",
      categoryKind: "EXPENSE",
    });
    expect(cardPurchase.valid).toBe(true);
    if (cardPurchase.valid) {
      expect(cardPurchase.normalized.ledgerKind).toBe("EXPENSE");
      expect(cardPurchase.normalized.creditCardId).toBe("card-1");
    }

    // Transfer requires distinct source + destination and rejects category
    const sameTransfer = validateImportCandidateEdit({
      eventType: "TRANSFER",
      amountInput: "5000",
      description: "Self transfer",
      dateYmd: "2026-12-20",
      bankAccountId: "acc-1",
      toBankAccountId: "acc-1",
    });
    expect(sameTransfer.valid).toBe(false);

    const validTransfer = validateImportCandidateEdit({
      eventType: "TRANSFER",
      amountInput: "5000",
      description: "Savings transfer",
      dateYmd: "2026-12-20",
      bankAccountId: "acc-1",
      toBankAccountId: "acc-2",
    });
    expect(validTransfer.valid).toBe(true);

    // Card repayment requires paying bank account + credit card, no category
    const cardPay = validateImportCandidateEdit({
      eventType: "CC_PAYMENT",
      amountInput: "12000",
      description: "ICICI Bill Pay",
      dateYmd: "2026-12-20",
      bankAccountId: "acc-1",
      creditCardId: "card-1",
    });
    expect(cardPay.valid).toBe(true);
    if (cardPay.valid) {
      expect(cardPay.normalized.categoryId).toBeNull();
    }

    // Refund & Reversal validation
    const refund = validateImportCandidateEdit({
      eventType: "REFUND",
      amountInput: "450",
      description: "Swiggy refund",
      dateYmd: "2026-12-20",
      creditCardId: "card-1",
      categoryId: "cat-exp",
      categoryKind: "EXPENSE",
    });
    expect(refund.valid).toBe(true);

    const invalidReversal = validateImportCandidateEdit({
      eventType: "REVERSAL",
      amountInput: "450",
      description: "Merchant reversal",
      dateYmd: "2026-12-20",
    });
    expect(invalidReversal.valid).toBe(false);
    if (!invalidReversal.valid) {
      expect(invalidReversal.errors.originalTransactionId).toBeTruthy();
    }

    expect(mapEditableEventToLedgerKind("CREDIT_CARD_PURCHASE")).toBe("EXPENSE");
    expect(mapStorageKindToEditableEvent("EXPENSE", true)).toBe("CREDIT_CARD_PURCHASE");
    expect(mapStorageKindToEditableEvent("EXPENSE", false)).toBe("EXPENSE");
  });
});
