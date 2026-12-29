import { describe, expect, it } from "vitest";
import { handOverDisplay } from "../src/production-browser-hand-overs.js";

const left = {
  reason: "帐篷在购物车里了",
  page: { url: "https://shop.example/cart", title: "Cart" },
  seenAt: "2026-12-24T18:05:03.000Z",
  timeZone: "Asia/Tokyo",
  card: {
    title: "把帐篷付掉",
    rows: [{ label: "价钱", value: "12,800 日元" }],
    shares: [],
    also: [],
  },
  clears: false,
};

describe("[ADR-0381] the card left for the owner", () => {
  it.each([
    ["zh-CN", "12月25日 03:05"],
    ["ja", "12月25日 03:05"],
    ["en", "December 25 at 03:05"],
  ] as const)("says in %s when the page was seen, on the owner's own clock", (locale, seen) => {
    expect(handOverDisplay(locale, left).card?.rows.at(-1)?.value).toBe(seen);
  });

  it("REVERSE: leaves the time out when nothing on the card goes stale, such as a sign-in", () => {
    const { card } = handOverDisplay("zh-CN", { ...left, card: undefined });
    expect(card?.rows).toEqual([{ label: "停在", value: "Cart · shop.example" }]);
  });
});
