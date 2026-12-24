import {
  bestExaminedModelForJob,
  type ExaminableModel,
  type ExamRequirement,
  type ExamResult,
  type ModelJobEvent,
  type ModelJobEventScope,
  type ModelJobEventStorePort,
  stepsBackToMainModel,
} from "@himawari-agent/application";
import type { EvalExam, EvalQuestion, EvalRound } from "./developer-screens/eval-rounds.js";

export const MODEL_JOB_NEEDS = Object.freeze({
  "thread-title": { suite: "background-thread-title", usesTools: false, someoneWaits: false },
  "episode-summary": {
    suite: "background-episode-summary",
    usesTools: false,
    someoneWaits: false,
  },
  "memory-dream": { suite: "memory-dream", usesTools: false, someoneWaits: false },
  "memory-cascade": { suite: "memory-cascade", usesTools: false, someoneWaits: false },
});

export type ModelJob = keyof typeof MODEL_JOB_NEEDS;

export interface ModelJobCatalogEntry extends ExaminableModel {
  readonly model: string;
}

export interface ModelJobAttempt {
  readonly job: ModelJob;
  readonly mainModelRef: string;
  readonly materialTokens: number;
  readonly ask: (modelRef: string, again: boolean) => Promise<string>;
  readonly check: (answer: string) => void | Promise<void>;
}

export interface ModelJobState {
  readonly job: ModelJob;
  readonly modelRef: string;
  readonly followsMain: boolean;
  readonly exam: { readonly passed: number; readonly questions: number } | null;
  readonly since: string | null;
}

export interface ModelJobsOptions {
  readonly scope: ModelJobEventScope;
  readonly events: ModelJobEventStorePort;
  readonly rounds: () => Promise<readonly EvalRound[]>;
  readonly catalog: () => readonly ModelJobCatalogEntry[];
  readonly now: () => string;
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
  readonly #events: ModelJobEvent[] = [];
  #loaded: Promise<void> | undefined;

  constructor(options: ModelJobsOptions) {
    this.#options = options;
  }

  async run(attempt: ModelJobAttempt): Promise<string> {
    const { job, mainModelRef } = attempt;
    const chosen = await this.#examinedChoice(job, attempt.materialTokens).catch((error) => {
      this.#options.onFailure(error);
      return null;
    });
    const modelRef = chosen?.modelRef ?? mainModelRef;
    await this.#noteAssignment(job, modelRef, chosen !== null);
    const answer = await attempt.ask(modelRef, false);
    if (modelRef === mainModelRef) return answer;
    try {
      await attempt.check(answer);
      return answer;
    } catch {
      await this.#append({ job, event: "rejected", modelRef });
      return attempt.ask(mainModelRef, true);
    }
  }

  async overview(mainModelRef: string): Promise<readonly ModelJobState[]> {
    return Promise.all(
      (Object.keys(MODEL_JOB_NEEDS) as ModelJob[]).map(async (job) => {
        const chosen = await this.#examinedChoice(job, 0);
        const modelRef = chosen?.modelRef ?? mainModelRef;
        const assigned = this.#lastAssignment(job);
        return Object.freeze({
          job,
          modelRef,
          followsMain: chosen === null,
          exam: chosen ? { passed: chosen.passed, questions: chosen.questions } : null,
          since: chosen && assigned?.modelRef === modelRef ? assigned.occurredAt : null,
        });
      }),
    );
  }

  async #examinedChoice(job: ModelJob, materialTokens: number): Promise<ExamResult | null> {
    await this.#load();
    const needs = MODEL_JOB_NEEDS[job];
    const catalog = this.#options.catalog();
    const sat = examSittings(needs.suite, await this.#options.rounds(), catalog);
    if (!sat) return null;
    const best = bestExaminedModelForJob(
      {
        kind: job,
        usesTools: needs.usesTools,
        someoneWaits: needs.someoneWaits,
        materialTokens,
        exam: sat.exam,
      },
      catalog,
      sat.results,
    );
    const rejectedAt = this.#events
      .filter((entry) => entry.job === job && entry.event === "rejected")
      .map(({ occurredAt }) => occurredAt);
    return best && !stepsBackToMainModel(rejectedAt, best.finishedAt) ? best : null;
  }

  #lastAssignment(job: ModelJob): ModelJobEvent | undefined {
    return this.#events.findLast((entry) => entry.job === job && entry.event === "assigned");
  }

  async #noteAssignment(job: ModelJob, modelRef: string, examined: boolean): Promise<void> {
    const last = this.#lastAssignment(job);
    if (last ? last.modelRef !== modelRef : examined)
      await this.#append({ job, event: "assigned", modelRef });
  }

  async #append(entry: Omit<ModelJobEvent, "occurredAt">): Promise<void> {
    const event = Object.freeze({ ...entry, occurredAt: this.#options.now() });
    this.#events.push(event);
    try {
      await this.#options.events.append({ ...this.#options.scope, ...event });
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  #load(): Promise<void> {
    this.#loaded ??= this.#options.events
      .list(this.#options.scope)
      .then((events) => {
        this.#events.unshift(...events);
      })
      .catch((error: unknown) => {
        this.#loaded = undefined;
        throw error;
      });
    return this.#loaded;
  }
}
