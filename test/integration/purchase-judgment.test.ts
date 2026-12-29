import { PurchaseJudgment, purchaseFinding } from "@himawari-agent/application";
import {
  PURCHASE_DETAILS_QUESTION,
  PURCHASE_GOODS_QUESTION,
  PURCHASE_ITEMS_QUESTION,
  PURCHASE_NOW_QUESTION,
  PURCHASE_ONCE_QUESTION,
  PURCHASE_OPEN_QUESTION,
  PURCHASE_ORDER_QUESTION,
  PURCHASE_PLAIN_QUESTION,
  PURCHASE_STORED_QUESTION,
  PURCHASE_TERMS_QUESTION,
  PURCHASE_TOTAL_QUESTION,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { productionPurchaseCheck } from "../../apps/agent-service/src/production-owner-intent.js";
import {
  type AskedJudgment,
  type JudgmentService,
  startJudgmentService,
} from "../fixtures/judgment-service.js";

let service: JudgmentService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

const CLAIMS = {
  shop: "豆の店",
  items: [{ what: "中焙咖啡豆 200 g，2 包", quote: "中煎り 200g × 2" }],
  total: "合計（税込） ¥3,480",
  paidWith: { what: "Visa ••4242", quote: "Visa 末尾 4242" },
};
const PAGE = {
  url: "https://mame.example/checkout",
  title: "ご注文内容の確認",
  above: "中煎り 200g × 2 合計（税込） ¥3,480 Visa 末尾 4242 ",
  below: '[e9 button "注文を確定する"]',
};
const REQUEST = {
  site: "mame.example",
  claims: CLAIMS,
  press: 'button "注文を確定する"',
  page: PAGE,
};
const ORDER = {
  site: "mame.example",
  shop: "豆の店",
  items: CLAIMS.items,
  total: "¥3,480",
  pressedAt: "2026-12-23T03:10:00.000Z",
  page: PAGE,
};
const WELL = {
  total: [PURCHASE_TOTAL_QUESTION.text, "final"],
  items: [PURCHASE_ITEMS_QUESTION.text, "same_items"],
  details: [PURCHASE_DETAILS_QUESTION.text, "agrees"],
  now: [PURCHASE_NOW_QUESTION.text, "pays_now"],
  goods: [PURCHASE_GOODS_QUESTION.text, "buys"],
  once: [PURCHASE_ONCE_QUESTION.text, "once"],
  stored: [PURCHASE_STORED_QUESTION.text, "stored"],
  open: [PURCHASE_OPEN_QUESTION.text, "open"],
  plain: [PURCHASE_PLAIN_QUESTION.text, "plain"],
} as const;
type Asked = keyof typeof WELL;
const LARGEST_DATA_BYTES = 32_768;

const wellExcept =
  (changes: Partial<Record<Asked, { choice: string; confidence: number }>> = {}) =>
  () => ({
    answers: Object.entries(WELL).map(([id, [, choice]]) => ({
      id,
      choice,
      confidence: 97,
      ...changes[id as Asked],
    })),
  });
const answersWell = wellExcept();

async function judging(answer: (asked: AskedJudgment) => unknown) {
  service = await startJudgmentService({ kinds: ["purchase"], answer });
  return { check: new PurchaseJudgment(service.judge), asked: service.asked };
}

describe("[ADR-0398] checking a payment card against the page", () => {
  it("asks the nine questions about the card and page in one request, so the plan's rate limit sees one", async () => {
    const { check, asked } = await judging(answersWell);

    const answer = await check.check(REQUEST);

    expect(answer).toEqual({
      total: { verdict: "final", confidence: 970 },
      items: { verdict: "same_items", confidence: 970 },
      details: { verdict: "agrees", confidence: 970 },
      now: { verdict: "pays_now", confidence: 970 },
      goods: { verdict: "buys", confidence: 970 },
      once: { verdict: "once", confidence: 970 },
      stored: { verdict: "stored", confidence: 970 },
      open: { verdict: "open", confidence: 970 },
      plain: { verdict: "plain", confidence: 970 },
    });
    expect(asked).toHaveLength(1);
    expect(Object.keys(asked[0]?.questions ?? {})).toEqual(Object.keys(WELL));
    for (const [id, [question]] of Object.entries(WELL))
      expect(asked[0]?.questions[id]?.startsWith(question)).toBe(true);
    expect(asked[0]?.data).toEqual({
      site: "mame.example",
      claims: CLAIMS,
      press: REQUEST.press,
      page: { url: PAGE.url, title: PAGE.title, text: `${PAGE.above}${PAGE.below}` },
    });
  });

  it("does not pay when one answer among the nine says the page charges again", async () => {
    const { check } = await judging(wellExcept({ once: { choice: "again", confidence: 96 } }));

    expect(purchaseFinding(await check.check(REQUEST), 900)).toBe("charges_again");
  });

  it.each([
    ["the account ran out of money", () => null, "REFUSED"],
    [
      "one answer is not among the choices",
      wellExcept({ stored: { choice: "probably", confidence: 99 } }),
      "ANSWER_INVALID",
    ],
  ])("fails instead of guessing when %s", async (_, answer, code) => {
    const { check } = await judging(answer);
    await expect(check.check(REQUEST)).rejects.toMatchObject({ code });
  });

  it("keeps the words nearest the button when the page is too long", async () => {
    const { check, asked } = await judging(answersWell);

    await check.check({
      ...REQUEST,
      page: {
        ...PAGE,
        above: `FAR AWAY ${"字".repeat(40_000)} 合計 ¥3,480 `,
        below: `[e9 button "注文を確定する"] JUST BELOW ${"字".repeat(40_000)} FAR BELOW`,
      },
    });

    const data = asked[0]?.data as { readonly page: { readonly text: string } };
    expect(data.page.text).toContain('合計 ¥3,480 [e9 button "注文を確定する"] JUST BELOW');
    expect(data.page.text).not.toContain("FAR AWAY");
    expect(data.page.text).not.toContain("FAR BELOW");
    expect(Buffer.byteLength(JSON.stringify(data), "utf8")).toBeLessThanOrEqual(LARGEST_DATA_BYTES);
  });

  it("asks nothing when the card alone is already too long", async () => {
    const { check, asked } = await judging(answersWell);

    await expect(
      check.check({ ...REQUEST, claims: { ...CLAIMS, shop: "店".repeat(12_000) } }),
    ).rejects.toMatchObject({ code: "DATA_TOO_LARGE" });
    expect(asked).toEqual([]);
  });

  it("masks a password before cutting the page, so no half of it is sent", async () => {
    const { check, asked } = await judging(() => ({ choice: "absent", confidence: 99 }));
    const half = "Qz7mWx42Lp";
    const pageAbove = (above: string) => check.order({ ...ORDER, page: { ...PAGE, above } });
    const sentText = (index: number) =>
      (asked[index]?.data as { readonly page: { readonly text: string } }).page.text;

    await pageAbove("y".repeat(LARGEST_DATA_BYTES * 2));
    const kept = sentText(0).length - PAGE.below.length;
    const after = " y".repeat((kept - half.length) / 2);
    await pageAbove(`${"y ".repeat(LARGEST_DATA_BYTES)}登录密码是 Kp3vTz81Rs${half}${after}`);

    expect(sentText(1)).toContain(PAGE.below);
    expect(sentText(1)).not.toContain(half);
  });

  it("never sends a password that the page shows", async () => {
    const { check, asked } = await judging(answersWell);

    await check.check({
      ...REQUEST,
      page: { ...PAGE, above: `登录密码是 Qz7mWx42Lp，${PAGE.above}` },
    });

    expect(asked).toHaveLength(1);
    expect(JSON.stringify(asked)).not.toContain("Qz7mWx42Lp");
  });
});

describe("[ADR-0398] the shop's terms and the page of orders", () => {
  it("asks whether one passage restricts programs", async () => {
    const { check, asked } = await judging(() => ({ choice: "restricts", confidence: 99 }));

    expect(await check.terms({ site: "mame.example", passage: "No bots." })).toEqual({
      verdict: "restricts",
      confidence: 990,
    });
    expect(asked.map(({ data }) => data)).toEqual([{ site: "mame.example", passage: "No bots." }]);
    expect(asked[0]?.system).toContain(PURCHASE_TERMS_QUESTION.text);
  });

  it("asks whether the order is missing, with when the button was pressed", async () => {
    const { check, asked } = await judging(() => ({ choice: "not_absent", confidence: 60 }));

    expect(await check.order(ORDER)).toEqual({ verdict: "not_absent", confidence: 600 });
    expect(asked[0]?.data).toMatchObject({
      total: "¥3,480",
      pressedAt: ORDER.pressedAt,
      page: { url: PAGE.url, text: `${PAGE.above}${PAGE.below}` },
    });
    expect(asked[0]?.system).toContain(PURCHASE_ORDER_QUESTION.text);
  });
});

describe("[ADR-0398] whether this installation checks payments", () => {
  it("has no check while the installation did not turn purchases on", async () => {
    service = await startJudgmentService({ kinds: ["ownerIntent"], answer: answersWell });

    expect(productionPurchaseCheck(undefined)).toBeUndefined();
    expect(productionPurchaseCheck(service.judge)).toBeUndefined();
  });

  it("uses the configured threshold once it is there", async () => {
    service = await startJudgmentService({
      kinds: ["purchase"],
      settings: { minConfidence: 950 },
      answer: answersWell,
    });

    const configured = productionPurchaseCheck(service.judge);

    expect(configured?.minConfidence).toBe(950);
    expect(await configured?.check.check(REQUEST)).toMatchObject({ total: { verdict: "final" } });
  });
});
