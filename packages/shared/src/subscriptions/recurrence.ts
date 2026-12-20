import { addCalendarDays, daysInMonth } from "../credit-cards/billing-cycle.js";

export type SubscriptionRecurrenceCadence =
  "WEEKLY" | "MONTHLY" | "QUARTERLY" | "YEARLY" | "CUSTOM_DAYS";

export interface AdvanceSubscriptionDueDateInput {
  fromDate: Date;
  cadence: SubscriptionRecurrenceCadence;
  anchorDay: number;
  customDays?: number | null;
}

function addMonthsClamped(baseDate: Date, monthsToAdd: number, anchorDay: number): Date {
  if (!Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31) {
    throw new Error(`Invalid anchorDay: ${anchorDay}. Must be between 1 and 31.`);
  }
  const baseYear = baseDate.getUTCFullYear();
  const baseMonthZeroBased = baseDate.getUTCMonth();
  const totalMonths = baseYear * 12 + baseMonthZeroBased + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth1To12 = (totalMonths % 12) + 1;
  const maxDay = daysInMonth(targetYear, targetMonth1To12);
  const targetDay = Math.min(anchorDay, maxDay);
  return new Date(Date.UTC(targetYear, targetMonth1To12 - 1, targetDay));
}

/**
 * Computes the next scheduled subscription due date from a calendar UTC-midnight `fromDate`
 * while preserving `anchorDay` across short months (e.g. Jan 31 -> Feb 28/29 -> Mar 31)
 * and Feb 29 leap years (-> Feb 28 in non-leap years -> Feb 29 in next leap year).
 */
export function advanceSubscriptionDueDate(input: AdvanceSubscriptionDueDateInput): Date {
  switch (input.cadence) {
    case "WEEKLY":
      return addCalendarDays(input.fromDate, 7);
    case "MONTHLY":
      return addMonthsClamped(input.fromDate, 1, input.anchorDay);
    case "QUARTERLY":
      return addMonthsClamped(input.fromDate, 3, input.anchorDay);
    case "YEARLY":
      return addMonthsClamped(input.fromDate, 12, input.anchorDay);
    case "CUSTOM_DAYS": {
      if (
        input.customDays === null ||
        input.customDays === undefined ||
        !Number.isInteger(input.customDays) ||
        input.customDays < 1 ||
        input.customDays > 365
      ) {
        throw new Error(
          `Invalid customDays: ${String(input.customDays)}. Must be between 1 and 365.`,
        );
      }
      return addCalendarDays(input.fromDate, input.customDays);
    }
  }
}
