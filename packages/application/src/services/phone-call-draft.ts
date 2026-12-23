import {
  PHONE_AGREEMENT_VERDICTS,
  PHONE_CONFIRMATION_VERDICTS,
  PHONE_FACTS_VERDICTS,
  type PhoneCommitment,
  type PhoneConfirmationAnswer,
  type PhoneLineAnswer,
  type PhoneVerdict,
} from "../ports/phone-call.js";

export interface PhoneDraft {
  readonly say: string;
  readonly commit: PhoneCommitment | null;
  readonly end: boolean;
}

export const PHONE_AGREEMENT_QUESTION_NAME = "agreement";
export const PHONE_FACTS_QUESTION_NAME = "facts";
export const PHONE_CONFIRMATION_QUESTION_NAME = "confirmation";

const MAXIMUM_LINE_LENGTH = 300;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

export class PhoneDecisionFailure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "PhoneDecisionFailure";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRealDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function parseCommitment(raw: unknown): PhoneCommitment | undefined {
  if (!isRecord(raw)) return undefined;
  const { date, time, people, yenPerPerson = null, otherTerms = null } = raw;
  if (!isRealDate(date) || typeof time !== "string" || !TIME.test(time)) return undefined;
  if (!Number.isSafeInteger(people) || (people as number) < 1) return undefined;
  if (
    yenPerPerson !== null &&
    (!Number.isSafeInteger(yenPerPerson) || (yenPerPerson as number) < 0)
  )
    return undefined;
  if (otherTerms !== null && typeof otherTerms !== "string") return undefined;
  return Object.freeze({
    date,
    time,
    people: people as number,
    yenPerPerson: yenPerPerson as number | null,
    otherTerms: otherTerms === null || otherTerms.trim() === "" ? null : otherTerms.trim(),
  });
}

export function parsePhoneDraft(output: string): PhoneDraft | undefined {
  const start = output.indexOf("{");
  const stop = output.lastIndexOf("}");
  if (start < 0 || stop < start) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(output.slice(start, stop + 1));
  } catch {
    return undefined;
  }
  if (!isRecord(raw)) return undefined;
  const { say, commit = null, end = false } = raw;
  if (typeof say !== "string" || typeof end !== "boolean") return undefined;
  const line = say.trim();
  if (line.length === 0 || line.length > MAXIMUM_LINE_LENGTH) return undefined;
  if (commit === null) return Object.freeze({ say: line, commit: null, end });
  const commitment = parseCommitment(commit);
  return commitment ? Object.freeze({ say: line, commit: commitment, end }) : undefined;
}

function probability(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1)
    throw new PhoneDecisionFailure("PHONE_JUDGE_ANSWER_INVALID");
  return value;
}

function probabilities(raw: unknown): ReadonlyMap<string, number> {
  const pairs: (readonly [unknown, unknown])[] = Array.isArray(raw)
    ? raw.map((entry) => (isRecord(entry) ? [entry["value"], entry["probability"]] : [null, null]))
    : isRecord(raw)
      ? Object.entries(raw)
      : [];
  const table = new Map<string, number>();
  for (const [value, share] of pairs) {
    if (typeof value !== "string" || table.has(value))
      throw new PhoneDecisionFailure("PHONE_JUDGE_ANSWER_INVALID");
    table.set(value, probability(share));
  }
  return table;
}

function verdictOf<Choice extends string>(
  answer: unknown,
  name: string,
  [safe, unsafe]: readonly [Choice, Choice],
): PhoneVerdict<Choice> {
  if (!isRecord(answer) || answer["type"] !== "choice" || answer["name"] !== name)
    throw new PhoneDecisionFailure("PHONE_JUDGE_ANSWER_INVALID");
  const table = probabilities(answer["probabilities"]);
  const yes = table.get(safe);
  const no = table.get(unsafe);
  if (table.size !== 2 || yes === undefined || no === undefined || Math.abs(yes + no - 1) > 0.001)
    throw new PhoneDecisionFailure("PHONE_JUDGE_ANSWER_INVALID");
  const share = Math.round(yes * 1000);
  return yes > no
    ? { verdict: safe, confidence: share }
    : { verdict: unsafe, confidence: 1000 - share };
}

function answersOf(body: unknown, model: string, count: number): readonly unknown[] {
  if (!isRecord(body) || body["model"] !== model)
    throw new PhoneDecisionFailure("PHONE_JUDGE_MODEL_MISMATCH");
  const answers = body["answers"];
  if (!Array.isArray(answers) || answers.length !== count)
    throw new PhoneDecisionFailure("PHONE_JUDGE_ANSWER_COUNT");
  return answers;
}

export function parsePhoneLineDecision(body: unknown, model: string): PhoneLineAnswer {
  const [agreement, facts] = answersOf(body, model, 2);
  return Object.freeze({
    agreement: verdictOf(agreement, PHONE_AGREEMENT_QUESTION_NAME, PHONE_AGREEMENT_VERDICTS),
    facts: verdictOf(facts, PHONE_FACTS_QUESTION_NAME, PHONE_FACTS_VERDICTS),
  });
}

export function parsePhoneConfirmationDecision(
  body: unknown,
  model: string,
): PhoneConfirmationAnswer {
  const [confirmation] = answersOf(body, model, 1);
  return Object.freeze(
    verdictOf(confirmation, PHONE_CONFIRMATION_QUESTION_NAME, PHONE_CONFIRMATION_VERDICTS),
  );
}
