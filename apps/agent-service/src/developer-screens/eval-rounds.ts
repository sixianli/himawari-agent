import { readFile } from "node:fs/promises";

export const EVAL_QUESTION_KINDS = ["direct", "inferential", "unrelated"] as const;
export type EvalQuestionKind = (typeof EVAL_QUESTION_KINDS)[number];

export interface EvalQuestion {
  readonly id: string;
  readonly ok: boolean;
  readonly title: string | null;
  readonly reason: string | null;
  readonly kind: EvalQuestionKind | null;
  readonly ms: number | null;
  readonly usd: number | null;
}

export interface EvalExam {
  readonly model: string;
  readonly thinkingLevel: string | null;
  readonly questionsInSet: number;
}

export interface EvalRound {
  readonly suite: string;
  readonly title: string | null;
  readonly features: readonly string[];
  readonly commit: string;
  readonly recordedAt: string;
  readonly questionsSha256: string;
  readonly inputsSha256: string | null;
  readonly asksModel: boolean;
  readonly passed: boolean;
  readonly questions: readonly EvalQuestion[] | null;
  readonly exam: EvalExam | null;
  readonly stillStandsAt: string | null;
  readonly voided: EvalVoidReason | null;
}

export const EVAL_VOID_REASONS = ["quota"] as const;
export type EvalVoidReason = (typeof EVAL_VOID_REASONS)[number];

interface VoidedExam {
  readonly suite: string;
  readonly commit: string;
  readonly recordedAt: string;
  readonly reason: EvalVoidReason;
}

interface CarriedScore {
  readonly suite: string;
  readonly inputsSha256: string;
  readonly recordedAt: string;
}

const ROUND_SCHEMA = /^himawari-eval-round\.v[0-9]+$/u;
const CARRIED_SCHEMA = /^himawari-eval-carried\.v[0-9]+$/u;
const VOIDED_SCHEMA = /^himawari-eval-void\.v[0-9]+$/u;
const COMMIT = /^[0-9a-f]{40}$/u;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function question(value: unknown): EvalQuestion | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  const id = text(entry["id"]);
  if (id === null || typeof entry["ok"] !== "boolean") return null;
  return {
    id,
    ok: entry["ok"],
    title: text(entry["title"]),
    reason: text(entry["reason"]),
    kind: EVAL_QUESTION_KINDS.find((kind) => kind === entry["kind"]) ?? null,
    ms: measured(entry["ms"]) ? entry["ms"] : null,
    usd: measured(entry["usd"]) ? entry["usd"] : null,
  };
}

function measured(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function examOf(value: unknown): EvalExam | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  const model = text(entry["model"]);
  const { questionsInSet } = entry;
  if (model === null || !measured(questionsInSet) || questionsInSet === 0) return null;
  return {
    model,
    thinkingLevel: text(entry["thinkingLevel"]),
    questionsInSet,
  };
}

function lineOf(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function carriedOf(line: string): CarriedScore | null {
  const value = lineOf(line);
  if (value === null || !CARRIED_SCHEMA.test(String(value["schema"]))) return null;
  const suite = text(value["suite"]);
  const inputsSha256 = text(value["inputsSha256"]);
  const recordedAt = text(value["recordedAt"]);
  return suite !== null &&
    inputsSha256 !== null &&
    recordedAt !== null &&
    Number.isFinite(Date.parse(recordedAt))
    ? { suite, inputsSha256, recordedAt }
    : null;
}

function voidedOf(line: string): VoidedExam | null {
  const value = lineOf(line);
  if (value === null || !VOIDED_SCHEMA.test(String(value["schema"]))) return null;
  const suite = text(value["suite"]);
  const commit = text(value["commit"]);
  const recordedAt = text(value["recordedAt"]);
  const reason = EVAL_VOID_REASONS.find((known) => known === value["reason"]);
  return suite !== null &&
    commit !== null &&
    recordedAt !== null &&
    Number.isFinite(Date.parse(recordedAt)) &&
    reason !== undefined
    ? { suite, commit, recordedAt, reason }
    : null;
}

export function parseEvalRound(line: string): EvalRound | null {
  const round = lineOf(line);
  if (round === null) return null;
  const suite = text(round["suite"]);
  const commit = text(round["commit"]);
  const recordedAt = text(round["recordedAt"]);
  const questionsSha256 = text(round["questionsSha256"]);
  if (
    typeof round["schema"] !== "string" ||
    !ROUND_SCHEMA.test(round["schema"]) ||
    suite === null ||
    commit === null ||
    !COMMIT.test(commit) ||
    recordedAt === null ||
    !Number.isFinite(Date.parse(recordedAt)) ||
    questionsSha256 === null ||
    typeof round["passed"] !== "boolean"
  )
    return null;
  const features = Array.isArray(round["features"])
    ? round["features"].filter((feature): feature is string => typeof feature === "string")
    : [];
  const questions = Array.isArray(round["questions"])
    ? round["questions"].map(question).filter((entry): entry is EvalQuestion => entry !== null)
    : null;
  const exam = examOf(round["exam"]);
  if (
    round["exam"] !== undefined &&
    (exam === null || !questions?.every(({ ms, usd }) => ms !== null && usd !== null))
  )
    return null;
  return {
    suite,
    title: text(round["title"]),
    features,
    commit,
    recordedAt,
    questionsSha256,
    inputsSha256: text(round["inputsSha256"]),
    asksModel: round["cost"] === "model",
    passed: round["passed"],
    questions,
    exam,
    stillStandsAt: null,
    voided: null,
  };
}

export function latestPerCommit(rounds: readonly EvalRound[]): EvalRound[] {
  const latest = new Map<string, EvalRound>();
  for (const round of rounds) {
    const key = `${round.suite}\n${round.commit}\n${round.voided !== null}`;
    const kept = latest.get(key);
    if (!kept || kept.recordedAt <= round.recordedAt) latest.set(key, round);
  }
  return [...latest.values()].sort((left, right) =>
    left.recordedAt.localeCompare(right.recordedAt),
  );
}

async function recordedLines(file: string): Promise<readonly string[]> {
  try {
    return (await readFile(file, "utf8")).split("\n").filter((line) => line.trim().length > 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function roundsIn(lines: readonly string[]): readonly EvalRound[] {
  return lines.map(parseEvalRound).filter((round): round is EvalRound => round !== null);
}

export async function readEvalRounds(file: string): Promise<EvalRound[]> {
  const lines = await recordedLines(file);
  const carried = lines
    .map(carriedOf)
    .filter((line): line is CarriedScore => line !== null)
    .sort((left, right) => left.recordedAt.localeCompare(right.recordedAt));
  const voids = lines.map(voidedOf).filter((line): line is VoidedExam => line !== null);
  const taken = roundsIn(lines)
    .filter(({ exam }) => exam === null)
    .map((round) => ({
      ...round,
      voided:
        voids.find(
          ({ suite, commit, recordedAt }) =>
            suite === round.suite && commit === round.commit && round.recordedAt <= recordedAt,
        )?.reason ?? null,
    }));
  return latestPerCommit(taken).map((round) => ({
    ...round,
    stillStandsAt:
      carried.findLast(
        ({ suite, inputsSha256, recordedAt }) =>
          suite === round.suite &&
          inputsSha256 === round.inputsSha256 &&
          recordedAt > round.recordedAt,
      )?.recordedAt ?? null,
  }));
}

export async function readModelExams(file: string): Promise<readonly EvalRound[]> {
  return roundsIn(await recordedLines(file)).filter(({ exam }) => exam !== null);
}
