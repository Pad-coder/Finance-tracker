import { describe, expect, it } from "vitest";
import { advanceSubscriptionDueDate, parseCalendarDateString } from "../src/index.js";

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

describe("Shared Subscription Recurrence Date Engine", () => {
  it("handles WEEKLY and CUSTOM_DAYS cadence stepping cleanly", () => {
    const start = parseCalendarDateString("2026-03-28");
    expect(
      iso(advanceSubscriptionDueDate({ fromDate: start, cadence: "WEEKLY", anchorDay: 28 })),
    ).toBe("2026-04-04");
    expect(
      iso(
        advanceSubscriptionDueDate({
          fromDate: start,
          cadence: "CUSTOM_DAYS",
          anchorDay: 28,
          customDays: 45,
        }),
      ),
    ).toBe("2026-05-12");
  });

  it("preserves month-end anchorDay 31 across Feb, leap-year Feb, and 30-day months", () => {
    const jan31NonLeap = parseCalendarDateString("2026-01-31");
    const feb28 = advanceSubscriptionDueDate({
      fromDate: jan31NonLeap,
      cadence: "MONTHLY",
      anchorDay: 31,
    });
    expect(iso(feb28)).toBe("2026-02-28");

    const mar31 = advanceSubscriptionDueDate({
      fromDate: feb28,
      cadence: "MONTHLY",
      anchorDay: 31,
    });
    expect(iso(mar31)).toBe("2026-03-31");

    const apr30 = advanceSubscriptionDueDate({
      fromDate: mar31,
      cadence: "MONTHLY",
      anchorDay: 31,
    });
    expect(iso(apr30)).toBe("2026-04-30");

    const jan31Leap = parseCalendarDateString("2028-01-31");
    const feb29Leap = advanceSubscriptionDueDate({
      fromDate: jan31Leap,
      cadence: "MONTHLY",
      anchorDay: 31,
    });
    expect(iso(feb29Leap)).toBe("2028-02-29");
  });

  it("handles QUARTERLY and YEARLY leap-day Feb 29 recurrence", () => {
    const nov30 = parseCalendarDateString("2025-11-30");
    const feb28Q = advanceSubscriptionDueDate({
      fromDate: nov30,
      cadence: "QUARTERLY",
      anchorDay: 30,
    });
    expect(iso(feb28Q)).toBe("2026-02-28");
    const may30Q = advanceSubscriptionDueDate({
      fromDate: feb28Q,
      cadence: "QUARTERLY",
      anchorDay: 30,
    });
    expect(iso(may30Q)).toBe("2026-05-30");

    const leapFeb29 = parseCalendarDateString("2024-02-29");
    const y2025 = advanceSubscriptionDueDate({
      fromDate: leapFeb29,
      cadence: "YEARLY",
      anchorDay: 29,
    });
    expect(iso(y2025)).toBe("2025-02-28");
    const y2028 = advanceSubscriptionDueDate({
      fromDate: parseCalendarDateString("2027-02-28"),
      cadence: "YEARLY",
      anchorDay: 29,
    });
    expect(iso(y2028)).toBe("2028-02-29");
  });

  it("rejects invalid anchorDay or CUSTOM_DAYS missing/out-of-range customDays", () => {
    const start = parseCalendarDateString("2026-01-15");
    expect(() =>
      advanceSubscriptionDueDate({ fromDate: start, cadence: "MONTHLY", anchorDay: 32 }),
    ).toThrow(/anchorDay/i);
    expect(() =>
      advanceSubscriptionDueDate({
        fromDate: start,
        cadence: "CUSTOM_DAYS",
        anchorDay: 15,
        customDays: 0,
      }),
    ).toThrow(/customDays/i);
  });
});
