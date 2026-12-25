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
  readonly passed: boolean;
  readonly questions: readonly EvalQuestion[] | null;
  readonly exam: EvalExam | null;
}

const ROUND_SCHEMA = /^himawari-eval-round\.v[0-9]+$/u;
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

export function parseEvalRound(line: string): EvalRound | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const round = value as Record<string, unknown>;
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
    passed: round["passed"],
    questions,
    exam,
  };
}

export function latestPerCommit(rounds: readonly EvalRound[]): EvalRound[] {
  const latest = new Map<string, EvalRound>();
  for (const round of rounds) {
    const key = `${round.suite}\n${round.commit}`;
    const kept = latest.get(key);
    if (!kept || kept.recordedAt <= round.recordedAt) latest.set(key, round);
  }
  return [...latest.values()].sort((left, right) =>
    left.recordedAt.localeCompare(right.recordedAt),
  );
}

async function recordedRounds(file: string): Promise<readonly EvalRound[]> {
  let content: string;
  try {
    content = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return content
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map(parseEvalRound)
    .filter((round): round is EvalRound => round !== null);
}

export async function readEvalRounds(file: string): Promise<EvalRound[]> {
  return latestPerCommit((await recordedRounds(file)).filter(({ exam }) => exam === null));
}

export async function readModelExams(file: string): Promise<readonly EvalRound[]> {
  return (await recordedRounds(file)).filter(({ exam }) => exam !== null);
}
