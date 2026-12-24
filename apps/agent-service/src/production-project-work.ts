import { createHash } from "node:crypto";
import type {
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
import type {
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
} from "@himawari-agent/application/runtime-port";
import { GithubAppError } from "@himawari-agent/platform-node";
import {
  PROJECT_BUDGET_RAISED,
  PROJECT_CHANGE_BRIEF,
  PROJECT_CHECK_CHANGED_FILES,
  PROJECT_CHECK_MADE,
  PROJECT_CHECK_MADE_PULL,
  PROJECT_CHECK_MADE_SINCE,
  PROJECT_CHECK_UNREPORTED,
  PROJECT_CHECKS_FAILED,
  PROJECT_CHECKS_NOT_STARTED,
  PROJECT_GITHUB_BRIEF,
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
  PROJECT_RESULT_ACCEPTED,
  PROJECT_RESULT_CHECKS_STUCK,
  PROJECT_RESULT_NOT_CHECKED,
  PROJECT_RESULT_PULL,
  PROJECT_RESULT_UNFINISHED,
  renderPrompt,
  TOOL_MANAGE_PROJECT,
  TOOL_RESULT_PROJECT_REJECTED,
} from "@himawari-agent/prompt-catalog";
import {
  type AcceptanceOutcomeItem,
  type AcceptanceRequirement,
  acceptanceBrief,
  type ProductionAcceptance,
} from "./production-acceptance.js";
import {
  lineBranchPrefix,
  type ProjectGithub,
  type PullCheck,
  type PullLook,
  type RepositoryChoice,
} from "./production-project-github.js";
import { type ProjectRepository, versionTag } from "./production-project-repository.js";
import {
  budgetArgument,
  oneLine,
  onlyArguments,
  type ProjectDesk,
  type ProjectRunEndings,
  subthreadIdOf,
  textArgument,
} from "./production-subthreads.js";
import { SubthreadToolError } from "./production-thread-tasks.js";

export const PROJECT_TOOL = "project_manage";
export const PROJECT_CAPABILITY_REF = "owner.project.manage";
export const PROJECT_ACTIONS = ["start", "change", "restore", "budget", "view"] as const;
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
const PUSH_ARRIVES_WITHIN_MS = 60_000;
const CHECKS_END_WITHIN_MS = 6 * 60 * 60_000;
const COMMIT_SHOWN = 12;

const digest = (value: unknown, length = 32) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

const dollars = (micros: number) => (micros / MICROS).toFixed(2);

export const projectCheckId = (threadId: string) => `acceptance:${threadId}`;
export const projectCheckPlace = (threadId: string) => `check-${digest(threadId, 12)}`;

export class ProjectToolError extends Error {
  readonly code:
    | "INPUT_INVALID"
    | "NOT_HERE"
    | "UNKNOWN_PROJECT"
    | "UNKNOWN_VERSION"
    | "NOT_STARTED"
    | "BUSY"
    | "OVER_BUDGET"
    | "BUDGET_TOO_LOW"
    | "UNCOMMITTED"
    | "REPOSITORY_CHOSEN"
    | "REPOSITORY_NAME_TAKEN"
    | "REPOSITORY_NOT_ALLOWED"
    | "GITHUB_NOT_CONNECTED"
    | "GITHUB_UNAVAILABLE";
  readonly open: string | undefined;

  constructor(code: ProjectToolError["code"], open?: string) {
    super(code);
    this.name = "ProjectToolError";
    this.code = code;
    this.open = open;
  }
}

export const projectToolRejection = (error: unknown) => ({
  errorCode:
    error instanceof ProjectToolError || error instanceof SubthreadToolError
      ? error.code
      : "PROJECT_UNAVAILABLE",
  note: TOOL_RESULT_PROJECT_REJECTED.text,
  ...(error instanceof ProjectToolError && error.open ? { open: error.open } : {}),
});

export interface ProjectApproval {
  readonly project: string;
  readonly title: string;
  readonly body: string;
}

interface ProjectOrder {
  readonly title: string;
  readonly goal: string;
  readonly background: string;
  readonly avoid: string;
  readonly requirements: readonly AcceptanceRequirement[];
}

interface ProjectRound {
  readonly title: string;
  readonly changes: readonly string[];
  readonly requirements: readonly AcceptanceRequirement[];
  readonly since: string;
}

export interface ProductionProjectWorkOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly store: ProjectStorePort;
  readonly desk: ProjectDesk;
  readonly acceptance: ProductionAcceptance;
  readonly repository: ProjectRepository;
  readonly github?: ProjectGithub;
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
      },
      required: ["action"],
      additionalProperties: false,
    },
  };
}

const ALLOWED: Readonly<Record<ProjectAction, readonly string[]>> = {
  start: ["project", "title", "goal", "background", "done_when", "avoid", "budget", "repository"],
  change: ["project", "text", "title", "done_when"],
  restore: ["project", "version"],
  budget: ["project", "budget"],
  view: ["project"],
};

function requirementsArgument(value: unknown): readonly AcceptanceRequirement[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > REQUIREMENTS_LIMIT)
    throw new ProjectToolError("INPUT_INVALID");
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

const checkLine = ({ name, url, why }: PullCheck) =>
  `- ${oneLine(name)}${url && ` ${url}`}${why ? `：${oneLine(why)}` : ""}`;

const PLACE_WORDS: Readonly<
  Record<RepositoryChoice["kind"], (choice: { readonly repository?: string }) => string>
> = {
  none: () => "代码放在这个项目自己的电脑里，不放 GitHub",
  new: ({ repository }) =>
    `代码放在 GitHub：在你的账号里新建一个私有仓库 ${repository}，检查用 GitHub 的免费额度`,
  existing: ({ repository }) =>
    `代码放在你的 GitHub 仓库 ${repository}：会往里面推新分支、开 PR；不动主分支和别人的分支，每个 PR 等你点合并`,
};

const OUTCOME_WORDS = { met: "过了", unmet: "没过", unchecked: "没验到" } as const;

const itemLine = ({ number, requirement, outcome, reason }: AcceptanceOutcomeItem) =>
  `${number}. ${requirement.text}\n   ${OUTCOME_WORDS[outcome ?? "unchecked"]}：${oneLine(reason ?? "")}`;

export class ProductionProjectWork implements ProjectRunEndings {
  readonly #options: ProductionProjectWorkOptions;

  constructor(options: ProductionProjectWorkOptions) {
    this.#options = options;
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
    const { action, ...args } = invocation.arguments as Readonly<Record<string, unknown>>;
    if (!PROJECT_ACTIONS.includes(action as ProjectAction))
      throw new ProjectToolError("INPUT_INVALID");
    onlyArguments(args, ALLOWED[action as ProjectAction]);
    switch (action as ProjectAction) {
      case "start":
        return this.#start(invocation, conversation.threadId, args, hooks.authorize);
      case "change":
        return this.#change(invocation, args, hooks.authorize);
      case "restore":
        return this.#restore(invocation, args, hooks.authorize);
      case "budget":
        return this.#budget(invocation, args, hooks.authorize);
      case "view":
        await hooks.authorize();
        return { value: await this.#view(args["project"]) };
    }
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
    if (thread.status === "open" && pull.waitingRunId !== null) {
      const said = await answer(pull.waitingRunId);
      if (said === undefined) throw new Error("PROJECT_LINE_ANSWER_MISSING");
      return this.#made(line, pull.waitingRunId, said, look);
    }
    const known = pull.checks === "failed" && pull.headCommit === look.record.headCommit;
    if (
      thread.status === "returned" &&
      look.record.state === "open" &&
      look.record.checks === "failed" &&
      !known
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
    const items = look.failing.map(checkLine).join("\n");
    const tries = Object.fromEntries(
      look.failing.map(({ name }) => [name, (look.tries[name] ?? 0) + 1]),
    );
    if (Object.values(tries).some((count) => count > FIXES_BEFORE_STOP)) {
      await desk.handBack(
        line.threadId,
        runId,
        renderPrompt(PROJECT_RESULT_CHECKS_STUCK, { url: look.url, items, answer }),
      );
      return github?.save(look, { waitingRunId: null, tries: {} });
    }
    await this.#goOn(
      line,
      line.requirementsRef as string,
      renderPrompt(PROJECT_CHECKS_FAILED, { url: look.url, items }),
      [line.threadId, look.record.number, look.record.headCommit, runId, "checks-failed"],
    );
    await github?.save(look, { waitingRunId: null, tries });
  }

  async #runOnComputer(line: ProjectLineRecord, runId: string, look: PullLook): Promise<void> {
    await this.#goOn(
      line,
      line.requirementsRef as string,
      renderPrompt(PROJECT_CHECKS_NOT_STARTED, {
        url: look.url,
        items: look.notStarted.map(checkLine).join("\n"),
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
    const budgetMicros =
      budgetArgument(args["budget"]) ?? (await this.#options.desk.defaultBudgetMicros());
    const { choice, words } = await this.#placeFor(name, args["repository"]);
    await authorize({
      project: name,
      title: `开工：${name}`,
      body: [
        `要做成什么：${order.goal}`,
        `做到这几条才算做完：\n${numbered(order.requirements)}`,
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
      projectId: `project:${openKey}`,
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
    if (line && line.threadId !== subthreadIdOf(openKey)) {
      await this.#stopCheck(project, line);
      await this.#options.desk.setBudget(line.threadId, cap);
      await this.#goOn(line, roundRef, text, key);
      return { value: { started: true, project: name, subthread: line.threadId } };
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
    return { value: { started: true, project: name, subthread: threadId } };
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
    if (asked === undefined) throw new ProjectToolError("INPUT_INVALID");
    const choice = await this.#onGithub(() => github.choose(asked));
    if (!choice) throw new ProjectToolError("INPUT_INVALID");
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

  async #change(
    invocation: RuntimeToolInvocation,
    args: Readonly<Record<string, unknown>>,
    authorize: () => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const { project, line } = await this.#started(args["project"]);
    const text = textArgument(args["text"], TEXT_LIMIT);
    const added = args["done_when"] === undefined ? [] : requirementsArgument(args["done_when"]);
    const title = added.length === 0 ? undefined : this.#title(args["title"]);
    if ((await this.#options.desk.remainingMicros(line.threadId)) <= 0)
      throw new ProjectToolError("OVER_BUDGET");
    await authorize();
    const key = [invocation.runId, invocation.toolCallId];
    await this.#stopCheck(project, line);
    const before = await this.#round(line);
    const round: ProjectRound = {
      title: title ?? before.title,
      changes: added.length === 0 ? before.changes : [...before.changes, text],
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
    args: Readonly<Record<string, unknown>>,
    authorize: () => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const { project, line } = await this.#started(args["project"]);
    const version = project.versions.find(({ number }) => number === args["version"]);
    if (!version) throw new ProjectToolError("UNKNOWN_VERSION");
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
    return { value: { restored: true, project: project.name, version: added } };
  }

  async #budget(
    invocation: RuntimeToolInvocation,
    args: Readonly<Record<string, unknown>>,
    authorize: (approval: ProjectApproval) => Promise<void>,
  ): Promise<{ readonly value: unknown }> {
    const { project, line } = await this.#started(args["project"]);
    const budgetMicros = budgetArgument(args["budget"]);
    if (budgetMicros === undefined) throw new ProjectToolError("INPUT_INVALID");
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
    const stopped = (await this.#options.desk.line(line.threadId))?.budgetHitAt != null;
    await this.#options.desk.setBudget(line.threadId, this.#capOf(raised));
    if (stopped) {
      const check = await this.#openCheck(raised, line);
      await this.#options.desk.say(
        check?.threadId ?? line.threadId,
        PROJECT_BUDGET_RAISED.text,
        key,
      );
    }
    return { value: { raised: true, project: project.name, budget_dollars: args["budget"] } };
  }

  async #view(name: unknown): Promise<unknown> {
    if (name === undefined)
      return {
        projects: await Promise.all(
          (await this.#options.store.list(this.#scope)).map(async (project) => ({
            project: project.name,
            status: await this.#statusOf(project),
            versions: project.versions.length,
            spent_dollars: dollars(project.spentMicros),
          })),
        ),
      };
    const project = await this.#known(name);
    const line = this.#lineOf(project);
    const order = project.order;
    const content = order ? await this.#get<ProjectOrder>(order.contentRef) : undefined;
    const [latest] = line ? await this.#checksOf(line, 1) : [];
    return {
      project: project.name,
      status: await this.#statusOf(project),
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
      ...(latest
        ? {
            latest_check: {
              commit: latest.check.version?.slice(0, 12),
              state: latest.check.status,
              results: latest.items.map((item) => ({
                requirement: item.requirement.text,
                outcome: item.outcome ?? "not_yet",
                reason: item.reason,
              })),
            },
          }
        : {}),
      ...(await this.#githubView(project.id, line)),
      ...(line ? { subthread: line.threadId } : {}),
    };
  }

  async #githubView(projectId: string, line: ProjectLineRecord | undefined): Promise<object> {
    const found = await this.#options.github?.page(projectId, line?.threadId);
    if (!found) return {};
    const { pull } = found;
    return {
      github: {
        repository: found.url,
        ...(pull
          ? {
              pull_request: {
                title: pull.title,
                url: pull.url,
                state: pull.state,
                checks: pull.checks,
                failing: pull.items
                  .filter(({ state }) => state === "failed")
                  .map(({ name, url }) => ({ name, url })),
                looked_at: pull.lookedAt,
              },
            }
          : {}),
      },
    };
  }

  async #statusOf(project: ProjectRecord): Promise<string> {
    const line = this.#lineOf(project);
    const thread = line && (await this.#options.desk.line(line.threadId));
    if (!line || !thread) return "not_started";
    if (thread.status !== "open") return thread.status;
    if (thread.budgetHitAt !== null) return "over_budget";
    if (thread.stuckAt !== null) return "stuck";
    return (await this.#openCheck(project, line)) ? "checking" : "working";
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
    const order = await this.#orderOf(project);
    const round = await this.#round(line);
    const home = await this.#options.github?.home(line.projectId);
    const requirements = together(
      order.requirements,
      round.requirements,
      home ? [HONEST_CHECKS] : [],
      passed.look?.record.checks === "not_started" ? [CHECKS_ON_COMPUTER] : [],
    );
    const latest = project.versions.at(-1);
    const covers = (check: { readonly requirementIds: readonly string[] } | undefined) =>
      requirements.every(({ id }) => check?.requirementIds.includes(id));
    if (
      latest?.commit === state.commit &&
      covers((await this.#options.acceptance.outcomes(latest.checkId))?.check)
    )
      return desk.handBack(line.threadId, runId, answer);
    const last = (await this.#checksOf(line, CHECKS_LOOKED_AT)).find(
      ({ check }) => check.status === "finished",
    );
    if (last && !last.check.passed && last.check.version === state.commit && covers(last.check))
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
        goal: [order.goal, ...round.changes].join("\n"),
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
    await desk.settle(check.threadId, runId, view.items.map(itemLine).join("\n"));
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
            .map(checkLine)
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
    const titleRef = `project-version-title:${digest([line.threadId, commit])}`;
    await this.#put(titleRef, round.title);
    const number = await this.#addVersion(line, { commit, checkId, titleRef, backTo: null });
    const { acceptance, desk, store } = this.#options;
    const view = await acceptance.outcomes(checkId);
    await store.setRequirements({
      ...this.#scope,
      threadId: line.threadId,
      requirementsRef: await this.#putRound([checkId, "accepted"], {
        ...round,
        changes: [],
        requirements: [],
      }),
    });
    await desk.handBack(
      line.threadId,
      runId,
      renderPrompt(PROJECT_RESULT_ACCEPTED, {
        version: String(number),
        items: (view?.items ?? []).map(itemLine).join("\n"),
        answer,
      }),
    );
  }

  async #notAccepted(line: ProjectLineRecord, runId: string, answer: string): Promise<void> {
    const checks = await this.#roundChecks(line, await this.#round(line));
    const last = checks[0];
    if (!last) throw new Error("ACCEPTANCE_CHECK_MISSING");
    const lacking = last.items.filter(({ outcome }) => outcome !== "met");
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
    const lacking = items.filter(({ outcome }) => outcome !== "met");
    return renderPrompt(PROJECT_RESULT_UNFINISHED, {
      count: String(lacking.length),
      items: items.map(itemLine).join("\n"),
      answer,
    });
  }

  async #addVersion(
    line: ProjectLineRecord,
    version: {
      readonly commit: string;
      readonly checkId: string;
      readonly titleRef: string;
      readonly backTo: number | null;
    },
  ): Promise<number> {
    const { repository, store, clock, onFailure } = this.#options;
    const { number } = await store.addVersion({
      ...this.#scope,
      projectId: line.projectId,
      lineThreadId: line.threadId,
      ...version,
      now: clock.now(),
    });
    await repository.tag(line, number, version.commit);
    await repository.keep(line).catch((error: unknown) => {
      onFailure?.("PROJECT_COPY_NOT_KEPT", error);
    });
    return number;
  }

  async #goOn(line: ProjectLineRecord, roundRef: string, text: string, key: unknown) {
    const { desk, store, clock } = this.#options;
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
  ): Promise<{ readonly project: ProjectRecord; readonly line: ProjectLineRecord }> {
    const project = await this.#known(name);
    const line = this.#lineOf(project);
    if (!project.order || !line) throw new ProjectToolError("NOT_STARTED");
    return { project, line };
  }

  async #known(name: unknown): Promise<ProjectRecord> {
    const project = await this.#options.store.read({ ...this.#scope, name: this.#name(name) });
    if (!project) throw new ProjectToolError("UNKNOWN_PROJECT");
    return project;
  }

  async #projectOf(line: ProjectLineRecord): Promise<ProjectRecord> {
    const project = await this.#options.store.read({ ...this.#scope, projectId: line.projectId });
    if (!project) throw new Error("PROJECT_MISSING");
    return project;
  }

  #lineOf(project: ProjectRecord): ProjectLineRecord | undefined {
    return project.lines.filter(({ checksThreadId }) => checksThreadId === null).at(-1);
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
    const name = oneLine(textArgument(value, NAME_LIMIT));
    if (name === "") throw new ProjectToolError("INPUT_INVALID");
    return name;
  }

  #title(value: unknown): string {
    const title = oneLine(textArgument(value, TITLE_LIMIT));
    if (title === "") throw new ProjectToolError("INPUT_INVALID");
    return title;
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
