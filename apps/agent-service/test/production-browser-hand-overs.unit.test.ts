import { describe, expect, it } from "vitest";
import { handOverDisplay } from "../src/production-browser-hand-overs.js";

const left = {
  reason: "帐篷在购物车里了",
  page: { url: "https://shop.example/cart", title: "Cart" },
  seenAt: "2026-12-24T18:05:03.000Z",
  timeZone: "Asia/Tokyo",
  card: undefined,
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
});
