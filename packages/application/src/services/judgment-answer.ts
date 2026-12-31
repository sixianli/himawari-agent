import {
  JUDGMENT_CONFIDENCE_MAXIMUM,
  JudgmentFailure,
  type JudgmentSpread,
} from "../ports/judgment.js";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isProbability = (value: unknown): value is number =>
  typeof value === "number" && value >= 0 && value <= 1;

const inThousandths = (probability: number) =>
  Math.floor(probability * JUDGMENT_CONFIDENCE_MAXIMUM);

export function parseJudgment<Choice extends string>(
  answer: unknown,
  choices: readonly Choice[],
): JudgmentSpread<Choice> {
  const { choice, probabilities } = isRecord(answer) ? answer : {};
  const chosen = choices.find((name) => name === choice);
  const table = isRecord(probabilities) ? probabilities : {};
  const offered = choices.map((name) => [name, table[name]] as const);
  const likeliest = chosen === undefined ? undefined : table[chosen];
  if (
    chosen === undefined ||
    !isProbability(likeliest) ||
    !offered.every(
      (one): one is readonly [Choice, number] => isProbability(one[1]) && one[1] <= likeliest,
    )
  )
    throw new JudgmentFailure("ANSWER_INVALID");
  return Object.freeze({
    choice: chosen,
    confidence: inThousandths(likeliest),
    chances: Object.freeze(
      Object.fromEntries(offered.map(([name, one]) => [name, inThousandths(one)])),
    ) as Readonly<Record<Choice, number>>,
  });
}
