import {
  bestExaminedModelForJob,
  type ExaminableModel,
  type ExamRequirement,
  type ExamResult,
  fullResults,
  RUN_THINKING_LEVELS,
  type RunThinkingLevel,
  sameGrade,
  stepsBackToMainModel,
} from "@himawari-agent/application";
import type { EvalExam, EvalQuestion, EvalRound } from "./developer-screens/eval-rounds.js";
import type { ModelJobLog } from "./model-job-log.js";

export const MODEL_JOB_NEEDS = Object.freeze({
  "thread-title": {
    suite: "background-thread-title",
    usesTools: false,
    someoneWaits: false,
    changesMemories: false,
  },
  "episode-summary": {
    suite: "background-episode-summary",
    usesTools: false,
    someoneWaits: false,
    changesMemories: false,
  },
  "memory-dream": {
    suite: "memory-dream",
    usesTools: false,
    someoneWaits: false,
    changesMemories: true,
  },
  "memory-cascade": {
    suite: "memory-cascade",
    usesTools: false,
    someoneWaits: false,
    changesMemories: true,
  },
  "step-results": {
    suite: "step-results",
    usesTools: false,
    someoneWaits: true,
    changesMemories: false,
  },
});

export const MODEL_JOB_NOT_PASSED = "MODEL_JOB_NOT_PASSED";

export type ModelJob = keyof typeof MODEL_JOB_NEEDS;

export const JOBS_WITHOUT_EXAM = Object.freeze(["acceptance", "research"] as const);

export type ModelChoiceReason =
  | "only_one"
  | "most_right"
  | "as_right_and_faster"
  | "as_right_and_cheaper";

export interface ModelJobCatalogEntry extends ExaminableModel {
  readonly model: string;
}

export interface ModelAndLevel {
  readonly modelRef: string;
  readonly thinkingLevel: RunThinkingLevel | null;
}

export interface ModelJobAttempt {
  readonly job: ModelJob;
  readonly mainModelRef: string;
  readonly materialTokens: number;
  readonly ask: (choice: ModelAndLevel, again: boolean) => Promise<string>;
  readonly check: (answer: string) => void | Promise<void>;
}

export interface ModelStanding {
  readonly modelRef: string;
  readonly thinkingLevel: string | null;
  readonly passed: number;
  readonly medianMs: number;
}

export interface ModelJobState {
  readonly job: ModelJob | (typeof JOBS_WITHOUT_EXAM)[number];
  readonly modelRef: string;
  readonly followsMain: boolean;
  readonly since: string | null;
  readonly exam: {
    readonly questions: number;
    readonly finishedAt: string;
    readonly reason: ModelChoiceReason;
    readonly standings: readonly ModelStanding[];
  } | null;
}

export interface ModelJobsOptions {
  readonly log: ModelJobLog;
  readonly rounds: () => Promise<readonly EvalRound[]>;
  readonly catalog: () => readonly ModelJobCatalogEntry[];
  readonly usualLevel: (modelRef: string) => Promise<RunThinkingLevel | null>;
  readonly onFailure: (error: unknown) => void;
}

function ranOn(entry: ModelJobCatalogEntry, examined: string): boolean {
  return entry.model === examined || entry.model.endsWith(`/${examined}`);
}

interface Sitting {
  readonly exam: EvalExam;
  readonly digest: string;
  readonly answers: ReadonlyMap<string, EvalQuestion & { readonly answeredAt: string }>;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((one, other) => one - other);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? upper) + upper) / 2;
}

function earliest(times: readonly string[]): string {
  return [...times].sort((one, other) => Date.parse(one) - Date.parse(other))[0] ?? "";
}

function sittingsOf(rounds: readonly EvalRound[]): readonly Sitting[] {
  const sittings = new Map<string, Sitting>();
  for (const { exam, questions, questionsSha256, recordedAt } of rounds) {
    if (exam === null || questions === null) continue;
    const key = JSON.stringify([questionsSha256, exam.model, exam.thinkingLevel]);
    sittings.set(key, {
      exam,
      digest: questionsSha256,
      answers: new Map([
        ...(sittings.get(key)?.answers ?? []),
        ...questions.map(
          (question) => [question.id, { ...question, answeredAt: recordedAt }] as const,
        ),
      ]),
    });
  }
  return [...sittings.values()];
}

export function examSittings(
  suite: string,
  rounds: readonly EvalRound[],
  catalog: readonly ModelJobCatalogEntry[],
): { readonly exam: ExamRequirement; readonly results: readonly ExamResult[] } | null {
  const sat = rounds
    .filter((round) => round.suite === suite && round.exam !== null)
    .sort((one, other) => Date.parse(one.recordedAt) - Date.parse(other.recordedAt));
  const newest = sat.at(-1);
  if (!newest?.exam) return null;
  return {
    exam: {
      questionSet: suite,
      questionSetDigest: newest.questionsSha256,
      questions: newest.exam.questionsInSet,
    },
    results: sittingsOf(sat).flatMap(({ exam, digest, answers }) => {
      const answered = [...answers.values()];
      return catalog
        .filter((entry) => ranOn(entry, exam.model))
        .map(({ ref }) => ({
          questionSet: suite,
          questionSetDigest: digest,
          modelRef: ref,
          thinkingLevel: exam.thinkingLevel,
          questions: answered.length,
          passed: answered.filter(({ ok }) => ok).length,
          medianMs: median(answered.map(({ ms }) => ms ?? 0)),
          usdPerQuestion:
            answered.reduce((sum, { usd }) => sum + (usd ?? 0), 0) / Math.max(1, answered.length),
          finishedAt: earliest(answered.map(({ answeredAt }) => answeredAt)),
        }));
    }),
  };
}

export class ModelJobs {
  readonly #options: ModelJobsOptions;

  constructor(options: ModelJobsOptions) {
    this.#options = options;
  }

  async run(attempt: ModelJobAttempt): Promise<string> {
    const { job, mainModelRef } = attempt;
    const best = await this.#examinedChoice(job, attempt.materialTokens).then(
      (examined) => examined.best,
      (error) => {
        this.#options.onFailure(error);
        return null;
      },
    );
    if (best === null && MODEL_JOB_NEEDS[job].changesMemories)
      throw new Error(MODEL_JOB_NOT_PASSED);
    const main = await this.#mainChoice(mainModelRef);
    const chosen = best ? examinedPair(best) : main;
    const second = MODEL_JOB_NEEDS[job].changesMemories ? chosen : main;
    await this.#noteAssignment(job, chosen, best !== null).catch(this.#options.onFailure);
    const answer = await attempt.ask(chosen, false);
    if (best === null || (second === main && sameChoice(chosen, main))) return answer;
    try {
      await attempt.check(answer);
      return answer;
    } catch {
      await this.#options.log.append({
        job,
        event: "rejected",
        modelRef: chosen.modelRef,
        thinkingLevel: chosen.thinkingLevel,
      });
      return attempt.ask(second, true);
    }
  }

  async held(job: ModelJob): Promise<boolean> {
    return (
      MODEL_JOB_NEEDS[job].changesMemories && (await this.#examinedChoice(job, 0)).best === null
    );
  }

  async #mainChoice(modelRef: string): Promise<ModelAndLevel> {
    try {
      return { modelRef, thinkingLevel: await this.#options.usualLevel(modelRef) };
    } catch (error) {
      this.#options.onFailure(error);
      return { modelRef, thinkingLevel: null };
    }
  }

  async overview(mainModelRef: string): Promise<readonly ModelJobState[]> {
    const examinable = await Promise.all(
      (Object.keys(MODEL_JOB_NEEDS) as ModelJob[]).map(async (job) => {
        const { best, sat } = await this.#examinedChoice(job, 0);
        const modelRef = best?.modelRef ?? mainModelRef;
        const assigned = await this.#options.log.lastAssignment(job);
        return Object.freeze({
          job,
          modelRef,
          followsMain: best === null,
          since: best && assigned && sameChoice(assigned, best) ? assigned.occurredAt : null,
          exam:
            best && sat
              ? examShown(sat.exam, sat.results, best, MODEL_JOB_NEEDS[job].someoneWaits)
              : null,
        });
      }),
    );
    return [
      ...examinable,
      ...JOBS_WITHOUT_EXAM.map((job) =>
        Object.freeze({ job, modelRef: mainModelRef, followsMain: true, since: null, exam: null }),
      ),
    ];
  }

  async #examinedChoice(job: ModelJob, materialTokens: number) {
    const needs = MODEL_JOB_NEEDS[job];
    const catalog = this.#options.catalog();
    const sat = examSittings(needs.suite, await this.#options.rounds(), catalog);
    if (!sat) return { best: null, sat: null };
    const usable = new Set(catalog.filter((entry) => entry.usable).map(({ ref }) => ref));
    const best = bestExaminedModelForJob(
      {
        kind: job,
        usesTools: needs.usesTools,
        someoneWaits: needs.someoneWaits,
        mustPass: needs.changesMemories,
        materialTokens,
        exam: sat.exam,
      },
      catalog,
      sat.results,
    );
    const steppedBack =
      best !== null &&
      !needs.changesMemories &&
      stepsBackToMainModel(await this.#options.log.rejectedAt(job), best.finishedAt);
    return {
      best: steppedBack ? null : best,
      sat: { ...sat, results: sat.results.filter(({ modelRef }) => usable.has(modelRef)) },
    };
  }

  async #noteAssignment(job: ModelJob, chosen: ModelAndLevel, examined: boolean): Promise<void> {
    const last = await this.#options.log.lastAssignment(job);
    if (last ? !sameChoice(last, chosen) : examined)
      await this.#options.log.append({
        job,
        event: "assigned",
        modelRef: chosen.modelRef,
        thinkingLevel: chosen.thinkingLevel,
      });
  }
}

function examinedPair({ modelRef, thinkingLevel }: ExamResult): ModelAndLevel {
  return {
    modelRef,
    thinkingLevel: RUN_THINKING_LEVELS.find((known) => known === thinkingLevel) ?? null,
  };
}

function sameChoice(
  one: Pick<ExamResult, "modelRef" | "thinkingLevel">,
  other: Pick<ExamResult, "modelRef" | "thinkingLevel">,
): boolean {
  return one.modelRef === other.modelRef && one.thinkingLevel === other.thinkingLevel;
}

function choiceReason(
  chosen: ExamResult,
  others: readonly ExamResult[],
  someoneWaits: boolean,
): ModelChoiceReason {
  if (others.length === 0) return "only_one";
  const mostPassed = Math.max(chosen.passed, ...others.map(({ passed }) => passed));
  if (!others.some((other) => sameGrade(other.passed, mostPassed))) return "most_right";
  return someoneWaits ? "as_right_and_faster" : "as_right_and_cheaper";
}

function examShown(
  exam: ExamRequirement,
  results: readonly ExamResult[],
  chosen: ExamResult,
  someoneWaits: boolean,
): NonNullable<ModelJobState["exam"]> {
  const others = fullResults(exam, results)
    .filter((result) => !sameChoice(result, chosen))
    .sort((one, other) => other.passed - one.passed || one.medianMs - other.medianMs);
  return Object.freeze({
    questions: exam.questions,
    finishedAt: chosen.finishedAt,
    reason: choiceReason(chosen, others, someoneWaits),
    standings: [chosen, ...others].map(({ modelRef, thinkingLevel, passed, medianMs }) =>
      Object.freeze({ modelRef, thinkingLevel, passed, medianMs }),
    ),
  });
}
