import { dateTimeFormat } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";

const DAY = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
const LATE_EVENING_IN_UTC = new Date("2026-12-29T16:00:00.000Z");

describe("shared date formats", () => {
  it("hands out one format for the same locale and options", () => {
    expect(dateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", ...DAY })).toBe(
      dateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", ...DAY }),
    );
  });

  it("keeps time zones, locales and options apart", () => {
    expect(
      dateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", ...DAY }).format(LATE_EVENING_IN_UTC),
    ).toBe("2026-12-30");
    expect(dateTimeFormat("en-CA", { timeZone: "UTC", ...DAY }).format(LATE_EVENING_IN_UTC)).toBe(
      "2026-12-29",
    );
    expect(
      dateTimeFormat("zh-CN", { timeZone: "Asia/Tokyo", weekday: "long" }).format(
        LATE_EVENING_IN_UTC,
      ),
    ).toBe("星期三");
  });

  it("refuses a time zone that does not exist every time it is asked", () => {
    expect(() => dateTimeFormat("en-CA", { timeZone: "Mars/Olympus", ...DAY })).toThrow(RangeError);
    expect(() => dateTimeFormat("en-CA", { timeZone: "Mars/Olympus", ...DAY })).toThrow(RangeError);
  });
});
