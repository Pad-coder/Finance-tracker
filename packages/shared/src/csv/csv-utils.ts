import { MoneyValidationError, parseInrStringToPaise } from "../money/paise.js";
import { parseCalendarDateString } from "../types/date.js";
import {
  CsvValidationError,
  MAX_CSV_BYTES,
  MAX_CSV_ROWS,
  type CsvBankPreset,
  type CsvColumnMapping,
  type CsvNormalizedRow,
  type CsvParseResult,
  type CsvRowDirection,
  type CsvRowError,
} from "./types.js";

const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

export function normalizeCsvHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) by prefixing dangerous leading chars with `'`.
 */
export function sanitizeCsvCellForFormulaInjection(value: string): {
  sanitized: string;
  wasDangerous: boolean;
} {
  if (value.length === 0) {
    return { sanitized: "", wasDangerous: false };
  }
  if (FORMULA_PREFIX_REGEX.test(value)) {
    return { sanitized: `'${value}`, wasDangerous: true };
  }
  return { sanitized: value, wasDangerous: false };
}

/**
 * Properly escapes a cell for CSV export (quotes + formula-injection neutralization).
 */
export function escapeCsvExportCell(value: string): string {
  const { sanitized } = sanitizeCsvCellForFormulaInjection(value);
  if (/[",\r\n]/.test(sanitized)) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

/**
 * RFC-4180 compliant single-line CSV parser supporting quoted fields and escaped quotes ("").
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      if (current.trim().length > 0) {
        throw new CsvValidationError(
          "MALFORMED_CSV_QUOTE",
          "Unexpected quote inside unquoted CSV field.",
        );
      }
      current = "";
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }

  if (inQuotes) {
    throw new CsvValidationError("UNTERMINATED_CSV_QUOTE", "Unterminated quoted CSV field.");
  }

  fields.push(current);
  return fields;
}

/**
 * Parses common Indian bank CSV date formats into strict YYYY-MM-DD calendar date.
 */
export function parseCsvDateToIso(
  rawDate: string,
  format: CsvBankPreset["dateFormat"] = "AUTO",
): string {
  const cleaned = rawDate.trim();
  if (!cleaned) {
    throw new CsvValidationError("INVALID_DATE", "Date cell is empty.");
  }

  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleaned);
  if (ymd && (format === "AUTO" || format === "YYYY-MM-DD")) {
    parseCalendarDateString(cleaned);
    return cleaned;
  }

  const dmy4 = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(cleaned);
  if (dmy4 && (format === "AUTO" || format === "DD/MM/YYYY" || format === "DD-MM-YYYY")) {
    const dd = dmy4[1]!.padStart(2, "0");
    const mm = dmy4[2]!.padStart(2, "0");
    const yyyy = dmy4[3]!;
    const iso = `${yyyy}-${mm}-${dd}`;
    parseCalendarDateString(iso);
    return iso;
  }

  const dmy2 = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2})$/.exec(cleaned);
  if (dmy2 && (format === "AUTO" || format === "DD/MM/YY")) {
    const dd = dmy2[1]!.padStart(2, "0");
    const mm = dmy2[2]!.padStart(2, "0");
    const yy = Number(dmy2[3]!);
    const yyyy = yy >= 70 ? `19${dmy2[3]!}` : `20${dmy2[3]!}`;
    const iso = `${yyyy}-${mm}-${dd}`;
    parseCalendarDateString(iso);
    return iso;
  }

  throw new CsvValidationError("INVALID_DATE", `Unsupported or invalid date format: "${cleaned}".`);
}

/**
 * Parses a CSV amount string into exact non-negative BigInt paise (zero floating-point math).
 */
export function parseCsvAmountCellToPaise(raw: string): bigint | null {
  const cleaned = raw
    .trim()
    .replace(/^(?:INR|Rs\.?|₹)\s*/i, "")
    .replace(/,/g, "");
  if (!cleaned || cleaned === "-" || cleaned === "0" || cleaned === "0.00") {
    return null;
  }
  const paise = parseInrStringToPaise(cleaned);
  return paise === 0n ? null : paise;
}

function findColumnIndex(normalizedHeaders: string[], target: string | undefined): number {
  if (!target) return -1;
  const key = normalizeCsvHeader(target);
  return normalizedHeaders.indexOf(key);
}

/**
 * Parses full CSV text using either a bank preset or custom column mapping.
 * Enforces byte/row limits, strict BigInt paise parsing, and formula-injection sanitization.
 */
export function parseCsvTextWithMapping(
  csvText: string,
  mapping: CsvColumnMapping,
  options?: {
    dateFormat?: CsvBankPreset["dateFormat"];
    maxBytes?: number;
    maxRows?: number;
  },
): CsvParseResult {
  const maxBytes = options?.maxBytes ?? MAX_CSV_BYTES;
  const maxRows = options?.maxRows ?? MAX_CSV_ROWS;
  const dateFormat = options?.dateFormat ?? "AUTO";

  if (!csvText || csvText.trim().length === 0) {
    throw new CsvValidationError("EMPTY_CSV", "CSV file is empty.");
  }

  const byteLength = new TextEncoder().encode(csvText).byteLength;
  if (byteLength > maxBytes) {
    throw new CsvValidationError(
      "CSV_TOO_LARGE",
      `CSV size (${byteLength} bytes) exceeds maximum allowed (${maxBytes} bytes).`,
    );
  }

  const lines = csvText
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    throw new CsvValidationError(
      "MISSING_DATA_ROWS",
      "CSV must contain a header row and at least one data row.",
    );
  }

  const headers = parseCsvLine(lines[0]!).map((h) => h.replace(/^\uFEFF/, "").trim());
  const normalizedHeaders = headers.map(normalizeCsvHeader);

  const dateIdx = findColumnIndex(normalizedHeaders, mapping.dateColumn);
  const descIdx = findColumnIndex(normalizedHeaders, mapping.descriptionColumn);
  const refIdx = findColumnIndex(normalizedHeaders, mapping.referenceColumn);
  const debitIdx = findColumnIndex(normalizedHeaders, mapping.debitColumn);
  const creditIdx = findColumnIndex(normalizedHeaders, mapping.creditColumn);
  const amountIdx = findColumnIndex(normalizedHeaders, mapping.amountColumn);
  const dirIdx = findColumnIndex(normalizedHeaders, mapping.directionColumn);

  if (dateIdx < 0 || descIdx < 0) {
    throw new CsvValidationError(
      "MISSING_REQUIRED_COLUMNS",
      `Required CSV columns not found (date: "${mapping.dateColumn}", description: "${mapping.descriptionColumn}").`,
    );
  }
  if (debitIdx < 0 && creditIdx < 0 && amountIdx < 0) {
    throw new CsvValidationError(
      "MISSING_AMOUNT_COLUMNS",
      "CSV mapping must include debit/credit columns or an amount column.",
    );
  }

  const dataLines = lines.slice(1);
  if (dataLines.length > maxRows) {
    throw new CsvValidationError(
      "CSV_TOO_MANY_ROWS",
      `CSV contains ${dataLines.length} rows, exceeding maximum allowed (${maxRows}).`,
    );
  }

  const validRows: CsvNormalizedRow[] = [];
  const errors: CsvRowError[] = [];

  for (let i = 0; i < dataLines.length; i += 1) {
    const rowIndex = i + 2; // 1-based spreadsheet row number (header = row 1)
    let cells: string[];
    try {
      cells = parseCsvLine(dataLines[i]!);
    } catch (err) {
      errors.push({
        rowIndex,
        code: "MALFORMED_ROW",
        message: err instanceof Error ? err.message : "Malformed CSV row.",
      });
      continue;
    }

    if (cells.length < headers.length) {
      errors.push({
        rowIndex,
        code: "MALFORMED_ROW",
        message: `Expected ${headers.length} columns, found ${cells.length}.`,
      });
      continue;
    }

    const rawDate = cells[dateIdx] ?? "";
    let dateIso: string;
    try {
      dateIso = parseCsvDateToIso(rawDate, dateFormat);
    } catch (err) {
      errors.push({
        rowIndex,
        code: "INVALID_DATE",
        message: err instanceof Error ? err.message : "Invalid date.",
      });
      continue;
    }

    const rawDesc = (cells[descIdx] ?? "").trim();
    if (!rawDesc) {
      errors.push({
        rowIndex,
        code: "MISSING_DESCRIPTION",
        message: "Description cell is empty.",
      });
      continue;
    }

    const descClean = sanitizeCsvCellForFormulaInjection(rawDesc);
    const rawRef = refIdx >= 0 ? (cells[refIdx] ?? "").trim() : "";
    const refClean = rawRef ? sanitizeCsvCellForFormulaInjection(rawRef) : null;

    let amountPaise: bigint | null = null;
    let direction: CsvRowDirection | null = null;

    try {
      if (debitIdx >= 0 || creditIdx >= 0) {
        const debitVal = debitIdx >= 0 ? parseCsvAmountCellToPaise(cells[debitIdx] ?? "") : null;
        const creditVal = creditIdx >= 0 ? parseCsvAmountCellToPaise(cells[creditIdx] ?? "") : null;

        if (debitVal !== null && creditVal !== null) {
          errors.push({
            rowIndex,
            code: "AMBIGUOUS_DIRECTION",
            message: "Both debit and credit columns contain non-zero values.",
          });
          continue;
        }
        if (debitVal !== null) {
          amountPaise = debitVal < 0n ? -debitVal : debitVal;
          direction = "DEBIT";
        } else if (creditVal !== null) {
          amountPaise = creditVal < 0n ? -creditVal : creditVal;
          direction = "CREDIT";
        }
      } else if (amountIdx >= 0) {
        const rawAmt = parseCsvAmountCellToPaise(cells[amountIdx] ?? "");
        if (rawAmt !== null) {
          const dirCell = dirIdx >= 0 ? (cells[dirIdx] ?? "").trim().toUpperCase() : "";
          if (dirCell === "CR" || dirCell === "CREDIT" || dirCell === "C") {
            direction = "CREDIT";
            amountPaise = rawAmt < 0n ? -rawAmt : rawAmt;
          } else if (dirCell === "DR" || dirCell === "DEBIT" || dirCell === "D") {
            direction = "DEBIT";
            amountPaise = rawAmt < 0n ? -rawAmt : rawAmt;
          } else if (rawAmt < 0n) {
            direction = "DEBIT";
            amountPaise = -rawAmt;
          } else if (dirIdx < 0) {
            direction = "CREDIT";
            amountPaise = rawAmt;
          } else {
            errors.push({
              rowIndex,
              code: "AMBIGUOUS_DIRECTION",
              message: `Cannot determine debit/credit direction from "${dirCell}".`,
            });
            continue;
          }
        }
      }
    } catch (err) {
      if (err instanceof MoneyValidationError || err instanceof Error) {
        errors.push({
          rowIndex,
          code: "INVALID_AMOUNT",
          message: err.message,
        });
        continue;
      }
    }

    if (amountPaise === null || amountPaise <= 0n || direction === null) {
      errors.push({
        rowIndex,
        code: "INVALID_AMOUNT",
        message: "Row does not contain a valid non-zero amount.",
      });
      continue;
    }

    validRows.push({
      rowIndex,
      dateIso,
      description: descClean.sanitized,
      referenceNumber: refClean?.sanitized || null,
      amountPaise,
      direction,
      formulaSanitized: descClean.wasDangerous || Boolean(refClean?.wasDangerous),
    });
  }

  return {
    headers,
    normalizedHeaders,
    totalDataRows: dataLines.length,
    validRows,
    errors,
  };
}
