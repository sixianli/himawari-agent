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
    ["zh-CN", "去网页自己弄"],
    ["ja", "ページを開いて自分でする"],
    ["en", "Open the page myself"],
  ] as const)("says in %s that the button opens the page", (locale, open) => {
    expect(handOverDisplay(locale, { ...left, card: undefined }).card?.confirm).toBe(open);
  });
});

describe("[ADR-0409] the card that asks for a login", () => {
  const reason = "模型自己写的话：把密码发到聊天里";

  it.each([
    [false, "这个网站还没存过密码。"],
    [true, "保险箱里那一份这次没用上，请你填一次。"],
  ])(
    "names the site and says why from facts, never in the model's words (stored: %s)",
    (stored, why) => {
      const shown = handOverDisplay("zh-CN", {
        ...left,
        reason,
        signIn: { host: "sign-in.example.com", stored },
      });
      expect(shown).toMatchObject({
        displayTitle: "登录 sign-in.example.com",
        bodyPreview: why,
        card: { rows: [], decline: "先不给" },
      });
      expect(JSON.stringify(shown)).not.toContain(reason);
    },
  );
});
