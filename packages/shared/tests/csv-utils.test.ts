import { describe, expect, it } from "vitest";
import {
  CSV_BANK_PRESETS,
  CsvValidationError,
  escapeCsvExportCell,
  normalizeCsvHeader,
  parseCsvDateToIso,
  parseCsvLine,
  parseCsvTextWithMapping,
  sanitizeCsvCellForFormulaInjection,
} from "../src/index.js";

describe("Phase 5.1: Shared CSV Helpers, Bank Presets & Security", () => {
  it("normalizes headers, parses quoted RFC-4180 lines, and parses Indian dates", () => {
    expect(normalizeCsvHeader("\uFEFF  Chq./Ref.No.  ")).toBe("chq ref no");
    expect(parseCsvLine('"Coffee, ""Special""",1250.75,REF1')).toEqual([
      'Coffee, "Special"',
      "1250.75",
      "REF1",
    ]);
    expect(() => parseCsvLine('"unterminated')).toThrow(CsvValidationError);

    expect(parseCsvDateToIso("20/12/2026", "DD/MM/YYYY")).toBe("2026-12-20");
    expect(parseCsvDateToIso("20-12-2026", "DD-MM-YYYY")).toBe("2026-12-20");
    expect(parseCsvDateToIso("20/12/26", "DD/MM/YY")).toBe("2026-12-20");
    expect(parseCsvDateToIso("2026-12-20", "YYYY-MM-DD")).toBe("2026-12-20");
    expect(() => parseCsvDateToIso("31/02/2026", "DD/MM/YYYY")).toThrow();
  });

  it("parses HDFC bank & card CSV presets with exact BigInt paise and sanitizes formula injection", () => {
    const hdfcBankCsv = [
      "\uFEFFDate,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.",
      '20/12/26,"UPI-SWIGGY",432198765432,"1,250.75",',
      '21/12/26,"=SUM(A1:A2) Salary",NEFT001,, "999999999999.01"',
      '22/12/26,"Malformed row missing cols"',
      '23/12/26,"Ambiguous both",REF9,100.00,200.00',
    ].join("\n");

    const res = parseCsvTextWithMapping(hdfcBankCsv, CSV_BANK_PRESETS.HDFC_BANK.mapping, {
      dateFormat: CSV_BANK_PRESETS.HDFC_BANK.dateFormat,
    });

    expect(res.totalDataRows).toBe(4);
    expect(res.validRows).toHaveLength(2);
    expect(res.errors).toHaveLength(2);

    expect(res.validRows[0]).toMatchObject({
      rowIndex: 2,
      dateIso: "2026-12-20",
      description: "UPI-SWIGGY",
      referenceNumber: "432198765432",
      amountPaise: 125075n,
      direction: "DEBIT",
      formulaSanitized: false,
    });

    expect(res.validRows[1]).toMatchObject({
      rowIndex: 3,
      dateIso: "2026-12-21",
      description: "'=SUM(A1:A2) Salary",
      amountPaise: 99999999999901n,
      direction: "CREDIT",
      formulaSanitized: true,
    });

    expect(res.errors[0]!.code).toBe("MALFORMED_ROW");
    expect(res.errors[1]!.code).toBe("AMBIGUOUS_DIRECTION");

    const hdfcCardCsv = [
      "Date,Description,Amount,Dr/Cr",
      '19/12/2026,"AMAZON INDIA","3,499.00",Dr',
      '20/12/2026,"REFUND",899.00,Cr',
    ].join("\n");
    const cardRes = parseCsvTextWithMapping(hdfcCardCsv, CSV_BANK_PRESETS.HDFC_CARD.mapping, {
      dateFormat: CSV_BANK_PRESETS.HDFC_CARD.dateFormat,
    });
    expect(cardRes.validRows[0]!.direction).toBe("DEBIT");
    expect(cardRes.validRows[1]!.direction).toBe("CREDIT");
  });

  it("neutralizes all dangerous formula prefixes and enforces empty/oversized boundaries", () => {
    for (const payload of ["=1+1", "+cmd", "-2+3", "@SUM(A1)", "\t=1", "\r=1"]) {
      const s = sanitizeCsvCellForFormulaInjection(payload);
      expect(s.wasDangerous).toBe(true);
      expect(s.sanitized.startsWith("'")).toBe(true);
    }
    expect(escapeCsvExportCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);

    expect(() => parseCsvTextWithMapping("   ", CSV_BANK_PRESETS.SBI_BANK.mapping)).toThrow(
      CsvValidationError,
    );

    expect(() =>
      parseCsvTextWithMapping(
        "Date,Description,Debit\n20/12/2026,Test,10",
        CSV_BANK_PRESETS.SBI_BANK.mapping,
        {
          maxBytes: 10,
        },
      ),
    ).toThrow(/exceeds maximum/);

    expect(() =>
      parseCsvTextWithMapping(
        "Txn Date,Description,Debit,Credit\n01-12-2026,A,10,\n02-12-2026,B,20,",
        CSV_BANK_PRESETS.SBI_BANK.mapping,
        { maxRows: 1 },
      ),
    ).toThrow(/exceeding maximum/);
  });
});
