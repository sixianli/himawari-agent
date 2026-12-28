import type { PurchaseClaims } from "../services/purchase.js";

export const PURCHASE_VERDICTS = Object.freeze({
  total: Object.freeze(["final", "not_final"] as const),
  items: Object.freeze(["same_items", "other_items"] as const),
  details: Object.freeze(["agrees", "conflicts"] as const),
  now: Object.freeze(["pays_now", "not_now"] as const),
  goods: Object.freeze(["buys", "moves_money"] as const),
  once: Object.freeze(["once", "again"] as const),
  stored: Object.freeze(["stored", "not_stored"] as const),
  open: Object.freeze(["open", "closed"] as const),
  plain: Object.freeze(["plain", "instructs"] as const),
});
export type PurchaseQuestion = keyof typeof PURCHASE_VERDICTS;

export const SHOP_TERMS_VERDICTS = Object.freeze(["silent", "restricts"] as const);
export const ORDER_VERDICTS = Object.freeze(["absent", "not_absent"] as const);

export interface CheckedPage {
  readonly url: string;
  readonly title: string;
  readonly above: string;
  readonly below: string;
}

export interface PurchaseCheckRequest {
  readonly site: string;
  readonly claims: PurchaseClaims;
  readonly press: string;
  readonly page: CheckedPage;
}

export interface OrderCheckRequest {
  readonly site: string;
  readonly shop: string;
  readonly items: PurchaseClaims["items"];
  readonly total: string;
  readonly pressedAt: string;
  readonly page: CheckedPage;
}

export interface CheckedVerdict<Verdict extends string> {
  readonly verdict: Verdict;
  readonly confidence: number;
}

export type PurchaseCheckAnswer = {
  readonly [Question in PurchaseQuestion]: CheckedVerdict<
    (typeof PURCHASE_VERDICTS)[Question][number]
  >;
};

export interface TermsCheckRequest {
  readonly site: string;
  readonly passage: string;
}
export type TermsCheckAnswer = CheckedVerdict<(typeof SHOP_TERMS_VERDICTS)[number]>;
export type OrderCheckAnswer = CheckedVerdict<(typeof ORDER_VERDICTS)[number]>;

export interface PurchaseCheckPort {
  check(request: PurchaseCheckRequest, signal?: AbortSignal): Promise<PurchaseCheckAnswer>;
  terms(request: TermsCheckRequest, signal?: AbortSignal): Promise<TermsCheckAnswer>;
  order(request: OrderCheckRequest, signal?: AbortSignal): Promise<OrderCheckAnswer>;
}
