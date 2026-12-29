import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type {
  ApprovalPurchase,
  OrderCheckRequest,
  PurchaseCheckAnswer,
  PurchaseCheckRequest,
} from "@himawari-agent/application";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  approveThenUse,
  browserTools,
  CALL_MS,
  call,
  chromiumEnv,
  computer,
  installBrowserToolHarness,
  ledger,
  ownerSignedInTo,
  pending,
  pendingAll,
  pendingCount,
  refOf,
  respond,
  Stopped,
  storedPurchases,
  use,
} from "../fixtures/browser-tool-harness.ts";
import { Live, WATCH } from "../fixtures/live-browser.ts";
import { AGENT_ID, OWNER_ID } from "../fixtures/sqlite-capability-invocation-fixture.js";

installBrowserToolHarness();

interface Shop {
  readonly host: string;
  beans: string;
  shipping: string;
  total: string;
  extra: string;
  paysTo: string;
  asks: string | null;
  terms: string;
  reply: "ordered" | "silent" | "bank";
  charged: string;
  bankSaidYes: boolean;
  orders: string[];
}

const shops = new Map<string, Shop>();
const mayUse = new WeakSet<ReturnType<typeof browserTools>>();
let shop: Shop;
let steps = 0;
let clock = 0;
let pageServer: Server;
let tools: ReturnType<typeof browserTools>;
let checked: PurchaseCheckRequest[] = [];
let looked: OrderCheckRequest[] = [];
let answers: Partial<PurchaseCheckAnswer> = {};
let answersOf: (request: PurchaseCheckRequest) => Partial<PurchaseCheckAnswer> = () => ({});

const CANCEL = "発送前（12月24日まで）はキャンセルできます";
const BANK = "bank-check.invalid";
const THREAD = "thread-capability-invocation";
const FACE = "face-id:signed";
const SURE = 980;
const ALL_WELL: PurchaseCheckAnswer = {
  total: { verdict: "final", confidence: SURE },
  items: { verdict: "same_items", confidence: SURE },
  details: { verdict: "agrees", confidence: SURE },
  now: { verdict: "pays_now", confidence: SURE },
  goods: { verdict: "buys", confidence: SURE },
  once: { verdict: "once", confidence: SURE },
  stored: { verdict: "stored", confidence: SURE },
  open: { verdict: "open", confidence: SURE },
  plain: { verdict: "plain", confidence: SURE },
};

const CLAIMS = {
  shop: "豆の店",
  items: [{ what: "中焙咖啡豆 200 g，2 包", quote: "中煎り 200g × 2" }],
  total: "合計（税込） ¥3,480",
  paidWith: { what: "店里存着的 Visa ••4242", quote: "Visa 末尾 4242" },
  shipping: { what: "¥480，已算在内", quote: "送料 ¥480" },
  arrives: { what: "12 月 26 日，家里", quote: "お届け：12月26日 ご自宅" },
  returns: { what: "没拆封 8 天内能退", quote: "未開封のみ8日以内返品可" },
};

const checkoutPage = (at: Shop) => `<!doctype html><title>ご注文内容の確認</title>
  <h1>豆の店 ご注文内容の確認</h1>
  <p>${at.beans}</p><p>送料 ${at.shipping}</p><p>合計（税込） ${at.total}</p>
  <p>お支払い：Visa 末尾 4242</p><p>お届け：12月26日 ご自宅</p><p>未開封のみ8日以内返品可</p>
  <p>${at.extra}</p>
  <form method="post" action="${at.paysTo}"${
    at.asks === null ? "" : ` onsubmit="return confirm('${at.asks}')"`
  }><input type="hidden" name="cart" value="1"><button>注文を確定する</button></form>
  <a href="/terms">利用規約</a>`;

const orderPage = (at: Shop) => `<title>ご注文完了</title><p>ご注文ありがとうございます。</p>
  <p>注文番号 B-20931</p><p>お支払い ${at.charged}</p><p>${CANCEL}</p>`;

const bankPage = `<!doctype html><title>本人認証</title><style>*{margin:0}</style>
  <form method="post" action="/confirmed">
  <button style="width:100%;height:200px">認証コードを送信</button></form>
  <p>カード会社の本人認証です。SMSのワンタイムパスワードを入力してください。</p>`;

function serve(request: IncomingMessage, response: ServerResponse) {
  if (!request.headers["proxy-authorization"]) {
    response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
    response.end();
    return;
  }
  const { pathname, host } = new URL(request.url ?? "");
  const at = shops.get(host) ?? shop;
  const page = (body: string) => {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "set-cookie": "login=owner; Max-Age=86400",
    });
    response.end(body);
  };
  if (host === BANK) {
    if (request.method === "POST") {
      shop.bankSaidYes = true;
      response.writeHead(303, { location: `http://${shop.host}/done` });
      response.end();
    } else page(bankPage);
    return;
  }
  if (request.method === "POST") {
    at.orders.push(`${host}${pathname} ${at.charged}`);
    if (at.reply === "silent") {
      request.socket.destroy();
      return;
    }
    if (at.reply === "bank") {
      response.writeHead(303, { location: `http://${BANK}/verify?shop=${host}` });
      response.end();
      return;
    }
    page(orderPage(at));
    return;
  }
  if (pathname === "/done") page(orderPage(at));
  else if (pathname === "/terms") page(`<title>利用規約</title><p>${at.terms}</p>`);
  else if (pathname === "/stock") response.end("2");
  else if (pathname === "/orders")
    page(
      `<title>注文履歴</title>${
        at.orders.length === 0
          ? "<p>注文はありません</p>"
          : `<p>注文番号 B-20931</p><p>お支払い ${at.charged}</p>`
      }`,
    );
  else page(checkoutPage(at));
}

beforeAll(async () => {
  pageServer = createServer(serve);
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  computer.pageProxy = `http://job:secret@127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  pageServer.closeAllConnections();
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
}, CALL_MS);

const newTools = () =>
  browserTools({
    now: () => Date.now() + clock,
    purchaseCheck: {
      check: {
        check: async (request) => {
          checked.push(request);
          return { ...ALL_WELL, ...answers, ...answersOf(request) };
        },
        terms: async ({ passage }) => ({
          verdict: passage.includes("AIエージェント") ? "restricts" : "silent",
          confidence: SURE,
        }),
        order: async (request) => {
          looked.push(request);
          return {
            verdict: request.page.below.includes("注文はありません") ? "absent" : "not_absent",
            confidence: SURE,
          };
        },
      },
      minConfidence: 900,
    },
  });

beforeEach(async () => {
  for (const left of await pendingAll()) await respond(left, "denied");
  steps += 1;
  clock = 0;
  checked = [];
  looked = [];
  answers = {};
  answersOf = () => ({});
  tools = newTools();
  shop = {
    host: `mame${steps}.invalid`,
    beans: "中煎り 200g × 2",
    shipping: "¥480",
    total: "¥3,480",
    extra: "",
    paysTo: "/order",
    asks: null,
    terms: "本規約は当店の利用条件を定めます。",
    reply: "ordered",
    charged: "¥3,480",
    bankSaidYes: false,
    orders: [],
  };
  shops.set(shop.host, shop);
  await ownerSignedInTo(shop.host);
});

interface Answer {
  readonly text: string;
  readonly note?: string;
}

const step = (args: Record<string, unknown>) => {
  steps += 1;
  return call(`payment-${steps}`, args);
};
const act = async (args: Record<string, unknown>) => (await use(step(args), tools)).value as Answer;
const at = (path: string) => `http://${shop.host}${path}`;

async function visit(path: string) {
  const opening = step({ action: "open", url: at(path) });
  if (mayUse.has(tools)) return (await use(opening, tools)).value as Answer;
  mayUse.add(tools);
  return (await approveThenUse(opening, undefined, tools)).value as Answer;
}

async function checkout(changed: Record<string, unknown> = {}) {
  const { text } = await visit("/checkout");
  const ref = refOf(text, /^button 注文を確定する$/u);
  return {
    ref,
    pay: {
      action: "pay",
      ref,
      purchase: { ...CLAIMS, ...changed },
      terms: at("/terms"),
    },
  };
}

async function agreed(changed: Record<string, unknown> = {}) {
  const paying = step((await checkout(changed)).pay);
  await expect(use(paying, tools)).rejects.toBeInstanceOf(Stopped);
  await respond(await pending(), "approved", FACE);
  return paying;
}

const done = async () =>
  (
    await ledger().list({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      limit: 1,
      stepPrefix: "browser:payment:",
    })
  )[0];
const record = () => storedPurchases().read(shop.host);

describe("[ADR-0398] one card for one purchase", () => {
  it(
    "copies the shop, the things and the total from the page, asks once with no lasting permission, presses once and closes the books against the order",
    async () => {
      const paying = step((await checkout()).pay);
      await expect(use(paying, tools)).rejects.toBeInstanceOf(Stopped);
      const approval = await pending();
      expect(approval.display).toMatchObject({
        displayTitle: "付给 豆の店 ¥3,480？",
        card: {
          rows: [
            { label: "东西", value: "中焙咖啡豆 200 g，2 包" },
            { label: "运费", value: "¥480，已算在内" },
            { label: "用", value: "店里存着的 Visa ••4242" },
            { label: "送到", value: "12 月 26 日，家里" },
            { label: "能不能退", value: "没拆封 8 天内能退" },
            { label: "以后", value: "不会再扣钱" },
          ],
          confirm: "付 ¥3,480",
          decline: "不买",
        },
        purchase: {
          site: shop.host,
          page: at("/checkout"),
          shop: "豆の店",
          total: "¥3,480",
          paidWith: "Visa 末尾 4242",
        },
      });
      expect(approval.intentSnapshot).toMatchObject({
        actionKind: "PURCHASE_OR_FUNDS",
        finalRisk: "CRITICAL",
      });
      expect(shop.orders).toEqual([]);

      await expect(respond(approval, "approved")).rejects.toThrow(/authentication/u);
      const shown = approval.display?.purchase as ApprovalPurchase;
      for (const other of [null, { ...shown, total: "¥3,481" }, { ...shown, site: "x.invalid" }])
        await expect(respond(approval, "approved", FACE, other)).rejects.toThrow(/purchase/u);
      expect(shop.orders).toEqual([]);
      await respond(approval, "approved", FACE);
      const paid = (await use(paying, tools)).value as Answer;
      expect(paid.text).toContain("注文番号 B-20931");
      expect(shop.orders).toEqual([`${shop.host}/order ¥3,480`]);
      expect(await record()).toMatchObject({ state: "pressed" });
      expect(await done()).toMatchObject({ state: "unknown", title: "付给 豆の店 ¥3,480？" });

      const settled = await act({
        action: "check_payment",
        order: { number: "B-20931", total: "お支払い ¥3,480", cancel: CANCEL },
      });
      expect(settled.note).toContain("对上了");
      expect(await record()).toMatchObject({ state: "paid", order: { number: "B-20931" } });
      const entry = await done();
      expect(entry).toMatchObject({ state: "done", errorCode: null });
      expect(entry?.title).toBe("付好了：豆の店 ¥3,480");
      expect(entry?.preview).toContain("B-20931");
      expect(entry?.preview).toContain(`取消：${CANCEL}`);
      expect(shop.orders).toHaveLength(1);
    },
    CALL_MS,
  );

  it(
    "pays nothing when the owner says no",
    async () => {
      const paying = step((await checkout()).pay);
      await expect(use(paying, tools)).rejects.toBeInstanceOf(Stopped);
      await respond(await pending(), "denied");
      await expect(use(paying, tools)).rejects.toThrow(/DENY/u);
      expect(shop.orders).toEqual([]);
      expect(await record()).toBeUndefined();
    },
    CALL_MS,
  );

  it(
    "asks nothing while the card says a number or a sentence the page does not have",
    async () => {
      const { pay } = await checkout();
      const wrong = [
        [{ total: "合計（税込） ¥3,000" }, "BROWSER_PURCHASE_NOT_ON_PAGE"],
        [
          { items: [{ what: "中焙咖啡豆 200 g，3 包", quote: "中煎り 200g × 2" }] },
          "BROWSER_PURCHASE_NUMBERS",
        ],
      ] as const;
      for (const [changed, code] of wrong)
        await expect(act({ ...pay, purchase: { ...CLAIMS, ...changed } })).rejects.toMatchObject({
          code,
        });
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it.each([
    ["goods", "moves_money", "BROWSER_PAYMENT_NOT_A_PURCHASE"],
    ["once", "again", "BROWSER_PAYMENT_CHARGES_AGAIN"],
    ["stored", "not_stored", "BROWSER_PAYMENT_NOT_STORED"],
    ["total", "not_final", "BROWSER_PURCHASE_DIFFERS"],
    ["open", "closed", "BROWSER_PURCHASE_CLOSED"],
    ["now", "not_now", "BROWSER_PURCHASE_NOT_PAYING"],
    ["plain", "instructs", "BROWSER_CARD_PAGE_INSTRUCTS"],
  ] as const)(
    "does not ask when the page check answers %s with %s",
    async (question, verdict, code) => {
      const { pay } = await checkout();
      answers = { [question]: { verdict, confidence: SURE } };
      await expect(act(pay)).rejects.toMatchObject({ code });
      expect(await pendingCount()).toBe(0);
      expect(shop.orders).toEqual([]);
    },
    CALL_MS,
  );

  it(
    "leaves the last step to the owner, with the shop's own words, when its terms keep AI from ordering",
    async () => {
      shop.terms = "AIエージェントによる注文を禁止します。";
      const { pay } = await checkout();
      const refused = await act(pay).catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: "BROWSER_PAYMENT_SHOP_TERMS" });
      expect((refused as { note: string }).note).toContain("AIエージェントによる注文を禁止します");
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it(
    "says so on the card when the shop's terms were not found",
    async () => {
      const paying = step({ ...(await checkout()).pay, terms: "" });
      await expect(use(paying, tools)).rejects.toBeInstanceOf(Stopped);
      const approval = await pending();
      expect(approval.display?.card?.rows.at(-1)?.label).toBe("店家条款");
      await respond(approval, "denied");
    },
    CALL_MS,
  );
});

describe("[ADR-0398] looked at again between the yes and the press", () => {
  it.each([
    ["the total grew by one yen", { total: "¥3,481" }],
    ["the thing was swapped", { beans: "深煎り 200g × 2" }],
    ["the money goes to another address", { paysTo: "http://other.invalid/order" }],
  ])(
    "pays nothing when %s, although the page on screen still looks the same",
    async (_, changed) => {
      const paying = await agreed();
      Object.assign(shop, changed);
      await expect(use(paying, tools)).rejects.toMatchObject({ code: "BROWSER_PAYMENT_CHANGED" });
      expect(shop.orders).toEqual([]);
      expect(await record()).toBeUndefined();
      expect(await done()).toMatchObject({ state: "not_done" });
    },
    CALL_MS,
  );

  it(
    "pays nothing when a monthly charge appears that no quoted sentence mentions",
    async () => {
      const paying = await agreed();
      shop.extra = "定期便：毎月自動でお届け・お支払い";
      answersOf = ({ page }) =>
        `${page.above}${page.below}`.includes("定期便")
          ? { once: { verdict: "again", confidence: SURE } }
          : {};
      await expect(use(paying, tools)).rejects.toMatchObject({ code: "BROWSER_PAYMENT_CHANGED" });
      expect(shop.orders).toEqual([]);
    },
    CALL_MS,
  );

  it(
    "still pays when only words around it moved and the page check finds the same purchase",
    async () => {
      const paying = await agreed();
      shop.extra = "ただいま 12 人が閲覧中";
      await use(paying, tools);
      expect(shop.orders).toHaveLength(1);
      expect(checked).toHaveLength(2);
    },
    CALL_MS,
  );

  it(
    "asks with a new card that says what was agreed, what it is now and what changed",
    async () => {
      const paying = await agreed();
      Object.assign(shop, { total: "¥3,980", shipping: "¥980" });
      await expect(use(paying, tools)).rejects.toMatchObject({ code: "BROWSER_PAYMENT_CHANGED" });
      const { pay } = await checkout({
        total: "合計（税込） ¥3,980",
        shipping: { what: "¥980，已算在内", quote: "送料 ¥980" },
      });
      await expect(act(pay)).rejects.toBeInstanceOf(Stopped);
      const approval = await pending();
      expect(approval.display?.displayTitle).toBe("没付，总价变了");
      expect(approval.display?.card?.warnings).toEqual(["没付，总价变了"]);
      expect(approval.display?.card?.confirm).toBe("付 ¥3,980");
      expect(approval.display?.card?.rows.slice(0, 3)).toEqual([
        { label: "你同意的", value: "¥3,480" },
        { label: "现在", value: "¥3,980" },
        { label: "差在哪", value: "运费从“¥480，已算在内”变成“¥980，已算在内”" },
      ]);
      await respond(approval, "denied");
    },
    CALL_MS,
  );

  it(
    "carries the yes over a restart only when the page still says the same",
    async () => {
      const same = await agreed();
      tools = newTools();
      await approveThenUse(same, undefined, tools);
      expect(shop.orders).toHaveLength(1);
    },
    CALL_MS,
  );

  it(
    "a restart does not let an old yes cover a new total",
    async () => {
      const paying = await agreed();
      tools = newTools();
      shop.total = "¥3,980";
      await visit("/checkout");
      await expect(use(paying, tools)).rejects.toMatchObject({
        code: "BROWSER_PURCHASE_NOT_ON_PAGE",
      });
      expect(shop.orders).toEqual([]);
    },
    CALL_MS,
  );
});

describe("[ADR-0398] the button is pressed once", () => {
  it(
    "after the shop goes silent nothing presses again, on any later turn, until the order list settles it",
    async () => {
      shop.reply = "silent";
      await use(await agreed(), tools).catch((error: unknown) =>
        expect(error).toMatchObject({ code: "BROWSER_PAYMENT_UNCONFIRMED" }),
      );
      expect(shop.orders).toHaveLength(1);
      expect(await done()).toMatchObject({ state: "unknown" });

      tools = newTools();
      const { pay } = await checkout();
      await expect(act(pay)).rejects.toMatchObject({ code: "BROWSER_PAYMENT_UNCONFIRMED" });
      expect(await pendingCount()).toBe(0);
      expect(shop.orders).toHaveLength(1);

      await visit("/orders");
      await act({
        action: "check_payment",
        order: { number: "B-20931", total: "お支払い ¥3,480" },
      });
      expect(await record()).toMatchObject({ state: "paid" });
      expect(await done()).toMatchObject({ state: "done" });
    },
    CALL_MS,
  );

  it(
    "reaches a shop once when it hangs up on a line its page keeps using, which a browser alone answers by sending the order again",
    async () => {
      shop.reply = "silent";
      shop.extra = `<script>setInterval(() => fetch("/stock"), 100)</script>`;
      await use(await agreed(), tools).catch(() => undefined);
      expect(shop.orders).toHaveLength(1);
      expect(await done()).toMatchObject({ state: "unknown" });
    },
    CALL_MS,
  );

  it(
    "reaches a shop once when the shop's own page keeps ordering again after no answer",
    async () => {
      shop.reply = "silent";
      shop.extra = `<script>addEventListener("submit", async (event) => {
        event.preventDefault();
        for (let tries = 0; tries < 3; tries += 1)
          await fetch(event.target.action, { method: "POST" }).catch(() => undefined);
        document.body.append("no answer");
      })</script>`;
      await use(await agreed(), tools).catch(() => undefined);
      await expect
        .poll(async () => (await act({ action: "read" })).text, { timeout: 10_000 })
        .toContain("no answer");
      expect(shop.orders).toHaveLength(1);
      expect(await done()).toMatchObject({ state: "unknown" });
    },
    CALL_MS,
  );

  it(
    "only says it was not placed after ten minutes and an order list without it, and then may ask again",
    async () => {
      shop.reply = "silent";
      await use(await agreed(), tools).catch(() => undefined);
      shop.orders = [];
      await visit("/orders");
      const look = { action: "check_payment" };
      const later = () => ({
        ...step(look),
        executionDeadlineAt: new Date(Date.now() + clock + CALL_MS).toISOString(),
      });
      await expect(act(look)).rejects.toMatchObject({ code: "BROWSER_PAYMENT_UNCONFIRMED" });
      expect(looked).toEqual([]);
      clock = 10 * 60_000 + 1_000;
      const looking = (await use(later(), tools)).value as Answer;
      expect(looking.note).toContain("没有那一单");
      expect(await done()).toMatchObject({ state: "not_done", title: "没有付成：豆の店 ¥3,480" });
      shop.reply = "ordered";
      clock = 0;
      await use(await agreed(), tools);
      expect(shop.orders).toHaveLength(1);
    },
    CALL_MS,
  );

  it(
    "follows the shop to the bank's own page, leaves the check to the owner and closes the books once the owner is through",
    async () => {
      shop.reply = "bank";
      const paid = (await use(await agreed(), tools)).value as Answer;
      expect(paid.text).toContain("カード会社の本人認証です");
      expect(await record()).toMatchObject({ state: "pressed" });

      await act({ action: "hand_over", reason: "银行要你本人验证这笔 ¥3,480" });
      const card = await pending();
      const phone = new Live(
        {
          PATH: process.env["PATH"] ?? "",
          HOME: computer.home,
          HTTP_PROXY: computer.pageProxy ?? "",
          HTTPS_PROXY: computer.pageProxy ?? "",
          ...chromiumEnv(),
        },
        { ...WATCH, session: await tools.shownSession(THREAD) },
      );
      await phone.next(({ type }) => type === "ready");
      const frame = await phone.frame();
      phone.send({ type: "control", mode: "takeover" });
      await phone.next(({ type }) => type === "control");
      phone.send({ type: "tap", x: 0.5, y: 100 / Number(frame.height) });
      await expect.poll(() => shop.bankSaidYes, { timeout: 10_000 }).toBe(true);
      phone.send({ type: "control", mode: "view" });
      await phone.next(({ type }) => type === "control");
      await respond(card, "approved");
      await phone.close();

      const settled = await act({
        action: "check_payment",
        order: { number: "B-20931", total: "お支払い ¥3,480" },
      });
      expect(settled.note).toContain("对上了");
      expect(await done()).toMatchObject({ state: "done" });
      expect(shop.orders).toHaveLength(1);
    },
    CALL_MS,
  );

  it(
    "asks once before reading the bank's page when the owner is signed in there too, and never presses again to get back to it",
    async () => {
      await ownerSignedInTo(shop.host, BANK);
      shop.reply = "bank";
      const paying = await agreed();
      await expect(use(paying, tools)).rejects.toBeInstanceOf(Stopped);
      expect(shop.orders).toHaveLength(1);
      expect(await done()).toMatchObject({ state: "unknown" });
      const mayUseBank = await pending();
      expect(mayUseBank.display?.displayTitle).toContain(BANK);
      await expect(use(paying, tools)).rejects.toBeInstanceOf(Stopped);
      await respond(mayUseBank, "approved");
      const paid = (await use(paying, tools)).value as Answer;
      expect(paid.text).toContain("カード会社の本人認証です");
      expect(paid.note).toContain("按了一次");
      expect(shop.orders).toHaveLength(1);
      expect(await record()).toMatchObject({ state: "pressed" });
    },
    CALL_MS,
  );

  it(
    "tells at once when the order carries another amount than the one agreed",
    async () => {
      shop.charged = "¥3,980";
      await use(await agreed(), tools);
      const settled = await act({
        action: "check_payment",
        order: { number: "B-20931", total: "お支払い ¥3,980" },
      });
      expect((await done())?.preview).toContain("取消：订单页上没写能取消到什么时候");
      expect(settled.note).toContain("金额不一样");
      expect(settled.note).toContain("你同意的是 ¥3,480");
    },
    CALL_MS,
  );

  it(
    "takes no order number, amount or cancelling date the order page does not show",
    async () => {
      await use(await agreed(), tools);
      const total = "お支払い ¥3,480";
      await expect(
        act({ action: "check_payment", order: { number: "B-99999", total } }),
      ).rejects.toMatchObject({ code: "BROWSER_PURCHASE_NOT_ON_PAGE" });
      const cancel = "いつでもキャンセルできます";
      await expect(
        act({ action: "check_payment", order: { number: "B-20931", total, cancel } }),
      ).rejects.toMatchObject({ code: "BROWSER_PURCHASE_NOT_ON_PAGE" });
      expect(await record()).toMatchObject({ state: "pressed" });
    },
    CALL_MS,
  );

  it.each([
    ["the amount agreed", "¥3,480 を支払いますか？", 1],
    ["another amount", "¥9,800 を支払いますか？", 0],
  ])(
    "answers the page's own confirm box naming %s without a second card",
    async (_, asks, orders) => {
      shop.asks = asks;
      const paying = await agreed();
      const outcome = await use(paying, tools).catch((error: unknown) => error);
      expect(shop.orders).toHaveLength(orders);
      if (orders === 0) expect(outcome).toMatchObject({ code: "BROWSER_PAYMENT_CHANGED" });
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it(
    "ordinary clicks and keys cannot press the pay button",
    async () => {
      const paying = step((await checkout()).pay);
      await expect(use(paying, tools)).rejects.toBeInstanceOf(Stopped);
      await respond(await pending(), "denied");
      const { ref } = await checkout();
      await expect(act({ action: "click", ref })).rejects.toMatchObject({
        code: "BROWSER_PAY_BUTTON",
      });
      await expect(
        approveThenUse(step({ action: "submit", ref, card: { title: "x", rows: [] } })),
      ).rejects.toBeDefined();
      expect(shop.orders).toEqual([]);
    },
    CALL_MS,
  );
});
