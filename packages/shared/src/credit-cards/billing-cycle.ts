/**
 * Pure IST calendar-date billing cycle calculations and BigInt minimum-due math
 * for credit cards. Uses UTC-midnight Date objects corresponding to @db.Date columns.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface BillingCycleRange {
  cycleStartDate: Date;
  cycleEndDate: Date;
  dueDate: Date;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month1To12: number): number {
  if (month1To12 === 2) {
    return isLeapYear(year) ? 29 : 28;
  }
  if (month1To12 === 4 || month1To12 === 6 || month1To12 === 9 || month1To12 === 11) {
    return 30;
  }
  return 31;
}

export function isValidStatementCycleDay(cycleDay: number): boolean {
  return Number.isInteger(cycleDay) && ((cycleDay >= 1 && cycleDay <= 31) || cycleDay === 99);
}

export function effectiveCycleDay(year: number, month1To12: number, cycleDay: number): number {
  if (!isValidStatementCycleDay(cycleDay)) {
    throw new Error(`Invalid statementCycleDay: ${cycleDay}. Must be 1..31 or 99 (last day).`);
  }
  const maxDay = daysInMonth(year, month1To12);
  return cycleDay === 99 ? maxDay : Math.min(cycleDay, maxDay);
}

export function addCalendarDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

function makeUtcDate(year: number, month1To12: number, day: number): Date {
  return new Date(Date.UTC(year, month1To12 - 1, day));
}

function previousYearMonth(year: number, month1To12: number): { year: number; month: number } {
  return month1To12 === 1 ? { year: year - 1, month: 12 } : { year, month: month1To12 - 1 };
}

function nextYearMonth(year: number, month1To12: number): { year: number; month: number } {
  return month1To12 === 12 ? { year: year + 1, month: 1 } : { year, month: month1To12 + 1 };
}

/**
 * Given a calendar date `anchorDate` (at UTC midnight), computes the cycleEndDate >= anchorDate
 * under `cycleDay`.
 */
export function computeCycleEndForAnchorDate(anchorDate: Date, cycleDay: number): Date {
  const year = anchorDate.getUTCFullYear();
  const month = anchorDate.getUTCMonth() + 1;
  const day = anchorDate.getUTCDate();

  const effThisMonth = effectiveCycleDay(year, month, cycleDay);
  if (day <= effThisMonth) {
    return makeUtcDate(year, month, effThisMonth);
  }

  const next = nextYearMonth(year, month);
  const effNextMonth = effectiveCycleDay(next.year, next.month, cycleDay);
  return makeUtcDate(next.year, next.month, effNextMonth);
}

/**
 * Computes the billing cycle containing `firstDate` when no prior generated statement exists.
 */
export function computeInitialCycleRange(
  firstDate: Date,
  cycleDay: number,
  gracePeriodDays: number,
): BillingCycleRange {
  const cycleEndDate = computeCycleEndForAnchorDate(firstDate, cycleDay);
  const endYear = cycleEndDate.getUTCFullYear();
  const endMonth = cycleEndDate.getUTCMonth() + 1;
  const prev = previousYearMonth(endYear, endMonth);
  const prevEndDay = effectiveCycleDay(prev.year, prev.month, cycleDay);
  const prevCycleEnd = makeUtcDate(prev.year, prev.month, prevEndDay);
  const cycleStartDate = addCalendarDays(prevCycleEnd, 1);
  const dueDate = addCalendarDays(cycleEndDate, gracePeriodDays);
  return { cycleStartDate, cycleEndDate, dueDate };
}

/**
 * Computes the next billing cycle immediately following `previousCycleEndDate`
 * (gapless and overlap-free even across cycleDay changes, Feb, and leap years).
 */
export function computeNextCycleRange(
  previousCycleEndDate: Date,
  cycleDay: number,
  gracePeriodDays: number,
): BillingCycleRange {
  const cycleStartDate = addCalendarDays(previousCycleEndDate, 1);
  const cycleEndDate = computeCycleEndForAnchorDate(cycleStartDate, cycleDay);
  const dueDate = addCalendarDays(cycleEndDate, gracePeriodDays);
  return { cycleStartDate, cycleEndDate, dueDate };
}

/**
 * Computes minimum amount due in exact BigInt paise using half-up rounding.
 */
export function computeMinimumDuePaise(
  closingBalancePaise: bigint,
  minDuePercentBps: number,
  minDueFloorPaise: bigint,
): bigint {
  if (closingBalancePaise <= 0n) {
    return 0n;
  }
  if (!Number.isInteger(minDuePercentBps) || minDuePercentBps < 0 || minDuePercentBps > 10_000) {
    throw new Error(`Invalid minDuePercentBps: ${minDuePercentBps}`);
  }
  if (minDueFloorPaise < 0n) {
    throw new Error("minDueFloorPaise cannot be negative.");
  }

  const percentDue = (closingBalancePaise * BigInt(minDuePercentBps) + 5_000n) / 10_000n;
  const rawMin = percentDue > minDueFloorPaise ? percentDue : minDueFloorPaise;
  return rawMin > closingBalancePaise ? closingBalancePaise : rawMin;
}
