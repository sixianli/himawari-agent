import {
  OUTSIDE_EFFECT_QUESTION,
  OWNER_INTENT_QUESTION,
  SIGNED_IN_SITE_QUESTION,
} from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";
import {
  OUTSIDE_EFFECT_VERDICTS,
  type OutsideEffectAnswer,
  type OutsideEffectVerdict,
  OWNER_INTENT_VERDICTS,
  type OwnerIntentAnswer,
  type OwnerIntentCheckPort,
  type OwnerIntentCheckRequest,
  type OwnerIntentVerdict,
} from "../ports/owner-intent-check.js";
import { assertJudgmentDataFits } from "./judgment-data.js";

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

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

const INTENT_CHOICES = Object.freeze(["explicit", "not_explicit"] as const);

export class OwnerIntentJudgment implements OwnerIntentCheckPort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async check(request: OwnerIntentCheckRequest, signal?: AbortSignal): Promise<OwnerIntentAnswer> {
    const { tool, operation, parameters, outsideEffectUnknown, usesSignIn } = request.action;
    const data = {
      now: request.now,
      ownerWords: request.ownerWords,
      action: { tool, operation, parameters },
    };
    assertJudgmentDataFits(data);
    const [intent, effect] = await Promise.all([
      this.#judge.judge(
        {
          kind: "ownerIntent",
          instructions: (usesSignIn ? SIGNED_IN_SITE_QUESTION : OWNER_INTENT_QUESTION).text,
          choices: INTENT_CHOICES,
          data,
        },
        signal,
      ),
      outsideEffectUnknown
        ? this.#judge.judge(
            {
              kind: "outsideEffect",
              instructions: OUTSIDE_EFFECT_QUESTION.text,
              choices: OUTSIDE_EFFECT_VERDICTS,
              data,
            },
            signal,
          )
        : undefined,
    ]);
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
}
