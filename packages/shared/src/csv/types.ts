export const MAX_CSV_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_CSV_ROWS = 5_000;

export type CsvPresetId =
  "HDFC_BANK" | "HDFC_CARD" | "ICICI_BANK" | "SBI_BANK" | "AXIS_BANK" | "KOTAK_BANK" | "CUSTOM";

export interface CsvColumnMapping {
  dateColumn: string;
  descriptionColumn: string;
  referenceColumn?: string;
  debitColumn?: string;
  creditColumn?: string;
  amountColumn?: string;
  directionColumn?: string;
}

export interface CsvBankPreset {
  id: CsvPresetId;
  label: string;
  mapping: CsvColumnMapping;
  dateFormat: "DD/MM/YYYY" | "DD-MM-YYYY" | "DD/MM/YY" | "YYYY-MM-DD" | "AUTO";
}

export type CsvRowDirection = "DEBIT" | "CREDIT";

export interface CsvNormalizedRow {
  rowIndex: number;
  dateIso: string; // YYYY-MM-DD (IST calendar date)
  description: string;
  referenceNumber: string | null;
  amountPaise: bigint;
  direction: CsvRowDirection;
  formulaSanitized: boolean;
}

export interface CsvRowError {
  rowIndex: number;
  code:
    | "MALFORMED_ROW"
    | "INVALID_DATE"
    | "INVALID_AMOUNT"
    | "MISSING_DESCRIPTION"
    | "AMBIGUOUS_DIRECTION"
    | "EMPTY_ROW";
  message: string;
}

export interface CsvParseResult {
  headers: string[];
  normalizedHeaders: string[];
  totalDataRows: number;
  validRows: CsvNormalizedRow[];
  errors: CsvRowError[];
}

export class CsvValidationError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CsvValidationError";
    this.code = code;
  }
}
