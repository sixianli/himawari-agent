export const STANDING_REQUEST_QUESTION_NAME = "standing_request";
export const STANDING_REQUEST_CHOICES = Object.freeze(["yes", "no"] as const);

export class StandingRequestDecisionFailure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "StandingRequestDecisionFailure";
  }
}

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

export function parseStandingRequestDecision(body: unknown, model: string): number {
  if (!isRecord(body) || body["model"] !== model)
    throw new StandingRequestDecisionFailure("STANDING_REQUEST_MODEL_MISMATCH");
  const answers = body["answers"];
  const answer: unknown = Array.isArray(answers) && answers.length === 1 ? answers[0] : undefined;
  const invalid = () => new StandingRequestDecisionFailure("STANDING_REQUEST_ANSWER_INVALID");
  if (
    !isRecord(answer) ||
    answer["type"] !== "choice" ||
    answer["name"] !== STANDING_REQUEST_QUESTION_NAME
  )
    throw invalid();
  const table = probabilities(answer["probabilities"]);
  const [yes, no] = STANDING_REQUEST_CHOICES.map((choice) => table.get(choice));
  if (table.size !== 2 || typeof yes !== "number" || typeof no !== "number") throw invalid();
  if (!(yes >= 0 && no >= 0 && Math.abs(yes + no - 1) <= 0.001)) throw invalid();
  return Math.round(yes * 1000);
}
