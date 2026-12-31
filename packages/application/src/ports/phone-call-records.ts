import type { OwnerRuleScope } from "./owner-rules.js";

export const PHONE_CALL_DIRECTIONS = ["placed", "received"] as const;

export type PhoneCallDirection = (typeof PHONE_CALL_DIRECTIONS)[number];

export type PhoneCallProgress =
  | { readonly kind: "waiting"; readonly callAt: string }
  | { readonly kind: "calling"; readonly since: string }
  | { readonly kind: "over"; readonly endedAt: string };

export interface PhoneCallRecord {
  readonly id: string;
  readonly threadId: string | null;
  readonly direction: PhoneCallDirection;
  readonly contentRef: string;
  readonly progress: PhoneCallProgress;
  readonly tries: number;
  readonly triesAllowed: number;
  readonly yenHundredths: number;
  readonly heldYenHundredths: number;
  readonly createdAt: string;
}

export interface PhoneCardRecord {
  readonly id: string;
  readonly contentRef: string;
  readonly revision: number;
}

export interface PhoneYen {
  readonly spentHundredths: number;
  readonly heldHundredths: number;
}

export interface PhoneShopRefusingAi {
  readonly number: string;
  readonly shop: string;
  readonly refusedAt: string;
}

export interface PhoneSettings {
  readonly pausedAt: string | null;
  readonly mostYenAMonth: number | null;
}

type OneCall = OwnerRuleScope & { readonly id: string };

export interface PhoneCallStorePort {
  add(
    input: OneCall & {
      readonly threadId: string | null;
      readonly direction: PhoneCallDirection;
      readonly number: string | null;
      readonly contentRef: string;
      readonly progress: Exclude<PhoneCallProgress, { readonly kind: "over" }>;
      readonly triesAllowed: number;
      readonly heldYenHundredths: number;
      readonly now: string;
    },
  ): Promise<PhoneCallRecord>;
  read(input: OneCall): Promise<PhoneCallRecord | undefined>;
  lastPlacedTo(
    input: OwnerRuleScope & { readonly number: string },
  ): Promise<PhoneCallRecord | undefined>;
  list(
    input: OwnerRuleScope & {
      readonly before: { readonly createdAt: string; readonly id: string } | null;
      readonly limit: number;
    },
  ): Promise<readonly PhoneCallRecord[]>;
  listDue(
    input: OwnerRuleScope & { readonly now: string; readonly limit: number },
  ): Promise<readonly PhoneCallRecord[]>;
  nextCallAt(input: OwnerRuleScope): Promise<string | null>;
  listRunning(input: OwnerRuleScope): Promise<readonly PhoneCallRecord[]>;
  start(input: OneCall & { readonly now: string }): Promise<PhoneCallRecord | undefined>;
  tryAgainAt(
    input: OneCall & {
      readonly contentRef: string;
      readonly yenHundredths: number;
      readonly callAt: string;
    },
  ): Promise<PhoneCallRecord | undefined>;
  finish(
    input: OneCall & {
      readonly contentRef: string;
      readonly yenHundredths: number;
      readonly now: string;
    },
  ): Promise<PhoneCallRecord | undefined>;
  listUntold(
    input: OwnerRuleScope & { readonly limit: number },
  ): Promise<readonly PhoneCallRecord[]>;
  markTold(input: OneCall & { readonly now: string }): Promise<void>;
  yenHundredthsBetween(
    input: OwnerRuleScope & { readonly from: string; readonly to: string },
  ): Promise<PhoneYen>;
  keepCard(
    input: OneCall & { readonly contentRef: string; readonly askedUntil: string },
  ): Promise<PhoneCardRecord>;
  card(input: OneCall): Promise<PhoneCardRecord | undefined>;
  changeCard(
    input: OneCall & { readonly revision: number; readonly contentRef: string },
  ): Promise<PhoneCardRecord | undefined>;
  dropCard(input: OneCall): Promise<PhoneCardRecord | undefined>;
  listCardsAskedUntil(
    input: OwnerRuleScope & { readonly before: string; readonly limit: number },
  ): Promise<readonly PhoneCardRecord[]>;
  shopRefusedAi(
    input: OwnerRuleScope & {
      readonly number: string;
      readonly shop: string;
      readonly now: string;
    },
  ): Promise<void>;
  forgetRefusal(input: OwnerRuleScope & { readonly number: string }): Promise<void>;
  refusal(
    input: OwnerRuleScope & { readonly number: string },
  ): Promise<PhoneShopRefusingAi | undefined>;
  listRefusals(input: OwnerRuleScope): Promise<readonly PhoneShopRefusingAi[]>;
  settings(input: OwnerRuleScope): Promise<PhoneSettings>;
  setPaused(
    input: OwnerRuleScope & { readonly paused: boolean; readonly now: string },
  ): Promise<PhoneSettings>;
  setMostYenAMonth(
    input: OwnerRuleScope & { readonly mostYenAMonth: number | null },
  ): Promise<PhoneSettings>;
}
