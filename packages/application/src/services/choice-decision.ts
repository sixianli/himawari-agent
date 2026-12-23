export type ChoiceDecisionFault = "MODEL_MISMATCH" | "ANSWER_COUNT" | "ANSWER_INVALID";

export interface ChoiceDecisionQuestion {
  readonly model: string;
  readonly name: string;
  readonly choices: readonly string[];
  readonly failure: (fault: ChoiceDecisionFault) => Error;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isUnitProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function probabilityTable(options: unknown): Map<string, number> | null {
  const entries: readonly (readonly [unknown, unknown])[] | null = Array.isArray(options)
    ? options.map((option: unknown) =>
        isRecord(option) ? [option["value"], option["probability"]] : [undefined, undefined],
      )
    : isRecord(options)
      ? Object.entries(options)
      : null;
  if (entries === null) return null;
  const found = new Map<string, number>();
  for (const [value, probability] of entries) {
    if (typeof value !== "string" || found.has(value) || !isUnitProbability(probability))
      return null;
    found.set(value, probability);
  }
  return found;
}

export function readChoiceDecision(
  body: unknown,
  question: ChoiceDecisionQuestion,
): ReadonlyMap<string, number> {
  const { model, name, choices, failure } = question;
  if (!isRecord(body) || body["model"] !== model) throw failure("MODEL_MISMATCH");
  const answers = body["answers"];
  if (!Array.isArray(answers) || answers.length !== 1) throw failure("ANSWER_COUNT");
  const answer: unknown = answers[0];
  if (
    !isRecord(answer) ||
    answer["type"] !== "choice" ||
    answer["name"] !== name ||
    !isUnitProbability(answer["confidence"])
  )
    throw failure("ANSWER_INVALID");
  const table = probabilityTable(answer["probabilities"]);
  const chosen = typeof answer["choice"] === "string" ? table?.get(answer["choice"]) : undefined;
  if (!table || chosen === undefined || table.size !== choices.length)
    throw failure("ANSWER_INVALID");
  const probabilities = choices.map((choice) => table.get(choice));
  if (probabilities.some((probability) => probability === undefined))
    throw failure("ANSWER_INVALID");
  const known = probabilities as number[];
  if (Math.abs(known.reduce((total, probability) => total + probability, 0) - 1) > 0.001)
    throw failure("ANSWER_INVALID");
  if (chosen < Math.max(...known)) throw failure("ANSWER_INVALID");
  return table;
}
