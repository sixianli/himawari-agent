import { createHash } from "node:crypto";
import {
  type ActionLedgerStorePort,
  ApplicationPortError,
  type CheckOutcome,
  type ClockPort,
  type JsonObject,
  nextSkillTrialSteps,
  type OwnerRuleScope,
  type OwnerSkillSource,
  type OwnerSkillVersion,
  type OwnerTimeZoneReader,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type SkillTrial,
  type SkillTrialArm,
  type SkillTrialAttempt,
  type SkillTrialJudgement,
  type SkillTrialSelection,
  type SkillTrialSettledState,
  type SkillTrialState,
  type SkillTrialStorePort,
  type SkillTrialVerdict,
} from "@himawari-agent/application";
import { localDay, localDayStart } from "@himawari-agent/memory-engine";
import {
  SKILL_TRIAL_AVOID,
  SKILL_TRIAL_DONE_WHEN,
  SKILL_TRIAL_OWNER_WORDS,
} from "@himawari-agent/prompt-catalog";
import { putPayloadOnce } from "./payload-once.js";
import {
  type ProductionSkillBook,
  parseSkillEvidence,
  type SkillState,
} from "./production-skill-book.js";
import { type ProductionTrialChecks, TRIAL_CHECK_KIND } from "./production-trial-checks.js";
import {
  type ProductionTrials,
  TrialError,
  type TrialReport,
  trialThreadsOf,
} from "./production-trials.js";
import {
  decodeSkillFiles,
  encodeSkillFiles,
  type SkillFile,
  skillDigest,
  utf8Text,
} from "./skill-package.js";
import {
  SKILL_READING_KIND,
  type SkillReadingResult,
  type SkillReadingTest,
  skillReadingKeys,
} from "./skill-reading-test.js";
import type { SkillTrialTaskPlan } from "./skill-trial-plan.js";
import {
  SKILL_PLANNING_KIND,
  type SkillTrialPlanner,
  skillPlanningKey,
} from "./skill-trial-planner.js";
import { trialAnswerRef } from "./trial-answers.js";

export const SKILL_TRIAL_KIND = "skill_trial";
const SWEEP_AFTER_FAILURE_MS = 60_000;
const KEPT_FILES_BYTES = 2 * 1024 * 1024;

export interface SkillTrialLimits {
  readonly attemptMicros: number;
  readonly dailyMicros: number;
}

export interface SkillTrialDossierTask {
  readonly id: string;
  readonly objective: string;
  readonly materials: string;
  readonly deliver: string;
  readonly checks: readonly {
    readonly id: string;
    readonly text: string;
    readonly quote: string;
  }[];
}

export interface SkillTrialDossier {
  readonly title: string;
  readonly tasks: readonly SkillTrialDossierTask[];
  readonly ownTasks: number;
  readonly readFor: readonly string[];
  readonly notFor: readonly string[];
  readonly base: string | null;
}

export interface SkillTrialGradeContent {
  readonly ending: TrialReport["ending"];
  readonly skillRead: boolean;
  readonly returned: JsonObject | null;
  readonly checks: Readonly<
    Record<string, { readonly outcome: CheckOutcome; readonly reason: string }>
  >;
  readonly files: readonly {
    readonly path: string;
    readonly change: string;
    readonly sizeBytes: number;
  }[];
  readonly contents: string | null;
}

export interface SkillTrialResult {
  readonly compared: boolean;
  readonly verdict: SkillTrialVerdict | "stopped";
  readonly checks: readonly (SkillTrialJudgement["checks"][number] & { readonly text: string })[];
  readonly reading: SkillReadingResult | null;
  readonly untried?: string;
}

interface SkillTrialPlanned {
  readonly dossier: SkillTrialDossier | null;
  readonly untried: string | null;
}

export interface OpenSkillTrialInput {
  readonly key: string;
  readonly name: string;
  readonly title: string;
  readonly source: OwnerSkillSource;
  readonly plan: SkillTrialTaskPlan | null;
  readonly base: readonly SkillFile[] | null;
  readonly baseVersion: number | null;
  readonly contentRef: string;
  readonly digest: string;
  readonly evidenceRef: string;
  readonly runId: string;
  readonly toolCallId: string;
}

export interface KeptSkill {
  readonly skill: string;
  readonly id: string;
  readonly before: SkillState | null;
  readonly after: SkillState;
}

export interface SavedSkillVersion {
  readonly name: string;
  readonly runId: string;
  readonly toolCallId: string;
}

export interface ShownSkillTrial {
  readonly state: Exclude<SkillTrialState, "stopped">;
  readonly checks: readonly {
    readonly text: string;
    readonly candidate: number | null;
    readonly baseline: number;
    readonly tasks: number;
  }[];
}

export interface ShownSkillTrialMade {
  readonly conclusion: string | null;
  readonly files: readonly {
    readonly path: string;
    readonly text: string | null;
    readonly sizeBytes: number;
  }[];
  readonly checks: readonly {
    readonly text: string;
    readonly outcome: CheckOutcome;
    readonly reason: string;
  }[];
}

export interface ShownSkillTrialTask {
  readonly objective: string;
  readonly candidate: ShownSkillTrialMade | null;
  readonly baseline: ShownSkillTrialMade | null;
}

export interface SkillTrialOutcome {
  readonly trial: SkillTrial;
  readonly title: string;
  readonly state: SkillTrialSettledState;
  readonly result: SkillTrialResult;
}

export interface SkillTrialAsk extends SkillTrialOutcome {
  readonly files: readonly SkillFile[];
}

export interface ProductionSkillTrialsOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly store: SkillTrialStorePort;
  readonly trials: Pick<ProductionTrials, "start" | "listBySubject" | "fileContent" | "stop">;
  readonly checks: Pick<ProductionTrialChecks, "start" | "of" | "finish">;
  readonly reading: Pick<SkillReadingTest, "next" | "spending">;
  readonly planner: Pick<SkillTrialPlanner, "next" | "spending">;
  readonly book: Pick<ProductionSkillBook, "find" | "save" | "savedInRuns" | "evidence">;
  readonly ledger: Pick<ActionLedgerStorePort, "record" | "settle">;
  readonly threadOf: (runId: string) => Promise<string | null | undefined>;
  readonly onKept: (threadId: string) => void;
  readonly ledgerRow: {
    readonly tool: string;
    readonly capabilityRef: string;
    readonly detail: (title: string) => Parameters<ActionLedgerStorePort["record"]>[0]["detail"];
  };
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly timeZone: OwnerTimeZoneReader;
  readonly clock: ClockPort;
  readonly limits: SkillTrialLimits;
  readonly report: (outcomes: readonly SkillTrialOutcome[]) => Promise<void>;
  readonly ask: (request: SkillTrialAsk) => Promise<void>;
  readonly onFailure: (error: unknown) => void;
}

const STATES = {
  better: "better",
  "not-better": "not_better",
  "not-needed": "not_needed",
  undecided: "undecided",
} as const satisfies Record<SkillTrialVerdict, SkillTrialSettledState>;

const OUTCOMES = { met: "passed", unmet: "failed", unchecked: "unverified" } as const;

export const skillTrialIdOf = (key: string) => `skill-trial:${key}`;
const attemptVersion = (taskId: string, arm: SkillTrialArm) => `${arm}:${taskId}`;
const attemptKey = (trialId: string, version: string) => `${trialId}:${version}`;
const taskPrefix = (trialId: string) => `${trialId}/`;
const READING_TASK = "reading";
const PLANNING_TASK = "planning";
const STAGE_TASKS: readonly string[] = [READING_TASK, PLANNING_TASK];

class DailyBudgetSpent extends Error {}

const hashed = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

const reserved = (report: TrialReport, attemptMicros: number, since: string) => {
  if (report.settledAt === null) return Math.max(report.spentMicros, attemptMicros);
  return report.settledAt >= since ? report.spentMicros : 0;
};

const ownTasksOf = (id: string, plan: SkillTrialTaskPlan): readonly SkillTrialDossierTask[] =>
  plan.tasks.map((task) => ({
    ...task,
    id: `${taskPrefix(id)}${task.id}`,
    checks: plan.checks.map((check) => ({ ...check, id: `${taskPrefix(id)}${check.id}` })),
  }));

const isWhole = ({ kind, saved }: TrialReport["files"][number]) => kind === "deleted" || saved;

export class ProductionSkillTrials {
  readonly #options: ProductionSkillTrialsOptions;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #sweeping: Promise<void> | undefined;
  #again = false;
  #stopped = false;
  readonly #leaving = new Set<string>();

  constructor(options: ProductionSkillTrialsOptions) {
    this.#options = options;
  }

  get #scope() {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
  }

  async open(input: OpenSkillTrialInput): Promise<SkillTrial> {
    const { store } = this.#options;
    const id = skillTrialIdOf(input.key);
    const known = await store.read({ ...this.#scope, id });
    if (known) return known;
    const earlier = await store.list({ ...this.#scope, name: input.name, state: null });
    for (const trial of earlier) if (trial.state === "running") await this.#stop(trial);
    const own = input.plan ? ownTasksOf(id, input.plan) : [];
    const redone = await this.#earlierTasks(earlier);
    const dossier: SkillTrialDossier = {
      title: input.title,
      tasks: [...own, ...redone],
      ownTasks: own.length,
      readFor: input.plan?.readFor ?? [],
      notFor: input.plan?.notFor ?? [],
      base: input.base === null ? null : encodeSkillFiles(input.base),
    };
    const planRef = `skill-trial-plan:${input.key}`;
    await this.#put(planRef, dossier);
    const trial = await store.open({
      ...this.#scope,
      id,
      name: input.name,
      source: input.source,
      baseVersion: input.baseVersion,
      contentRef: input.contentRef,
      digest: input.digest,
      planRef,
      evidenceRef: input.evidenceRef,
      runId: input.runId,
      toolCallId: input.toolCallId,
      now: this.#options.clock.now(),
    });
    this.wake();
    return trial;
  }

  async #earlierTasks(earlier: readonly SkillTrial[]): Promise<readonly SkillTrialDossierTask[]> {
    const tasks: SkillTrialDossierTask[] = [];
    for (const trial of earlier) {
      if (trial.state !== "better") continue;
      const dossier = await this.#dossier(trial);
      if (dossier) tasks.push(...dossier.tasks.slice(0, dossier.ownTasks));
    }
    return tasks;
  }

  async #dossier(trial: SkillTrial): Promise<SkillTrialDossier | undefined> {
    const opened = await this.#get<SkillTrialDossier>(trial.planRef);
    if (!opened || opened.ownTasks > 0) return opened;
    return (await this.#planned(trial))?.dossier ?? opened;
  }

  async #planned(trial: SkillTrial): Promise<SkillTrialPlanned | undefined> {
    const grade = (await this.#options.store.grades({ ...this.#scope, id: trial.id })).find(
      ({ taskId }) => taskId === PLANNING_TASK,
    );
    return grade && this.#get<SkillTrialPlanned>(grade.gradeRef);
  }

  async files(id: string): Promise<readonly SkillFile[] | undefined> {
    const trial = await this.#options.store.read({ ...this.#scope, id });
    return trial && this.#files(trial.contentRef);
  }

  async kept(id: string): Promise<KeptSkill | undefined> {
    const { book, store } = this.#options;
    const trial = await store.read({ ...this.#scope, id });
    const saved = trial && (await this.#savedVersion(trial));
    if (!saved) return undefined;
    const evidence = await book.evidence(saved);
    const before = evidence?.before ?? null;
    return {
      skill: trial.name,
      id: saved.skillId,
      before,
      after: { version: saved.version, enabled: before?.enabled ?? true },
    };
  }

  async approved(id: string): Promise<boolean> {
    const trial = await this.#options.store.read({ ...this.#scope, id });
    if (trial?.state !== "undecided" || trial.source !== "self_proposed") return false;
    const dossier = await this.#dossier(trial);
    if (!dossier) throw new Error("SKILL_TRIAL_PLAN_MISSING");
    return this.#keep(trial, dossier, await this.#files(trial.contentRef));
  }

  async #trialOf(version: SavedSkillVersion): Promise<SkillTrial | undefined> {
    const trials = await this.#options.store.list({
      ...this.#scope,
      name: version.name,
      state: null,
    });
    return trials.find(
      ({ runId, toolCallId, state }) =>
        runId === version.runId && toolCallId === version.toolCallId && state !== "stopped",
    );
  }

  async shown(version: SavedSkillVersion): Promise<ShownSkillTrial | null> {
    const trial = await this.#trialOf(version);
    if (!trial || trial.state === "stopped") return null;
    const result = trial.resultRef ? await this.#get<SkillTrialResult>(trial.resultRef) : undefined;
    return {
      state: trial.state,
      checks: (result?.checks ?? []).map(({ text, candidate, baseline, tasks }) => ({
        text,
        candidate: result?.compared ? candidate : null,
        baseline,
        tasks,
      })),
    };
  }

  async made(version: SavedSkillVersion): Promise<readonly ShownSkillTrialTask[]> {
    const trial = await this.#trialOf(version);
    const dossier = trial && (await this.#dossier(trial));
    if (!trial || !dossier) return [];
    const grades = await this.#grades(trial);
    return dossier.tasks
      .map((task) => {
        const side = (arm: SkillTrialArm): ShownSkillTrialMade | null => {
          const grade = grades.get(attemptVersion(task.id, arm));
          if (!grade) return null;
          const conclusion = grade.returned?.["conclusion"];
          const contents = grade.contents === null ? [] : decodeSkillFiles(grade.contents);
          return {
            conclusion: typeof conclusion === "string" ? conclusion : null,
            files: grade.files
              .filter(({ change }) => change !== "deleted")
              .map(({ path, sizeBytes }) => {
                const file = contents.find((content) => content.path === path);
                return { path, sizeBytes, text: file ? (utf8Text(file.bytes) ?? null) : null };
              }),
            checks: task.checks.map(({ id, text }) => {
              const { outcome, reason } = grade.checks[id] ?? { outcome: "unverified", reason: "" };
              return { text, outcome, reason };
            }),
          };
        };
        return {
          objective: task.objective,
          candidate: side("candidate"),
          baseline: side("baseline"),
        };
      })
      .filter(({ candidate, baseline }) => candidate !== null || baseline !== null);
  }

  async holding(deleted: {
    readonly runIds: readonly string[];
    readonly messageIds: readonly string[];
  }): Promise<SkillTrialSelection> {
    const runs = new Set(deleted.runIds);
    const messages = new Set(deleted.messageIds);
    const ids: string[] = [];
    const threadIds: string[] = [];
    const working: string[] = [];
    for (const trial of await this.#options.store.list({
      ...this.#scope,
      state: null,
      name: null,
    })) {
      const [stored, dossier] = await Promise.all([
        this.#text(trial.evidenceRef),
        this.#dossier(trial),
      ]);
      const quotes = stored === undefined ? [] : parseSkillEvidence(stored).quotes;
      if (
        !runs.has(trial.runId) &&
        !quotes.some(({ messageId }) => messages.has(messageId)) &&
        !dossier?.tasks.some(({ id }) => ids.some((chosen) => id.startsWith(taskPrefix(chosen))))
      )
        continue;
      ids.push(trial.id);
      const attempts = (dossier?.tasks ?? []).flatMap(({ id }) =>
        (["baseline", "candidate"] as const).map((arm) =>
          trialThreadsOf(SKILL_TRIAL_KIND, attemptKey(trial.id, attemptVersion(id, arm))),
        ),
      );
      const opened = [
        ...attempts,
        ...attempts.map(({ threadId }) => trialThreadsOf(TRIAL_CHECK_KIND, threadId)),
        ...skillReadingKeys(trial.id).map((key) => trialThreadsOf(SKILL_READING_KIND, key)),
        trialThreadsOf(SKILL_PLANNING_KIND, skillPlanningKey(trial.id)),
      ];
      working.push(...opened.map(({ threadId }) => threadId));
      threadIds.push(...opened.flatMap(({ threadId, benchId }) => [threadId, benchId]));
    }
    return { ids, threadIds, payloadRefs: working.map(trialAnswerRef) };
  }

  async letGo(ids: readonly string[]): Promise<void> {
    for (const id of ids) this.#leaving.add(id);
    try {
      await this.#sweeping;
      for (const id of ids) {
        const trial = await this.#options.store.read({ ...this.#scope, id });
        if (trial?.state === "running") await this.#stop(trial);
      }
    } finally {
      for (const id of ids) this.#leaving.delete(id);
    }
  }

  async #inUse(trial: SkillTrial): Promise<boolean> {
    const [saved, listing] = await Promise.all([
      this.#savedVersion(trial),
      this.#options.book.find(trial.name),
    ]);
    return saved !== undefined && listing?.enabled === true && listing.version === saved.version;
  }

  async #savedVersion(trial: SkillTrial): Promise<OwnerSkillVersion | undefined> {
    return (await this.#options.book.savedInRuns([trial.runId])).find(
      ({ toolCallId }) => toolCallId === trial.toolCallId,
    );
  }

  wake(): void {
    if (this.#stopped) return;
    if (this.#sweeping) {
      this.#again = true;
      return;
    }
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#sweeping = this.#sweep()
      .catch((error: unknown) => {
        this.#options.onFailure(error);
        return SWEEP_AFTER_FAILURE_MS;
      })
      .then((next) => {
        this.#sweeping = undefined;
        if (this.#stopped) return;
        if (this.#again) {
          this.#again = false;
          this.wake();
        } else if (next !== undefined) {
          this.#timer = setTimeout(() => this.wake(), next);
          this.#timer.unref?.();
        }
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

  async #sweep(): Promise<number | undefined> {
    const running = await this.#options.store.list({
      ...this.#scope,
      state: "running",
      name: null,
    });
    let next: number | undefined;
    for (const trial of running) {
      if (this.#stopped) return undefined;
      if (this.#leaving.has(trial.id)) continue;
      try {
        await this.#advance(trial);
      } catch (error) {
        if (error instanceof DailyBudgetSpent) return this.#untilTomorrow();
        if (error instanceof TrialError && error.code === "TRIAL_INPUT_INVALID") {
          this.#options.onFailure(error);
          await this.#stop(trial);
          continue;
        }
        this.#options.onFailure(error);
        next = SWEEP_AFTER_FAILURE_MS;
      }
    }
    return next;
  }

  async #advance(trial: SkillTrial): Promise<void> {
    const dossier = await this.#dossier(trial);
    if (!dossier) throw new Error("SKILL_TRIAL_PLAN_MISSING");
    if (trial.source !== "self_proposed" && !(await this.#inUse(trial))) return this.#stop(trial);
    if (dossier.ownTasks === 0) return this.#plan(trial, dossier);
    const reports = await this.#options.trials.listBySubject(SKILL_TRIAL_KIND, trial.id);
    const grades = await this.#grades(trial);
    const attempts = dossier.tasks.flatMap(({ id: taskId }) =>
      (["baseline", "candidate"] as const).flatMap((arm): readonly SkillTrialAttempt[] => {
        const version = attemptVersion(taskId, arm);
        const report = reports.find(({ subject }) => subject.version === version);
        const grade = grades.get(version);
        if (!report && !grade) return [];
        return [
          {
            taskId,
            arm,
            ending: grade?.ending ?? (report?.settledAt ? report.ending : null),
            outcomes: grade
              ? Object.fromEntries(
                  Object.entries(grade.checks).map(([check, { outcome }]) => [check, outcome]),
                )
              : null,
          },
        ];
      }),
    );
    const steps = nextSkillTrialSteps(
      dossier.tasks.map(({ id, checks }) => ({ id, checkIds: checks.map((check) => check.id) })),
      attempts,
    );
    let graded = false;
    for (const step of steps) {
      if (step.kind === "settle") return this.#conclude(trial, dossier, step.judgement);
      if (step.kind === "wait") continue;
      const task = dossier.tasks.find(({ id }) => id === step.taskId);
      if (!task) throw new Error("SKILL_TRIAL_TASK_MISSING");
      if (step.kind === "run") await this.#attempt(trial, dossier, task, step.arm);
      else {
        const version = attemptVersion(step.taskId, step.arm);
        const report = reports.find(({ subject }) => subject.version === version);
        if (report && (await this.#grade(trial, dossier, task, step.arm, report))) graded = true;
      }
    }
    if (graded) this.#again = true;
  }

  async #plan(trial: SkillTrial, opened: SkillTrialDossier): Promise<void> {
    const planned = await this.#planned(trial);
    if (planned)
      return this.#settle(trial, opened, "undecided", {
        verdict: "undecided",
        compared: false,
        checks: [],
        reading: null,
        untried: planned.untried ?? "",
      });
    const step = await this.#options.planner.next({
      trialId: trial.id,
      name: trial.name,
      title: opened.title,
      files: await this.#files(trial.contentRef),
      budgetMicros: this.#options.limits.attemptMicros,
      withinBudget: () => this.#withinToday(),
    });
    if (step.kind === "wait") return;
    const { plan } = step.planned;
    const own = plan ? ownTasksOf(trial.id, plan) : [];
    const made: SkillTrialPlanned = plan
      ? {
          untried: null,
          dossier: {
            ...opened,
            tasks: [...own, ...opened.tasks],
            ownTasks: own.length,
            readFor: plan.readFor,
            notFor: plan.notFor,
          },
        }
      : { untried: step.planned.untried, dossier: null };
    await this.#payStage(trial, PLANNING_TASK, made, step.spentMicros);
    this.#again = true;
  }

  async #attempt(
    trial: SkillTrial,
    dossier: SkillTrialDossier,
    task: SkillTrialDossierTask,
    arm: SkillTrialArm,
  ): Promise<void> {
    await this.#withinToday();
    const candidate = arm === "candidate" ? await this.#files(trial.contentRef) : null;
    const base = dossier.base === null ? null : decodeSkillFiles(dossier.base);
    await this.#options.trials.start({
      key: attemptKey(trial.id, attemptVersion(task.id, arm)),
      kind: SKILL_TRIAL_KIND,
      subject: { ref: trial.id, version: attemptVersion(task.id, arm) },
      title: dossier.title,
      brief: {
        objective: task.objective,
        background: task.materials,
        doneWhen: SKILL_TRIAL_DONE_WHEN.text,
        avoid: SKILL_TRIAL_AVOID.text,
        deliver: task.deliver,
        ownerWords: SKILL_TRIAL_OWNER_WORDS.text,
      },
      budgetMicros: this.#options.limits.attemptMicros,
      skill: { name: trial.name, files: candidate ?? base },
    });
  }

  async #grade(
    trial: SkillTrial,
    dossier: SkillTrialDossier,
    task: SkillTrialDossierTask,
    arm: SkillTrialArm,
    made: TrialReport,
  ): Promise<boolean> {
    const { checks, store } = this.#options;
    const checkable = made.runIds.length > 0 && made.files.every(isWhole) && !made.filesTruncated;
    let outcomes: Awaited<ReturnType<typeof checks.finish>>;
    if (checkable) {
      const checking = await checks.of(made.trial);
      if (!checking) {
        await this.#withinToday();
        await checks.start({
          made: made.trial,
          subjectKind: "skill_trial",
          title: dossier.title,
          goal: [task.objective, task.materials, task.deliver].join("\n\n"),
          requirements: task.checks.map(({ id, text }) => ({ id, text })),
          budgetMicros: this.#options.limits.attemptMicros,
          hiddenSkill: trial.name,
        });
        return false;
      }
      outcomes = await checks.finish(made.trial);
      if (!outcomes) return false;
    }
    const content: SkillTrialGradeContent = {
      ending: made.ending,
      skillRead: made.skill?.read ?? false,
      returned: made.returned,
      checks: Object.fromEntries(
        task.checks.map(({ id }) => {
          const item = outcomes?.outcomes.items.find(({ requirement }) => requirement.id === id);
          return [
            id,
            { outcome: OUTCOMES[item?.outcome ?? "unchecked"], reason: item?.reason ?? "" },
          ];
        }),
      ),
      files: made.files.map(({ path, kind, sizeBytes }) => ({ path, change: kind, sizeBytes })),
      contents: await this.#contents(made),
    };
    const version = attemptVersion(task.id, arm);
    const gradeRef = `skill-trial-grade:${hashed(`${trial.id}:${version}`)}`;
    await this.#put(gradeRef, content);
    await store.grade({
      ...this.#scope,
      id: trial.id,
      taskId: task.id,
      arm,
      gradeRef,
      spentMicros: made.spentMicros + (outcomes?.spentMicros ?? 0),
      now: this.#options.clock.now(),
    });
    return true;
  }

  async #contents(made: TrialReport): Promise<string | null> {
    const saved = made.files.filter(({ kind, saved: stored }) => kind !== "deleted" && stored);
    const total = saved.reduce((sum, { sizeBytes }) => sum + sizeBytes, 0);
    if (saved.length === 0 || total > KEPT_FILES_BYTES) return null;
    const files: SkillFile[] = [];
    for (const { path } of saved) {
      const bytes = await this.#options.trials.fileContent(made.trial, path);
      if (bytes) files.push({ path, bytes });
    }
    return encodeSkillFiles(files);
  }

  async #conclude(
    trial: SkillTrial,
    dossier: SkillTrialDossier,
    judgement: SkillTrialJudgement,
  ): Promise<void> {
    let reading: SkillReadingResult | null = null;
    let files = await this.#files(trial.contentRef);
    if (judgement.verdict === "better") {
      const step = await this.#options.reading.next({
        trialId: trial.id,
        name: trial.name,
        title: dossier.title,
        files,
        readFor: dossier.readFor,
        notFor: dossier.notFor,
        mayRewrite: trial.source === "self_proposed",
        budgetMicros: this.#options.limits.attemptMicros,
        withinBudget: () => this.#withinToday(),
      });
      if (step.kind === "wait") return;
      reading = step.result;
      files = step.files;
      await this.#payStage(trial, READING_TASK, reading, step.spentMicros);
    }
    const passed = judgement.verdict === "better" && reading?.passes === true;
    const state =
      judgement.verdict === "better" && !passed ? "not_read" : STATES[judgement.verdict];
    const kept =
      passed && trial.source === "self_proposed" ? await this.#keep(trial, dossier, files) : true;
    const texts = new Map(
      dossier.tasks.flatMap(({ checks }) => checks.map(({ id, text }) => [id, text] as const)),
    );
    await this.#settle(trial, dossier, kept ? state : "stopped", {
      verdict: kept ? judgement.verdict : "stopped",
      compared: [...(await this.#grades(trial)).keys()].some((version) =>
        version.startsWith(attemptVersion("", "candidate")),
      ),
      checks: judgement.checks.map((check) => ({ ...check, text: texts.get(check.id) ?? "" })),
      reading,
    });
  }

  async #keep(
    trial: SkillTrial,
    dossier: SkillTrialDossier,
    files: readonly SkillFile[],
  ): Promise<boolean> {
    const { book, clock } = this.#options;
    const stored = await this.#text(trial.evidenceRef);
    const evidence = stored === undefined ? undefined : parseSkillEvidence(stored);
    if (!evidence) throw new Error("SKILL_TRIAL_EVIDENCE_MISSING");
    const already = await this.#savedVersion(trial);
    const listing = await book.find(trial.name);
    if (!already) {
      if (
        (listing?.version ?? null) !== (evidence.before?.version ?? null) ||
        (listing?.enabled ?? null) !== (evidence.before?.enabled ?? null)
      )
        return false;
      const digest = skillDigest(files);
      const rewritten = `skill-content:${hashed(trial.id)}:${digest.slice(0, 16)}`;
      const contentRef = digest === trial.digest ? trial.contentRef : rewritten;
      if (contentRef === rewritten) await this.#putText(contentRef, encodeSkillFiles(files));
      try {
        await book.save({
          id: listing?.skill?.id ?? `skill:${hashed(trial.id)}`,
          name: trial.name,
          expectedRevision: listing?.skill?.revision ?? null,
          contentRef,
          digest,
          source: trial.source,
          evidenceRef: trial.evidenceRef,
          runId: trial.runId,
          toolCallId: trial.toolCallId,
          now: clock.now(),
        });
      } catch (error) {
        if (error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.CONFLICT)
          return false;
        throw error;
      }
    }
    await this.#record(trial, dossier);
    const threadId = await this.#options.threadOf(trial.runId);
    if (threadId) this.#options.onKept(threadId);
    return true;
  }

  async #payStage(
    trial: SkillTrial,
    taskId: string,
    made: SkillReadingResult | SkillTrialPlanned,
    spentMicros: number,
  ): Promise<void> {
    const gradeRef = `skill-trial-grade:${hashed(`${trial.id}:${taskId}`)}`;
    await this.#put(gradeRef, made);
    await this.#options.store.grade({
      ...this.#scope,
      id: trial.id,
      taskId,
      arm: "candidate",
      gradeRef,
      spentMicros,
      now: this.#options.clock.now(),
    });
  }

  async #record(trial: SkillTrial, dossier: SkillTrialDossier): Promise<void> {
    const { ledger, ledgerRow, threadOf, clock } = this.#options;
    const threadId = await threadOf(trial.runId);
    if (!threadId) throw new Error("SKILL_TRIAL_THREAD_MISSING");
    const at = clock.now();
    await ledger.record({
      ...this.#scope,
      id: `skill-kept:${hashed(trial.id)}`,
      runId: trial.runId,
      toolCallId: trial.toolCallId,
      step: null,
      threadId,
      tool: ledgerRow.tool,
      capabilityRef: ledgerRow.capabilityRef,
      detail: ledgerRow.detail(dossier.title),
      title: null,
      preview: null,
      undo: "program",
      createdAt: at,
      state: "started",
      basis: "policy",
      basisRef: null,
      holdUntil: null,
    });
    await ledger.settle({
      ...this.#scope,
      runId: trial.runId,
      toolCallId: trial.toolCallId,
      state: "done",
      errorCode: null,
      at,
    });
  }

  async #stop(trial: SkillTrial): Promise<void> {
    const reports = await this.#options.trials.listBySubject(SKILL_TRIAL_KIND, trial.id);
    for (const report of reports) {
      if (!report.settledAt) await this.#options.trials.stop(report.trial);
      const checking = await this.#options.checks.of(report.trial);
      if (checking && !checking.settledAt) await this.#options.trials.stop(checking.trial);
    }
    for (const asked of [
      ...(await this.#options.planner.spending(trial.id)),
      ...(await this.#options.reading.spending(trial.id)),
    ])
      if (!asked.settledAt) await this.#options.trials.stop(asked.trial);
    const dossier = await this.#dossier(trial);
    await this.#settle(trial, dossier, "stopped", {
      verdict: "stopped",
      compared: false,
      checks: [],
      reading: null,
    });
  }

  async #settle(
    trial: SkillTrial,
    dossier: SkillTrialDossier | undefined,
    state: SkillTrialSettledState,
    result: SkillTrialResult,
  ): Promise<void> {
    const resultRef = `skill-trial-result:${hashed(trial.id)}`;
    await this.#put(resultRef, result);
    const outcome = { trial, title: dossier?.title ?? trial.name, state, result };
    if (state !== "stopped" && trial.source === "owner_asked")
      await this.#options.report([outcome]);
    if (trial.source === "imported") await this.#reportImport(outcome);
    if (state === "undecided" && trial.source === "self_proposed")
      await this.#options.ask({ ...outcome, files: await this.#files(trial.contentRef) });
    await this.#options.store.settle({
      ...this.#scope,
      id: trial.id,
      state,
      resultRef,
      now: this.#options.clock.now(),
    });
  }

  async #reportImport(last: SkillTrialOutcome): Promise<void> {
    const others = (
      await this.#options.store.list({ ...this.#scope, name: null, state: null })
    ).filter(({ id, runId }) => runId === last.trial.runId && id !== last.trial.id);
    if (others.some(({ state }) => state === "running")) return;
    const outcomes = await Promise.all(
      others.map(async (trial): Promise<SkillTrialOutcome | undefined> => {
        const result = trial.resultRef && (await this.#get<SkillTrialResult>(trial.resultRef));
        if (!result || trial.state === "running") return undefined;
        const title = (await this.#dossier(trial))?.title ?? trial.name;
        return { trial, title, state: trial.state, result };
      }),
    );
    const settled = [...outcomes, last].filter(
      (outcome) => outcome !== undefined && outcome.state !== "stopped",
    ) as SkillTrialOutcome[];
    if (settled.length > 0) await this.#options.report(settled);
  }

  async #grades(trial: SkillTrial): Promise<ReadonlyMap<string, SkillTrialGradeContent>> {
    const grades = new Map<string, SkillTrialGradeContent>();
    for (const { taskId, arm, gradeRef } of await this.#options.store.grades({
      ...this.#scope,
      id: trial.id,
    })) {
      if (STAGE_TASKS.includes(taskId)) continue;
      const content = await this.#get<SkillTrialGradeContent>(gradeRef);
      if (!content) throw new Error("SKILL_TRIAL_GRADE_MISSING");
      grades.set(attemptVersion(taskId, arm), content);
    }
    return grades;
  }

  #dayStart(): string {
    const now = this.#options.clock.now();
    const zone = this.#options.timeZone.current();
    return localDayStart(localDay(now, this.#options.timeZone), zone) ?? now;
  }

  #untilTomorrow(): number {
    const tomorrow = Date.parse(this.#dayStart()) + 25 * 3_600_000;
    return Math.min(3_600_000, Math.max(60_000, tomorrow - Date.parse(this.#options.clock.now())));
  }

  async #withinToday(): Promise<void> {
    const { store, trials, checks, reading, planner, limits } = this.#options;
    const since = this.#dayStart();
    let committed = await store.spentMicros({ ...this.#scope, since });
    for (const trial of await store.list({ ...this.#scope, state: "running", name: null })) {
      const graded = new Set(
        (await store.grades({ ...this.#scope, id: trial.id })).map(({ taskId, arm }) =>
          attemptVersion(taskId, arm),
        ),
      );
      for (const made of await trials.listBySubject(SKILL_TRIAL_KIND, trial.id)) {
        if (graded.has(made.subject.version)) continue;
        committed += reserved(made, limits.attemptMicros, since);
        const checking = await checks.of(made.trial);
        if (checking) committed += reserved(checking, limits.attemptMicros, since);
      }
      for (const [taskId, stage] of [
        [READING_TASK, reading],
        [PLANNING_TASK, planner],
      ] as const)
        if (!graded.has(attemptVersion(taskId, "candidate")))
          for (const asked of await stage.spending(trial.id))
            committed += reserved(asked, limits.attemptMicros, since);
    }
    if (committed + limits.attemptMicros > limits.dailyMicros) throw new DailyBudgetSpent();
  }

  async #files(ref: string): Promise<readonly SkillFile[]> {
    const stored = await this.#text(ref);
    if (stored === undefined) throw new Error("SKILL_TRIAL_CONTENT_MISSING");
    return decodeSkillFiles(stored);
  }

  async #get<Value>(ref: string): Promise<Value | undefined> {
    const stored = await this.#text(ref);
    return stored === undefined ? undefined : (JSON.parse(stored) as Value);
  }

  async #text(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await this.#options.protector.unprotect({ ...this.#scope, payload }),
    );
  }

  #put(ref: string, value: unknown): Promise<void> {
    return this.#putText(ref, JSON.stringify(value));
  }

  #putText(ref: string, text: string): Promise<void> {
    return putPayloadOnce(this.#options.payloads, ref, () =>
      this.#options.protector.protect({
        ...this.#scope,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(text),
        createdAt: this.#options.clock.now(),
      }),
    );
  }
}
