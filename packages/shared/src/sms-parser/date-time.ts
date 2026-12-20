export interface ExtractedSmsDateTime {
  /** YYYY-MM-DD in Asia/Kolkata (IST) when a date is explicitly present in SMS body */
  dateIst: string | null;
  /** HH:mm (24h) in Asia/Kolkata (IST) when an explicit time is present in SMS body */
  timeIst: string | null;
  /** Combined UTC Date derived from IST date/time (falling back appropriately to input.occurredAt) */
  occurredAt: Date;
  hasExplicitDate: boolean;
  hasExplicitTime: boolean;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function normalizeYear(rawYear: string): number {
  const n = Number(rawYear);
  if (rawYear.length === 2) {
    return 2000 + n;
  }
  return n;
}

function formatIstCalendarDate(instant: Date): string {
  const istMs = instant.getTime() + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

function parseExplicitDate(body: string): string | null {
  // 1) Numeric DD-MM-YYYY, DD/MM/YYYY, DD-MM-YY, DD/MM/YY
  const numericMatch = /\b([0-3]?\d)[/-]([0-1]?\d)[/-](\d{2}|\d{4})\b/.exec(body);
  if (numericMatch?.[1] && numericMatch[2] && numericMatch[3]) {
    const day = Number(numericMatch[1]);
    const month = Number(numericMatch[2]);
    const year = normalizeYear(numericMatch[3]);
    if (isValidCalendarDate(year, month, day)) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  // 2) Named month: 20-Dec-26, 20Dec26, 20 Dec 2026
  const namedMatch =
    /\b([0-3]?\d)[-\s]?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)[-\s]?(\d{2}|\d{4})\b/i.exec(
      body,
    );
  if (namedMatch?.[1] && namedMatch[2] && namedMatch[3]) {
    const day = Number(namedMatch[1]);
    const month = MONTH_MAP[namedMatch[2].toLowerCase()];
    const year = normalizeYear(namedMatch[3]);
    if (month && isValidCalendarDate(year, month, day)) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  return null;
}

function parseExplicitTime(body: string): { hour: number; minute: number; timeIst: string } | null {
  const timeMatch =
    /(?:\bat\b|\bon\s+[0-3]?\d[/-][0-1]?\d[/-]\d{2,4}\s*(?:at|,)?|\s)([0-2]?\d):([0-5]\d)(?::[0-5]\d)?(?:\s*(AM|PM))?\b/i.exec(
      body,
    );
  if (!timeMatch?.[1] || !timeMatch[2]) {
    return null;
  }

  let hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const amPm = timeMatch[3]?.toUpperCase();

  if (amPm === "PM" && hour < 12) {
    hour += 12;
  } else if (amPm === "AM" && hour === 12) {
    hour = 0;
  }

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }

  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return { hour, minute, timeIst: `${hh}:${mm}` };
}

/**
 * Extracts explicit transaction date and time from Indian bank SMS alerts using IST (+05:30).
 * Falls back cleanly to `fallbackOccurredAt` when SMS omits date or time.
 */
export function extractTransactionDateTimeIst(
  body: string,
  fallbackOccurredAt: Date,
): ExtractedSmsDateTime {
  const dateIst = parseExplicitDate(body);
  const parsedTime = parseExplicitTime(body);

  if (!dateIst && !parsedTime) {
    return {
      dateIst: null,
      timeIst: null,
      occurredAt: fallbackOccurredAt,
      hasExplicitDate: false,
      hasExplicitTime: false,
    };
  }

  const effectiveDate = dateIst ?? formatIstCalendarDate(fallbackOccurredAt);

  if (parsedTime) {
    const dt = new Date(`${effectiveDate}T${parsedTime.timeIst}:00+05:30`);
    return {
      dateIst,
      timeIst: parsedTime.timeIst,
      occurredAt: Number.isNaN(dt.getTime()) ? fallbackOccurredAt : dt,
      hasExplicitDate: dateIst !== null,
      hasExplicitTime: true,
    };
  }

  // Date present without explicit time: preserve receiver time-of-day if on the same IST date,
  // otherwise anchor deterministically to 00:00 IST on that date.
  if (formatIstCalendarDate(fallbackOccurredAt) === dateIst) {
    return {
      dateIst,
      timeIst: null,
      occurredAt: fallbackOccurredAt,
      hasExplicitDate: true,
      hasExplicitTime: false,
    };
  }

  const anchored = new Date(`${effectiveDate}T00:00:00+05:30`);
  return {
    dateIst,
    timeIst: null,
    occurredAt: Number.isNaN(anchored.getTime()) ? fallbackOccurredAt : anchored,
    hasExplicitDate: true,
    hasExplicitTime: false,
  };
}
