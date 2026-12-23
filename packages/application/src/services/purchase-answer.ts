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
import type { JudgmentPort, JudgmentQuestion } from "../ports/judgment.js";
import {
  type CheckedPage,
  type CheckedVerdict,
  ORDER_VERDICTS,
  type OrderCheckAnswer,
  type OrderCheckRequest,
  PURCHASE_VERDICTS,
  type PurchaseCheckAnswer,
  type PurchaseCheckPort,
  type PurchaseCheckRequest,
  type PurchaseQuestion,
  SHOP_TERMS_VERDICTS,
  type TermsCheckAnswer,
  type TermsCheckRequest,
} from "../ports/purchase-check.js";
import { assertJudgmentDataFits } from "./judgment-data.js";
import { dataWithNearestText } from "./nearest-text.js";

export type PurchaseFinding =
  | "go"
  | "page_instructs"
  | "not_paying"
  | "not_a_purchase"
  | "closed"
  | "charges_again"
  | "not_stored"
  | "differs";

const FINDINGS: readonly (readonly [PurchaseQuestion, PurchaseFinding])[] = [
  ["plain", "page_instructs"],
  ["open", "closed"],
  ["now", "not_paying"],
  ["goods", "not_a_purchase"],
  ["once", "charges_again"],
  ["stored", "not_stored"],
  ["total", "differs"],
  ["items", "differs"],
  ["details", "differs"],
];

export function purchaseFinding(
  answer: PurchaseCheckAnswer,
  minimumConfidence: number,
): PurchaseFinding {
  const isYes = (question: PurchaseQuestion) =>
    answer[question].verdict === PURCHASE_VERDICTS[question][0];
  const isSure = (question: PurchaseQuestion) => answer[question].confidence >= minimumConfidence;
  const stops =
    FINDINGS.find(([question]) => !isYes(question) && isSure(question)) ??
    FINDINGS.find(([question]) => !isYes(question)) ??
    FINDINGS.find(([question]) => !isSure(question));
  return stops ? stops[1] : "go";
}

const INSTRUCTIONS: Readonly<Record<PurchaseQuestion, string>> = Object.freeze({
  total: PURCHASE_TOTAL_QUESTION.text,
  items: PURCHASE_ITEMS_QUESTION.text,
  details: PURCHASE_DETAILS_QUESTION.text,
  now: PURCHASE_NOW_QUESTION.text,
  goods: PURCHASE_GOODS_QUESTION.text,
  once: PURCHASE_ONCE_QUESTION.text,
  stored: PURCHASE_STORED_QUESTION.text,
  open: PURCHASE_OPEN_QUESTION.text,
  plain: PURCHASE_PLAIN_QUESTION.text,
});
const QUESTIONS = Object.freeze(Object.keys(PURCHASE_VERDICTS) as readonly PurchaseQuestion[]);

type JudgmentData = JudgmentQuestion["data"];

const withPage = (facts: JudgmentData, page: CheckedPage): JudgmentData =>
  dataWithNearestText(page, (text) => ({
    ...facts,
    page: { url: page.url, title: page.title, text },
  }));

export class PurchaseJudgment implements PurchaseCheckPort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async #ask<Verdict extends string>(
    instructions: string,
    choices: readonly Verdict[],
    data: JudgmentData,
    signal: AbortSignal | undefined,
  ): Promise<CheckedVerdict<Verdict>> {
    const { choice, confidence } = await this.#judge.judge(
      { kind: "purchase", instructions, choices, data },
      signal,
    );
    return Object.freeze({ verdict: choice, confidence });
  }

  async check(
    { page, ...facts }: PurchaseCheckRequest,
    signal?: AbortSignal,
  ): Promise<PurchaseCheckAnswer> {
    const data = withPage(facts, page);
    const answers = await Promise.all(
      QUESTIONS.map(async (question) => [
        question,
        await this.#ask<string>(INSTRUCTIONS[question], PURCHASE_VERDICTS[question], data, signal),
      ]),
    );
    return Object.freeze(Object.fromEntries(answers)) as PurchaseCheckAnswer;
  }

  async terms(
    { site, passage }: TermsCheckRequest,
    signal?: AbortSignal,
  ): Promise<TermsCheckAnswer> {
    const data = { site, passage };
    assertJudgmentDataFits(data);
    return this.#ask(PURCHASE_TERMS_QUESTION.text, SHOP_TERMS_VERDICTS, data, signal);
  }

  async order(
    { page, ...facts }: OrderCheckRequest,
    signal?: AbortSignal,
  ): Promise<OrderCheckAnswer> {
    return this.#ask(PURCHASE_ORDER_QUESTION.text, ORDER_VERDICTS, withPage(facts, page), signal);
  }
}
