import type { ApprovalPurchase } from "../ports/authorization.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const MARK_LOCALES = ["zh-CN", "zh-TW", "en", "ja"] as const;
const SIGN_DISPLAYS = ["symbol", "narrowSymbol"] as const;
const CLAIM_CHARACTERS = 300;
const ITEMS_LIMIT = 50;
const CLAIM_FIELDS = new Set([
  "shop",
  "items",
  "total",
  "paidWith",
  "shipping",
  "arrives",
  "returns",
]);

export interface PurchaseClaim {
  readonly what: string;
  readonly quote: string;
}

export interface PurchaseClaims {
  readonly shop: string;
  readonly items: readonly PurchaseClaim[];
  readonly total: string;
  readonly paidWith: PurchaseClaim;
  readonly shipping?: PurchaseClaim;
  readonly arrives?: PurchaseClaim;
  readonly returns?: PurchaseClaim;
}

export interface MoneyAmount {
  readonly text: string;
  readonly value: string;
  readonly currencies: ReadonlySet<string>;
}

const escaped = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const plain = (words: string) => words.normalize("NFKC").replace(/\s+/gu, " ").trim();
const readsAsMoney = (mark: string) =>
  /\p{Sc}/u.test(mark) ||
  /^[\p{Script=Han}\p{Script=Katakana}ー・]+$/u.test(mark) ||
  /^\p{L}{2,3}$/u.test(mark);

const writtenMark = (
  locale: string,
  currency: string,
  currencyDisplay: "name" | "symbol" | "narrowSymbol",
) =>
  new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay })
    .formatToParts(1)
    .find(({ type }) => type === "currency")?.value ?? "";

function currencyMarks(): ReadonlyMap<string, ReadonlySet<string>> {
  const marks = new Map<string, Set<string>>();
  const add = (written: string, currency: string) => {
    const mark = plain(written);
    if (readsAsMoney(mark)) marks.set(mark, (marks.get(mark) ?? new Set()).add(currency));
  };
  const names = MARK_LOCALES.map((locale) => new Intl.DisplayNames(locale, { type: "currency" }));
  for (const currency of Intl.supportedValuesOf("currency")) {
    add(currency, currency);
    add(writtenMark("ja", currency, "name"), currency);
    for (const name of names) add(name.of(currency) ?? "", currency);
    for (const locale of MARK_LOCALES)
      for (const display of SIGN_DISPLAYS) add(writtenMark(locale, currency, display), currency);
  }
  return marks;
}

let knownMoney: { readonly marks: ReturnType<typeof currencyMarks>; readonly pattern: RegExp };

function money() {
  if (knownMoney) return knownMoney;
  const marks = currencyMarks();
  const mark = [...marks.keys()]
    .toSorted((left, right) => right.length - left.length)
    .map((one) => (/^\p{Script=Latin}+$/u.test(one) ? `(?<!\\p{L})${one}(?!\\p{L})` : escaped(one)))
    .join("|");
  const digits = "(?<![\\d.,])\\d+(?:[.,' ]\\d{3})*(?:[.,]\\d{1,2})?(?![.,]?\\d)";
  knownMoney = {
    marks,
    pattern: new RegExp(
      `(?<minus>[-−△▲]\\s?)?(?:(?<before>${mark})\\s?(?<amount>${digits})|(?<number>${digits})\\s?(?<after>${mark}))`,
      "gu",
    ),
  };
  return knownMoney;
}

function digitsValue(digits: string): string {
  const cents = /[.,](\d{1,2})$/u.exec(digits)?.[1] ?? "";
  const whole = digits.slice(0, cents ? -(cents.length + 1) : undefined).replace(/\D/gu, "");
  return `${whole.replace(/^0+(?=\d)/u, "")}.${cents.replace(/0+$/u, "")}`;
}

export function moneyIn(text: string): readonly MoneyAmount[] {
  const { marks, pattern } = money();
  return [...plain(text).matchAll(pattern)].map((found) => {
    const { minus, before, amount, number, after } = found.groups as Record<
      "minus" | "before" | "amount" | "number" | "after",
      string | undefined
    >;
    return {
      text: found[0],
      value: `${minus ? "-" : ""}${digitsValue(amount ?? number ?? "")}`,
      currencies: marks.get(before ?? after ?? "") ?? new Set(),
    };
  });
}

export function sameMoney(left: MoneyAmount, right: MoneyAmount): boolean {
  return (
    left.value === right.value && [...left.currencies].some((one) => right.currencies.has(one))
  );
}

const oneLine = (words: string) => words.replace(/[\p{Cc}\s]+/gu, " ").trim();

const said = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= CLAIM_CHARACTERS;

function claimOf(raw: unknown): PurchaseClaim | undefined {
  if (!isRecord(raw) || Object.keys(raw).length !== 2) return undefined;
  const { what, quote } = raw;
  return said(what) && said(quote) ? { what: oneLine(what), quote: oneLine(quote) } : undefined;
}

export function purchaseClaimsOf(raw: unknown): PurchaseClaims | undefined {
  if (!isRecord(raw) || Object.keys(raw).some((name) => !CLAIM_FIELDS.has(name))) return undefined;
  const { shop, items, total } = raw;
  if (!said(shop) || !said(total) || moneyIn(total).length !== 1) return undefined;
  if (!Array.isArray(items) || items.length === 0 || items.length > ITEMS_LIMIT) return undefined;
  const claimed = items.map(claimOf);
  const paidWith = claimOf(raw["paidWith"]);
  if (!paidWith || !claimed.every((one) => one !== undefined)) return undefined;
  const optional: Partial<Record<"shipping" | "arrives" | "returns", PurchaseClaim>> = {};
  for (const name of ["shipping", "arrives", "returns"] as const) {
    if (raw[name] === undefined) continue;
    const claim = claimOf(raw[name]);
    if (!claim) return undefined;
    optional[name] = claim;
  }
  return { shop: oneLine(shop), items: claimed, total: oneLine(total), paidWith, ...optional };
}

export function claimsWithQuotes(claims: PurchaseClaims): readonly PurchaseClaim[] {
  const { items, paidWith, shipping, arrives, returns } = claims;
  return [...items, paidWith, ...[shipping, arrives, returns].filter((one) => one !== undefined)];
}

const numbersIn = (text: string): readonly string[] =>
  [...plain(text).matchAll(/\d+(?:[.,]\d{3})*(?!\d)|\d+/gu)].map(([found]) =>
    found.replace(/\D/gu, "").replace(/^0+(?=\d)/u, ""),
  );

export function unquotedNumbers(claims: PurchaseClaims): readonly string[] {
  return claimsWithQuotes(claims).flatMap(({ what, quote }) => {
    const quoted = new Set(numbersIn(quote));
    return numbersIn(what).filter((one) => !quoted.has(one));
  });
}

export function totalOf(claims: PurchaseClaims): string {
  return moneyIn(claims.total)[0]?.text ?? "";
}

function fingerprint(purchase: ApprovalPurchase): string {
  const { site, page, shop, items, total, paidWith } = purchase;
  return JSON.stringify([
    site,
    page,
    shop,
    items.map(({ what, quote }) => [what, quote]),
    total,
    paidWith,
  ]);
}

export function samePurchase(left: ApprovalPurchase, right: ApprovalPurchase | null): boolean {
  return right !== null && fingerprint(left) === fingerprint(right);
}

export { fingerprint as purchaseFingerprint };
