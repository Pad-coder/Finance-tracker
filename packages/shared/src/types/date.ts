const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30 (India has no DST)

/**
 * Converts a UTC Date instant into an IST calendar Date object aligned at UTC 00:00:00
 * suitable for PostgreSQL @db.Date columns.
 */
export function toIstCalendarDate(instant: Date): Date {
  const istShifted = new Date(instant.getTime() + IST_OFFSET_MS);
  return new Date(
    Date.UTC(istShifted.getUTCFullYear(), istShifted.getUTCMonth(), istShifted.getUTCDate()),
  );
}

/**
 * Formats a Date instant into YYYY-MM-DD in Asia/Kolkata (IST).
 */
export function formatIstDateString(instant: Date): string {
  const istShifted = new Date(instant.getTime() + IST_OFFSET_MS);
  const year = istShifted.getUTCFullYear();
  const month = String(istShifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(istShifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Parses a YYYY-MM-DD calendar date string into a UTC-midnight Date for @db.Date storage.
 */
export function parseCalendarDateString(dateStr: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error(`Invalid calendar date format (expected YYYY-MM-DD): "${dateStr}"`);
  }
  const [yStr, mStr, dStr] = dateStr.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: "${dateStr}"`);
  }
  return parsed;
}
