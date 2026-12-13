import { describe, expect, it } from "vitest";
import {
  computeInitialCycleRange,
  computeMinimumDuePaise,
  computeNextCycleRange,
  daysInMonth,
  effectiveCycleDay,
  isLeapYear,
  parseCalendarDateString,
} from "../src/index.js";

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

describe("credit card billing cycle & minimum due utilities", () => {
  it("handles February, leap years, and century non-leap years accurately", () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(2026)).toBe(false);
    expect(isLeapYear(2028)).toBe(true);
    expect(isLeapYear(2100)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);

    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(2026, 4)).toBe(30);
    expect(daysInMonth(2026, 1)).toBe(31);

    expect(effectiveCycleDay(2026, 2, 31)).toBe(28);
    expect(effectiveCycleDay(2028, 2, 31)).toBe(29);
    expect(effectiveCycleDay(2028, 2, 29)).toBe(29);
    expect(effectiveCycleDay(2026, 2, 29)).toBe(28);
    expect(effectiveCycleDay(2026, 4, 99)).toBe(30);
  });

  it("computes initial and consecutive billing cycles across leap year Feb and month-end clamping", () => {
    // Cycle day 31 across Jan -> Feb (leap 2028) -> Mar
    const jan = computeInitialCycleRange(parseCalendarDateString("2028-01-10"), 31, 20);
    expect(isoDate(jan.cycleStartDate)).toBe("2028-01-01");
    expect(isoDate(jan.cycleEndDate)).toBe("2028-01-31");
    expect(isoDate(jan.dueDate)).toBe("2028-02-20");

    const febLeap = computeNextCycleRange(jan.cycleEndDate, 31, 20);
    expect(isoDate(febLeap.cycleStartDate)).toBe("2028-02-01");
    expect(isoDate(febLeap.cycleEndDate)).toBe("2028-02-29");
    expect(isoDate(febLeap.dueDate)).toBe("2028-03-20");

    const mar = computeNextCycleRange(febLeap.cycleEndDate, 31, 20);
    expect(isoDate(mar.cycleStartDate)).toBe("2028-03-01");
    expect(isoDate(mar.cycleEndDate)).toBe("2028-03-31");

    // Non-leap Feb 2026 with cycle day 29
    const jan26 = computeInitialCycleRange(parseCalendarDateString("2026-02-15"), 29, 15);
    expect(isoDate(jan26.cycleStartDate)).toBe("2026-01-30");
    expect(isoDate(jan26.cycleEndDate)).toBe("2026-02-28");
    const mar26 = computeNextCycleRange(jan26.cycleEndDate, 29, 15);
    expect(isoDate(mar26.cycleStartDate)).toBe("2026-03-01");
    expect(isoDate(mar26.cycleEndDate)).toBe("2026-03-29");
  });

  it("assigns boundary date transactions accurately and transitions cleanly when cycleDay changes", () => {
    // Cycle day 15: transaction on Nov 15 ends Nov 15; Nov 16 starts next cycle ending Dec 15
    const onCutoff = computeInitialCycleRange(parseCalendarDateString("2026-11-15"), 15, 20);
    expect(isoDate(onCutoff.cycleStartDate)).toBe("2026-10-16");
    expect(isoDate(onCutoff.cycleEndDate)).toBe("2026-11-15");

    const afterCutoff = computeInitialCycleRange(parseCalendarDateString("2026-11-16"), 15, 20);
    expect(isoDate(afterCutoff.cycleStartDate)).toBe("2026-11-16");
    expect(isoDate(afterCutoff.cycleEndDate)).toBe("2026-12-15");

    // Cycle day changed from 15 -> 25 after Nov 15 statement closed
    const widened = computeNextCycleRange(onCutoff.cycleEndDate, 25, 20);
    expect(isoDate(widened.cycleStartDate)).toBe("2026-11-16");
    expect(isoDate(widened.cycleEndDate)).toBe("2026-11-25");

    // Cycle day changed from 25 -> 5 after Nov 25 statement closed
    const rolledForward = computeNextCycleRange(widened.cycleEndDate, 5, 20);
    expect(isoDate(rolledForward.cycleStartDate)).toBe("2026-11-26");
    expect(isoDate(rolledForward.cycleEndDate)).toBe("2026-12-05");
  });

  it("computes minimum due in exact BigInt paise with half-up rounding and floor/cap", () => {
    expect(computeMinimumDuePaise(0n, 500, 20_000n)).toBe(0n);
    expect(computeMinimumDuePaise(15_000n, 500, 20_000n)).toBe(15_000n); // ₹150 < ₹200 floor -> capped at ₹150
    expect(computeMinimumDuePaise(100_000n, 500, 20_000n)).toBe(20_000n); // 5% of ₹1,000 = ₹50 < ₹200 floor
    expect(computeMinimumDuePaise(1_000_000n, 500, 20_000n)).toBe(50_000n); // 5% of ₹10,000 = ₹500
    expect(computeMinimumDuePaise(1010n, 500, 0n)).toBe(51n); // 1010 * 5% = 50.5 -> half-up = 51
  });
});
