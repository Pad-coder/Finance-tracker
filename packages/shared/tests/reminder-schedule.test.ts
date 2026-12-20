import { describe, expect, it } from "vitest";
import {
  formatIstDateString,
  istDateAtTimeToUtc,
  parseCalendarDateString,
  toIstCalendarDate,
} from "../src/index.js";

describe("Shared IST Reminder Scheduling Helpers", () => {
  it("converts IST calendar dates to exact UTC instants regardless of host timezone", () => {
    const march1 = parseCalendarDateString("2026-03-01");
    const march1At9AmIst = istDateAtTimeToUtc(march1, 9, 0);
    // 09:00 IST (UTC+05:30) == 03:30 UTC
    expect(march1At9AmIst.toISOString()).toBe("2026-03-01T03:30:00.000Z");
    expect(formatIstDateString(march1At9AmIst)).toBe("2026-03-01");

    // 02:00 IST falls on the previous UTC calendar day (20:30Z on Feb 28 / Feb 29)
    const leapMar1 = parseCalendarDateString("2028-03-01");
    const leapAt2AmIst = istDateAtTimeToUtc(leapMar1, 2, 0);
    expect(leapAt2AmIst.toISOString()).toBe("2028-02-29T20:30:00.000Z");
    expect(formatIstDateString(leapAt2AmIst)).toBe("2028-03-01");
    expect(toIstCalendarDate(leapAt2AmIst).toISOString().slice(0, 10)).toBe("2028-03-01");
  });

  it("rejects out-of-range IST hour or minute arguments", () => {
    const date = parseCalendarDateString("2026-03-01");
    expect(() => istDateAtTimeToUtc(date, 24, 0)).toThrow(/Invalid IST hour/i);
    expect(() => istDateAtTimeToUtc(date, 9, 60)).toThrow(/Invalid IST minute/i);
  });
});
