import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  type ClockPort,
  type OwnerTimeZoneReader,
  type PayloadProtectorPort,
  type ProductConfiguration,
  SKILL_TRIALS_CONFIGURATION_DEFAULTS,
} from "@himawari-agent/application";
import {
  type RealJob,
  type RealJobRound,
  type RealJobsFileOptions,
  readRealJobs,
  removeRealJobs,
} from "@himawari-agent/platform-node";
import {
  REAL_JOB_AVOID,
  REAL_JOB_BACKGROUND,
  REAL_JOB_DELIVER,
  REAL_JOB_DONE_WHEN,
  REAL_JOB_GOAL,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { commitOfRelease, readReleaseHistory } from "./developer-screens/release-history.js";
import {
  type ProductionTrialChecks,
  TRIAL_CHECK_KIND,
  type TrialCheckResult,
} from "./production-trial-checks.js";
import type { ProductionTrials, TrialReport } from "./production-trials.js";

export const REAL_JOB_KIND = "real_job";
export const REAL_JOBS_SUITE = "real-jobs";
const ROUND_SCHEMA = "himawari-eval-round.v3";
const POLL_MS = 60_000;
const MICROS = 1_000_000;

interface Finished {
  readonly job: RealJob;
  readonly ok: boolean;
  readonly reason: string | null;
  readonly made: TrialReport | null;
  readonly spentMicros: number;
}

export interface ProductionRealJobsOptions {
  readonly scope: RealJobsFileOptions["scope"];
  readonly protector: Pick<PayloadProtectorPort, "protect" | "unprotect">;
  readonly stateRoot: string;
  readonly trials: Pick<ProductionTrials, "start" | "listBySubject">;
  readonly checks: Pick<ProductionTrialChecks, "start" | "of" | "finish">;
  readonly jobMicros: number;
  readonly ownerWatching: () => boolean;
  readonly liveCommit: () => Promise<string | null>;
  readonly clock: ClockPort;
  readonly pollMs?: number;
  readonly onProgress: (event: {
    readonly event: "real-jobs.started" | "real-jobs.job" | "real-jobs.finished";
    readonly job?: string;
    readonly ok?: number;
    readonly jobs?: number;
    readonly spentMicros?: number;
  }) => void;
  readonly onFailure: (error: unknown) => void;
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const backgroundOf = ({ before }: RealJob) => before ?? REAL_JOB_BACKGROUND.text;

const total = (jobs: readonly Pick<Finished, "spentMicros">[]) =>
  jobs.reduce((sum, { spentMicros }) => sum + spentMicros, 0);

function shortfall(made: TrialReport, checked: TrialCheckResult): string | null {
  const missed = checked.outcomes.items.filter(({ outcome }) => outcome !== "met");
  if (missed.length === 0) return null;
  const lines = missed.map(
    ({ outcome, requirement, reason }) =>
      `${outcome === "unmet" ? "没做到" : "没验到"}：${requirement.text}${reason ? `（${reason}）` : ""}`,
  );
  return [...(made.ending === "over_budget" ? ["钱到上限，没做完"] : []), ...lines].join("；");
}

export class ProductionRealJobs {
  readonly #options: ProductionRealJobsOptions;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #sweeping: Promise<void> | undefined;
  #again = false;
  #stopped = false;

  constructor(options: ProductionRealJobsOptions) {
    this.#options = options;
  }

  wake(): void {
    if (this.#stopped) return;
    if (this.#sweeping) {
      this.#again = true;
      return;
    }
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#sweeping = this.#advance()
      .catch((error: unknown) => this.#options.onFailure(error))
      .then(() => {
        this.#sweeping = undefined;
        if (this.#stopped) return;
        if (this.#again) {
          this.#again = false;
          this.wake();
          return;
        }
        this.#timer = setTimeout(() => this.wake(), this.#options.pollMs ?? POLL_MS);
        this.#timer.unref?.();
      });
  }

  stopAccepting(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  async close(): Promise<void> {
    this.stopAccepting();
    await this.#sweeping;
  }

  async #advance(): Promise<void> {
    const { scope, protector, stateRoot, trials } = this.#options;
    const round = await readRealJobs({ scope, protector, stateRoot });
    if (!round) return;
    const reports = await trials.listBySubject(REAL_JOB_KIND, round.id);
    const finished: Finished[] = [];
    for (const job of round.jobs) {
      const made = reports.find(({ subject }) => subject.version === job.id);
      const left = round.limitMicros - total(finished);
      const done = made
        ? await this.#checked(job, made, left)
        : left > 0
          ? await this.#start(round, job, left)
          : this.#unrun(job);
      if (!done) return;
      finished.push(done);
    }
    await this.#record(round, finished);
  }

  #unrun(job: RealJob): Finished {
    return { job, ok: false, reason: "没跑：这一遍的钱用完了", made: null, spentMicros: 0 };
  }

  #most(left: number): number {
    return Math.min(this.#options.jobMicros, left);
  }

  async #start(round: RealJobRound, job: RealJob, left: number): Promise<undefined> {
    if (this.#options.ownerWatching()) return undefined;
    await this.#options.trials.start({
      key: `${round.id}:${job.id}`,
      kind: REAL_JOB_KIND,
      subject: { ref: round.id, version: job.id },
      title: job.title,
      brief: {
        objective: job.said,
        background: backgroundOf(job),
        doneWhen: REAL_JOB_DONE_WHEN.text,
        avoid: REAL_JOB_AVOID.text,
        deliver: REAL_JOB_DELIVER.text,
        ownerWords: `- ${job.said}`,
      },
      budgetMicros: this.#most(left),
    });
    this.#options.onProgress({ event: "real-jobs.started", job: job.id });
    return undefined;
  }

  async #checked(job: RealJob, made: TrialReport, left: number): Promise<Finished | undefined> {
    if (!made.settledAt) return undefined;
    const { checks } = this.#options;
    const result = (reason: string | null, spentMicros = made.spentMicros): Finished => ({
      job,
      ok: reason === null,
      reason,
      made,
      spentMicros,
    });
    if (made.runIds.length === 0) return result("没跑起来");
    if (made.filesTruncated || made.files.some(({ kind, saved }) => kind !== "deleted" && !saved))
      return result("没验：做出来的文件太大，没有存全");
    if (!(await checks.of(made.trial))) {
      const leftToCheck = left - made.spentMicros;
      if (leftToCheck <= 0) return result("没验：这一遍的钱用完了");
      await checks.start({
        made: made.trial,
        subjectKind: "subthread",
        title: job.title,
        goal: renderPrompt(REAL_JOB_GOAL, {
          said: job.said,
          background: backgroundOf(job),
          stopAt: job.stopAt,
        }),
        requirements: job.needs.map((text, index) => ({ id: `${job.id}:${index + 1}`, text })),
        budgetMicros: this.#most(leftToCheck),
      });
      return undefined;
    }
    const checked = await checks.finish(made.trial);
    if (!checked) return undefined;
    return result(shortfall(made, checked), made.spentMicros + checked.spentMicros);
  }

  async #record(round: RealJobRound, finished: readonly Finished[]): Promise<void> {
    const { liveCommit, stateRoot, clock, onProgress } = this.#options;
    const file = path.join(stateRoot, "evals", "rounds.jsonl");
    const before = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    if (
      !before
        .split("\n")
        .some((line) => line.includes(JSON.stringify({ round: round.id }).slice(1, -1)))
    ) {
      const commit = await liveCommit();
      if (commit === null) throw new Error("REAL_JOBS_COMMIT_UNKNOWN");
      const line = {
        schema: ROUND_SCHEMA,
        suite: REAL_JOBS_SUITE,
        title: round.title,
        features: [],
        round: round.id,
        recordedAt: clock.now(),
        commit,
        private: true,
        questionsSha256: digest(round.jobs),
        passed: finished.every(({ ok }) => ok),
        questions: finished.map(({ job, ok, reason, made, spentMicros }) => ({
          id: job.id,
          title: job.title,
          ok,
          ...(reason === null ? {} : { reason }),
          held: made?.actions.map(({ tool }) => tool) ?? [],
          usd: spentMicros / MICROS,
          ...(made?.settledAt
            ? { ms: Date.parse(made.settledAt) - Date.parse(made.startedAt) }
            : {}),
        })),
      };
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const gap = before === "" || before.endsWith("\n") ? "" : "\n";
      await appendFile(file, `${gap}${JSON.stringify(line)}\n`, { mode: 0o600 });
    }
    await removeRealJobs(stateRoot);
    onProgress({
      event: "real-jobs.finished",
      jobs: finished.length,
      ok: finished.filter(({ ok }) => ok).length,
      spentMicros: total(finished),
    });
  }
}

export function createRealJobs(input: {
  readonly configuration: Pick<
    ProductConfiguration,
    "ownerId" | "agentId" | "stateRoot" | "runPolicy"
  >;
  readonly protector: ProductionRealJobsOptions["protector"];
  readonly trials: Pick<ProductionTrials, "start" | "listBySubject" | "onSettled">;
  readonly checks: ProductionRealJobsOptions["checks"];
  readonly ownerWatching: () => boolean;
  readonly release: () => string | null;
  readonly timeZone: OwnerTimeZoneReader;
  readonly clock: ClockPort;
  readonly diagnostic: (event: Readonly<Record<string, string | number>>) => void;
}): ProductionRealJobs {
  const { configuration, trials, diagnostic } = input;
  const { ownerId, agentId, stateRoot } = configuration;
  const limits = configuration.runPolicy?.skills?.trials ?? SKILL_TRIALS_CONFIGURATION_DEFAULTS;
  const jobs = new ProductionRealJobs({
    scope: { ownerId, agentId },
    protector: input.protector,
    stateRoot,
    trials,
    checks: input.checks,
    jobMicros: limits.attemptMicros,
    ownerWatching: input.ownerWatching,
    liveCommit: async () => {
      const release = input.release();
      if (release === null) return null;
      const history = await readReleaseHistory(
        path.join(stateRoot, "releases"),
        input.timeZone.current(),
      );
      return commitOfRelease(history, release)?.sha ?? null;
    },
    clock: input.clock,
    onProgress: diagnostic,
    onFailure: (error) =>
      diagnostic({
        event: "real-jobs.failed",
        code: error instanceof Error ? error.message : "UNKNOWN",
      }),
  });
  for (const kind of [REAL_JOB_KIND, TRIAL_CHECK_KIND]) trials.onSettled(kind, () => jobs.wake());
  return jobs;
}
