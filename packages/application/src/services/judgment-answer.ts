import {
  JUDGMENT_CONFIDENCE_MAXIMUM,
  type JudgmentAnswer,
  JudgmentFailure,
} from "../ports/judgment.js";

const REPORTED_CONFIDENCE_MAXIMUM = 100;

type JsonSchema = Readonly<Record<string, unknown>>;

function objectSchema(properties: Readonly<Record<string, JsonSchema>>): JsonSchema {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

const TEXT: JsonSchema = { type: "string" };

function answerProperties(reasonFirst: boolean, choice: JsonSchema) {
  return {
    ...(reasonFirst ? { reason: TEXT } : {}),
    choice,
    confidence: { type: "integer" },
  };
}

export function judgmentSchema(choices: readonly string[], reasonFirst: boolean): JsonSchema {
  return objectSchema(answerProperties(reasonFirst, { ...TEXT, enum: [...choices] }));
}

export function judgmentOfEachSchema(reasonFirst: boolean): JsonSchema {
  return objectSchema({
    answers: {
      type: "array",
      items: objectSchema({ id: TEXT, ...answerProperties(reasonFirst, TEXT) }),
    },
  });
}

function invalid(): never {
  throw new JudgmentFailure("ANSWER_INVALID");
}

function parsedRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Readonly<Record<string, unknown>>;
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return invalid();
  }
}

function answerOf<Choice extends string>(
  value: Readonly<Record<string, unknown>>,
  choices: readonly Choice[],
): JudgmentAnswer<Choice> {
  const { choice, confidence } = value;
  if (!(choices as readonly unknown[]).includes(choice)) return invalid();
  if (
    typeof confidence !== "number" ||
    !Number.isInteger(confidence) ||
    confidence < 0 ||
    confidence > REPORTED_CONFIDENCE_MAXIMUM
  )
    return invalid();
  return Object.freeze({
    choice: choice as Choice,
    confidence: confidence * (JUDGMENT_CONFIDENCE_MAXIMUM / REPORTED_CONFIDENCE_MAXIMUM),
  });
}

export function parseJudgment<Choice extends string>(
  text: string,
  choices: readonly Choice[],
): JudgmentAnswer<Choice> {
  return answerOf(parsedRecord(parsedJson(text)), choices);
}

export function parseJudgmentOfEach<Choice extends string>(
  text: string,
  choices: readonly Choice[],
  ids: readonly string[],
): ReadonlyMap<string, JudgmentAnswer<Choice>> {
  const { answers } = parsedRecord(parsedJson(text));
  if (!Array.isArray(answers)) return invalid();
  const found = new Map<string, JudgmentAnswer<Choice>>();
  for (const answer of answers.map(parsedRecord)) {
    const { id } = answer;
    if (typeof id !== "string" || !ids.includes(id) || found.has(id)) return invalid();
    found.set(id, answerOf(answer, choices));
  }
  return found;
}
