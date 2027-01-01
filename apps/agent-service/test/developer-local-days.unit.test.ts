import { expect, it } from "vitest";
import { localDays, monthStart } from "../src/developer-screens/context.js";

const at = (text: string) => Date.parse(text);

it("每个月 1 号零点过后的任何一分钟，本月都从当天零点算起，不从现在算起", () => {
  const midnight = at("2027-01-01T00:00:00+09:00");
  for (let minutes = 1; minutes <= 180; minutes += 7)
    expect(monthStart(midnight + minutes * 60_000 + 7, "Asia/Tokyo"), `${minutes}`).toBe(midnight);
});

it.each([
  [
    "Asia/Tokyo",
    "2026-12-30T23:09:41+09:00",
    ["2026-12-30T00:00:00+09:00", "2026-12-31T00:00:00+09:00"],
  ],
  [
    "Asia/Kathmandu",
    "2026-12-30T23:09:41+05:45",
    ["2026-12-30T00:00:00+05:45", "2026-12-31T00:00:00+05:45"],
  ],
  [
    "America/New_York",
    "2026-03-08T01:09:41-05:00",
    ["2026-03-08T00:00:00-05:00", "2026-03-09T00:00:00-04:00"],
  ],
])("每一天从当地零点整开始，和打开页面是几分几秒没关系：%s", (zone, from, starts) => {
  const days = localDays(at(from), at(from) + 86_400_000, zone);
  expect(days.map(({ start }) => new Date(start).toISOString())).toEqual(
    starts.map((start) => new Date(start).toISOString()),
  );
});

it("反向：上个月最后一分钟还算上个月", () => {
  expect(monthStart(at("2026-12-31T23:59:30+09:00"), "Asia/Tokyo")).toBe(
    at("2026-12-01T00:00:00+09:00"),
  );
});
