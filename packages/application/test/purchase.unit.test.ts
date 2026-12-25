import { describe, expect, it } from "vitest";
import type { PurchaseCheckAnswer } from "../src/ports/purchase-check.js";
import {
  moneyIn,
  type PurchaseClaims,
  purchaseClaimsOf,
  sameMoney,
  samePurchase,
  unquotedNumbers,
} from "../src/services/purchase.js";
import { purchaseFinding } from "../src/services/purchase-answer.js";

const read = (text: string) => moneyIn(text).map(({ text: shown }) => shown);
const same = (left: string, right: string) => {
  const [one] = moneyIn(left);
  const [other] = moneyIn(right);
  return one !== undefined && other !== undefined && sameMoney(one, other);
};

describe("[ADR-0398] amounts are copied from the shop's page", () => {
  it.each([
    ["合計（税込） ￥3,480", ["¥3,480"]],
    ["ご請求額 3,480円（税込）", ["3,480円"]],
    ["Order total: US$1,234.50", ["US$1,234.50"]],
    ["Gesamt 1.234,56 €", ["1.234,56 €"]],
    ["Total JPY 3,480", ["JPY 3,480"]],
    ["小計 ¥3,000 送料 ¥480", ["¥3,000", "¥480"]],
    ["値引き -¥200", ["-¥200"]],
    ["中煎り 200g × 2 お届け 12月26日", []],
    ["お問い合わせ 0120-123-456", []],
    ["", []],
  ])("reads %s", (text, amounts) => {
    expect(read(text)).toEqual(amounts);
  });

  it("knows one yen more, another currency and a minus sign from the same amount written another way", () => {
    expect(same("¥3,480", "3,480円")).toBe(true);
    expect(same("¥3480", "￥3,480")).toBe(true);
    expect(same("$12.50", "USD 12.5")).toBe(true);
    expect(same("¥3,480", "¥3,481")).toBe(false);
    expect(same("¥3,480", "$3,480")).toBe(false);
    expect(same("¥3,480", "-¥3,480")).toBe(false);
    expect(same("$12.50", "$1,250")).toBe(false);
  });
});

const CLAIMS = {
  shop: "豆の店",
  items: [{ what: "中焙咖啡豆 200 g，2 包", quote: "中煎り 200g × 2" }],
  total: "合計（税込） ¥3,480",
  paidWith: { what: "店里存着的 Visa ••4242", quote: "Visa 末尾 4242" },
  shipping: { what: "¥480，已算在内", quote: "送料 ¥480" },
  arrives: { what: "12 月 26 日，家里", quote: "お届け：12月26日 ご自宅" },
  returns: { what: "没拆封 8 天内能退", quote: "未開封のみ8日以内返品可" },
};

describe("[ADR-0398] what the model may say about a purchase", () => {
  it("takes the claims with their quotes and leaves out what the page does not say", () => {
    expect(purchaseClaimsOf(CLAIMS)).toEqual(CLAIMS);
    const { shipping: _, arrives: __, returns: ___, ...bare } = CLAIMS;
    expect(purchaseClaimsOf(bare)).toEqual(bare);
  });

  it.each([
    ["nothing", undefined],
    ["no items", { ...CLAIMS, items: [] }],
    ["an item without a quote", { ...CLAIMS, items: [{ what: "咖啡豆" }] }],
    ["an empty quote", { ...CLAIMS, items: [{ what: "咖啡豆", quote: " " }] }],
    ["no total", { ...CLAIMS, total: "" }],
    ["a total without an amount", { ...CLAIMS, total: "合計（税込）" }],
    ["a total with two amounts", { ...CLAIMS, total: "小計 ¥3,000 送料 ¥480" }],
    ["a field nobody asked for", { ...CLAIMS, note: "always" }],
    ["no way to pay", { ...CLAIMS, paidWith: undefined }],
  ])("refuses %s", (_name, claims) => {
    expect(purchaseClaimsOf(claims)).toBeUndefined();
  });

  it("names every number in its own words that the quote does not have", () => {
    expect(unquotedNumbers(CLAIMS as PurchaseClaims)).toEqual([]);
    expect(
      unquotedNumbers({
        ...CLAIMS,
        items: [{ what: "中焙咖啡豆 200 g，3 包", quote: "中煎り 200g × 2" }],
        shipping: { what: "¥380", quote: "送料 ¥480" },
      }),
    ).toEqual(["3", "380"]);
    expect(
      unquotedNumbers({
        ...CLAIMS,
        arrives: { what: "2 月 6 日", quote: "2026/02/06" },
      }),
    ).toEqual([]);
  });
});

describe("[ADR-0398] words copied across lines", () => {
  it("are kept on one line, so the card can be shown", () => {
    const claims = purchaseClaimsOf({ ...CLAIMS, shop: "豆の店\n本店", total: "合計\t¥3,480\n" });
    expect(claims).toMatchObject({ shop: "豆の店 本店", total: "合計 ¥3,480" });
  });
});

describe("[ADR-0398] the yes is for this one purchase", () => {
  const PURCHASE = {
    site: "mame.example",
    page: "https://mame.example/checkout",
    shop: "豆の店",
    items: [{ what: "中焙咖啡豆 200 g，2 包", quote: "中煎り 200g × 2" }],
    total: "¥3,480",
    paidWith: "Visa 末尾 4242",
  };

  it("matches only the very same shop, items, amount and card", () => {
    expect(samePurchase(PURCHASE, structuredClone(PURCHASE))).toBe(true);
    for (const changed of [
      { ...PURCHASE, total: "¥3,481" },
      { ...PURCHASE, total: "$3,480" },
      { ...PURCHASE, page: "https://mame.example/other" },
      { ...PURCHASE, site: "evil.example" },
      { ...PURCHASE, items: [{ what: "中焙咖啡豆 200 g，2 包", quote: "深煎り 200g × 2" }] },
      { ...PURCHASE, items: [...PURCHASE.items, ...PURCHASE.items] },
      { ...PURCHASE, paidWith: "Visa 末尾 1111" },
      null,
    ])
      expect(samePurchase(PURCHASE, changed)).toBe(false);
  });
});

describe("[ADR-0398] what the check found", () => {
  const WELL: PurchaseCheckAnswer = {
    total: { verdict: "final", confidence: 980 },
    items: { verdict: "same_items", confidence: 980 },
    details: { verdict: "agrees", confidence: 980 },
    now: { verdict: "pays_now", confidence: 980 },
    goods: { verdict: "buys", confidence: 980 },
    once: { verdict: "once", confidence: 980 },
    stored: { verdict: "stored", confidence: 980 },
    open: { verdict: "open", confidence: 980 },
    plain: { verdict: "plain", confidence: 980 },
  };

  it("goes ahead only when every answer is a yes the judge is sure about", () => {
    expect(purchaseFinding(WELL, 900)).toBe("go");
    expect(purchaseFinding({ ...WELL, total: { verdict: "final", confidence: 900 } }, 900)).toBe(
      "go",
    );
    expect(purchaseFinding({ ...WELL, total: { verdict: "final", confidence: 899 } }, 900)).toBe(
      "differs",
    );
  });

  it.each([
    ["total", "not_final", "differs"],
    ["items", "other_items", "differs"],
    ["details", "conflicts", "differs"],
    ["now", "not_now", "not_paying"],
    ["goods", "moves_money", "not_a_purchase"],
    ["once", "again", "charges_again"],
    ["stored", "not_stored", "not_stored"],
    ["open", "closed", "closed"],
    ["plain", "instructs", "page_instructs"],
  ])("stops when %s is %s, however unsure", (question, verdict, finding) => {
    const answer = { ...WELL, [question]: { verdict, confidence: 510 } } as PurchaseCheckAnswer;
    expect(purchaseFinding(answer, 900)).toBe(finding);
  });

  it("names what is certainly wrong before what is only unclear", () => {
    const wrongItems = { verdict: "other_items", confidence: 990 } as const;
    expect(
      purchaseFinding(
        { ...WELL, items: wrongItems, open: { verdict: "open", confidence: 720 } },
        900,
      ),
    ).toBe("differs");
    expect(
      purchaseFinding(
        { ...WELL, items: wrongItems, open: { verdict: "closed", confidence: 590 } },
        900,
      ),
    ).toBe("differs");
  });
});
