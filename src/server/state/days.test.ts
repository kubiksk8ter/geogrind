import { describe, expect, it } from "vitest";
import { dayOf, oldestKeptDay } from "./days";

describe("days", () => {
  it("dayOf is the UTC day", () => {
    expect(dayOf(Date.UTC(2026, 10, 9, 23, 59, 59, 999))).toBe("2026-11-09");
    expect(dayOf(Date.UTC(2026, 10, 10))).toBe("2026-11-10");
  });

  it.each([
    ["2026-12-03", "2026-11-04"],
    ["2026-03-01", "2026-01-31"],
    ["2028-03-01", "2028-02-01"],
    ["2027-01-15", "2026-12-17"],
  ])(
    "FR-7: with today %s the oldest kept day is %s (30 days, today included)",
    (today, oldest) => {
      expect(oldestKeptDay(today)).toBe(oldest);
    },
  );
});
