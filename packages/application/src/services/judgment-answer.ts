import {
  JUDGMENT_CONFIDENCE_MAXIMUM,
  type JudgmentAnswer,
  JudgmentFailure,
} from "../ports/judgment.js";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isProbability = (value: unknown): value is number =>
  typeof value === "number" && value >= 0 && value <= 1;

export function parseJudgment<Choice extends string>(
  answer: unknown,
  choices: readonly Choice[],
): JudgmentAnswer<Choice> {
  const { choice, probabilities } = isRecord(answer) ? answer : {};
  const chosen = choices.find((name) => name === choice);
  const table = isRecord(probabilities) ? probabilities : {};
  const offered = choices.map((name) => table[name]);
  const likeliest = chosen === undefined ? undefined : table[chosen];
  if (
    chosen === undefined ||
    !isProbability(likeliest) ||
    !offered.every((one) => isProbability(one) && one <= likeliest)
  )
    throw new JudgmentFailure("ANSWER_INVALID");
  return Object.freeze({
    choice: chosen,
    confidence: Math.floor(likeliest * JUDGMENT_CONFIDENCE_MAXIMUM),
  });
}
