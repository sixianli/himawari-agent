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

  it("REVERSE: leaves the time out when nothing on the card goes stale", () => {
    const { card } = handOverDisplay("zh-CN", { ...left, card: undefined });
    expect(card?.rows).toEqual([{ label: "停在", value: "Cart · shop.example" }]);
  });

  it.each([
    ["zh-CN", "等你登录 www.shop.example", "打开网页自己弄"],
    ["ja", "www.shop.example へのログイン待ち", "ページを開いて自分でする"],
    ["en", "Waiting for you to sign in to www.shop.example", "Open the page myself"],
  ] as const)("a sign-in says once in %s what it waits for and where", (locale, title, open) => {
    const { displayTitle, card } = handOverDisplay(locale, {
      ...left,
      card: undefined,
      signInHost: "www.shop.example",
    });
    expect(displayTitle).toBe(title);
    expect(card?.rows).toEqual([]);
    expect(card?.confirm).toBe(open);
  });

  it("REVERSE: a cart that also asks for a sign-in keeps its facts and its own title", () => {
    const { displayTitle, card } = handOverDisplay("zh-CN", {
      ...left,
      signInHost: "www.shop.example",
    });
    expect(displayTitle).toBe("把帐篷付掉");
    expect(card?.rows.map(({ label }) => label)).toEqual(["价钱", "停在", "当时看到的时间"]);
  });
});
