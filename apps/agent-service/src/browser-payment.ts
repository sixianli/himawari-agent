import { createHash } from "node:crypto";
import {
  type ApprovalDisplayInput,
  type ApprovalPurchase,
  approvalBodyPreview,
  type CheckedPage,
  claimsWithQuotes,
  type MoneyAmount,
  moneyIn,
  type PurchaseCheckPort,
  type PurchaseClaims,
  type PurchaseFinding,
  purchaseFinding,
  purchaseFingerprint,
  sameMoney,
  totalOf,
  unquotedNumbers,
} from "@himawari-agent/application";
import { APPROVAL_CARD_TEXT_MAX_CHARACTERS } from "@himawari-agent/gateway-contracts";
import type { PurchaseOrder, PurchaseRecord, PurchaseRecords } from "./production-purchases.js";

export type PaymentLocale = "zh-CN" | "en" | "ja";

export interface BrowserPurchaseCheck {
  readonly check: PurchaseCheckPort;
  readonly minConfidence: number;
}

export interface PagePayment {
  readonly url: string;
  readonly paysTo: string | null;
  readonly button: string;
  readonly quoted: readonly number[];
}

export interface PaymentResponse {
  readonly page?: { readonly url: string; readonly title: string };
  readonly text?: string;
  readonly truncated?: boolean;
  readonly nextOffset?: number;
  readonly popUp?: boolean;
  readonly payment?: PagePayment | null;
  readonly pageVersion?: string;
  readonly fresh?: {
    readonly payment: PagePayment;
    readonly text: string;
    readonly pageVersion: string;
  };
  readonly pressed?: boolean;
  readonly quoted?: readonly number[];
}

export type PaymentRefusal =
  | "numbers"
  | "not_on_page"
  | "differs"
  | "closed"
  | "not_paying"
  | "not_a_purchase"
  | "charges_again"
  | "not_stored"
  | "shop_terms"
  | "page_instructs"
  | "not_checked"
  | "changed"
  | "unconfirmed";

export class PaymentRefused extends Error {
  readonly refusal: PaymentRefusal;
  readonly detail: string | undefined;
  constructor(refusal: PaymentRefusal, detail?: string) {
    super(refusal);
    this.name = "PaymentRefused";
    this.refusal = refusal;
    this.detail = detail;
  }
}

interface AgreedPurchase {
  readonly runId: string;
  readonly claims: PurchaseClaims;
  readonly purchase: ApprovalPurchase;
  readonly payment: PagePayment;
  readonly pageVersion: string;
  readonly display: ApprovalDisplayInput;
}

export interface PaymentStep<Response extends PaymentResponse> {
  readonly browser: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly ref: string;
  readonly claims: PurchaseClaims;
  readonly terms: string | null;
  readonly locale: () => Promise<PaymentLocale>;
  readonly signal: AbortSignal | undefined;
  readonly exec: (request: Record<string, unknown>) => Promise<Response>;
  readonly press: (request: Record<string, unknown>) => Promise<Response>;
  readonly readTerms: (url: string) => Promise<string>;
  readonly approve: (
    purchase: ApprovalPurchase,
    step: string,
    display: ApprovalDisplayInput,
  ) => Promise<void>;
  readonly settle: (
    step: string,
    outcome: { readonly state: "not_done" | "unknown"; readonly errorCode: string },
  ) => Promise<void>;
}

export const BROWSER_PAYMENT_STEP = "browser:payment";
const NOT_PAID = "BROWSER_PAYMENT_NOT_PRESSED";
const NOT_CONFIRMED = "BROWSER_PAYMENT_UNCONFIRMED";

const FINDING_REFUSALS: Readonly<Record<Exclude<PurchaseFinding, "go">, PaymentRefusal>> =
  Object.freeze({
    page_instructs: "page_instructs",
    not_paying: "not_paying",
    not_a_purchase: "not_a_purchase",
    closed: "closed",
    charges_again: "charges_again",
    not_stored: "not_stored",
    differs: "differs",
  });

const TERMS_PASSAGE_CHARACTERS = 6_000;
const TERMS_QUOTE_CHARACTERS = 400;
export const PAYMENT_LOOK_AGAIN_MS = 10 * 60_000;

interface PaymentWording {
  readonly title: (shop: string, total: string) => string;
  readonly changed: (totals: boolean) => string;
  readonly items: string;
  readonly shipping: string;
  readonly paidWith: string;
  readonly arrives: string;
  readonly returns: string;
  readonly later: string;
  readonly nothingLater: string;
  readonly unsaid: string;
  readonly paysTo: string;
  readonly terms: string;
  readonly termsUnread: string;
  readonly agreed: string;
  readonly now: string;
  readonly difference: string;
  readonly became: (label: string, before: string, after: string) => string;
  readonly between: string;
  readonly colon: string;
  readonly pay: (total: string) => string;
  readonly payShort: string;
  readonly decline: string;
  readonly paid: (shop: string, total: string) => string;
  readonly paidOther: (agreed: string, paid: string) => string;
  readonly order: string;
  readonly cancel: string;
  readonly cancelUnsaid: string;
  readonly notPlaced: (shop: string, total: string) => string;
  readonly noOrder: string;
}

const WORDING: Readonly<Record<PaymentLocale, PaymentWording>> = Object.freeze({
  "zh-CN": {
    title: (shop, total) => `付给 ${shop} ${total}？`,
    changed: (totals) => (totals ? "没付，总价变了" : "没付，网页上的内容变了"),
    items: "东西",
    shipping: "运费",
    paidWith: "用",
    arrives: "送到",
    returns: "能不能退",
    later: "以后",
    nothingLater: "不会再扣钱",
    unsaid: "网页上没写",
    paysTo: "收款网址",
    terms: "店家条款",
    termsUnread: "没找到，没法确认让不让 AI 下单",
    agreed: "你同意的",
    now: "现在",
    difference: "差在哪",
    became: (label, before, after) => `${label}从“${before}”变成“${after}”`,
    between: "；",
    colon: "：",
    pay: (total) => `付 ${total}`,
    payShort: "付款",
    decline: "不买",
    paid: (shop, total) => `付好了：${shop} ${total}`,
    paidOther: (agreed, paid) => `金额不一样：你同意的是 ${agreed}，订单上是 ${paid}`,
    order: "订单号",
    cancel: "取消",
    cancelUnsaid: "订单页上没写能取消到什么时候",
    notPlaced: (shop, total) => `没有付成：${shop} ${total}`,
    noOrder: "店里的订单记录里没有这一单",
  },
  en: {
    title: (shop, total) => `Pay ${shop} ${total}?`,
    changed: (totals) => (totals ? "Not paid: the total changed" : "Not paid: the page changed"),
    items: "Items",
    shipping: "Shipping",
    paidWith: "Paid with",
    arrives: "Arrives",
    returns: "Returns",
    later: "Later",
    nothingLater: "No further charges",
    unsaid: "Not on the page",
    paysTo: "Pays to",
    terms: "Shop terms",
    termsUnread: "Not found, so whether AI may order is unknown",
    agreed: "You agreed to",
    now: "Now",
    difference: "What changed",
    became: (label, before, after) => `${label} went from “${before}” to “${after}”`,
    between: "; ",
    colon: ": ",
    pay: (total) => `Pay ${total}`,
    payShort: "Pay",
    decline: "Don’t buy",
    paid: (shop, total) => `Paid ${shop} ${total}`,
    paidOther: (agreed, paid) => `Amounts differ: you agreed to ${agreed}, the order says ${paid}`,
    order: "Order number",
    cancel: "Cancelling",
    cancelUnsaid: "The order page does not say until when it can be cancelled",
    notPlaced: (shop, total) => `Not paid: ${shop} ${total}`,
    noOrder: "The shop has no such order",
  },
  ja: {
    title: (shop, total) => `${shop} に ${total} を支払いますか？`,
    changed: (totals) =>
      totals
        ? "支払っていません。合計が変わりました"
        : "支払っていません。ページの内容が変わりました",
    items: "商品",
    shipping: "送料",
    paidWith: "支払い方法",
    arrives: "お届け",
    returns: "返品",
    later: "今後",
    nothingLater: "追加の請求はありません",
    unsaid: "ページに記載なし",
    paysTo: "支払い先",
    terms: "利用規約",
    termsUnread: "見つからず、AI の注文が許されるか不明",
    agreed: "同意した金額",
    now: "現在",
    difference: "変わった点",
    became: (label, before, after) => `${label}が「${before}」から「${after}」に`,
    between: "、",
    colon: "：",
    pay: (total) => `${total} を支払う`,
    payShort: "支払う",
    decline: "買わない",
    paid: (shop, total) => `支払い済み：${shop} ${total}`,
    paidOther: (agreed, paid) => `金額が違います：同意は ${agreed}、注文は ${paid}`,
    order: "注文番号",
    cancel: "キャンセル",
    cancelUnsaid: "いつまで取り消せるか注文ページに記載なし",
    notPlaced: (shop, total) => `支払いは成立していません：${shop} ${total}`,
    noOrder: "店の注文履歴にこの注文はありません",
  },
});

const CONFIRM_CHARACTERS = 20;

const shownText = (words: string): string =>
  approvalBodyPreview(words, APPROVAL_CARD_TEXT_MAX_CHARACTERS) ?? "";

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const pageAround = (
  page: { readonly url: string; readonly title: string } | undefined,
  text: string,
  button: string,
): CheckedPage => {
  const at = Math.max(0, text.indexOf(` ${button}]`));
  const start = Math.max(0, text.lastIndexOf("[", at));
  return {
    url: page?.url ?? "",
    title: page?.title ?? "",
    above: text.slice(0, start),
    below: text.slice(start),
  };
};

function differences(
  wording: PaymentWording,
  before: PurchaseClaims,
  after: PurchaseClaims,
): readonly string[] {
  const items = (claims: PurchaseClaims) =>
    claims.items.map(({ what }) => what).join(wording.between);
  const parts: readonly (readonly [string, string, string])[] = [
    [wording.items, items(before), items(after)],
    [wording.shipping, before.shipping?.what ?? "", after.shipping?.what ?? ""],
    [wording.paidWith, before.paidWith.what, after.paidWith.what],
    [wording.arrives, before.arrives?.what ?? "", after.arrives?.what ?? ""],
    [wording.returns, before.returns?.what ?? "", after.returns?.what ?? ""],
  ];
  return parts.flatMap(([label, was, is]) =>
    was === is ? [] : [wording.became(label, was || wording.unsaid, is || wording.unsaid)],
  );
}

export function paymentDisplay(
  locale: PaymentLocale,
  claims: PurchaseClaims,
  purchase: ApprovalPurchase,
  payment: PagePayment,
  facts: { readonly termsRead: boolean; readonly refused: PurchaseClaims | undefined },
): ApprovalDisplayInput {
  const wording = WORDING[locale];
  const { shop, total, site } = purchase;
  const { refused, termsRead } = facts;
  const changed = refused ? differences(wording, refused, claims) : [];
  const paysTo = payment.paysTo === null ? site : hostOf(payment.paysTo);
  const rows = [
    ...(refused
      ? [
          { label: wording.agreed, value: totalOf(refused) },
          { label: wording.now, value: total },
          ...(changed.length > 0
            ? [{ label: wording.difference, value: changed.join(wording.between) }]
            : []),
        ]
      : []),
    { label: wording.items, value: claims.items.map(({ what }) => what).join(wording.between) },
    { label: wording.shipping, value: claims.shipping?.what ?? wording.unsaid },
    { label: wording.paidWith, value: claims.paidWith.what },
    { label: wording.arrives, value: claims.arrives?.what ?? wording.unsaid },
    { label: wording.returns, value: claims.returns?.what ?? wording.unsaid },
    { label: wording.later, value: wording.nothingLater },
    ...(paysTo === site ? [] : [{ label: wording.paysTo, value: paysTo }]),
    ...(termsRead ? [] : [{ label: wording.terms, value: wording.termsUnread }]),
  ].map(({ label, value }) => ({ label, value: shownText(value) }));
  const pay = wording.pay(total);
  const changedNotice = refused ? wording.changed(totalOf(refused) !== total) : null;
  return {
    displayTitle: changedNotice ?? shownText(wording.title(shop, total)),
    bodyPreview: shownText(
      [
        `${shop} · ${site}`,
        total,
        ...rows.map(({ label, value }) => `${label}${wording.colon}${value}`),
      ].join("\n"),
    ),
    bodyQuotes: true,
    origin: null,
    card: {
      rows,
      warnings: changedNotice === null ? [] : [changedNotice],
      fields: [],
      confirm: pay.length > CONFIRM_CHARACTERS ? wording.payShort : pay,
      decline: wording.decline,
    },
    purchase,
  };
}

export function paidDisplay(
  locale: PaymentLocale,
  purchase: ApprovalPurchase,
  order: PurchaseOrder,
  same: boolean,
): ApprovalDisplayInput {
  const wording = WORDING[locale];
  return {
    displayTitle: shownText(wording.paid(purchase.shop, order.total)),
    bodyPreview: shownText(
      [
        ...(same ? [] : [wording.paidOther(purchase.total, order.total)]),
        `${wording.order}${wording.colon}${order.number}`,
        `${wording.cancel}${wording.colon}${order.cancel ?? wording.cancelUnsaid}`,
        purchase.site,
      ].join("\n"),
    ),
    bodyQuotes: true,
    origin: null,
  };
}

export function notPlacedDisplay(
  locale: PaymentLocale,
  { shop, total, site }: ApprovalPurchase,
): ApprovalDisplayInput {
  const wording = WORDING[locale];
  return {
    displayTitle: shownText(wording.notPlaced(shop, total)),
    bodyPreview: shownText([wording.noOrder, site].join("\n")),
    bodyQuotes: true,
    origin: null,
  };
}

const callKey = (runId: string, toolCallId: string) => JSON.stringify([runId, toolCallId]);
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const quotesOf = (claims: PurchaseClaims) => [
  claims.total,
  ...claimsWithQuotes(claims).map(({ quote }) => quote),
];
const samePayment = (left: PagePayment, right: PagePayment) => digest(left) === digest(right);

function passagesOf(text: string, limit: number): readonly string[] {
  const passages: string[] = [];
  let passage = "";
  for (const line of text.split("\n")) {
    for (let at = 0; at < line.length; at += limit) {
      const part = line.slice(at, at + limit);
      if (passage && passage.length + part.length + 1 > limit) {
        passages.push(passage);
        passage = "";
      }
      passage += passage ? `\n${part}` : part;
    }
  }
  return passage ? [...passages, passage] : passages;
}

export class BrowserPayments {
  readonly #check: BrowserPurchaseCheck | undefined;
  readonly #records: PurchaseRecords;
  readonly #now: () => number;
  readonly #agreed = new Map<string, AgreedPurchase>();
  readonly #refused = new Map<
    string,
    { readonly runId: string; readonly claims: PurchaseClaims }
  >();
  readonly #buttons = new Map<string, { readonly url: string; readonly button: string }>();
  readonly #pressedAt = new Map<string, string>();
  readonly #terms = new Map<string, { readonly text: string; readonly restricts: string | null }>();

  constructor(options: {
    readonly check: BrowserPurchaseCheck | undefined;
    readonly records: PurchaseRecords;
    readonly now: () => number;
  }) {
    this.#check = options.check;
    this.#records = options.records;
    this.#now = options.now;
  }

  isPayButton(browser: string, url: string, element: string | undefined): boolean {
    const known = this.#buttons.get(browser);
    return (
      known !== undefined &&
      element !== undefined &&
      known.url === url.split("#")[0] &&
      known.button.startsWith(element)
    );
  }

  async #judge<Answer>(
    signal: AbortSignal | undefined,
    ask: (port: PurchaseCheckPort) => Promise<Answer>,
  ): Promise<Answer> {
    if (!this.#check) throw new PaymentRefused("not_checked");
    try {
      return await ask(this.#check.check);
    } catch {
      signal?.throwIfAborted();
      throw new PaymentRefused("not_checked");
    }
  }

  async #find(
    step: Pick<PaymentStep<PaymentResponse>, "claims" | "signal">,
    site: string,
    press: string,
    page: CheckedPage,
  ): Promise<PurchaseFinding> {
    const answer = await this.#judge(step.signal, (port) =>
      port.check({ site, claims: step.claims, press, page }, step.signal),
    );
    return purchaseFinding(answer, this.#check?.minConfidence ?? Number.POSITIVE_INFINITY);
  }

  async #restricts(
    site: string,
    passage: string,
    signal: AbortSignal | undefined,
  ): Promise<string | null> {
    const { verdict } = await this.#judge(signal, (port) => port.terms({ site, passage }, signal));
    if (verdict === "silent") return null;
    if (passage.length <= TERMS_QUOTE_CHARACTERS) return passage;
    for (const part of passagesOf(passage, Math.ceil(passage.length / 2))) {
      const found = part.length < passage.length ? await this.#restricts(site, part, signal) : null;
      if (found !== null) return found;
    }
    return passage.slice(0, TERMS_QUOTE_CHARACTERS);
  }

  async #shopRestricts(
    step: PaymentStep<PaymentResponse>,
    site: string,
  ): Promise<{ readonly read: boolean; readonly restricts: string | null }> {
    if (step.terms === null) return { read: false, restricts: null };
    let text: string;
    try {
      text = await step.readTerms(step.terms);
    } catch {
      step.signal?.throwIfAborted();
      return { read: false, restricts: null };
    }
    if (text.trim() === "") return { read: false, restricts: null };
    const known = this.#terms.get(step.terms);
    if (known?.text === text) return { read: true, restricts: known.restricts };
    const found = await Promise.all(
      passagesOf(text, TERMS_PASSAGE_CHARACTERS).map((passage) =>
        this.#restricts(site, passage, step.signal),
      ),
    );
    const restricts = found.find((passage) => passage !== null) ?? null;
    this.#terms.set(step.terms, { text, restricts });
    return { read: true, restricts };
  }

  async #propose(step: PaymentStep<PaymentResponse>): Promise<AgreedPurchase> {
    const { claims, browser, runId } = step;
    const unquoted = unquotedNumbers(claims);
    if (unquoted.length > 0) throw new PaymentRefused("numbers", unquoted.join("、"));
    const quotes = quotesOf(claims);
    const seen = await step.exec({ action: "pay_check", ref: step.ref, quotes });
    const { payment, pageVersion, page, text = "" } = seen;
    if (!payment || !pageVersion || !page) throw new PaymentRefused("not_checked");
    const missing = quotes.filter((_, index) => !payment.quoted[index]);
    if (missing.length > 0) throw new PaymentRefused("not_on_page", missing.join(" / "));
    const { host, origin, pathname } = new URL(payment.url);
    this.#buttons.set(browser, { url: payment.url, button: payment.button });
    const finding = await this.#find(
      step,
      host,
      payment.button,
      pageAround(page, text, payment.button),
    );
    if (finding !== "go") throw new PaymentRefused(FINDING_REFUSALS[finding]);
    const terms = await this.#shopRestricts(step, host);
    if (terms.restricts !== null) throw new PaymentRefused("shop_terms", terms.restricts);
    const purchase: ApprovalPurchase = {
      site: host,
      page: `${origin}${pathname}`,
      shop: claims.shop,
      items: claims.items,
      total: totalOf(claims),
      paidWith: claims.paidWith.quote,
    };
    const refused = this.#refused.get(browser);
    return {
      runId,
      claims,
      purchase,
      payment,
      pageVersion,
      display: paymentDisplay(await step.locale(), claims, purchase, payment, {
        termsRead: terms.read,
        refused: refused?.runId === runId ? refused.claims : undefined,
      }),
    };
  }

  #changed(step: PaymentStep<PaymentResponse>, agreed: AgreedPurchase, detail: string): never {
    this.#agreed.delete(callKey(step.runId, step.toolCallId));
    this.#refused.set(step.browser, { runId: step.runId, claims: agreed.claims });
    throw new PaymentRefused("changed", detail);
  }

  #whatChanged(agreed: AgreedPurchase, payment: PagePayment | null | undefined): string {
    if (!payment) return "button";
    if (payment.url !== agreed.payment.url) return `url ${payment.url}`;
    if (payment.paysTo !== agreed.payment.paysTo) return `pays to ${payment.paysTo}`;
    return quotesOf(agreed.claims)
      .filter((_, index) => payment.quoted[index] !== agreed.payment.quoted[index])
      .join(" / ");
  }

  async pay<Response extends PaymentResponse>(step: PaymentStep<Response>): Promise<Response> {
    const { runId, toolCallId, browser, signal } = step;
    const key = callKey(runId, toolCallId);
    let agreed = this.#agreed.get(key);
    if (!agreed) {
      agreed = await this.#propose(step);
      this.#agreed.set(key, agreed);
    }
    const { purchase, payment, display } = agreed;
    const earlier = await this.#records.read(purchase.site);
    if (earlier?.state === "pressed") {
      this.#pressedAt.set(browser, purchase.site);
      throw new PaymentRefused("unconfirmed", `${earlier.purchase.total} ${earlier.pressedAt}`);
    }
    const name = `${BROWSER_PAYMENT_STEP}:${digest([purchaseFingerprint(purchase), payment])}`;
    await step.approve(purchase, name, display);
    let pressed = false;
    try {
      await this.#lookAgain(step, agreed);
      signal?.throwIfAborted();
      if (!(await this.#records.press({ purchase, runId, toolCallId, step: name })))
        throw new PaymentRefused("unconfirmed");
      this.#pressedAt.set(browser, purchase.site);
      pressed = true;
      const done = await this.#press(step, agreed);
      if (done === undefined) pressed = false;
      return done ?? this.#changed(step, agreed, "button");
    } finally {
      await step.settle(
        name,
        pressed
          ? { state: "unknown", errorCode: NOT_CONFIRMED }
          : { state: "not_done", errorCode: NOT_PAID },
      );
    }
  }

  async #lookAgain(step: PaymentStep<PaymentResponse>, agreed: AgreedPurchase): Promise<void> {
    const { purchase, payment, claims } = agreed;
    const quotes = quotesOf(claims);
    const now = await step.exec({ action: "pay_check", quotes, payment });
    for (const seen of [now.payment, ...(now.fresh ? [now.fresh.payment] : [])])
      if (!seen || !samePayment(seen, payment))
        this.#changed(step, agreed, this.#whatChanged(agreed, seen));
    const latest = now.fresh ?? { text: now.text ?? "", pageVersion: now.pageVersion };
    if (latest.pageVersion !== agreed.pageVersion) {
      const finding = await this.#find(
        step,
        purchase.site,
        payment.button,
        pageAround(now.page, latest.text, payment.button),
      );
      if (finding !== "go") this.#changed(step, agreed, finding);
    }
  }

  async #press<Response extends PaymentResponse>(
    step: PaymentStep<Response>,
    agreed: AgreedPurchase,
  ): Promise<Response | undefined> {
    const quotes = quotesOf(agreed.claims);
    let done: Response;
    try {
      done = await step.press({ action: "pay", quotes, payment: agreed.payment });
      if (done.popUp && done.pressed !== false) {
        const asksForMore = moneyIn(done.text ?? "").some(
          (amount) => !sameMoney(amount, moneyIn(agreed.purchase.total)[0] as MoneyAmount),
        );
        const answered = await step.press({ action: "click", ref: asksForMore ? "d2" : "d1" });
        if (asksForMore) done = { ...answered, pressed: false };
        else done = answered;
      }
    } catch (error) {
      step.signal?.throwIfAborted();
      throw new PaymentRefused("unconfirmed", error instanceof Error ? error.message : undefined);
    }
    if (done.pressed !== false) return done;
    const record = await this.#records.read(agreed.purchase.site);
    if (record) await this.#records.settle(record, { state: "not_placed", order: null });
    return undefined;
  }

  async pressed(browser: string, site: string): Promise<PurchaseRecord | undefined> {
    for (const at of new Set([site, this.#pressedAt.get(browser) ?? site])) {
      const record = await this.#records.read(at);
      if (record?.state === "pressed") return record;
    }
    return undefined;
  }

  async placed(
    record: PurchaseRecord,
    order: PurchaseOrder,
  ): Promise<{ readonly same: boolean; readonly paid: PurchaseOrder }> {
    const [agreed] = moneyIn(record.purchase.total);
    const [amount] = moneyIn(order.total);
    const paid = { ...order, total: amount?.text ?? order.total };
    await this.#records.settle(record, { state: "paid", order: paid });
    return {
      paid,
      same: agreed !== undefined && amount !== undefined && sameMoney(agreed, amount),
    };
  }

  async notPlaced(
    record: PurchaseRecord,
    page: CheckedPage,
    signal: AbortSignal | undefined,
  ): Promise<"not_placed" | "too_early" | "unclear"> {
    if (this.#now() - Date.parse(record.pressedAt) < PAYMENT_LOOK_AGAIN_MS) return "too_early";
    const { purchase, pressedAt } = record;
    const { site, shop, items, total } = purchase;
    const { verdict, confidence } = await this.#judge(signal, (port) =>
      port.order({ site, shop, items, total, pressedAt, page }, signal),
    );
    if (verdict !== "absent" || confidence < (this.#check?.minConfidence ?? Infinity))
      return "unclear";
    await this.#records.settle(record, { state: "not_placed", order: null });
    return "not_placed";
  }

  settled(runId: string): void {
    for (const cards of [this.#agreed, this.#refused])
      for (const [key, card] of cards) if (card.runId === runId) cards.delete(key);
  }
}
