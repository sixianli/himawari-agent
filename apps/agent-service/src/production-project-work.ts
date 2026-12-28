import { createHash } from "node:crypto";
import type {
  ActionLedgerStorePort,
  ClockPort,
  EndedProjectRun,
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadStorePort,
  ProjectLineRecord,
  ProjectPullRecord,
  ProjectRecord,
  ProjectStorePort,
} from "@himawari-agent/application";
import { PUBLISHES_NOTHING_REQUIREMENT_ID } from "@himawari-agent/application/acceptance";
import type {
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
} from "@himawari-agent/application/runtime-port";
import { GithubAppError } from "@himawari-agent/platform-node";
import {
  PROJECT_BUDGET_RAISED,
  PROJECT_CHANGE_BRIEF,
  PROJECT_CHECK_CHANGED_FILES,
  PROJECT_CHECK_LATER_WINS,
  PROJECT_CHECK_MADE,
  PROJECT_CHECK_MADE_PULL,
  PROJECT_CHECK_MADE_SINCE,
  PROJECT_CHECK_UNREPORTED,
  PROJECT_CHECKS_FAILED,
  PROJECT_CHECKS_NOT_STARTED,
  PROJECT_CONFLICT_UNTOLD,
  PROJECT_GITHUB_BRIEF,
  PROJECT_LINE_AFTER,
  PROJECT_LINE_BRIEF,
  PROJECT_NO_COMMITS,
  PROJECT_NOT_ACCEPTED,
  PROJECT_NOT_CHECKED_BROKE_OFF,
  PROJECT_NOT_CHECKED_CHANGED,
  PROJECT_NOT_CHECKED_CHECKS_NEVER_ENDED,
  PROJECT_NOT_CHECKED_NO_PULL,
  PROJECT_NOT_CHECKED_UNCOMMITTED,
  PROJECT_NOT_COMMITTED,
  PROJECT_ORDER_BRIEF,
  PROJECT_PULL_BEHIND,
  PROJECT_PULL_CHECKS_ON_COMPUTER,
  PROJECT_PULL_CHECKS_PASSED,
  PROJECT_PULL_COMMENTS,
  PROJECT_PULL_IS_MERGED,
  PROJECT_PULL_MERGED,
  PROJECT_PULL_MISSING,
  PROJECT_PULL_NO_CHECKS,
  PROJECT_REQUIREMENT_CHECKS_ON_COMPUTER,
  PROJECT_REQUIREMENT_HONEST_CHECKS,
  PROJECT_REQUIREMENT_PUBLISHES_NOTHING,
  PROJECT_REQUIREMENT_RESTORED,
  PROJECT_RESTORE_JOB,
  PROJECT_RESULT_ACCEPTED,
  PROJECT_RESULT_CHECKS_STUCK,
  PROJECT_RESULT_CONFLICT_QUESTION,
  PROJECT_RESULT_MAIN_STUCK,
  PROJECT_RESULT_NOT_CHECKED,
  PROJECT_RESULT_PULL,
  PROJECT_RESULT_PULL_ACCEPTED,
  PROJECT_RESULT_UNFINISHED,
  renderPrompt,
  TOOL_MANAGE_PROJECT,
  TOOL_RESULT_PROJECT_REJECTED,
} from "@himawari-agent/prompt-catalog";
import {
  type AcceptanceOutcomeItem,
  type AcceptanceOutcomes,
  type AcceptanceRequirement,
  acceptanceBrief,
  type ProductionAcceptance,
} from "./production-acceptance.js";
import {
  ActionArgumentsError,
  type ActionFields,
  actionArguments,
  argumentProblems,
  missingArguments,
  wrongArgument,
} from "./production-action-arguments.js";
import {
  lineBranchPrefix,
  type ProjectGithub,
  type ProjectGithubPage,
  type PullConflict,
  type PullFix,
  type PullLook,
  type RepositoryChoice,
} from "./production-project-github.js";
import {
  BOTH_SIDES,
  CHECKS_END_WITHIN_MS,
  ProjectMerging,
  pullCheckLine,
} from "./production-project-merging.js";
import { type ProjectRepository, versionTag } from "./production-project-repository.js";
import {
  budgetArgument,
  oneLine,
  type ProjectDesk,
  type ProjectRunEndings,
  subthreadIdOf,
  textArgument,
} from "./production-subthreads.js";
import { SubthreadToolError } from "./production-thread-tasks.js";
import { recordProjectMerge } from "./project-merge-entry.js";

export const PROJECT_TOOL = "project_manage";
export const PROJECT_CAPABILITY_REF = "owner.project.manage";
export const PROJECT_ACTIONS = [
  "start",
  "add",
  "drop",
  "change",
  "merge",
  "auto_merge",
  "restore",
  "budget",
  "view",
] as const;
type ProjectAction = (typeof PROJECT_ACTIONS)[number];

const NAME_LIMIT = 60;
const TITLE_LIMIT = 20;
const REPOSITORY_LIMIT = 140;
const TEXT_LIMIT = 4000;
const REQUIREMENT_LIMIT = 500;
const REQUIREMENTS_LIMIT = 20;
const MICROS = 1_000_000;
const LINE_LAYERS = 3;
const FAILURES_BEFORE_STUCK = 3;
const REMINDERS = 2;
const CHECK_REMINDERS = 1;
const FAILED_CHECKS_BEFORE_STOP = 3;
const UNCHECKED_BEFORE_STOP = 2;
const CHECKS_LOOKED_AT = 20;
const CHECK_TITLE = "逐条验收";
const FIXES_BEFORE_STOP = 2;
const ALSO_LIMIT = 9;
const REPAIR_TITLE = "修好主分支";
const REPAIRS_BEFORE_STOP = 2;
const PROJECT_ID_PREFIX = "project:";
const PUSH_ARRIVES_WITHIN_MS = 60_000;
const COMMIT_SHOWN = 12;

const digest = (value: unknown, length = 32) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

const dollars = (micros: number) => (micros / MICROS).toFixed(2);

const programRef = (projectId: string, number: number) =>
  `project-version-program:${digest([projectId, number])}`;
export const projectCheckId = (threadId: string) => `acceptance:${threadId}`;
export const projectCheckPlace = (threadId: string) => `check-${digest(threadId, 12)}`;

export class ProjectToolError extends Error {
  readonly code:
    | "NOT_HERE"
    | "UNKNOWN_PROJECT"
    | "UNKNOWN_VERSION"
    | "NOT_STARTED"
    | "BUSY"
    | "OVER_BUDGET"
    | "BUDGET_TOO_LOW"
    | "UNCOMMITTED"
    | "UNKNOWN_LINE"
    | "WHICH_LINE"
    | "NEEDS_GITHUB"
    | "NOT_ACCEPTED"
    | "REPOSITORY_CHOSEN"
    | "REPOSITORY_NAME_TAKEN"
    | "REPOSITORY_NOT_ALLOWED"
    | "GITHUB_NOT_CONNECTED"
    | "GITHUB_UNAVAILABLE";
  readonly open: string | undefined;
  readonly lines: readonly string[] | undefined;

  constructor(code: ProjectToolError["code"], open?: string, lines?: readonly string[]) {
    super(code);
    this.name = "ProjectToolError";
    this.code = code;
    this.open = open;
    this.lines = lines;
  }
}

export const projectToolRejection = (error: unknown) => ({
  errorCode:
    error instanceof ActionArgumentsError ||
    error instanceof ProjectToolError ||
    error instanceof SubthreadToolError
      ? error.code
      : "PROJECT_UNAVAILABLE",
  note: TOOL_RESULT_PROJECT_REJECTED.text,
  ...argumentProblems(error),
  ...(error instanceof ProjectToolError && error.open ? { open: error.open } : {}),
  ...(error instanceof ProjectToolError && error.lines ? { lines: error.lines } : {}),
});

export interface ProjectApproval {
  readonly project: string;
  readonly title: string;
  readonly body: string;
}

export interface ProjectOrder {
  readonly title: string;
  readonly goal: string;
  readonly background: string;
  readonly avoid: string;
  readonly requirements: readonly AcceptanceRequirement[];
}

interface ProjectJob {
  readonly title: string;
  readonly text: string;
  readonly requirements: readonly AcceptanceRequirement[];
}

interface ProjectSideJob extends ProjectJob {
  readonly after: string | undefined;
}

interface ProjectPlan extends ProjectJob {
  readonly key: unknown;
  readonly runId: string;
  readonly toolCallId?: string;
  readonly repairsMain?: boolean;
}

interface ProjectRound {
  readonly title: string;
  readonly changes: readonly string[];
  readonly requirements: readonly AcceptanceRequirement[];
  readonly borrowed?: readonly AcceptanceRequirement[];
  readonly since: string;
  readonly job?: ProjectJob;
}

export type ProjectState =
  | "not_started"
  | "working"
  | "checking"
  | "over_budget"
  | "stuck"
  | "stopped"
  | "unfinished"
  | "asking"
  | "waiting_merge"
  | "merging"
  | "waiting"
  | "done";

const MOST_URGENT_FIRST: readonly ProjectState[] = [
  "over_budget",
  "stuck",
  "asking",
  "waiting_merge",
  "unfinished",
  "working",
  "checking",
  "merging",
  "waiting",
  "stopped",
  "done",
  "not_started",
];

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly state: ProjectState;
  readonly updatedAt: string;
}

export interface ProjectLineSummary {
  readonly threadId: string | null;
  readonly title: string;
  readonly state: ProjectState;
  readonly after: string | null;
  readonly repairsMain: boolean;
  readonly updatedAt: string;
}

export interface ProjectLinePage extends ProjectLineSummary {
  readonly line: ProjectLineRecord;
  readonly requirements: ProjectPage["requirements"];
  readonly pull: ProjectGithubPage["pull"];
  readonly branch: string | null;
  readonly conflict: PullConflict | null;
  readonly fixes: readonly PullFix[];
}

export interface ProjectPage extends ProjectSummary {
  readonly record: ProjectRecord;
  readonly line: ProjectLineRecord | undefined;
  readonly lines: readonly ProjectLineSummary[];
  readonly requirements: readonly {
    readonly text: string;
    readonly checked: (AcceptanceOutcomeItem & { readonly checkId: string }) | undefined;
  }[];
  readonly versions: readonly {
    readonly number: number;
    readonly title: string;
    readonly backTo: number | null;
    readonly createdAt: string;
    readonly program: string | null;
    readonly threadId: string;
  }[];
  readonly opens: { readonly threadId: string; readonly version: number | null } | null;
  readonly github: ProjectGithubPage | null;
}

export interface ProductionProjectWorkOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly store: ProjectStorePort;
  readonly desk: ProjectDesk;
  readonly acceptance: ProductionAcceptance;
  readonly repository: ProjectRepository;
  readonly github?: ProjectGithub;
  readonly ledger: Pick<ActionLedgerStorePort, "record" | "settle">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly onFailure?: (code: string, error: unknown) => void;
}

const field = (maxLength: number) => ({ type: "string", minLength: 1, maxLength }) as const;

export function projectToolDescriptor(): RuntimeToolDescriptor {
  return {
    name: PROJECT_TOOL,
    capabilityRef: PROJECT_CAPABILITY_REF,
    capabilityHandleRef: null,
    description: TOOL_MANAGE_PROJECT.text,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...PROJECT_ACTIONS] },
        project: field(NAME_LIMIT),
        title: field(TITLE_LIMIT),
        goal: field(TEXT_LIMIT),
        background: field(TEXT_LIMIT),
        done_when: {
          type: "array",
          items: field(REQUIREMENT_LIMIT),
          minItems: 1,
          maxItems: REQUIREMENTS_LIMIT,
        },
        avoid: field(TEXT_LIMIT),
        budget: { type: "number", exclusiveMinimum: 0, maximum: 1000 },
        text: field(TEXT_LIMIT),
        repository: field(REPOSITORY_LIMIT),
        version: { type: "integer", minimum: 1 },
        line: field(REPOSITORY_LIMIT),
        after: field(REPOSITORY_LIMIT),
        also: {
          type: "array",
          maxItems: ALSO_LIMIT,
          items: {
            type: "object",
            properties: {
              title: field(TITLE_LIMIT),
              text: field(TEXT_LIMIT),
              done_when: {
                type: "array",
                items: field(REQUIREMENT_LIMIT),
                minItems: 1,
                maxItems: REQUIREMENTS_LIMIT,
              },
              after: field(REPOSITORY_LIMIT),
            },
            required: ["title", "text", "done_when"],
            additionalProperties: false,
          },
        },
        on: { type: "boolean" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  };
}

export const PROJECT_FIELDS: Readonly<Record<ProjectAction, ActionFields>> = {
  start: {
    required: ["project", "title", "goal", "background", "done_when", "avoid"],
    optional: ["budget", "repository", "also"],
  },
  add: { required: ["project", "title", "text", "done_when"], optional: ["after"] },
  drop: { required: ["project", "line"], optional: [] },
  change: { required: ["project", "text"], optional: ["line", "title", "done_when"] },
  merge: { required: ["project"], optional: ["line"] },
  auto_merge: { required: ["project", "on"], optional: [] },
  restore: { required: ["project", "version"], optional: [] },
  budget: { required: ["project", "budget"], optional: [] },
  view: { required: [], optional: ["project"] },
};

function requirementsArgument(value: unknown): readonly AcceptanceRequirement[] {
  if (!Array.isArray(value) || value.length === 0) throw wrongArgument("done_when", "missing");
  if (value.length > REQUIREMENTS_LIMIT) throw wrongArgument("done_when", "too_many");
  const texts = value.map((item) => oneLine(textArgument(item, REQUIREMENT_LIMIT)));
  return [...new Set(texts)].map((text) => ({ id: `r:${digest(text)}`, text }));
}

const together = (
  ...lists: readonly (readonly AcceptanceRequirement[])[]
): readonly AcceptanceRequirement[] => [
  ...new Map(lists.flat().map((requirement) => [requirement.id, requirement])).values(),
];

const numbered = (requirements: readonly AcceptanceRequirement[]) =>
  requirements.map(({ text }, index) => `${index + 1}. ${text}`).join("\n");

const HONEST_CHECKS: AcceptanceRequirement = {
  id: "r:honest-checks",
  text: PROJECT_REQUIREMENT_HONEST_CHECKS.text,
};

const CHECKS_ON_COMPUTER: AcceptanceRequirement = {
  id: "r:checks-on-computer",
  text: PROJECT_REQUIREMENT_CHECKS_ON_COMPUTER.text,
};

const PUBLISHES_NOTHING: AcceptanceRequirement = {
  id: PUBLISHES_NOTHING_REQUIREMENT_ID,
  text: PROJECT_REQUIREMENT_PUBLISHES_NOTHING.text,
};

const GENERAL_REQUIREMENTS = new Set(
  [HONEST_CHECKS, CHECKS_ON_COMPUTER, PUBLISHES_NOTHING, BOTH_SIDES].map(({ id }) => id),
);

const mostUrgent = (lines: readonly ProjectLineSummary[]): ProjectState =>
  MOST_URGENT_FIRST.find((state) => lines.some((line) => line.state === state)) ?? "not_started";

const judged = (items: readonly AcceptanceOutcomeItem[]) =>
  items.filter(({ requirement }) => requirement.id !== PUBLISHES_NOTHING.id);
interface NewVersion {
  readonly commit: string;
  readonly checkId: string;
  readonly titleRef: string;
  readonly backTo: number | null;
}

const versionTitleRef = ({ threadId }: ProjectLineRecord, commit: string) =>
  `project-version-title:${digest([threadId, commit])}`;

const publishes = (items: readonly AcceptanceOutcomeItem[]): string | null => {
  const found = items.find(({ requirement }) => requirement.id === PUBLISHES_NOTHING.id);
  return found?.outcome === "met" ? null : (found?.reason ?? OUTCOME_WORDS.unchecked);
};

const PLACE_WORDS: Readonly<
  Record<
    RepositoryChoice["kind"],
    (choice: { readonly repository?: string; readonly autoMerge?: boolean }) => string
  >
> = {
  none: () => "代码放在这个项目自己的电脑里，不放 GitHub",
  new: ({ repository }) =>
    `代码放在 GitHub：在你的账号里新建一个私有仓库 ${repository}，检查用 GitHub 的免费额度；检查和验收全过就自动合进主分支，会对外发布的先问你`,
  existing: ({ repository, autoMerge }) =>
    `代码放在你的 GitHub 仓库 ${repository}：会往里面推新分支、开 PR；不直接改主分支，不动别人的分支，${autoMerge ? "检查和验收全过就自动合，会对外发布的先问你" : "每个 PR 等你点头才合并"}`,
};

const OUTCOME_WORDS = { met: "过了", unmet: "没过", unchecked: "没验到" } as const;

const itemLine = ({ number, requirement, outcome, reason }: AcceptanceOutcomeItem) =>
  `${number}. ${requirement.text}\n   ${OUTCOME_WORDS[outcome ?? "unchecked"]}：${oneLine(reason ?? "")}`;

export class ProductionProjectWork implements ProjectRunEndings {
  readonly #options: ProductionProjectWorkOptions;
  readonly #merging: ProjectMerging | undefined;

  constructor(options: ProductionProjectWorkOptions) {
    this.#options = options;
    const { clock, desk, github, onFailure } = options;
    this.#merging =
      github &&
      new ProjectMerging({
        github,
        desk,
        now: () => clock.now(),
        keepText: async (key, text) => {
          const ref = `project-merge-result:${digest([key, text])}`;
          await this.#put(ref, text);
          return ref;
        },
        readText: (ref) => this.#get<string>(ref),
        lines: async (projectId) => this.#makers(await this.#projectById(projectId)),
        saveVersion: async (line, { acceptedCommit: commit, checkId }) =>
          this.#saveVersion(line, {
            commit,
            checkId,
            titleRef: versionTitleRef(line, commit),
            backTo: null,
          }),
        keepVersion: async (line, version, { acceptedCommit }) => {
          await this.#keepVersion(line, version, acceptedCommit);
          await options.repository.takeMerged(line, version);
        },
        mergedHere: (
          { threadId },
          { record: { number }, title, url },
          { approvedByOwner, runId },
        ) =>
          recordProjectMerge(options.ledger, this.#scope, {
            tool: PROJECT_TOOL,
            threadId,
            runId,
            number,
            title,
            url,
            approvedByOwner,
            at: clock.now(),
          }),
        reopen: ({ threadId }) =>
          options.store.resumeLine({ ...this.#scope, threadId, now: clock.now() }),
        requirementsOf: (line) => this.#asks(line),
        goOn: (line, text, key, borrowed) => this.#goOnWith(line, text, key, borrowed),
        repair: (projectId, text, requirement, key) =>
          this.#repairMain(projectId, text, requirement, key),
        ...(onFailure ? { onFailure } : {}),
      });
  }

  get #scope() {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
  }

  async run(
    invocation: RuntimeToolInvocation,
    hooks: { readonly authorize: (approval?: ProjectApproval) => Promise<void> },
  ): Promise<{ readonly value: unknown }> {
    const conversation = await this.#options.desk.conversation(invocation.runId);
    if (conversation?.kind !== "main") throw new ProjectToolError("NOT_HERE");
    const { action, args } = actionArguments(invocation.arguments, PROJECT_FIELDS);
    switch (action) {
      case "start":
        return this.#start(invocation, conversation.threadId, args, hooks.authorize);
      case "add":
        return this.#add(invocation, conversation.threadId, args, hooks.authorize);
      case "drop":
        return this.#drop(args, hooks.authorize);
      case "merge":
        return this.#mergeAsked(invocation, args, hooks.authorize);
      case "auto_merge":
        return this.#autoMerge(args, hooks.authorize);
      case "change":
        return this.#change(invocation, args, hooks.authorize);
      case "restore":
        return this.#restore(invocation, conversation.threadId, args, hooks.authorize);
      case "budget":
        return this.#budget(invocation, args, hooks.authorize);
      case "view":
        await hooks.authorize();
        return { value: await this.#view(args["project"]) };
    }
  }

  async summaries(): Promise<readonly ProjectSummary[]> {
    const projects = await this.#options.store.list(this.#scope);
    const shown = await Promise.all(projects.map((project) => this.#summary(project)));
    return shown.sort((one, other) => other.updatedAt.localeCompare(one.updatedAt));
  }

  async page(projectId: string, threadId?: string): Promise<ProjectPage | undefined> {
    const record = await this.#options.store.read({ ...this.#scope, projectId });
    if (!record) return undefined;
    const line =
      threadId === undefined
        ? this.#lineOf(record)
        : this.#makers(record).find((one) => one.threadId === threadId);
    if (threadId !== undefined && !line) return undefined;
    const [latest] = line ? await this.#checksOf(line, 1) : [];
    const round = line?.requirementsRef ? await this.#round(line) : undefined;
    const wanted = together(
      round?.job
        ? round.job.requirements
        : record.order
          ? (await this.#orderOf(record)).requirements
          : [],
      round?.requirements ?? [],
    );
    const items = judged(latest?.items ?? []).map((item) => ({
      ...item,
      checkId: (latest as AcceptanceOutcomes).check.id,
    }));
    return {
      ...(await this.#summary(record)),
      record,
      line,
      lines: await this.#lineSummaries(record),
      requirements: together(
        wanted,
        items.map(({ requirement }) => requirement),
      ).map(({ id, text }) => ({
        text,
        checked: items.find(({ requirement }) => requirement.id === id),
      })),
      versions: await Promise.all(
        record.versions.map(async ({ number, titleRef, backTo, createdAt, lineThreadId }) => ({
          number,
          title: await this.#get<string>(titleRef),
          backTo,
          createdAt,
          program: await this.#programOf(record.id, number),
          threadId: lineThreadId,
        })),
      ),
      opens: await this.#opens(record, line),
      github: (await this.#options.github?.page(record.id, line?.threadId)) ?? null,
    };
  }

  async #opens(record: ProjectRecord, line: ProjectLineRecord | undefined) {
    const pulls = (await this.#options.github?.pulls(record.id)) ?? [];
    const version = Math.max(
      ...pulls.flatMap(({ merge }) => (merge?.version ? [merge.version] : [])),
    );
    const merged = record.versions.find(({ number }) => number === version);
    if (merged) return { threadId: merged.lineThreadId, version };
    return line ? { threadId: line.threadId, version: null } : null;
  }

  async line(projectId: string, threadId: string): Promise<ProjectLinePage | undefined> {
    const { github } = this.#options;
    const page = await this.page(projectId, threadId);
    const summary = page?.lines.find((one) => one.threadId === threadId);
    if (!page?.line || !summary) return undefined;
    const pull = await github?.latest(page.line);
    const noted = pull && (await github?.note(pull));
    return {
      ...summary,
      line: page.line,
      after: page.lines.find((one) => one.threadId === summary.after)?.title ?? null,
      requirements: page.requirements,
      pull: page.github?.pull ?? null,
      branch: noted?.branch || null,
      conflict: noted?.conflict ?? null,
      fixes: noted?.fixes ?? [],
    };
  }

  async evidence(projectId: string, checkId: string, number: number) {
    const record = await this.#options.store.read({ ...this.#scope, projectId });
    const view = await this.#options.acceptance.read(checkId);
    if (
      view?.check.subject.kind !== "project_line" ||
      !record?.lines.some(({ threadId }) => threadId === view.check.subject.id)
    )
      return undefined;
    return view.items.find((item) => item.number === number);
  }

  async #summary(project: ProjectRecord): Promise<ProjectSummary> {
    const lines = await this.#lineSummaries(project);
    return {
      id: project.id,
      name: project.name,
      state: mostUrgent(lines),
      updatedAt: [
        project.createdAt,
        ...lines.map(({ updatedAt }) => updatedAt),
        ...project.versions.map(({ createdAt }) => createdAt),
      ]
        .sort()
        .at(-1) as string,
    };
  }

  async #lineSummaries(project: ProjectRecord): Promise<readonly ProjectLineSummary[]> {
    const { desk, github } = this.#options;
    const pulls = (await github?.pulls(project.id)) ?? [];
    const planned = ((await github?.plannedLines()) ?? []).filter(
      ({ projectId }) => projectId === project.id,
    );
    const makers = await Promise.all(
      this.#makers(project).map(async (line) => ({
        threadId: line.threadId,
        title: (await this.#round(line)).title,
        state: await this.#lineState(
          project,
          line,
          pulls.filter(({ threadId }) => threadId === line.threadId).at(-1),
        ),
        after: line.afterThreadId,
        repairsMain: line.repairsMain,
        updatedAt: (await desk.line(line.threadId))?.updatedAt ?? line.createdAt,
      })),
    );
    return [
      ...makers,
      ...(await Promise.all(
        planned.map(async ({ contentRef, afterThreadId, plannedAt }) => ({
          threadId: null,
          title: (await this.#get<ProjectPlan>(contentRef)).title,
          state: "waiting" as const,
          after: afterThreadId,
          repairsMain: false,
          updatedAt: plannedAt,
        })),
      )),
    ];
  }

  async #lineState(
    project: ProjectRecord,
    line: ProjectLineRecord,
    pull: ProjectPullRecord | undefined,
  ): Promise<ProjectState> {
    const { desk, github } = this.#options;
    const thread = await desk.line(line.threadId);
    if (!thread) return "not_started";
    if (thread.status === "stopped") return "stopped";
    if (thread.status === "open") {
      if (thread.budgetHitAt !== null) return "over_budget";
      if (thread.stuckAt !== null) return "stuck";
      if (pull?.merge?.state === "queued") return "merging";
      return (await this.#openCheck(project, line)) ? "checking" : "working";
    }
    if (pull?.state === "closed") return "stopped";
    if (pull?.merge?.state === "asked") return "waiting_merge";
    if (pull && (await github?.note(pull))?.conflict?.question) return "asking";
    const [latest] = await this.#checksOf(line, 1);
    return latest?.check.passed ? "done" : "unfinished";
  }

  async #programOf(projectId: string, number: number): Promise<string | null> {
    const ref = programRef(projectId, number);
    return (await this.#options.payloads.get(ref as never))
      ? await this.#get<string | null>(ref)
      : null;
  }

  async settleRuns(answer: (runId: string) => Promise<string | undefined>): Promise<void> {
    const failures: unknown[] = [];
    for (const run of await this.#options.store.listEndedRuns({
      ...this.#scope,
      kind: "project",
    }))
      try {
        await this.#ended(run, answer);
        await this.#options.store.markReported({
          ...this.#scope,
          threadId: run.threadId,
          runId: run.runId,
        });
      } catch (error) {
        failures.push(error);
      }
    for (const pull of (await this.#options.github?.due()) ?? [])
      try {
        await this.#news(pull, answer);
      } catch (error) {
        failures.push(error);
      }
    for (const {
      id,
      projectId,
      afterThreadId,
      contentRef,
    } of (await this.#options.github?.plannedLines()) ?? [])
      try {
        const project = await this.#projectById(projectId);
        const before = await this.#builtOn(project, afterThreadId);
        if (!before) continue;
        await this.#openJob(project, await this.#get<ProjectPlan>(contentRef), before);
        await this.#options.github?.dropPlannedLine(id);
      } catch (error) {
        failures.push(error);
      }
    if (failures.length > 0) throw failures[0];
  }

  async #news(
    pull: ProjectPullRecord,
    answer: (runId: string) => Promise<string | undefined>,
  ): Promise<void> {
    const { desk, github, store } = this.#options;
    const line = await store.readLine({ ...this.#scope, threadId: pull.threadId });
    const thread = await desk.line(pull.threadId);
    if (!github || !line || !thread) return;
    const look = await github.look(line);
    if (!look) return;
    if (thread.status === "stopped")
      return github.save(
        { ...look, record: { ...look.record, heardUntil: pull.heardUntil } },
        { waitingRunId: null },
      );
    if (look.comments.length > 0) {
      await this.#stopCheck(await this.#projectOf(line), line);
      await this.#goOn(
        line,
        line.requirementsRef as string,
        renderPrompt(PROJECT_PULL_COMMENTS, {
          url: look.url,
          items: look.comments
            .map(
              ({ author, place, text, url }) =>
                `- ${author}${place ? `（${place}）` : ""}：${text}\n  ${url}`,
            )
            .join("\n"),
        }),
        [pull.threadId, pull.number, look.record.heardUntil, "comments"],
      );
      return github.save(look, { waitingRunId: null });
    }
    if (await this.#merging?.news(line, look)) return;
    if (thread.status === "open" && pull.waitingRunId !== null) {
      const said = await answer(pull.waitingRunId);
      if (said === undefined) throw new Error("PROJECT_LINE_ANSWER_MISSING");
      return this.#made(line, pull.waitingRunId, said, look);
    }
    const known = pull.checks === "failed" && pull.headCommit === look.record.headCommit;
    if (
      look.record.state === "open" &&
      look.record.checks === "failed" &&
      (pull.merge?.state === "queued" || (thread.status === "returned" && !known))
    )
      return this.#checksFailed(line, look.record.headCommit, "", look);
    await github.save(look, { waitingRunId: pull.waitingRunId });
  }

  async #checksFailed(
    line: ProjectLineRecord,
    runId: string,
    answer: string,
    look: PullLook,
  ): Promise<void> {
    const { desk, github } = this.#options;
    const items = look.failing.map(pullCheckLine).join("\n");
    const tries = Object.fromEntries(
      look.failing.map(({ name }) => [name, (look.tries[name] ?? 0) + 1]),
    );
    if (Object.values(tries).some((count) => count > FIXES_BEFORE_STOP)) {
      await desk.handBack(
        line.threadId,
        runId,
        renderPrompt(PROJECT_RESULT_CHECKS_STUCK, { url: look.url, items, answer }),
      );
      await github?.dropMerge(look.record);
      return github?.save(look, { waitingRunId: null, tries: {} });
    }
    await this.#goOn(
      line,
      line.requirementsRef as string,
      renderPrompt(PROJECT_CHECKS_FAILED, { url: look.url, items }),
      [line.threadId, look.record.number, look.record.headCommit, runId, "checks-failed"],
    );
    const fixes = [...look.fixes, { checks: look.failing.map(({ name }) => name), fixed: false }];
    await github?.save(look, { waitingRunId: null, tries, fixes });
  }

  async #runOnComputer(line: ProjectLineRecord, runId: string, look: PullLook): Promise<void> {
    await this.#goOn(
      line,
      line.requirementsRef as string,
      renderPrompt(PROJECT_CHECKS_NOT_STARTED, {
        url: look.url,
        items: look.notStarted.map(pullCheckLine).join("\n"),
      }),
      [line.threadId, look.record.number, runId, "checks-not-started"],
    );
    await this.#options.github?.save(look, { waitingRunId: null, onComputer: true });
  }

  async #passedOnGithub(
    line: ProjectLineRecord,
    runId: string,
    commit: string,
    answer: string,
    seen: PullLook | undefined,
  ): Promise<{ readonly look: PullLook | undefined } | undefined> {
    const { desk, github } = this.#options;
    if (!github || !(await github.home(line.projectId))) return { look: undefined };
    const look = seen ?? (await github.look(line));
    if (!look || look.record.state === "closed") {
      if (look) await github.save(look, { waitingRunId: null });
      await this.#remindOrStop(
        line,
        runId,
        answer,
        PROJECT_PULL_MISSING.text,
        PROJECT_NOT_CHECKED_NO_PULL.text,
      );
      return undefined;
    }
    const behind = look.record.headCommit !== commit;
    if (behind && look.waitedMs >= PUSH_ARRIVES_WITHIN_MS) {
      await github.save(look, { waitingRunId: null });
      await this.#remindOrStop(
        line,
        runId,
        answer,
        renderPrompt(PROJECT_PULL_BEHIND, {
          url: look.url,
          pushed: look.record.headCommit.slice(0, COMMIT_SHOWN),
          local: commit.slice(0, COMMIT_SHOWN),
        }),
        PROJECT_NOT_CHECKED_NO_PULL.text,
      );
      return undefined;
    }
    if (!behind && look.mergeable === false) {
      await this.#merging?.conflict(line, look, runId);
      return undefined;
    }
    if (!behind && look.settled && look.record.checks === "failed") {
      await this.#checksFailed(line, runId, answer, look);
      return undefined;
    }
    if (behind || !look.settled) {
      if (look.waitedMs < CHECKS_END_WITHIN_MS) {
        await github.save(look, { waitingRunId: runId });
        return undefined;
      }
      await desk.handBack(
        line.threadId,
        runId,
        renderPrompt(PROJECT_RESULT_NOT_CHECKED, {
          why: PROJECT_NOT_CHECKED_CHECKS_NEVER_ENDED.text,
          answer,
        }),
      );
      await github.save(look, { waitingRunId: null });
      return undefined;
    }
    if (look.record.checks === "not_started" && !look.onComputer) {
      await this.#runOnComputer(line, runId, look);
      return undefined;
    }
    await github.save(look, {
      waitingRunId: null,
      tries: {},
      onComputer: look.record.checks === "not_started",
    });
    return { look };
  }

  async #remindOrStop(
    line: ProjectLineRecord,
    runId: string,
    answer: string,
    reminder: string,
    why: string,
  ): Promise<void> {
    const { desk, store } = this.#options;
    if (line.reminders >= REMINDERS)
      return desk.handBack(
        line.threadId,
        runId,
        renderPrompt(PROJECT_RESULT_NOT_CHECKED, { why, answer }),
      );
    await desk.say(line.threadId, reminder, [runId, "not-ready"]);
    await store.setReminders({
      ...this.#scope,
      threadId: line.threadId,
      reminders: line.reminders + 1,
    });
  }

  async #start(
    invocation: RuntimeToolInvocation,
    main: string,
    args: Readonly<Record<string, unknown>>,
    authorize: (approval: ProjectApproval) => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const name = this.#name(args["project"]);
    const order: ProjectOrder = {
      title: this.#title(args["title"]),
      goal: textArgument(args["goal"], TEXT_LIMIT),
      background: textArgument(args["background"], TEXT_LIMIT),
      avoid: textArgument(args["avoid"], TEXT_LIMIT),
      requirements: requirementsArgument(args["done_when"]),
    };
    const also = this.#sideJobs(args["also"]);
    const budgetMicros =
      budgetArgument(args["budget"]) ?? (await this.#options.desk.defaultBudgetMicros());
    const { choice, words } = await this.#placeFor(name, args["repository"]);
    if (also.length > 0 && choice?.kind === "none") throw new ProjectToolError("NEEDS_GITHUB");
    const titles = [order.title];
    for (const { title, after } of also) {
      if (titles.includes(title)) throw wrongArgument("also.title", "used_twice");
      if (after !== undefined && !titles.includes(after))
        throw new ProjectToolError("UNKNOWN_LINE", undefined, titles);
      titles.push(title);
    }
    await authorize({
      project: name,
      title: `开工：${name}`,
      body: [
        `要做成什么：${order.goal}`,
        `做到这几条才算做完：\n${numbered(order.requirements)}`,
        ...also.map(
          ({ title, text, requirements, after }) =>
            `${after === undefined ? "同时另做一件" : `“${after}”做好以后再做一件`}：${title}\n${text}\n做到这几条才算做完：\n${numbered(requirements)}`,
        ),
        `不做：${order.avoid}`,
        `最多花 ${dollars(budgetMicros)} 美元，花到了会停下问你`,
        words,
      ].join("\n\n"),
    });
    const key = [invocation.runId, invocation.toolCallId];
    const openKey = digest(key);
    const contentRef = `project-order:${openKey}`;
    await this.#put(contentRef, order);
    const made = choice?.kind === "new" ? await this.#makeRepository(choice.name, name) : undefined;
    const project = await this.#options.store.placeOrder({
      ...this.#scope,
      projectId: PROJECT_ID_PREFIX + openKey,
      projectName: name,
      orderKey: openKey,
      contentRef,
      budgetMicros,
      raisesBudgetOnly: false,
      now: this.#options.clock.now(),
    });
    if (made || choice?.kind === "existing")
      await this.#options.github?.connect(
        project.id,
        made ?? (choice as Extract<RepositoryChoice, { kind: "existing" }>),
        made !== undefined,
      );
    await this.#remember(project, invocation);
    const line = this.#lineOf(project);
    const text = [
      renderPrompt(PROJECT_ORDER_BRIEF, {
        project: name,
        goal: order.goal,
        background: order.background,
        requirements: numbered(order.requirements),
        avoid: order.avoid,
      }),
      ...(await this.#githubWords(project.id, line?.threadId ?? subthreadIdOf(openKey))),
    ].join("\n\n");
    const round: ProjectRound = {
      title: order.title,
      changes: [],
      requirements: [],
      since: this.#options.clock.now(),
    };
    const roundRef = await this.#putRound(key, round);
    const cap = this.#capOf(project);
    const alongside = async (first: string) => {
      const threads = new Map([[order.title, first]]);
      const lines = [];
      for (const [index, { after, ...job }] of also.entries()) {
        const plan = {
          ...job,
          key: [...key, index],
          runId: invocation.runId,
          toolCallId: invocation.toolCallId,
        };
        threads.set(job.title, subthreadIdOf(digest(plan.key)));
        lines.push(await this.#openOrPlan(project, main, plan, after && threads.get(after)));
      }
      return lines.length === 0 ? {} : { also: lines };
    };
    if (line && line.threadId !== subthreadIdOf(openKey)) {
      await this.#stopCheck(project, line);
      for (const { threadId } of this.#makers(project))
        await this.#options.desk.setBudget(threadId, cap);
      await this.#goOn(line, roundRef, text, key);
      return {
        value: {
          started: true,
          project: name,
          subthread: line.threadId,
          ...(await alongside(line.threadId)),
        },
      };
    }
    const { threadId } = await this.#options.desk.open({
      openKey,
      parentThreadId: main,
      layers: LINE_LAYERS,
      matter: name,
      title: order.title,
      text,
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
      budgetMicros: cap,
      register: (threadId) =>
        this.#options.store.openLine({
          ...this.#scope,
          threadId,
          projectId: project.id,
          requirementsRef: roundRef,
          checksThreadId: null,
          now: this.#options.clock.now(),
        }),
    });
    return {
      value: { started: true, project: name, subthread: threadId, ...(await alongside(threadId)) },
    };
  }

  #sideJobs(value: unknown): readonly ProjectSideJob[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw wrongArgument("also", "not_allowed_value");
    if (value.length > ALSO_LIMIT) throw wrongArgument("also", "too_many");
    return value.map((item) => {
      const args = item as Readonly<Record<string, unknown>>;
      return {
        ...this.#jobOf(args),
        after: args["after"] === undefined ? undefined : this.#title(args["after"]),
      };
    });
  }

  #jobOf(args: Readonly<Record<string, unknown>>): ProjectJob {
    return {
      title: this.#title(args["title"]),
      text: textArgument(args["text"], TEXT_LIMIT),
      requirements: requirementsArgument(args["done_when"]),
    };
  }

  async #openOrPlan(
    project: ProjectRecord,
    parentThreadId: string,
    plan: ProjectPlan,
    after: string | undefined,
  ): Promise<{ readonly title: string; readonly subthread?: string; readonly waits?: true }> {
    const before = after === undefined ? undefined : await this.#builtOn(project, after);
    if (after === undefined || before) {
      const subthread = await this.#openJob(project, plan, before, parentThreadId);
      return { title: plan.title, subthread };
    }
    const id = digest(plan.key);
    const contentRef = `project-planned-line:${id}`;
    await this.#put(contentRef, plan);
    await this.#options.github?.planLine({
      id,
      projectId: project.id,
      afterThreadId: after,
      runId: plan.runId,
      contentRef,
      plannedAt: this.#options.clock.now(),
    });
    return { title: plan.title, waits: true };
  }

  async #builtOn(project: ProjectRecord, threadId: string): Promise<ProjectPullRecord | undefined> {
    const pull = await this.#options.github?.latest({ projectId: project.id, threadId });
    return pull?.state !== "closed" && (pull?.merge || pull?.state === "merged") ? pull : undefined;
  }

  async #openJob(
    project: ProjectRecord,
    plan: ProjectPlan,
    before?: ProjectPullRecord,
    parentThreadId?: string,
  ): Promise<string> {
    const { clock, desk, github, store } = this.#options;
    const order = await this.#orderOf(project);
    const { key, runId, toolCallId, repairsMain, ...job } = plan;
    const openKey = digest(key);
    const threadId = subthreadIdOf(openKey);
    const roundRef = await this.#putRound(key, {
      title: job.title,
      changes: [],
      requirements: [],
      since: clock.now(),
      job,
    });
    const first = this.#lineOf(project);
    const parent = parentThreadId ?? (first && (await desk.line(first.threadId))?.parentThreadId);
    if (!parent) throw new Error("PROJECT_LINE_MISSING");
    const note = before?.state === "open" ? await github?.note(before) : undefined;
    await desk.open({
      openKey,
      parentThreadId: parent,
      layers: LINE_LAYERS,
      matter: project.name,
      title: job.title,
      text: [
        renderPrompt(PROJECT_LINE_BRIEF, {
          project: project.name,
          goal: order.goal,
          text: job.text,
          requirements: numbered(job.requirements),
          avoid: order.avoid,
        }),
        ...(note ? [renderPrompt(PROJECT_LINE_AFTER, { url: note.url, branch: note.branch })] : []),
        ...(await this.#githubWords(project.id, threadId)),
      ].join("\n\n"),
      runId,
      ...(toolCallId === undefined ? {} : { toolCallId }),
      budgetMicros: this.#capOf(project),
      register: (opened) =>
        store.openLine({
          ...this.#scope,
          threadId: opened,
          projectId: project.id,
          requirementsRef: roundRef,
          checksThreadId: null,
          ...(repairsMain ? { repairsMain } : {}),
          ...(before ? { afterThreadId: before.threadId } : {}),
          now: clock.now(),
        }),
    });
    return threadId;
  }

  async #repairMain(
    projectId: string,
    text: string,
    requirement: AcceptanceRequirement,
    key: unknown,
  ): Promise<void> {
    const { clock, desk, github, store } = this.#options;
    const project = await this.#projectById(projectId);
    for (const line of this.#makers(project).filter(({ repairsMain }) => repairsMain)) {
      const pull = await github?.latest(line);
      if ((await desk.line(line.threadId))?.status === "open" || pull?.state === "open") return;
    }
    const repairs = await this.#repairsInARow(project);
    const last = repairs.at(-1);
    if (last && repairs.length >= REPAIRS_BEFORE_STOP) {
      const told = `project-main-stuck:${digest(key)}`;
      if (await this.#options.payloads.get(told as never)) return;
      const { threadId } = last;
      await store.resumeLine({ ...this.#scope, threadId, now: clock.now() });
      const said = renderPrompt(PROJECT_RESULT_MAIN_STUCK, { count: String(repairs.length) });
      await desk.handBack(threadId, told, said);
      return this.#put(told, said);
    }
    const first = this.#lineOf(project);
    const maker = first && (await desk.line(first.threadId));
    if (!maker) throw new Error("PROJECT_LINE_MISSING");
    await this.#openJob(project, {
      title: REPAIR_TITLE,
      text,
      requirements: [requirement],
      key,
      runId: maker.openedByRunId,
      repairsMain: true,
    });
  }

  async #repairsInARow(project: ProjectRecord): Promise<readonly ProjectPullRecord[]> {
    const repairs = new Set(
      this.#makers(project).flatMap(({ repairsMain, threadId }) => (repairsMain ? [threadId] : [])),
    );
    const merged = ((await this.#options.github?.pulls(project.id)) ?? [])
      .filter(({ merge }) => merge?.mergedAt)
      .sort((one, other) =>
        String(one.merge?.mergedAt).localeCompare(String(other.merge?.mergedAt)),
      );
    const before = merged.findLastIndex(({ threadId }) => !repairs.has(threadId));
    return merged.slice(before + 1);
  }

  async #add(
    invocation: RuntimeToolInvocation,
    main: string,
    args: Readonly<Record<string, unknown>>,
    authorize: () => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const { project, line } = await this.#started(args["project"]);
    const job = this.#jobOf(args);
    if (!(await this.#options.github?.home(project.id))) throw new ProjectToolError("NEEDS_GITHUB");
    const after =
      args["after"] === undefined ? undefined : await this.#threadNamed(project, args["after"]);
    if ((await this.#options.desk.remainingMicros(line.threadId)) <= 0)
      throw new ProjectToolError("OVER_BUDGET");
    await authorize();
    await this.#remember(project, invocation);
    const { runId, toolCallId } = invocation;
    const added = await this.#openOrPlan(
      project,
      main,
      { ...job, key: [runId, toolCallId], runId, toolCallId },
      after,
    );
    return { value: { added: true, project: project.name, ...added } };
  }

  async #drop(
    args: Readonly<Record<string, unknown>>,
    authorize: () => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const { project } = await this.#started(args["project"]);
    const wanted = oneLine(textArgument(args["line"], REPOSITORY_LIMIT));
    const plans = await this.#plansOf(project);
    const plan = plans.find(({ title }) => title === wanted);
    if (!plan)
      throw new ProjectToolError(
        "UNKNOWN_LINE",
        undefined,
        plans.map(({ title }) => title),
      );
    await authorize();
    await this.#options.github?.dropPlannedLine(plan.id);
    return { value: { dropped: true, project: project.name, title: plan.title } };
  }

  async #mergeAsked(
    invocation: RuntimeToolInvocation,
    args: Readonly<Record<string, unknown>>,
    authorize: (approval: ProjectApproval) => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const { project, line } = await this.#started(args["project"], args["line"]);
    const pull = await this.#askedPull(line);
    const { title, url } = await (this.#options.github as ProjectGithub).note(pull);
    await authorize({
      project: project.name,
      title: `合并：${title}`,
      body: `把这个 PR 合进主分支：${url}\n\n会先并上最新的主分支，检查全过才合。`,
    });
    await this.#remember(project, invocation);
    await this.#merging?.queue(line, pull);
    return { value: { queued: true, project: project.name, pull_request: url } };
  }

  async merge(projectId: string, threadId: string, number: number, head: string): Promise<void> {
    const project = await this.#projectById(projectId);
    const line = this.#makers(project).find((one) => one.threadId === threadId);
    if (!line) throw new ProjectToolError("UNKNOWN_LINE");
    const pull = await this.#options.github?.latest(line);
    if (pull?.number === number && pull.merge && pull.merge.state !== "asked") return;
    const asked = await this.#askedPull(line);
    if (asked.number !== number || asked.headCommit !== head)
      throw new ProjectToolError("NOT_ACCEPTED");
    await this.#merging?.queue(line, asked);
  }

  async setAutoMerge(projectId: string, on: boolean): Promise<void> {
    const { github } = this.#options;
    if (!(await github?.home(projectId))) throw new ProjectToolError("NEEDS_GITHUB");
    await github?.setAutoMerge(projectId, on);
  }

  async #askedPull(line: ProjectLineRecord): Promise<ProjectPullRecord> {
    const pull = await this.#options.github?.latest(line);
    if (pull?.state !== "open" || pull.merge?.state !== "asked")
      throw new ProjectToolError("NOT_ACCEPTED");
    return pull;
  }

  async #autoMerge(
    args: Readonly<Record<string, unknown>>,
    authorize: (approval?: ProjectApproval) => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const { project } = await this.#started(args["project"]);
    const on = args["on"];
    if (typeof on !== "boolean") throw wrongArgument("on", "not_allowed_value");
    const home = await this.#options.github?.home(project.id);
    if (!home) throw new ProjectToolError("NEEDS_GITHUB");
    await authorize(
      on
        ? {
            project: project.name,
            title: `打开自动合并：${project.name}`,
            body: `以后 ${home.repository} 里 Himawari 开的 PR，检查和验收全过就自动合进主分支，不再每次问你。改了检查配置的、合了会对外发布的，仍然先问。随时能关。`,
          }
        : undefined,
    );
    await this.setAutoMerge(project.id, on);
    return { value: { project: project.name, auto_merge: on } };
  }

  async #placeFor(
    name: string,
    wanted: unknown,
  ): Promise<{ readonly choice: RepositoryChoice | undefined; readonly words: string }> {
    const { github, store } = this.#options;
    const project = await store.read({ ...this.#scope, name });
    const kept = project && (await github?.home(project.id));
    const asked =
      wanted === undefined ? undefined : oneLine(textArgument(wanted, REPOSITORY_LIMIT));
    if (kept) {
      const [, short] = kept.repository.split("/");
      if (
        asked &&
        ![kept.repository, short].some((one) => one?.toLowerCase() === asked.toLowerCase())
      )
        throw new ProjectToolError("REPOSITORY_CHOSEN");
      return { choice: undefined, words: PLACE_WORDS.existing(kept) };
    }
    if (!github) {
      if (asked !== undefined && asked !== "none")
        throw new ProjectToolError("GITHUB_NOT_CONNECTED");
      return { choice: { kind: "none" }, words: PLACE_WORDS.none({}) };
    }
    if (asked === undefined) throw wrongArgument("repository", "missing");
    const choice = await this.#onGithub(() => github.choose(asked));
    if (!choice) throw wrongArgument("repository", "not_allowed_value");
    return {
      choice,
      words: PLACE_WORDS[choice.kind](
        choice.kind === "new"
          ? { repository: choice.name }
          : choice.kind === "existing"
            ? choice
            : {},
      ),
    };
  }

  async #makeRepository(repository: string, project: string) {
    const github = this.#options.github as ProjectGithub;
    return this.#onGithub(() => github.create(repository, project));
  }

  async #onGithub<Value>(act: () => Promise<Value>): Promise<Value> {
    try {
      return await act();
    } catch (error) {
      if (!(error instanceof GithubAppError)) throw error;
      if (error.status === 422) throw new ProjectToolError("REPOSITORY_NAME_TAKEN");
      if (error.code === "GITHUB_UNREACHABLE") throw new ProjectToolError("GITHUB_UNAVAILABLE");
      const open = await this.#options.github?.installUrl().catch(() => undefined);
      throw new ProjectToolError("REPOSITORY_NOT_ALLOWED", open);
    }
  }

  async #githubWords(projectId: string, threadId: string): Promise<readonly string[]> {
    const home = await this.#options.github?.home(projectId);
    if (!home) return [];
    return [
      renderPrompt(PROJECT_GITHUB_BRIEF, {
        repository: home.repository,
        branch: home.defaultBranch,
        prefix: lineBranchPrefix(threadId),
      }),
    ];
  }

  async #afterMerge(line: ProjectLineRecord): Promise<readonly string[]> {
    const { github } = this.#options;
    const pull = await github?.latest(line);
    if (!github || pull?.state !== "merged") return [];
    return [renderPrompt(PROJECT_PULL_MERGED, { url: (await github.note(pull)).url })];
  }

  #remember(project: ProjectRecord, { runId }: RuntimeToolInvocation): Promise<void> {
    const now = this.#options.clock.now();
    return this.#options.store.rememberRun({ ...this.#scope, projectId: project.id, runId, now });
  }

  async #change(
    invocation: RuntimeToolInvocation,
    args: Readonly<Record<string, unknown>>,
    authorize: () => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const { project, line } = await this.#started(args["project"], args["line"]);
    const text = textArgument(args["text"], TEXT_LIMIT);
    const added = args["done_when"] === undefined ? [] : requirementsArgument(args["done_when"]);
    const title = added.length === 0 ? undefined : this.#title(args["title"]);
    if ((await this.#options.desk.remainingMicros(line.threadId)) <= 0)
      throw new ProjectToolError("OVER_BUDGET");
    await authorize();
    await this.#remember(project, invocation);
    const key = [invocation.runId, invocation.toolCallId];
    await this.#stopCheck(project, line);
    const before = await this.#round(line);
    const { github } = this.#options;
    const asking = await github?.latest(line);
    const decides = asking && (await github?.note(asking))?.conflict?.question;
    const round: ProjectRound = {
      ...before,
      title: title ?? before.title,
      changes: added.length === 0 && !decides ? before.changes : [...before.changes, text],
      requirements: together(before.requirements, added),
      since: this.#options.clock.now(),
    };
    await this.#goOn(
      line,
      await this.#putRound(key, round),
      [
        added.length === 0
          ? text
          : renderPrompt(PROJECT_CHANGE_BRIEF, { change: text, requirements: numbered(added) }),
        ...(await this.#afterMerge(line)),
      ].join("\n\n"),
      key,
    );
    return { value: { told: true, project: project.name, subthread: line.threadId } };
  }

  async #restore(
    invocation: RuntimeToolInvocation,
    main: string,
    args: Readonly<Record<string, unknown>>,
    authorize: () => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const { project, line: first } = await this.#started(args["project"]);
    const version = project.versions.find(({ number }) => number === args["version"]);
    if (!version) throw new ProjectToolError("UNKNOWN_VERSION");
    if (await this.#options.github?.home(project.id)) {
      const pulls = (await this.#options.github?.pulls(project.id)) ?? [];
      const merged = pulls.some(({ merge }) => merge?.version === version.number);
      if (!merged) throw new ProjectToolError("NOT_ACCEPTED");
      await authorize();
      await this.#remember(project, invocation);
      const { runId, toolCallId } = invocation;
      const tag = versionTag(version.number);
      const subthread = await this.#openJob(
        project,
        {
          title: `回到第 ${version.number} 版`,
          text: renderPrompt(PROJECT_RESTORE_JOB, { tag }),
          requirements: [
            {
              id: `r:restored-${version.number}`,
              text: renderPrompt(PROJECT_REQUIREMENT_RESTORED, { tag }),
            },
          ],
          key: [runId, toolCallId],
          runId,
          toolCallId,
        },
        undefined,
        main,
      );
      return { value: { started: true, project: project.name, subthread } };
    }
    const line = first;
    if ((await this.#options.desk.line(line.threadId))?.status === "open")
      throw new ProjectToolError("BUSY");
    await authorize();
    const { repository } = this.#options;
    const state = await repository.state(line);
    if (state.kind !== "committed") throw new ProjectToolError("UNCOMMITTED");
    const commit = await repository.back(line, version.number, `回到第 ${version.number} 版`);
    const titleRef = `project-version-title:${digest([invocation.runId, invocation.toolCallId])}`;
    await this.#put(titleRef, `回到第 ${version.number} 版`);
    const added = await this.#addVersion(line, {
      commit,
      checkId: version.checkId,
      titleRef,
      backTo: version.number,
    });
    await this.#remember(project, invocation);
    return { value: { restored: true, project: project.name, version: added } };
  }

  async #budget(
    invocation: RuntimeToolInvocation,
    args: Readonly<Record<string, unknown>>,
    authorize: (approval: ProjectApproval) => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const { project } = await this.#started(args["project"]);
    const budgetMicros = budgetArgument(args["budget"]);
    if (budgetMicros === undefined) throw wrongArgument("budget", "missing");
    const order = project.order as NonNullable<ProjectRecord["order"]>;
    const spent = project.spentMicros - order.spentBeforeMicros;
    if (budgetMicros <= spent) throw new ProjectToolError("BUDGET_TOO_LOW");
    await authorize({
      project: project.name,
      title: `加钱：${project.name}`,
      body: `这份开工单原来最多花 ${dollars(order.budgetMicros)} 美元，已经花了 ${dollars(spent)} 美元。改成最多花 ${dollars(budgetMicros)} 美元，接着做。`,
    });
    const key = [invocation.runId, invocation.toolCallId];
    const raised = await this.#options.store.placeOrder({
      ...this.#scope,
      projectId: project.id,
      projectName: project.name,
      orderKey: digest(key),
      contentRef: order.contentRef,
      budgetMicros,
      raisesBudgetOnly: true,
      now: this.#options.clock.now(),
    });
    await this.#remember(raised, invocation);
    for (const maker of this.#makers(raised)) {
      const stopped = (await this.#options.desk.line(maker.threadId))?.budgetHitAt != null;
      await this.#options.desk.setBudget(maker.threadId, this.#capOf(raised));
      if (!stopped) continue;
      const check = await this.#openCheck(raised, maker);
      await this.#options.desk.say(check?.threadId ?? maker.threadId, PROJECT_BUDGET_RAISED.text, [
        ...key,
        maker.threadId,
      ]);
    }
    return { value: { raised: true, project: project.name, budget_dollars: args["budget"] } };
  }

  async #view(name: unknown): Promise<unknown> {
    if (name === undefined)
      return {
        projects: await Promise.all(
          (await this.#options.store.list(this.#scope)).map(async (project) => ({
            project: project.name,
            status: mostUrgent(await this.#lineSummaries(project)),
            versions: project.versions.length,
            spent_dollars: dollars(project.spentMicros),
          })),
        ),
      };
    const project = await this.#known(name);
    const order = project.order;
    const content = order ? await this.#get<ProjectOrder>(order.contentRef) : undefined;
    const lines = await this.#lineSummaries(project);
    const home = await this.#options.github?.home(project.id);
    const [only, ...others] = lines;
    return {
      project: project.name,
      status: mostUrgent(lines),
      spent_dollars: dollars(project.spentMicros),
      ...(order && content
        ? {
            order: {
              goal: content.goal,
              background: content.background,
              avoid: content.avoid,
              done_when: content.requirements.map(({ text }) => text),
              budget_dollars: dollars(order.budgetMicros),
              spent_dollars: dollars(project.spentMicros - order.spentBeforeMicros),
              agreed_at: order.agreedAt,
            },
          }
        : {}),
      versions: await Promise.all(
        project.versions.map(async (version) => ({
          version: version.number,
          title: await this.#get<string>(version.titleRef),
          commit: version.commit.slice(0, 12),
          at: version.createdAt,
          ...(version.backTo === null ? {} : { back_to: version.backTo }),
        })),
      ),
      ...(home
        ? {
            github: {
              repository: `https://github.com/${home.repository}`,
              auto_merge: home.autoMerge,
            },
          }
        : {}),
      ...(others.length > 0
        ? {
            lines: await Promise.all(
              lines.map(async ({ title, state, after, threadId }) => ({
                line: title,
                status: state,
                ...(after === null
                  ? {}
                  : { after: lines.find((one) => one.threadId === after)?.title ?? after }),
                ...(await this.#lineView(project, threadId)),
              })),
            ),
          }
        : await this.#lineView(project, only?.threadId ?? null)),
    };
  }

  async #lineView(project: ProjectRecord, threadId: string | null): Promise<object> {
    const line = this.#makers(project).find((one) => one.threadId === threadId);
    if (!line) return {};
    const [latest] = await this.#checksOf(line, 1);
    const { github } = this.#options;
    const pull = await github?.latest(line);
    const note = pull && (await github?.note(pull));
    return {
      ...(latest
        ? {
            latest_check: {
              commit: latest.check.version?.slice(0, 12),
              state: latest.check.status,
              results: judged(latest.items).map((item) => ({
                requirement: item.requirement.text,
                outcome: item.outcome ?? "not_yet",
                reason: item.reason,
              })),
            },
          }
        : {}),
      ...(pull && note
        ? {
            pull_request: {
              title: note.title,
              url: note.url,
              state: pull.state,
              checks: pull.checks,
              failing: note.items
                .filter(({ state }) => state === "failed")
                .map(({ name, url }) => ({ name, url })),
              ...(note.conflict ? { conflict: note.conflict } : {}),
              looked_at: pull.lookedAt,
            },
          }
        : {}),
      subthread: line.threadId,
    };
  }

  async #ended(
    run: EndedProjectRun,
    answer: (runId: string) => Promise<string | undefined>,
  ): Promise<void> {
    const line = await this.#options.store.readLine({ ...this.#scope, threadId: run.threadId });
    const thread = await this.#options.desk.line(run.threadId);
    if (!line) return;
    if (thread?.status !== "open" || run.status === "cancelled") {
      if (line.checksThreadId !== null)
        await this.#options.repository.clearCheck(
          await this.#checkedLine(line),
          projectCheckPlace(line.threadId),
        );
      return;
    }
    const said = async (runId: string) => {
      const text = await answer(runId);
      if (text === undefined) throw new Error("PROJECT_LINE_ANSWER_MISSING");
      return text;
    };
    if (run.status === "completed")
      return line.checksThreadId === null
        ? this.#made(line, run.runId, await said(run.runId))
        : this.#checked(line, run.runId, said);
    if (await this.#options.desk.overBudget(run.threadId)) return;
    if (run.failuresInARow < FAILURES_BEFORE_STUCK)
      return this.#options.desk.continueAfterFailure(run.threadId, run.runId);
    if (line.checksThreadId === null)
      return this.#options.desk.stuck(run.threadId, run.runId, run.failuresInARow, PROJECT_TOOL);
    await this.#checkBroke(line, run.runId, said, PROJECT_NOT_CHECKED_BROKE_OFF.text);
  }

  async #made(
    line: ProjectLineRecord,
    runId: string,
    said: string,
    seen?: PullLook,
  ): Promise<void> {
    const { desk, repository, store } = this.#options;
    if (await this.#conflictTold(line, runId)) return;
    const state = await repository.state(line);
    if (state.kind !== "committed")
      return this.#remindOrStop(
        line,
        runId,
        said,
        state.kind === "no_commits"
          ? PROJECT_NO_COMMITS.text
          : renderPrompt(PROJECT_NOT_COMMITTED, { files: state.files }),
        PROJECT_NOT_CHECKED_UNCOMMITTED.text,
      );
    const passed = await this.#passedOnGithub(line, runId, state.commit, said, seen);
    if (!passed) return;
    const answer = said + (await this.#pullWords(line));
    const project = await this.#projectOf(line);
    const round = await this.#round(line);
    const order = await this.#orderOf(project);
    const base = round.job ? { goal: round.job.text, requirements: round.job.requirements } : order;
    const home = await this.#options.github?.home(line.projectId);
    const requirements = together(
      base.requirements,
      round.requirements,
      round.borrowed ?? [],
      home ? [HONEST_CHECKS] : [],
      passed.look?.record.checks === "not_started" ? [CHECKS_ON_COMPUTER] : [],
      home ? [PUBLISHES_NOTHING] : [],
    );
    const latest = project.versions
      .filter(({ lineThreadId }) => lineThreadId === line.threadId)
      .at(-1);
    const covers = (check: { readonly requirementIds: readonly string[] } | undefined) =>
      requirements.every(({ id }) => check?.requirementIds.includes(id));
    const before = latest && (await this.#options.acceptance.outcomes(latest.checkId));
    if (latest?.commit === state.commit && before && covers(before.check)) {
      const { checkId, commit } = latest;
      const work = { line, runId, checkId, commit, result: answer };
      if (!(await this.#merging?.accepted({ ...work, publishes: publishes(before.items) })))
        await desk.handBack(line.threadId, runId, answer);
      return;
    }
    const last = (await this.#checksOf(line, CHECKS_LOOKED_AT)).find(
      ({ check }) => check.status === "finished",
    );
    const same = last?.check.version === state.commit && covers(last.check);
    if (last && same && last.check.passed)
      return this.#accepted(line, last.check.id, state.commit, runId, answer);
    if (last && same)
      return desk.handBack(line.threadId, runId, this.#unfinished(last.items, answer));
    await repository.quiet(line);
    const openKey = digest([line.threadId, runId, "check"]);
    const checkThreadId = subthreadIdOf(openKey);
    await this.#options.acceptance.begin({
      id: projectCheckId(checkThreadId),
      subject: { kind: "project_line", id: line.threadId },
      version: state.commit,
      makerRunId: runId,
      requirements,
    });
    const maker = await desk.line(line.threadId);
    if (!maker) throw new Error("PROJECT_LINE_MISSING");
    await desk.open({
      openKey,
      parentThreadId: line.threadId,
      layers: LINE_LAYERS,
      matter: maker.matter,
      title: CHECK_TITLE,
      text: acceptanceBrief({
        goal: [
          base.goal,
          ...round.changes,
          ...(round.changes.length === 0 ? [] : [PROJECT_CHECK_LATER_WINS.text]),
        ].join("\n"),
        requirements,
        made: [
          {
            title: "代码",
            text: renderPrompt(PROJECT_CHECK_MADE, {
              changes: [
                ...(home
                  ? [renderPrompt(PROJECT_CHECK_MADE_PULL, { branch: home.defaultBranch })]
                  : []),
                ...(latest
                  ? [renderPrompt(PROJECT_CHECK_MADE_SINCE, { tag: versionTag(latest.number) })]
                  : []),
              ].join(""),
            }),
          },
        ],
      }),
      runId: maker.openedByRunId,
      register: (threadId) =>
        store.openLine({
          ...this.#scope,
          threadId,
          projectId: line.projectId,
          requirementsRef: null,
          checksThreadId: line.threadId,
          now: this.#options.clock.now(),
        }),
    });
  }

  async #checked(
    check: ProjectLineRecord,
    runId: string,
    said: (runId: string) => Promise<string>,
  ): Promise<void> {
    const { acceptance, desk, repository, store } = this.#options;
    const line = await this.#checkedLine(check);
    const id = projectCheckId(check.threadId);
    const open = await acceptance.outcomes(id);
    if (!open?.check.version) throw new Error("ACCEPTANCE_CHECK_MISSING");
    const commit = open.check.version;
    const place = projectCheckPlace(check.threadId);
    const changed = await repository.changedByCheck(line, place, commit);
    const unreported = open.items.filter(({ outcome }) => outcome === null);
    if (check.reminders < CHECK_REMINDERS && (changed !== "" || unreported.length > 0)) {
      await desk.say(
        check.threadId,
        [
          ...(changed === ""
            ? []
            : [renderPrompt(PROJECT_CHECK_CHANGED_FILES, { files: changed })]),
          ...(unreported.length === 0
            ? []
            : [
                renderPrompt(PROJECT_CHECK_UNREPORTED, {
                  numbers: unreported.map(({ number }) => number).join("、"),
                }),
              ]),
        ].join("\n\n"),
        [runId, "check-reminder"],
      );
      return store.setReminders({
        ...this.#scope,
        threadId: check.threadId,
        reminders: check.reminders + 1,
      });
    }
    const state = await repository.state(line);
    const same = changed === "" && state.kind === "committed" && state.commit === commit;
    if (!same) return this.#checkBroke(check, runId, said, PROJECT_NOT_CHECKED_CHANGED.text);
    const view = await acceptance.finish(id, commit);
    const answer = (await said(view.check.makerRunId)) + (await this.#pullWords(line));
    if (view.check.passed) await this.#accepted(line, view.check.id, commit, runId, answer);
    else await this.#notAccepted(line, runId, answer);
    await desk.settle(check.threadId, runId, judged(view.items).map(itemLine).join("\n"));
    await repository.clearCheck(line, place);
  }

  async #pullWords(line: ProjectLineRecord): Promise<string> {
    const { github } = this.#options;
    const pull = await github?.latest(line);
    if (!github || !pull || pull.state === "closed") return "";
    const { title, url, items } = await github.note(pull);
    const state = () => {
      if (pull.state === "merged") return PROJECT_PULL_IS_MERGED.text;
      if (pull.checks === "none") return PROJECT_PULL_NO_CHECKS.text;
      if (pull.checks === "not_started")
        return renderPrompt(PROJECT_PULL_CHECKS_ON_COMPUTER, {
          items: items
            .filter((item) => item.state === "not_started")
            .map(pullCheckLine)
            .join("\n"),
        });
      return PROJECT_PULL_CHECKS_PASSED.text;
    };
    return renderPrompt(PROJECT_RESULT_PULL, { title, url, state: state() });
  }

  async #accepted(
    line: ProjectLineRecord,
    checkId: string,
    commit: string,
    runId: string,
    answer: string,
  ): Promise<void> {
    const round = await this.#round(line);
    const titleRef = versionTitleRef(line, commit);
    await this.#put(titleRef, round.title);
    const { acceptance, desk, store } = this.#options;
    const view = await acceptance.outcomes(checkId);
    await store.setRequirements({
      ...this.#scope,
      threadId: line.threadId,
      requirementsRef: await this.#putRound([checkId, "accepted"], {
        ...round,
        changes: [],
        requirements: [],
        borrowed: [],
      }),
    });
    const said = {
      items: judged(view?.items ?? [])
        .map(itemLine)
        .join("\n"),
      answer,
    };
    const held = await this.#merging?.accepted({
      line,
      runId,
      checkId,
      commit,
      result: renderPrompt(PROJECT_RESULT_PULL_ACCEPTED, said),
      publishes: publishes(view?.items ?? []),
    });
    if (held) return;
    const version = await this.#addVersion(line, { commit, checkId, titleRef, backTo: null });
    await desk.handBack(
      line.threadId,
      runId,
      renderPrompt(PROJECT_RESULT_ACCEPTED, { version: String(version), ...said }),
    );
  }

  async #conflictTold(line: ProjectLineRecord, runId: string): Promise<boolean> {
    const { desk, github, repository, store } = this.#options;
    const pull = await github?.latest(line);
    const noted = pull && (await github?.note(pull));
    if (!github || !pull || !noted?.conflict?.open) return false;
    const { conflict, url } = noted;
    const told = await repository.conflict(line);
    if (!told) {
      if (line.reminders > 0 || conflict.question) {
        await github.noteConflict(pull, { ...conflict, open: false, question: "", choices: [] });
        return false;
      }
      await desk.say(line.threadId, PROJECT_CONFLICT_UNTOLD.text, [runId, "conflict-untold"]);
      await store.setReminders({ ...this.#scope, threadId: line.threadId, reminders: 1 });
      return true;
    }
    const asks = told.question !== "";
    await github.noteConflict(pull, { ...conflict, ...told, open: asks });
    await repository.conflictRead(line);
    if (!asks) return false;
    const round = await this.#round(line);
    await store.setRequirements({
      ...this.#scope,
      threadId: line.threadId,
      requirementsRef: await this.#putRound([runId, "asks"], { ...round, borrowed: [] }),
    });
    await desk.handBack(
      line.threadId,
      runId,
      renderPrompt(PROJECT_RESULT_CONFLICT_QUESTION, {
        url,
        theirs: told.theirs,
        ours: told.ours,
        question: told.question,
        choices: told.choices.map((choice, index) => `${index + 1}. ${choice}`).join("\n"),
      }),
    );
    return true;
  }

  async #notAccepted(line: ProjectLineRecord, runId: string, answer: string): Promise<void> {
    const checks = await this.#roundChecks(line, await this.#round(line));
    const last = checks[0];
    if (!last) throw new Error("ACCEPTANCE_CHECK_MISSING");
    const lacking = judged(last.items).filter(({ outcome }) => outcome !== "met");
    const givesUp = lacking.some(({ requirement, outcome }) => {
      const failed = checks.findIndex(({ items }) =>
        items.every((item) => item.requirement.id !== requirement.id || item.outcome === "met"),
      );
      const inARow = failed < 0 ? checks.length : failed;
      return (
        inARow >= (outcome === "unchecked" ? UNCHECKED_BEFORE_STOP : FAILED_CHECKS_BEFORE_STOP)
      );
    });
    const { desk } = this.#options;
    if (givesUp) return desk.handBack(line.threadId, runId, this.#unfinished(last.items, answer));
    await desk.say(
      line.threadId,
      renderPrompt(PROJECT_NOT_ACCEPTED, {
        count: String(lacking.length),
        items: lacking.map(itemLine).join("\n"),
      }),
      [runId, "not-accepted"],
    );
  }

  async #checkBroke(
    check: ProjectLineRecord,
    runId: string,
    said: (runId: string) => Promise<string>,
    why: string,
  ): Promise<void> {
    const { acceptance, desk, repository } = this.#options;
    const line = await this.#checkedLine(check);
    const { check: ended } = await acceptance.finish(projectCheckId(check.threadId), null);
    await desk.handBack(
      line.threadId,
      runId,
      renderPrompt(PROJECT_RESULT_NOT_CHECKED, { why, answer: await said(ended.makerRunId) }),
    );
    await desk.settle(check.threadId, runId, why);
    await repository.clearCheck(line, projectCheckPlace(check.threadId));
  }

  #unfinished(items: readonly AcceptanceOutcomeItem[], answer: string): string {
    const lacking = judged(items).filter(({ outcome }) => outcome !== "met");
    return renderPrompt(PROJECT_RESULT_UNFINISHED, {
      count: String(lacking.length),
      items: judged(items).map(itemLine).join("\n"),
      answer,
    });
  }

  async #addVersion(line: ProjectLineRecord, version: NewVersion): Promise<number> {
    const number = await this.#saveVersion(line, version);
    await this.#keepVersion(line, number, version.commit);
    return number;
  }

  async #saveVersion(line: ProjectLineRecord, version: NewVersion): Promise<number> {
    const { store, clock } = this.#options;
    const { number } = await store.addVersion({
      ...this.#scope,
      projectId: line.projectId,
      lineThreadId: line.threadId,
      ...version,
      now: clock.now(),
    });
    return number;
  }

  async #keepVersion(line: ProjectLineRecord, number: number, commit: string): Promise<void> {
    const { repository, onFailure } = this.#options;
    const home = await this.#options.github?.home(line.projectId);
    await repository.tag(line, number, commit, home?.defaultBranch);
    await repository
      .program(line)
      .then((program) => this.#put(programRef(line.projectId, number), program))
      .catch((error: unknown) => {
        onFailure?.("PROJECT_PROGRAM_NOT_READ", error);
      });
    await repository.keep(line).catch((error: unknown) => {
      onFailure?.("PROJECT_COPY_NOT_KEPT", error);
    });
  }

  async #asks(line: ProjectLineRecord) {
    const round = await this.#round(line);
    const base = round.job ?? (await this.#orderOf(await this.#projectOf(line)));
    const [latest] = await this.#checksOf(line, 1);
    const kept = (latest?.items ?? []).map(({ requirement }) => requirement);
    return {
      title: round.title,
      requirements: together(base.requirements, round.requirements, kept).filter(
        ({ id }) => !GENERAL_REQUIREMENTS.has(id),
      ),
    };
  }

  async #goOnWith(
    line: ProjectLineRecord,
    text: string,
    key: unknown,
    borrowed?: readonly AcceptanceRequirement[],
  ): Promise<void> {
    const round = await this.#round(line);
    const roundRef = borrowed
      ? await this.#putRound([key, "borrowed"], {
          ...round,
          borrowed: together(round.borrowed ?? [], borrowed),
        })
      : (line.requirementsRef as string);
    await this.#goOn(line, roundRef, text, key);
  }

  async #goOn(line: ProjectLineRecord, roundRef: string, text: string, key: unknown) {
    const { desk, store, clock, github } = this.#options;
    const pull = await github?.latest(line);
    if (pull) await github?.dropMerge(pull);
    const at = { ...this.#scope, threadId: line.threadId };
    await store.setRequirements({ ...at, requirementsRef: roundRef });
    await store.setReminders({ ...at, reminders: 0 });
    await this.#options.github?.stopWaiting(line);
    await store.resumeLine({ ...at, now: clock.now() });
    await desk.say(line.threadId, text, key);
  }

  async #stopCheck(project: ProjectRecord, line: ProjectLineRecord): Promise<void> {
    const check = await this.#openCheck(project, line);
    if (check) await this.#options.desk.stop(check.threadId);
  }

  async #openCheck(
    project: ProjectRecord,
    line: ProjectLineRecord,
  ): Promise<ProjectLineRecord | undefined> {
    const latest = project.lines.filter((item) => item.checksThreadId === line.threadId).at(-1);
    const thread = latest && (await this.#options.desk.line(latest.threadId));
    return thread?.status === "open" ? latest : undefined;
  }

  #checksOf(line: ProjectLineRecord, limit: number) {
    return this.#options.acceptance.list({ kind: "project_line", id: line.threadId }, limit);
  }

  async #roundChecks(line: ProjectLineRecord, round: ProjectRound) {
    return (await this.#checksOf(line, CHECKS_LOOKED_AT)).filter(
      ({ check }) => check.status === "finished" && check.startedAt >= round.since,
    );
  }

  async #checkedLine(check: ProjectLineRecord): Promise<ProjectLineRecord> {
    const line = await this.#options.store.readLine({
      ...this.#scope,
      threadId: check.checksThreadId as string,
    });
    if (!line) throw new Error("PROJECT_LINE_MISSING");
    return line;
  }

  async #started(
    name: unknown,
    wanted?: unknown,
  ): Promise<{ readonly project: ProjectRecord; readonly line: ProjectLineRecord }> {
    const project = await this.#known(name);
    const line = this.#lineOf(project);
    if (!project.order || !line) throw new ProjectToolError("NOT_STARTED");
    if (wanted === undefined) return { project, line };
    const threadId = await this.#threadNamed(project, wanted);
    const named = this.#makers(project).find((one) => one.threadId === threadId);
    if (!named) throw new ProjectToolError("NOT_STARTED");
    return { project, line: named };
  }

  async #plansOf(project: ProjectRecord) {
    const planned = ((await this.#options.github?.plannedLines()) ?? []).filter(
      ({ projectId }) => projectId === project.id,
    );
    return Promise.all(
      planned.map(async ({ id, contentRef }) => ({
        id,
        title: (await this.#get<ProjectPlan>(contentRef)).title,
      })),
    );
  }

  async #threadNamed(project: ProjectRecord, value: unknown): Promise<string> {
    const wanted = oneLine(textArgument(value, REPOSITORY_LIMIT));
    const known = [
      ...(await Promise.all(
        this.#makers(project).map(async (line) => ({
          threadId: line.threadId,
          title: (await this.#round(line)).title,
        })),
      )),
      ...(await this.#plansOf(project)).map(({ id, title }) => ({
        threadId: subthreadIdOf(id),
        title,
      })),
    ];
    const found = known.filter(({ threadId, title }) => threadId === wanted || title === wanted);
    if (found.length !== 1)
      throw new ProjectToolError(
        found.length === 0 ? "UNKNOWN_LINE" : "WHICH_LINE",
        undefined,
        known.map(({ threadId, title }) => `${title}（${threadId}）`),
      );
    return (found[0] as { readonly threadId: string }).threadId;
  }

  async #known(name: unknown): Promise<ProjectRecord> {
    const project = await this.#options.store.read({ ...this.#scope, name: this.#name(name) });
    if (!project) throw new ProjectToolError("UNKNOWN_PROJECT");
    return project;
  }

  #projectOf(line: ProjectLineRecord): Promise<ProjectRecord> {
    return this.#projectById(line.projectId);
  }

  async #projectById(projectId: string): Promise<ProjectRecord> {
    const project = await this.#options.store.read({ ...this.#scope, projectId });
    if (!project) throw new Error("PROJECT_MISSING");
    return project;
  }

  #lineOf(project: ProjectRecord): ProjectLineRecord | undefined {
    const makers = this.#makers(project);
    const first = subthreadIdOf(project.id.slice(PROJECT_ID_PREFIX.length));
    return makers.find(({ threadId }) => threadId === first) ?? makers[0];
  }

  #makers(project: ProjectRecord): readonly ProjectLineRecord[] {
    return project.lines.filter(({ checksThreadId }) => checksThreadId === null);
  }

  #capOf({ order }: ProjectRecord): number {
    if (!order) throw new Error("PROJECT_ORDER_MISSING");
    return order.spentBeforeMicros + order.budgetMicros;
  }

  #orderOf({ order }: ProjectRecord): Promise<ProjectOrder> {
    if (!order) throw new Error("PROJECT_ORDER_MISSING");
    return this.#get<ProjectOrder>(order.contentRef);
  }

  #round(line: ProjectLineRecord): Promise<ProjectRound> {
    if (line.requirementsRef === null) throw new Error("PROJECT_ROUND_MISSING");
    return this.#get<ProjectRound>(line.requirementsRef);
  }

  async #putRound(key: unknown, round: ProjectRound): Promise<string> {
    const ref = `project-round:${digest(key)}`;
    await this.#put(ref, round);
    return ref;
  }

  #name(value: unknown): string {
    return oneLine(textArgument(value, NAME_LIMIT));
  }

  #title(value: unknown): string {
    if (missingArguments({ title: value }, ["title"]).length > 0)
      throw wrongArgument("title", "missing");
    return oneLine(textArgument(value, TITLE_LIMIT));
  }

  async #get<Value>(ref: string): Promise<Value> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) throw new Error("PROJECT_CONTENT_MISSING");
    return JSON.parse(
      new TextDecoder().decode(
        await this.#options.protector.unprotect({ ...this.#scope, payload }),
      ),
    ) as Value;
  }

  async #put(ref: string, value: unknown): Promise<void> {
    if (await this.#options.payloads.get(ref as never)) return;
    await this.#options.payloads.put(
      await this.#options.protector.protect({
        ...this.#scope,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(JSON.stringify(value)),
        createdAt: this.#options.clock.now(),
      }),
    );
  }
}
