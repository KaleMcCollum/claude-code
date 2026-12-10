import { describe, expect, it } from "vitest";
import {
  addDays,
  centralDateKey,
  daysBetween,
  formatDate,
  formatDateKey,
  formatDateKeyLong,
  formatTime,
  isDateKey,
  mondayOf,
} from "@/lib/time";

describe("dates are in US Central time", () => {
  it("puts a late-evening moment on the right calendar day", () => {
    // 03:30 UTC on Nov 13 is 9:30 PM on Nov 12 in Fargo (winter, UTC-6).
    const evening = new Date("2026-11-13T03:30:00Z");
    expect(centralDateKey(evening)).toBe("2026-11-12");
    expect(formatDate(evening)).toBe("Nov 12, 2026");
    expect(formatTime(evening)).toBe("9:30 PM");
    // In summer the offset is UTC-5.
    expect(centralDateKey(new Date("2026-07-01T04:30:00Z"))).toBe("2026-06-30");
    expect(centralDateKey(new Date("2026-07-01T05:30:00Z"))).toBe("2026-07-01");
  });

  it("does day arithmetic on date keys, across months, years and clock changes", () => {
    expect(addDays("2026-11-10", 1)).toBe("2026-11-11");
    expect(addDays("2026-11-01", -1)).toBe("2026-10-31");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-13", 2)).toBe("2027-03-15");
    expect(daysBetween("2026-11-10", "2027-03-01")).toBe(111);
    expect(daysBetween("2027-03-01", "2026-11-10")).toBe(-111);
    expect(daysBetween("2026-11-10", "2026-11-10")).toBe(0);
  });

  it("finds the Monday a week starts on, also across a month and a year", () => {
    // Nov 9, 2026 is a Monday.
    expect(formatDateKeyLong("2026-11-09")).toBe("Monday, November 9, 2026");
    expect(mondayOf("2026-11-09")).toBe("2026-11-09");
    expect(mondayOf("2026-11-10")).toBe("2026-11-09");
    expect(mondayOf("2026-11-14")).toBe("2026-11-09");
    // Sunday is the last day of its week, not the first of the next.
    expect(mondayOf("2026-11-15")).toBe("2026-11-09");
    expect(mondayOf("2026-11-16")).toBe("2026-11-16");
    expect(mondayOf("2026-12-01")).toBe("2026-11-30");
    expect(mondayOf("2027-01-01")).toBe("2026-12-28");
    expect(mondayOf("2027-03-14")).toBe("2027-03-08");
  });

  it("formats date keys without shifting the day", () => {
    expect(formatDateKeyLong("2026-11-10")).toBe("Tuesday, November 10, 2026");
    expect(formatDateKey("2027-03-01")).toBe("Mar 1, 2027");
  });

  it("recognises real date keys only", () => {
    expect(isDateKey("2026-11-10")).toBe(true);
    expect(isDateKey("2026-02-30")).toBe(false);
    expect(isDateKey("2026-13-01")).toBe(false);
    expect(isDateKey("11/10/2026")).toBe(false);
    expect(isDateKey("today")).toBe(false);
    expect(isDateKey(undefined)).toBe(false);
  });

  it("refuses the year 0000, which the database cannot hold", () => {
    // JavaScript has a year 0; the database's calendar starts at year 1.
    expect(new Date("0000-01-01T12:00:00Z").toISOString().slice(0, 10)).toBe("0000-01-01");
    expect(isDateKey("0000-01-01")).toBe(false);
    expect(isDateKey("0000-12-31")).toBe(false);
    expect(isDateKey("0000-02-29")).toBe(false);
    // The first and last days a four-digit year can name are fine.
    expect(isDateKey("0001-01-01")).toBe(true);
    expect(isDateKey("9999-12-31")).toBe(true);
  });
});
