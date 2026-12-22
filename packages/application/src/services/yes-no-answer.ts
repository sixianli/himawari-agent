export const YES_NO_CHOICES = Object.freeze(["yes", "no"] as const);

export type YesNoAnswerProblem = "MODEL_MISMATCH" | "ANSWER_INVALID";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function probabilities(options: unknown): ReadonlyMap<string, unknown> {
  if (Array.isArray(options))
    return new Map(
      options.map((option: unknown) =>
        isRecord(option) ? [String(option["value"]), option["probability"]] : ["", undefined],
      ),
    );
  return new Map(isRecord(options) ? Object.entries(options) : []);
}

export function yesPermilleOf(
  body: unknown,
  expected: { readonly model: string; readonly questionName: string },
  problem: (reason: YesNoAnswerProblem) => Error,
): number {
  if (!isRecord(body) || body["model"] !== expected.model) throw problem("MODEL_MISMATCH");
  const answers = body["answers"];
  const answer: unknown = Array.isArray(answers) && answers.length === 1 ? answers[0] : undefined;
  if (!isRecord(answer) || answer["type"] !== "choice" || answer["name"] !== expected.questionName)
    throw problem("ANSWER_INVALID");
  const table = probabilities(answer["probabilities"]);
  const [yes, no] = YES_NO_CHOICES.map((choice) => table.get(choice));
  if (table.size !== 2 || typeof yes !== "number" || typeof no !== "number")
    throw problem("ANSWER_INVALID");
  if (!(yes >= 0 && no >= 0 && Math.abs(yes + no - 1) <= 0.001)) throw problem("ANSWER_INVALID");
  return Math.round(yes * 1000);
}
