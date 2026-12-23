import {
  OUTSIDE_EFFECT_VERDICTS,
  type OutsideEffectAnswer,
  type OutsideEffectVerdict,
  OWNER_INTENT_VERDICTS,
  type OwnerIntentAnswer,
  type OwnerIntentVerdict,
} from "../ports/owner-intent-check.js";
import { isRecord, likelierChoice } from "./decision-answer.js";

export type OwnerIntentRejection =
  | "answer_invalid"
  | "confidence_below_threshold"
  | "not_explicit"
  | "quote_missing"
  | "quote_not_from_owner";

export type OwnerIntentOutcome =
  | { readonly confirmed: true; readonly answer: OwnerIntentAnswer }
  | { readonly confirmed: false; readonly reason: OwnerIntentRejection };

const MAXIMUM_QUOTE_LENGTH = 400;

const ANSWER_KEYS: readonly string[] = ["verdict", "confidence", "quote", "outsideEffect"];

function isConfidence(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1000;
}

function parseOutsideEffect(raw: unknown): OutsideEffectAnswer | undefined {
  if (!isRecord(raw)) return undefined;
  if (Object.keys(raw).some((key) => key !== "verdict" && key !== "confidence")) return undefined;
  const { verdict, confidence } = raw;
  if (!(OUTSIDE_EFFECT_VERDICTS as readonly unknown[]).includes(verdict)) return undefined;
  if (!isConfidence(confidence)) return undefined;
  return Object.freeze({ verdict: verdict as OutsideEffectVerdict, confidence });
}

export function parseOwnerIntentAnswer(raw: unknown): OwnerIntentAnswer | undefined {
  if (!isRecord(raw)) return undefined;
  if (Object.keys(raw).some((key) => !ANSWER_KEYS.includes(key))) return undefined;
  const { verdict, confidence, quote } = raw;
  if (!(OWNER_INTENT_VERDICTS as readonly unknown[]).includes(verdict)) return undefined;
  if (!isConfidence(confidence)) return undefined;
  if (quote !== null && quote !== undefined && typeof quote !== "string") return undefined;
  const outsideEffect =
    raw["outsideEffect"] === undefined ? undefined : parseOutsideEffect(raw["outsideEffect"]);
  if (raw["outsideEffect"] !== undefined && !outsideEffect) return undefined;
  return Object.freeze({
    verdict: verdict as OwnerIntentVerdict,
    confidence,
    quote: typeof quote === "string" ? quote : null,
    ...(outsideEffect ? { outsideEffect } : {}),
  });
}

export type OutsideEffectFinding = "none" | "possible" | "not_judged";

export function outsideEffectFinding(
  raw: unknown,
  minimumConfidence: number,
): OutsideEffectFinding {
  const effect = parseOwnerIntentAnswer(raw)?.outsideEffect;
  if (!effect) return "not_judged";
  return effect.verdict === "none" && effect.confidence >= minimumConfidence ? "none" : "possible";
}

export function judgeOwnerIntent(
  raw: unknown,
  ownerWords: readonly string[],
  minimumConfidence: number,
): OwnerIntentOutcome {
  const answer = parseOwnerIntentAnswer(raw);
  if (!answer) return { confirmed: false, reason: "answer_invalid" };
  if (answer.verdict !== "explicit") return { confirmed: false, reason: "not_explicit" };
  if (answer.confidence < minimumConfidence)
    return { confirmed: false, reason: "confidence_below_threshold" };
  const quote = answer.quote?.trim() ?? "";
  if (quote.length > MAXIMUM_QUOTE_LENGTH) return { confirmed: false, reason: "quote_missing" };
  if (quote.length > 0 && !ownerWords.some((words) => words.includes(quote)))
    return { confirmed: false, reason: "quote_not_from_owner" };
  return { confirmed: true, answer };
}

export const OWNER_INTENT_CHOICE_EXPLICIT = "explicit";
export const OWNER_INTENT_CHOICE_NOT_EXPLICIT = "not_explicit";
export const OWNER_INTENT_QUESTION_NAME = "owner_intent";
export const OUTSIDE_EFFECT_QUESTION_NAME = "outside_effect";

export class OwnerIntentDecisionFailure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "OwnerIntentDecisionFailure";
  }
}

function invalidAnswer(): never {
  throw new OwnerIntentDecisionFailure("OWNER_INTENT_ANSWER_INVALID");
}

export function parseOwnerIntentDecision(
  body: unknown,
  model: string,
  asked: { readonly outsideEffect?: boolean } = {},
): OwnerIntentAnswer {
  if (!isRecord(body) || body["model"] !== model)
    throw new OwnerIntentDecisionFailure("OWNER_INTENT_MODEL_MISMATCH");
  const answers = body["answers"];
  if (!Array.isArray(answers) || answers.length !== (asked.outsideEffect ? 2 : 1))
    throw new OwnerIntentDecisionFailure("OWNER_INTENT_ANSWER_COUNT");
  const intent = likelierChoice(
    answers[0],
    OWNER_INTENT_QUESTION_NAME,
    [OWNER_INTENT_CHOICE_EXPLICIT, OWNER_INTENT_CHOICE_NOT_EXPLICIT],
    invalidAnswer,
  );
  const effect = asked.outsideEffect
    ? likelierChoice(
        answers[1],
        OUTSIDE_EFFECT_QUESTION_NAME,
        OUTSIDE_EFFECT_VERDICTS,
        invalidAnswer,
      )
    : undefined;
  return Object.freeze({
    verdict: intent.choice,
    confidence: intent.confidence,
    quote: null,
    ...(effect
      ? {
          outsideEffect: Object.freeze({
            verdict: effect.choice,
            confidence: effect.confidence,
          }),
        }
      : {}),
  });
}
