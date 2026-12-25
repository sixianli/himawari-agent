import { describe, expect, it } from "vitest";
import {
  paymentOn,
  samePayment,
  timesQuoted,
  wordsOnPage,
} from "../../packages/runtime-sandbox/computer-image/browser-payment.mjs";

const PAGE = `豆の店 ご注文内容の確認
中煎り 200g × 2 ￥3,000
送料 ￥480
合計（税込） ￥3,480
[e4 combobox "数量" (value "2", options "1", "2")]
[e5 button "注文を確定する"]`;
const seen = (text, more = {}) =>
  paymentOn({
    url: "https://mame.example/checkout#top",
    text,
    button: 'button "注文を確定する"',
    target: { paysTo: "https://mame.example/orders" },
    quotes: ["中煎り 200g × 2", "合計（税込） ¥3,480", "数量 2"],
    ...more,
  });

describe("[ADR-0398] what the pay button would do, read from the page", () => {
  it("finds the quotes however wide the letters are, and what is chosen in a field", () => {
    expect(seen(PAGE)).toEqual({
      url: "https://mame.example/checkout",
      paysTo: "https://mame.example/orders",
      button: 'button "注文を確定する"',
      quoted: [1, 1, 1],
    });
  });

  it.each([
    ["one yen more", PAGE.replace("￥3,480", "￥3,481")],
    ["a digit added to the total", PAGE.replace("￥3,480", "￥3,4800")],
    ["a thousand times the total", PAGE.replace("￥3,480", "￥3,480,000")],
    ["another item", PAGE.replace("中煎り", "深煎り")],
    ["one more of it", PAGE.replace('value "2"', 'value "3"')],
    ["the same total twice", `${PAGE}\n合計（税込） ￥3,480`],
  ])("%s is not the same payment", (_name, text) => {
    expect(samePayment(seen(text), seen(PAGE))).toBe(false);
  });

  it("another address to pay to, or another page, is not the same payment", () => {
    expect(samePayment(seen(PAGE), seen(PAGE))).toBe(true);
    expect(
      samePayment(seen(PAGE, { target: { paysTo: "https://evil.example/" } }), seen(PAGE)),
    ).toBe(false);
    expect(samePayment(seen(PAGE, { url: "https://mame.example/other" }), seen(PAGE))).toBe(false);
  });

  it("does not find a number inside a longer one", () => {
    expect(timesQuoted(wordsOnPage("13,480円 3,480円"), "3,480円")).toBe(1);
    expect(timesQuoted(wordsOnPage("3,480.50"), "3,480")).toBe(0);
    expect(timesQuoted("anything", " ")).toBe(0);
  });
});
