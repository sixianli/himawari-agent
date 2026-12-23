import {
  OUTSIDE_EFFECT_VERDICTS,
  type OutsideEffectAnswer,
  type OutsideEffectVerdict,
  OWNER_INTENT_VERDICTS,
  type OwnerIntentAnswer,
  type OwnerIntentVerdict,
} from "../ports/owner-intent-check.js";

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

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

export function noOutsideEffect(raw: unknown, minimumConfidence: number): boolean {
  const effect = parseOwnerIntentAnswer(raw)?.outsideEffect;
  return effect?.verdict === "none" && effect.confidence >= minimumConfidence;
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

function unitProbability(probability: unknown): number {
  if (
    typeof probability !== "number" ||
    !Number.isFinite(probability) ||
    probability < 0 ||
    probability > 1
  )
    throw new OwnerIntentDecisionFailure("OWNER_INTENT_ANSWER_INVALID");
  return probability;
}

function invalidAnswer(): never {
  throw new OwnerIntentDecisionFailure("OWNER_INTENT_ANSWER_INVALID");
}

function probabilityTable(options: unknown): Map<string, number> {
  const found = new Map<string, number>();
  if (Array.isArray(options)) {
    for (const option of options as readonly unknown[]) {
      if (!isRecord(option) || typeof option["value"] !== "string") invalidAnswer();
      if (found.has(option["value"])) invalidAnswer();
      found.set(option["value"], unitProbability(option["probability"]));
    }
  } else if (isRecord(options)) {
    for (const [value, probability] of Object.entries(options))
      found.set(value, unitProbability(probability));
  } else invalidAnswer();
  return found;
}

function likelierChoice<Choice extends string>(
  answer: unknown,
  name: string,
  [first, second]: readonly [Choice, Choice],
): { readonly choice: Choice; readonly confidence: number } {
  if (!isRecord(answer) || answer["type"] !== "choice" || answer["name"] !== name) invalidAnswer();
  const choice = answer["choice"];
  if (choice !== first && choice !== second) invalidAnswer();
  unitProbability(answer["confidence"]);
  const table = probabilityTable(answer["probabilities"]);
  const one = table.get(first);
  const other = table.get(second);
  if (table.size !== 2 || one === undefined || other === undefined) invalidAnswer();
  if (Math.abs(one + other - 1) > 0.001) invalidAnswer();
  if ((choice === first ? one : other) < Math.max(one, other)) invalidAnswer();
  const share = Math.round(one * 1000);
  return one > other
    ? { choice: first, confidence: share }
    : { choice: second, confidence: 1000 - share };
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
  const intent = likelierChoice(answers[0], OWNER_INTENT_QUESTION_NAME, [
    OWNER_INTENT_CHOICE_EXPLICIT,
    OWNER_INTENT_CHOICE_NOT_EXPLICIT,
  ]);
  const effect = asked.outsideEffect
    ? likelierChoice(answers[1], OUTSIDE_EFFECT_QUESTION_NAME, OUTSIDE_EFFECT_VERDICTS)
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
