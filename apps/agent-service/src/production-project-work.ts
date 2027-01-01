import { createHash } from "node:crypto";
import type {
  ActionLedgerStorePort,
  ClockPort,
  EndedProjectRun,
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadStorePort,
  ProjectLineRecord,
  ProjectOrderRecord,
  ProjectPullRecord,
  ProjectRecord,
  ProjectRepositoryRecord,
  ProjectStorePort,
} from "@himawari-agent/application";
import {
  CHECKS_NOT_LOOSER_REQUIREMENT_ID,
  PUBLISHES_NOTHING_REQUIREMENT_ID,
} from "@himawari-agent/application/acceptance";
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
  PROJECT_CHECK_LIVE,
  PROJECT_CHECK_MADE,
  PROJECT_CHECK_MADE_PULL,
  PROJECT_CHECK_MADE_SINCE,
  PROJECT_CHECK_UNREPORTED,
  PROJECT_CHECKS_FAILED,
  PROJECT_CHECKS_NOT_STARTED,
  PROJECT_CONFLICT_UNTOLD,
  PROJECT_CONTRACT_KEEPS,
  PROJECT_CONTRACT_NOT_YOURS,
  PROJECT_CONTRACT_RENEWED,
  PROJECT_CONTRACT_USES,
  PROJECT_COORDINATOR_BOARD,
  PROJECT_FINDINGS,
  PROJECT_GITHUB_BRIEF,
  PROJECT_LETTER_OWNER_SILENT,
  PROJECT_LINE_AFTER,
  PROJECT_LINE_BRIEF,
  PROJECT_LINE_CALLED,
  PROJECT_LINE_CONTINUE,
  PROJECT_LINE_LATER_WORDS,
  PROJECT_LINE_OWNER_WORDS,
  PROJECT_LINE_STEPS_LEFT,
  PROJECT_LINE_STUCK,
  PROJECT_LINE_STUCK_AGAIN,
  PROJECT_LINE_TAKEN_OVER,
  PROJECT_LOOK_BRIEF,
  PROJECT_NEIGHBOURS,
  PROJECT_NEXT_FINAL_CHECK,
  PROJECT_NEXT_SAY_DONE,
  PROJECT_NO_COMMITS,
  PROJECT_NOT_ACCEPTED,
  PROJECT_NOT_CHECKED_BROKE_OFF,
  PROJECT_NOT_CHECKED_CHANGED,
  PROJECT_NOT_CHECKED_CHECKS_NEVER_ENDED,
  PROJECT_NOT_CHECKED_CONTRACTS,
  PROJECT_NOT_CHECKED_NO_PULL,
  PROJECT_NOT_CHECKED_UNCOMMITTED,
  PROJECT_NOT_COMMITTED,
  PROJECT_NOTE_ADDED,
  PROJECT_NOTES,
  PROJECT_ORDER_BRIEF,
  PROJECT_OWNER_CHANGE,
  PROJECT_PULL_BEHIND,
  PROJECT_PULL_CHECKS_ON_COMPUTER,
  PROJECT_PULL_CHECKS_PASSED,
  PROJECT_PULL_COMMENTS,
  PROJECT_PULL_IS_MERGED,
  PROJECT_PULL_MERGED,
  PROJECT_PULL_MISSING,
  PROJECT_PULL_NO_CHECKS,
  PROJECT_RED_BEFORE,
  PROJECT_REQUIREMENT_AFTER_REFUSAL,
  PROJECT_REQUIREMENT_CHECKS_NOT_LOOSER,
  PROJECT_REQUIREMENT_CHECKS_ON_COMPUTER,
  PROJECT_REQUIREMENT_HONEST_CHECKS,
  PROJECT_REQUIREMENT_KEPT_AS_TESTS,
  PROJECT_REQUIREMENT_PUBLISHES_NOTHING,
  PROJECT_REQUIREMENT_RESTORED,
  PROJECT_REQUIREMENT_USER_WORDS,
  PROJECT_REQUIREMENTS_REVISED,
  PROJECT_RESTORE_JOB,
  PROJECT_RESULT_ACCEPTED,
  PROJECT_RESULT_ALL_IN_MAIN,
  PROJECT_RESULT_ASK_TO_LAND,
  PROJECT_RESULT_CHECKS_STUCK,
  PROJECT_RESULT_CONFLICT_QUESTION,
  PROJECT_RESULT_FINAL_FAILED,
  PROJECT_RESULT_FINAL_NOT_CHECKED,
  PROJECT_RESULT_FINAL_PASSED,
  PROJECT_RESULT_LIVE_FAILED,
  PROJECT_RESULT_LIVE_PASSED,
  PROJECT_RESULT_MAIN_STUCK,
  PROJECT_RESULT_NOT_CHECKED,
  PROJECT_RESULT_PULL,
  PROJECT_RESULT_PULL_ACCEPTED,
  PROJECT_RESULT_STAGE_PASSED,
  PROJECT_RESULT_UNFINISHED,
  renderPrompt,
  TOOL_MANAGE_PROJECT,
  TOOL_RESULT_PROJECT_REJECTED,
  TOOL_RUN_PROJECT,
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
  type ToolRejection,
  wrongArgument,
} from "./production-action-arguments.js";
import type { ProductionProjectFiles } from "./production-project-files.js";
import {
  lineBranchPrefix,
  type ProjectGithub,
  type ProjectGithubPage,
  type ProjectLanding,
  type PullConflict,
  type PullFix,
  type PullLook,
  type RepositoryChoice,
} from "./production-project-github.js";
import {
  type LetterPiece,
  ProjectLetters,
  relatedPieces,
  type ShownLetter,
} from "./production-project-letters.js";
import {
  BOTH_SIDES,
  CHECKS_END_WITHIN_MS,
  ProjectMerging,
  pullCheckLine,
} from "./production-project-merging.js";
import {
  alreadyCovered,
  keptTwice,
  oneWalksFirst,
  overlappingPieces,
  type PlannedPiece,
  piecesInACircle,
  touchedBy,
} from "./production-project-plan.js";
import { type ProjectRepository, versionTag } from "./production-project-repository.js";
import {
  COORDINATOR_LAYERS,
  PROJECT_SPEECHES,
  type ProjectChoices,
  type ProjectMessenger,
  type ProjectSpeech,
  ProjectTalk,
  wordsWithFiles,
} from "./production-project-talk.js";
import {
  budgetArgument,
  oneLine,
  type ProjectDesk,
  type ProjectRunEndings,
  type SaidMessage,
  subthreadIdOf,
  textArgument,
} from "./production-subthreads.js";
import { SubthreadToolError } from "./production-thread-tasks.js";
import type { ProjectLetter, ProjectStep } from "./project-letter-extension.js";
import { recordProjectMerge } from "./project-merge-entry.js";

export const PROJECT_TOOL = "project_manage";
export const PROJECT_CAPABILITY_REF = "owner.project.manage";
export const MAIN_PROJECT_ACTIONS = ["start", "tell", "budget", "view"] as const;
type MainProjectAction = (typeof MAIN_PROJECT_ACTIONS)[number];
export const PROJECT_ACTIONS = [
  "plan",
  "add",
  "drop",
  "revise",
  "note",
  "forget",
  "change",
  "stop",
  "resume",
  "merge",
  "auto_merge",
  "restore",
  "final_check",
  "budget",
  "view",
  "code",
  "say",
  "choices",
  "to_main",
] as const;
type ProjectAction = (typeof PROJECT_ACTIONS)[number];
const CHANGES_THE_RESERVE: ReadonlySet<ProjectAction> = new Set([
  "plan",
  "add",
  "drop",
  "revise",
  "budget",
]);

const NAME_LIMIT = 60;
const TITLE_LIMIT = 20;
const REPOSITORY_LIMIT = 140;
const TEXT_LIMIT = Number.POSITIVE_INFINITY;
const MICROS = 1_000_000;
const LINE_LAYERS = COORDINATOR_LAYERS;
const LARGE_REPOSITORY_FILES = 300;
const ASK_MODEL_AGAIN_MS = 15 * 60_000;
const NEW_WAIT_MS = 60 * 60_000;
const FINAL_CHECK_AGAIN_MS = 5 * 60_000;
const FINAL_CHECK_DOUBLINGS = 5;
const FAILURES_BEFORE_STUCK = 3;
const STUCK_BEFORE_ASKING = 3;
const SESSION_ID = 12;
const REMINDERS = 2;
const CHECK_REMINDERS = 1;
const FAILED_CHECKS_BEFORE_STOP = 3;
const UNCHECKED_BEFORE_STOP = 2;
const CHECKS_LOOKED_AT = 20;
const CHECK_TITLE = "逐条验收";
const LETTER_ID = 12;
const LETTERS_SHOWN = 10;
const FINAL_CHECK_SHARE = 12;
const FINAL_CHECKS_LOOKED_AT = 20;
const FINAL_CHECK_TITLE = "最后总验";
const FIXES_BEFORE_STOP = 2;
const REPAIR_TITLE = "修好主分支";
const REPAIRS_BEFORE_STOP = 2;
const PROJECT_ID_PREFIX = "project:";
const PUSH_ARRIVES_WITHIN_MS = 60_000;
const COMMIT_SHOWN = 12;
const EARLIER_LIMIT = 30;
const OWNER_MESSAGES_PAGE = 50;
const SAID_LIMIT = 1000;
const PATH_LIMIT = 400;

const opened = (name: string) => `“${name}”开始了，先做什么马上告诉你。`;
const passedOn = (name: string) => `带给“${name}”了。`;
const MOVED_TO_MAIN = "转给主对话了。";
const NOTHING_BEFORE: ReadyToStart = { before: undefined, findings: [] };
const NOT_IN_MAIN = "还没合进主分支，或者主分支的检查还没过";
const MAIN_STILL_CHECKING = "合进主分支了，主分支的检查还在跑，跑完会再叫你，不用自己等";
const NOBODY_ON_IT = "还没有件去做";
const REVISED_SINCE = "要求改过，还没照新的验过";
const stagesToGo = (titles: readonly string[]) => `还有这几段没做完：${titles.join("、")}`;
const NOT_LANDED =
  "验过的这一版还在项目自己的总分支上，没合进仓库原来的主分支。问用户一次，他点头以后用 merge，不写 line：";
const NOT_TRIED_LIVE = "要发布的，还没有在真的网址上照总清单再试一遍";
const liveSubject = (projectId: string) => `${projectId}:live`;
const NO_FINAL_CHECK = "几件都合好了，但还没有对着最新一版把全部清单再验一遍";

const mentions = (text: string, micros: number) =>
  (text.match(/\d+(?:\.\d+)?/gu) ?? []).some(
    (number) => Math.round(Number(number) * MICROS) === micros,
  );
const budgetSubject = (micros: number, everyProject: boolean) =>
  `${everyProject ? "every-project" : "budget"}:${micros}`;
const repositorySubject = (repository: string) => `repository:${repository.toLowerCase()}`;
const withoutSpaces = (value: string) => value.replace(/\s+/gu, "");
const bare = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

const digest = (value: unknown, length = 32) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

const dollars = (micros: number) => (micros / MICROS).toFixed(2);

const programRef = (projectId: string, number: number) =>
  `project-version-program:${digest([projectId, number])}`;
export const projectCheckId = (threadId: string) => `acceptance:${threadId}`;
export const projectCheckPlace = (threadId: string) => `check-${digest(threadId, 12)}`;

class LineToldMore extends Error {}

export class ProjectToolError extends Error {
  readonly code:
    | "NOT_HERE"
    | "NOTHING_SAID"
    | "NEEDS_OWNER_WORDS"
    | "NOT_DONE"
    | "NOT_COVERED"
    | "SURVEY_FIRST"
    | "MAIN_CLASHES"
    | "WAITS_IN_A_CIRCLE"
    | "ALREADY_DOING"
    | "OVERLAPS"
    | "KEPT_TWICE"
    | "WAITED_ON"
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

export const projectToolRejection = (error: unknown): ToolRejection => ({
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

export interface ProjectToolResult {
  readonly value: unknown;
  readonly closingWords?: string;
}

export interface ProjectOrder {
  readonly title: string;
  readonly goal: string;
  readonly background: string;
  readonly avoid: string;
  readonly requirements: readonly AcceptanceRequirement[];
  readonly since?: string;
  readonly stages?: readonly ProjectStage[];
  readonly revisions?: readonly ProjectRevision[];
  readonly held?: readonly string[];
  readonly waits?: ModelWaits;
  readonly live?: LiveSite;
  readonly untold?: UntoldNews;
  readonly finalCheckAgain?: FinalCheckAgain;
}

interface FinalCheckAgain {
  readonly tries: number;
  readonly at: string | null;
}

interface UntoldNews {
  readonly text: string;
  readonly options: readonly string[];
  readonly runId: string;
  readonly toolCallId: string;
  readonly since: readonly string[];
}

interface WholeCheck {
  readonly needed: boolean;
  readonly latest: AcceptanceOutcomes | undefined;
  readonly running: boolean;
  readonly passed: boolean;
  readonly items: readonly AcceptanceOutcomeItem[];
}

const checkShown = ({ latest, running, passed, items }: WholeCheck) => ({
  state: running ? "checking" : passed ? "passed" : "not_passed",
  commit: latest?.check.version?.slice(0, COMMIT_SHOWN),
  lacking: items
    .filter(({ outcome }) => outcome !== "met")
    .map(({ requirement, reason }) => ({ requirement: requirement.text, reason })),
});

interface LiveSite {
  readonly url: string | null;
  readonly since: string;
}

interface ModelWaits {
  readonly runs: readonly string[];
  readonly until: string;
  readonly told: boolean;
}

interface ProjectStage {
  readonly title: string;
  readonly covers: readonly string[];
  readonly passed?: string;
}

interface ProjectRevision {
  readonly from: AcceptanceRequirement;
  readonly to: string;
  readonly byRunId?: string;
  readonly toldIn?: readonly string[];
}

interface ProjectJob {
  readonly title: string;
  readonly text: string;
  readonly requirements: readonly AcceptanceRequirement[];
  readonly covers?: readonly string[];
  readonly touches?: readonly string[];
  readonly keeps?: readonly string[];
  readonly uses?: readonly string[];
  readonly readOnly?: boolean;
  readonly inherits?: readonly AcceptanceRequirement[];
}

interface ProjectLineAsked extends ProjectJob {
  readonly after: readonly string[];
}

interface LaidOutLine {
  readonly plan: ProjectPlan;
  readonly threadId: string;
  readonly waitsFor: readonly string[];
}

interface ReplacedLine {
  readonly threadId: string;
  readonly plannedId: string | undefined;
  readonly covers: readonly string[];
  readonly asks: readonly AcceptanceRequirement[];
}

interface ProjectPiece extends PlannedPiece {
  readonly plannedId: string | undefined;
  readonly line: ProjectLineRecord | undefined;
  readonly job: ProjectJob | undefined;
  readonly added: readonly AcceptanceRequirement[];
  readonly since: string;
  readonly over: boolean;
}

interface ReadyToStart {
  readonly before: ProjectPullRecord | undefined;
  readonly findings: readonly string[];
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
  readonly added?: readonly AcceptanceRequirement[];
  readonly findings?: string;
  readonly since: string;
  readonly job?: ProjectJob;
  readonly brief?: string;
  readonly session?: string;
  readonly steps?: readonly ProjectStep[];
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
  readonly steps: readonly ProjectStep[];
  readonly takenOver: boolean;
  readonly letters: readonly ShownLetter[];
  readonly line: ProjectLineRecord;
  readonly requirements: ProjectPage["requirements"];
  readonly pull: ProjectGithubPage["pull"];
  readonly branch: string | null;
  readonly conflict: PullConflict | null;
  readonly fixes: readonly PullFix[];
}

export interface ProjectPlanShown {
  readonly talkThreadId: string | null;
  readonly waitsUntil: string | null;
  readonly finalCheck: boolean;
  readonly stages: readonly {
    readonly title: string;
    readonly state: "passed" | "now" | "later";
  }[];
  readonly checklist: readonly {
    readonly text: string;
    readonly met: boolean;
    readonly stage: number | null;
  }[];
  readonly replaced: readonly { readonly messageId: string; readonly text: string }[];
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

const NOBODY_WORKS: ReadonlySet<ProjectState> = new Set([
  "not_started",
  "over_budget",
  "stopped",
  "done",
]);

const ownerWordsRef = (runId: string) => `project-owner-words:${digest(runId)}`;

export interface ProductionProjectWorkOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly store: ProjectStorePort;
  readonly desk: ProjectDesk;
  readonly acceptance: ProductionAcceptance;
  readonly repository: ProjectRepository;
  readonly files?: Pick<ProductionProjectFiles, "refresh">;
  readonly github?: ProjectGithub;
  readonly ledger: Pick<ActionLedgerStorePort, "record" | "settle">;
  readonly messenger: ProjectMessenger;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly finalCheckAgainMs?: number;
  readonly clock: ClockPort;
  readonly modelBackAt?: () => Promise<string | null>;
  readonly ownerWatching?: () => boolean;
  readonly choices?: ProjectChoices;
  readonly onFailure?: (code: string, error: unknown) => void;
}

const field = (maxLength: number) => ({ type: "string", minLength: 1, maxLength }) as const;
const WORDS = { type: "string", minLength: 1 } as const;
const OPTION_LIMIT = 30;
const OPTIONS_LIMIT = 3;
const NUMBERS = { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1 } as const;

const descriptorOf = (
  description: string,
  properties: Extract<RuntimeToolDescriptor, { readonly definition?: never }>["parameters"],
): RuntimeToolDescriptor => ({
  name: PROJECT_TOOL,
  capabilityRef: PROJECT_CAPABILITY_REF,
  description,
  parameters: {
    type: "object",
    properties,
    required: ["action"],
    additionalProperties: false,
  },
});

const DOLLARS = { type: "number", exclusiveMinimum: 0, maximum: 1000 } as const;

export function projectToolDescriptor(): RuntimeToolDescriptor {
  return descriptorOf(TOOL_MANAGE_PROJECT.text, {
    action: { type: "string", enum: [...MAIN_PROJECT_ACTIONS] },
    project: field(NAME_LIMIT),
    earlier: {
      type: "array",
      maxItems: EARLIER_LIMIT,
      items: {
        type: "object",
        properties: { said: field(SAID_LIMIT), with_question: { type: "boolean" } },
        required: ["said"],
        additionalProperties: false,
      },
    },
    repository: field(REPOSITORY_LIMIT),
    idea: WORDS,
    budget: DOLLARS,
    keep_going: { type: "boolean" },
  });
}

export function coordinatorToolDescriptor(): RuntimeToolDescriptor {
  const doneWhen = { type: "array", items: WORDS, minItems: 1 } as const;
  const titles = { type: "array", items: field(REPOSITORY_LIMIT), minItems: 1 } as const;
  const contracts = { type: "array", items: field(PATH_LIMIT), minItems: 1 } as const;
  return descriptorOf(TOOL_RUN_PROJECT.text, {
    action: { type: "string", enum: [...PROJECT_ACTIONS] },
    title: field(TITLE_LIMIT),
    goal: WORDS,
    background: WORDS,
    done_when: doneWhen,
    avoid: WORDS,
    budget: DOLLARS,
    every_project: { type: "boolean" },
    text: WORDS,
    repository: field(REPOSITORY_LIMIT),
    version: { type: "integer", minimum: 1 },
    line: field(REPOSITORY_LIMIT),
    lines: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          title: field(TITLE_LIMIT),
          text: WORDS,
          done_when: doneWhen,
          covers: NUMBERS,
          after: titles,
          touches: { type: "array", items: field(PATH_LIMIT), minItems: 1 },
          keeps: contracts,
          uses: contracts,
          read_only: { type: "boolean" },
        },
        required: ["title", "text"],
        additionalProperties: false,
      },
    },
    stages: {
      type: "array",
      minItems: 2,
      items: {
        type: "object",
        properties: { title: field(TITLE_LIMIT), covers: NUMBERS },
        required: ["title", "covers"],
        additionalProperties: false,
      },
    },
    covers: NUMBERS,
    instead_of: field(REPOSITORY_LIMIT),
    despite: field(SAID_LIMIT),
    tell: titles,
    note: field(REPOSITORY_LIMIT),
    on: { type: "boolean" },
    path: field(PATH_LIMIT),
    kind: { type: "string", enum: [...PROJECT_SPEECHES] },
    said: field(SAID_LIMIT),
    publish: { type: "boolean" },
    keep_going: { type: "boolean" },
    options: { type: "array", items: field(OPTION_LIMIT), minItems: 1, maxItems: OPTIONS_LIMIT },
    url: field(PATH_LIMIT),
  });
}

export const MAIN_PROJECT_FIELDS: Readonly<Record<MainProjectAction, ActionFields>> = {
  start: { required: ["project"], optional: ["earlier", "repository", "idea", "keep_going"] },
  tell: { required: ["project"], optional: ["earlier", "keep_going"] },
  budget: { required: ["budget"], optional: [] },
  view: { required: [], optional: ["project"] },
};

export const PROJECT_FIELDS: Readonly<Record<ProjectAction, ActionFields>> = {
  plan: {
    required: ["title", "goal", "background", "done_when", "avoid"],
    optional: ["budget", "repository", "stages", "lines", "said", "publish"],
  },
  add: { required: ["lines"], optional: ["instead_of", "despite"] },
  drop: { required: [], optional: ["line", "covers", "said"] },
  revise: { required: ["covers", "text", "said"], optional: [] },
  note: { required: ["text"], optional: ["tell"] },
  forget: { required: ["note"], optional: [] },
  change: { required: ["text"], optional: ["line", "title", "done_when"] },
  stop: { required: [], optional: ["line"] },
  resume: { required: [], optional: ["line"] },
  merge: { required: ["said"], optional: ["line"] },
  auto_merge: { required: ["on"], optional: ["said"] },
  restore: { required: ["version"], optional: [] },
  final_check: { required: [], optional: ["url"] },
  budget: { required: ["budget"], optional: ["every_project", "said"] },
  view: { required: [], optional: [] },
  code: { required: [], optional: ["line", "path"] },
  say: {
    required: ["kind", "text"],
    optional: ["budget", "every_project", "repository", "options"],
  },
  choices: { required: ["options"], optional: [] },
  to_main: { required: [], optional: ["keep_going"] },
};

function siteArgument(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const site = textArgument(value, PATH_LIMIT, "url");
  if (!URL.canParse(site) || new URL(site).protocol !== "https:")
    throw wrongArgument("url", "not_allowed_value");
  return new URL(site).href;
}

function optionsArgument(value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length === 0 || value.length > OPTIONS_LIMIT)
    throw wrongArgument("options", "not_allowed_value");
  return [...new Set(value.map((item) => oneLine(textArgument(item, OPTION_LIMIT, "options"))))];
}

function requirementsArgument(value: unknown): readonly AcceptanceRequirement[] {
  if (!Array.isArray(value) || value.length === 0) throw wrongArgument("done_when", "missing");
  const texts = value.map((item) => oneLine(textArgument(item, TEXT_LIMIT, "done_when")));
  return [...new Set(texts)].map((text) => ({ id: `r:${digest(text)}`, text }));
}

const together = (
  ...lists: readonly (readonly AcceptanceRequirement[])[]
): readonly AcceptanceRequirement[] => [
  ...new Map(lists.flat().map((requirement) => [requirement.id, requirement])).values(),
];

const numbered = (requirements: readonly AcceptanceRequirement[]) =>
  requirements.map(({ text }, index) => `${index + 1}. ${text}`).join("\n");

const nowIn = (stages: readonly ProjectStage[]) =>
  stages.findIndex(({ passed }) => passed === undefined);

const laterOn = ({ stages = [] }: Pick<ProjectOrder, "stages">): ReadonlySet<string> => {
  const now = nowIn(stages);
  return new Set(now < 0 ? [] : stages.slice(now + 1).flatMap(({ covers }) => covers));
};

const asRevised = (ids: readonly string[], revisions: readonly ProjectRevision[]) =>
  ids.map((id) => revisions.reduce((now, { from, to }) => (from.id === now ? to : now), id));

const HONEST_CHECKS: AcceptanceRequirement = {
  id: "r:honest-checks",
  text: PROJECT_REQUIREMENT_HONEST_CHECKS.text,
};

const KEPT_AS_TESTS: AcceptanceRequirement = {
  id: "r:kept-as-tests",
  text: PROJECT_REQUIREMENT_KEPT_AS_TESTS.text,
};

const USER_WORDS: AcceptanceRequirement = {
  id: "r:user-words",
  text: PROJECT_REQUIREMENT_USER_WORDS.text,
};

const AFTER_REFUSAL: AcceptanceRequirement = {
  id: "r:after-refusal",
  text: PROJECT_REQUIREMENT_AFTER_REFUSAL.text,
};

const SHOWN_WHEN_WRONG = new Map([
  [USER_WORDS.id, "和你说的原话、你点名的规格对得上"],
  [AFTER_REFUSAL.id, "出错一次以后，接着用还是对的"],
]);

const CHECKS_ON_COMPUTER: AcceptanceRequirement = {
  id: "r:checks-on-computer",
  text: PROJECT_REQUIREMENT_CHECKS_ON_COMPUTER.text,
};

const PUBLISHES_NOTHING: AcceptanceRequirement = {
  id: PUBLISHES_NOTHING_REQUIREMENT_ID,
  text: PROJECT_REQUIREMENT_PUBLISHES_NOTHING.text,
};

const CHECKS_NOT_LOOSER: AcceptanceRequirement = {
  id: CHECKS_NOT_LOOSER_REQUIREMENT_ID,
  text: PROJECT_REQUIREMENT_CHECKS_NOT_LOOSER.text,
};

const ADVICE = [PUBLISHES_NOTHING, CHECKS_NOT_LOOSER];

const GENERAL_REQUIREMENTS = new Set(
  [
    USER_WORDS,
    AFTER_REFUSAL,
    HONEST_CHECKS,
    KEPT_AS_TESTS,
    CHECKS_ON_COMPUTER,
    ...ADVICE,
    BOTH_SIDES,
  ].map(({ id }) => id),
);

const mostUrgent = (lines: readonly ProjectLineSummary[]): ProjectState =>
  MOST_URGENT_FIRST.find((state) => lines.some((line) => line.state === state)) ?? "not_started";

const judged = (items: readonly AcceptanceOutcomeItem[]) =>
  items.filter(({ requirement }) => !ADVICE.some(({ id }) => id === requirement.id));

interface NewVersion {
  readonly commit: string;
  readonly checkId: string;
  readonly titleRef: string;
  readonly backTo: number | null;
}

const versionTitleRef = ({ threadId }: ProjectLineRecord, commit: string) =>
  `project-version-title:${digest([threadId, commit])}`;

const advised = (items: readonly AcceptanceOutcomeItem[]) => {
  const against = ({ id }: AcceptanceRequirement): string | null => {
    const found = items.find(({ requirement }) => requirement.id === id);
    return found?.outcome === "met" ? null : (found?.reason ?? OUTCOME_WORDS.unchecked);
  };
  return { publishes: against(PUBLISHES_NOTHING), loosens: against(CHECKS_NOT_LOOSER) };
};

const OUTCOME_WORDS = { met: "过了", unmet: "没过", unchecked: "没验到" } as const;

const itemLine = ({ number, requirement, outcome, reason }: AcceptanceOutcomeItem) =>
  `${number}. ${requirement.text}\n   ${OUTCOME_WORDS[outcome ?? "unchecked"]}：${oneLine(reason ?? "")}`;

export class ProductionProjectWork implements ProjectRunEndings {
  readonly #options: ProductionProjectWorkOptions;
  readonly #merging: ProjectMerging | undefined;
  readonly #talk: ProjectTalk;
  readonly #letters: ProjectLetters;
  #rewriting: Promise<unknown> = Promise.resolve();
  #telling: Promise<unknown> = Promise.resolve();
  #finalAgain: Promise<Map<string, string>> | undefined;

  constructor(options: ProductionProjectWorkOptions) {
    this.#options = options;
    const { clock, desk, github, onFailure } = options;
    this.#talk = new ProjectTalk({
      ...options,
      scope: this.#scope,
      told: (projectId, runId, messageId) => this.#toldReplaced(projectId, runId, messageId),
      choices: options.choices,
    });
    this.#letters = new ProjectLetters({
      scope: this.#scope,
      store: options.store,
      desk,
      put: async (id, letter) => {
        const ref = `project-letter:${id}`;
        await this.#put(ref, letter);
        return ref;
      },
      read: (ref) => this.#get<ProjectLetter>(ref),
      now: () => clock.now(),
    });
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
        merged: (line) => this.#contractsMerged(line),
        mainChecked: (projectId) => this.#tellAllInMain(projectId),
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
  ): Promise<ProjectToolResult> {
    const conversation = await this.#options.desk.conversation(invocation.runId);
    if (conversation?.kind === "main")
      return this.#runInMain(invocation, conversation.threadId, hooks.authorize);
    if (conversation?.coordinates === undefined) throw new ProjectToolError("NOT_HERE");
    const { action, args } = actionArguments(invocation.arguments, PROJECT_FIELDS);
    await hooks.authorize();
    const project = await this.#projectById(conversation.coordinates);
    if (action === "to_main") {
      const share = args["keep_going"] === true ? "part" : "whole";
      if (!(await this.#talk.moveToMain(project, conversation.threadId, invocation.runId, share)))
        throw new ProjectToolError("NOTHING_SAID");
      return {
        value: { moved_to_main_chat: true },
        ...(share === "whole" ? { closingWords: MOVED_TO_MAIN } : {}),
      };
    }
    await this.#talk.hearOwnThread(project, invocation.runId);
    if (action === "choices") {
      await this.#options.choices?.under({
        runId: invocation.runId,
        threadId: conversation.threadId,
        labels: optionsArgument(args["options"]),
      });
      return { value: { shown_under_your_answer: true } };
    }
    const result = await this.#coordinate(invocation, project, conversation.threadId, action, args);
    if (CHANGES_THE_RESERVE.has(action)) await this.#keepForFinal(project.id);
    return result;
  }

  async #coordinate(
    invocation: RuntimeToolInvocation,
    project: ProjectRecord,
    coordinator: string,
    action: Exclude<ProjectAction, "to_main" | "choices">,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    switch (action) {
      case "plan":
        return this.#plan(invocation, project, coordinator, args);
      case "add":
        return this.#add(invocation, project, coordinator, args);
      case "drop":
        return this.#drop(project, args);
      case "revise":
        return this.#revise(invocation, project, args);
      case "note":
        return this.#note(invocation, project, args);
      case "forget":
        return this.#forget(project, args);
      case "final_check":
        return this.#finalCheck(invocation, project, coordinator, siteArgument(args["url"]));
      case "merge":
        return this.#mergeAsked(project, args);
      case "auto_merge":
        return this.#autoMerge(project, args);
      case "change":
        return this.#change(invocation, project, args);
      case "stop":
        return this.#stopLines(invocation, project, args);
      case "resume":
        return this.#resume(invocation, project, args);
      case "restore":
        return this.#restore(invocation, project, coordinator, args);
      case "budget":
        return this.#budget(invocation, project, args);
      case "view":
        return { value: await this.#view(project.name) };
      case "code":
        return this.#code(project, args);
      case "say":
        return this.#say(invocation, project, args);
    }
  }

  async #runInMain(
    invocation: RuntimeToolInvocation,
    main: string,
    authorize: (approval?: ProjectApproval) => Promise<void>,
  ): Promise<ProjectToolResult> {
    const { action, args } = actionArguments(invocation.arguments, MAIN_PROJECT_FIELDS);
    if (action === "view") {
      await authorize();
      return { value: await this.#view(args["project"]) };
    }
    const said = await this.#options.desk.said(invocation.runId);
    if (action === "budget") {
      const budgetMicros = budgetArgument(args["budget"]) as number;
      if (!said.some(({ text }) => mentions(text, budgetMicros)))
        throw new ProjectToolError("NEEDS_OWNER_WORDS");
      await authorize();
      await this.#setLimit(budgetMicros);
      return { value: { every_project_dollars: args["budget"] } };
    }
    const name = this.#name(args["project"]);
    const existing = await this.#options.store.read({ ...this.#scope, name });
    if (action === "tell" && !existing) throw new ProjectToolError("UNKNOWN_PROJECT");
    const idea =
      args["idea"] === undefined ? undefined : textArgument(args["idea"], TEXT_LIMIT, "idea");
    if (said.length === 0 && existing) throw new ProjectToolError("NOTHING_SAID");
    if (said.length === 0 && idea === undefined) throw wrongArgument("idea", "missing");
    const earlier = await this.#earlier(main, args["earlier"], said);
    const repository =
      args["repository"] === undefined
        ? undefined
        : oneLine(textArgument(args["repository"], REPOSITORY_LIMIT, "repository"));
    await authorize(
      said.length > 0 || idea === undefined
        ? undefined
        : { project: name, title: `开始做：${name}`, body: idea },
    );
    const project =
      existing ??
      (await this.#options.store.create({
        ...this.#scope,
        projectId: PROJECT_ID_PREFIX + digest([invocation.runId, invocation.toolCallId]),
        projectName: name,
        now: this.#options.clock.now(),
      }));
    await this.#remember(project, invocation);
    const closing = (words: string) => (args["keep_going"] === true ? {} : { closingWords: words });
    if (project.coordinatorThreadId !== null) {
      const passed = await this.#talk.tell({
        project,
        coordinator: project.coordinatorThreadId,
        said,
        earlier,
      });
      if (!passed) throw new ProjectToolError("NOTHING_SAID");
      return { value: { passed_on: true, project: name }, ...closing(passedOn(name)) };
    }
    await this.#talk.open({
      invocation,
      main,
      project,
      said,
      earlier,
      idea: said.length > 0 ? undefined : idea,
      repository,
    });
    return {
      value: { started: true, project: name },
      ...closing(existing ? passedOn(name) : opened(name)),
    };
  }

  async #earlier(
    main: string,
    value: unknown,
    said: readonly SaidMessage[],
  ): Promise<readonly SaidMessage[]> {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > EARLIER_LIMIT)
      throw wrongArgument("earlier", "not_allowed_value");
    const wanted = (value as readonly Readonly<Record<string, unknown>>[]).map((one) => ({
      said: withoutSpaces(textArgument(one["said"], SAID_LIMIT, "earlier.said")),
      withQuestion: one["with_question"] === true,
      messageId: undefined as string | undefined,
    }));
    const now = new Set(said.map(({ messageId }) => messageId));
    let before: number | null = null;
    while (wanted.some(({ messageId }) => messageId === undefined)) {
      const page: Awaited<ReturnType<ProjectStorePort["listOwnerMessages"]>> =
        await this.#options.store.listOwnerMessages({
          ...this.#scope,
          threadId: main,
          before,
          limit: OWNER_MESSAGES_PAGE,
        });
      const last = page.at(-1);
      if (last === undefined) throw wrongArgument("earlier.said", "not_allowed_value");
      before = last.sequence;
      const read = await this.#options.desk.messages(
        main,
        page.filter(({ messageId }) => !now.has(messageId)),
      );
      for (const one of wanted)
        one.messageId ??= read.find(({ text }) =>
          withoutSpaces(text).includes(one.said),
        )?.messageId;
    }
    const questions = new Map<string, string | undefined>();
    for (const { messageId, withQuestion } of wanted)
      if (messageId !== undefined)
        questions.set(
          messageId,
          (withQuestion
            ? await this.#options.store.questionBefore({ ...this.#scope, messageId })
            : null) ?? questions.get(messageId),
        );
    return this.#options.desk.messages(
      main,
      [...questions].map(([messageId, questionMessageId]) => ({ messageId, questionMessageId })),
    );
  }

  async takeOver(threadId: string): Promise<string | undefined> {
    const project = await this.#options.store.coordinatedBy({ ...this.#scope, threadId });
    return project && this.#talk.takeOver(project);
  }

  async board(threadId: string): Promise<string | undefined> {
    const { store, clock, desk } = this.#options;
    const project = await store.coordinatedBy({ ...this.#scope, threadId });
    if (!project) return undefined;
    const limit = await store.readLimit(this.#scope);
    return renderPrompt(PROJECT_COORDINATOR_BOARD, {
      at: desk.localTime(clock.now()),
      record: JSON.stringify({
        ...(await this.#view(project.name)),
        every_project_dollars:
          limit === null
            ? "还没定过，也没问过"
            : limit.budgetMicros === null
              ? "问过，还没答"
              : dollars(limit.budgetMicros),
      }),
    });
  }

  async #setLimit(budgetMicros: number | null): Promise<void> {
    await this.#options.store.setLimit({
      ...this.#scope,
      budgetMicros,
      now: this.#options.clock.now(),
    });
  }

  async #freeBudgetMicros(): Promise<number> {
    const limit = await this.#options.store.readLimit(this.#scope);
    return limit?.budgetMicros ?? (await this.#options.desk.defaultBudgetMicros());
  }

  async #agreed(
    project: ProjectRecord,
    input: {
      readonly said: unknown;
      readonly after: string;
      readonly subject?: string;
      readonly names?: (words: string) => boolean;
    },
  ): Promise<void> {
    const text =
      input.said === undefined ? undefined : textArgument(input.said, SAID_LIMIT, "said");
    const words =
      text === undefined ? undefined : await this.#talk.said(project, { text, after: input.after });
    if (!words) throw new ProjectToolError("NEEDS_OWNER_WORDS");
    if (input.subject === undefined || input.names?.(words.text)) return;
    const asked = await this.#options.store.askedAt({
      ...this.#scope,
      projectId: project.id,
      subject: input.subject,
    });
    if (asked === null || words.saidAt <= asked) throw new ProjectToolError("NEEDS_OWNER_WORDS");
  }

  async #stopLines(
    invocation: RuntimeToolInvocation,
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const named =
      args["line"] === undefined ? undefined : (await this.#started(project, args["line"])).line;
    const stopped = [];
    const planned = named ? [] : await this.#plansOf(project);
    if (planned.length > 0)
      await this.#rewriteOrder(project, [invocation.runId, invocation.toolCallId], (order) => ({
        ...order,
        held: planned.map(({ id }) => id),
      }));
    for (const line of named ? [named] : this.#makers(project)) {
      await this.#stopCheck(project, line);
      if ((await this.#options.desk.line(line.threadId))?.status !== "open") continue;
      await this.#options.desk.stop(line.threadId);
      stopped.push((await this.#round(line)).title);
    }
    return {
      value: {
        stopped,
        ...(planned.length > 0 ? { not_starting: planned.map(({ plan }) => plan.title) } : {}),
      },
    };
  }

  async #resume(
    invocation: RuntimeToolInvocation,
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const { desk, github, store, clock } = this.#options;
    const { line: first } = await this.#started(project);
    if ((await desk.remainingMicros(first.threadId)) <= 0)
      throw new ProjectToolError("OVER_BUDGET");
    const pieces = await this.#pieces(project);
    const wanted = args["line"] === undefined ? pieces : [this.#pieceNamed(pieces, args["line"])];
    const { held = [] } = await this.#orderOf(project);
    const freed = wanted.filter(({ plannedId }) => plannedId && held.includes(plannedId));
    if (freed.length > 0)
      await this.#rewriteOrder(project, [invocation.runId, invocation.toolCallId], (order) => ({
        ...order,
        held: (order.held ?? []).filter((id) => !freed.some(({ plannedId }) => plannedId === id)),
      }));
    const resumed = [];
    for (const { line, title, threadId } of wanted) {
      if (!line || (await desk.line(threadId))?.status !== "stopped") continue;
      if ((await github?.latest(line))?.merge?.state === "queued")
        await store.resumeLine({ ...this.#scope, threadId, now: clock.now() });
      else
        await this.#goOn(line, line.requirementsRef as string, PROJECT_LINE_CONTINUE.text, [
          invocation.runId,
          invocation.toolCallId,
          threadId,
        ]);
      resumed.push(title);
    }
    const home = await github?.home(project.id);
    if (home) await github?.heard(home.repository);
    return { value: { resumed, will_start: freed.map(({ title }) => title) } };
  }

  async #code(
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const { line } = await this.#started(project, args["line"]);
    const path = args["path"] === undefined ? "" : textArgument(args["path"], PATH_LIMIT, "path");
    const { kind, text, entries, sizeBytes } = await this.#options.repository.read(
      line,
      null,
      path,
    );
    return {
      value: {
        path,
        kind,
        ...(kind === "directory" ? { entries } : { size_bytes: sizeBytes, text }),
      },
    };
  }

  async #say(
    invocation: RuntimeToolInvocation,
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const kind = args["kind"] as ProjectSpeech;
    if (!PROJECT_SPEECHES.includes(kind)) throw wrongArgument("kind", "not_allowed_value");
    const text = textArgument(args["text"], TEXT_LIMIT, "text");
    const budgetMicros = budgetArgument(args["budget"]);
    const everyProject = args["every_project"] === true;
    if (kind !== "ask")
      for (const only of ["budget", "every_project", "repository"])
        if (args[only] !== undefined) throw wrongArgument(only, "not_for_this_action");
    if (everyProject && budgetMicros === undefined) throw wrongArgument("budget", "missing");
    if (kind === "done") {
      const lacking = await this.#lackingAtLast(project);
      if (lacking.length > 0) throw new ProjectToolError("NOT_DONE", undefined, lacking);
    }
    const options = optionsArgument(args["options"]);
    if (kind === "done" && options.length > 0)
      throw wrongArgument("options", "not_for_this_action");
    if (kind === "usable" && project.order && this.#options.ownerWatching?.() === false) {
      const { runId, toolCallId } = invocation;
      await this.#rewriteOrder(project, [runId, toolCallId, "untold"], (order) => ({
        ...order,
        untold: {
          text,
          options,
          runId,
          toolCallId,
          since: [...new Set([...(order.untold?.since ?? []), runId])],
        },
      }));
      return { value: { said: false, waits_until_user_is_back: true } };
    }
    if (kind === "ask" || kind === "stopped") await this.#tellUntold(project);
    const messageId = await this.#talk.speak(project, invocation, kind, text, options);
    if (kind === "usable" || kind === "done") await this.#clearUntold(project, messageId);
    const subjects = [
      ...(budgetMicros === undefined ? [] : [budgetSubject(budgetMicros, everyProject)]),
      ...(args["repository"] === undefined
        ? []
        : [
            repositorySubject(
              oneLine(textArgument(args["repository"], REPOSITORY_LIMIT, "repository")),
            ),
          ]),
    ];
    for (const subject of subjects)
      await this.#options.store.noteQuestion({
        ...this.#scope,
        projectId: project.id,
        subject,
        now: this.#options.clock.now(),
      });
    if (everyProject) await this.#setLimit(null);
    return {
      value: {
        said: true,
        ...(budgetMicros === undefined
          ? {}
          : {
              stops_at_dollars_until_user_answers: dollars(
                project.order?.budgetMicros ?? (await this.#freeBudgetMicros()),
              ),
            }),
      },
    };
  }

  async ownerCame(): Promise<void> {
    for (const project of await this.#options.store.list(this.#scope))
      try {
        await this.#tellUntold(project);
      } catch (error) {
        this.#options.onFailure?.("UNTOLD_NEWS_FAILED", error);
      }
  }

  async #untold(projectId: string): Promise<UntoldNews | undefined> {
    const project = await this.#options.store.read({ ...this.#scope, projectId });
    return project?.order ? (await this.#orderOf(project)).untold : undefined;
  }

  #tellUntold(project: ProjectRecord): Promise<void> {
    const told = this.#telling.then(async () => {
      const news = await this.#untold(project.id);
      if (!news) return;
      const messageId = await this.#talk.speak(project, news, "usable", news.text, news.options);
      await this.#clearUntold(project, messageId, news);
    });
    this.#telling = told.catch(() => undefined);
    return told;
  }

  async #clearUntold(project: ProjectRecord, messageId: string, told?: UntoldNews): Promise<void> {
    const news = await this.#untold(project.id);
    if (!news) return;
    for (const runId of news.since) await this.#toldReplaced(project.id, runId, messageId);
    await this.#rewriteOrder(project, [project.id, messageId, "told-news"], (order) => {
      const { untold, ...rest } = order;
      return told && untold?.toolCallId !== told.toolCallId ? order : rest;
    });
  }

  async #lacking(project: ProjectRecord): Promise<readonly string[]> {
    const lines = await this.#lineSummaries(project);
    if (lines.length === 0) return ["还没有派过活"];
    const unfinished = lines.filter(({ state }) => state !== "done");
    if (unfinished.length > 0) return unfinished.map(({ title, state }) => `${title}：${state}`);
    const pulls = (await this.#options.github?.pulls(project.id)) ?? [];
    const home = await this.#options.github?.home(project.id);
    const unmerged = home
      ? (await this.#pieces(project)).filter(
          ({ job, threadId }) =>
            job?.readOnly !== true &&
            pulls.filter((pull) => pull.threadId === threadId).at(-1)?.merge?.mainCheckedAt == null,
        )
      : [];
    if (unmerged.length > 0) {
      const inMain = new Set(
        pulls.flatMap(({ merge, threadId }) => (merge?.mergedAt ? [threadId] : [])),
      );
      return unmerged.map(
        ({ threadId, title }) =>
          `${title}：${inMain.has(threadId) ? MAIN_STILL_CHECKING : NOT_IN_MAIN}`,
      );
    }
    return this.#nobodyOnIt(project);
  }

  async #nobodyOnIt(project: ProjectRecord): Promise<readonly string[]> {
    if (!project.order) return [];
    const order = await this.#orderOf(project);
    const later = laterOn(order);
    const dropped = await this.#drops(project);
    const wanted = order.requirements.filter(({ id }) => !later.has(id) && !dropped.includes(id));
    const pieces = await this.#pieces(project);
    const covered = new Set(pieces.flatMap(({ covers }) => covers));
    const left = wanted.filter(({ id }) => !covered.has(id));
    const whole = pieces.find(({ job }) => job === undefined)?.line;
    if (!whole || order.stages) return left.map(({ text }) => `${text}：${NOBODY_ON_IT}`);
    const revised = new Set((order.revisions ?? []).map(({ to }) => to));
    const [latest] = await this.#checksOf(whole, 1);
    const met = new Set(
      (latest?.items ?? [])
        .filter(({ outcome }) => outcome === "met")
        .map(({ requirement }) => requirement.id),
    );
    return left
      .filter(({ id }) => revised.has(id) && !met.has(id))
      .map(({ text }) => `${text}：${REVISED_SINCE}`);
  }

  async #stillToLand(project: ProjectRecord): Promise<string | undefined> {
    const { github } = this.#options;
    const home = await github?.home(project.id);
    const landing = home && (await github?.landing(home, project.name));
    return landing && `${NOT_LANDED}${landing.url}`;
  }

  async #lackingAtLast(project: ProjectRecord): Promise<readonly string[]> {
    const lacking = await this.#lacking(project);
    if (lacking.length > 0) return lacking;
    const { needed, passed } = await this.#finalState(project);
    if (needed && !passed) {
      const ahead = (await this.#orderOf(project)).stages?.filter((stage) => !stage.passed) ?? [];
      return [ahead.length > 0 ? stagesToGo(ahead.map(({ title }) => title)) : NO_FINAL_CHECK];
    }
    const landing = await this.#stillToLand(project);
    if (landing) return [landing];
    const live = await this.#finalState(project, true);
    return live.needed && !live.passed ? [NOT_TRIED_LIVE] : [];
  }

  async #finalState(project: ProjectRecord, live = false): Promise<WholeCheck> {
    const { acceptance, desk, github } = this.#options;
    const makers = (await this.#pieces(project)).filter(
      ({ job, line }) => job?.readOnly !== true && line?.repairsMain !== true,
    );
    const order = project.order && (await this.#orderOf(project));
    const since = order?.since;
    const needed = live
      ? order?.live !== undefined
      : (makers.length > 1 || order?.stages !== undefined) && since !== undefined;
    const checks = await acceptance.list(
      { kind: "project_line", id: live ? liveSubject(project.id) : project.id },
      FINAL_CHECKS_LOOKED_AT,
    );
    const [latest] = checks;
    const changedAt = ((await github?.pulls(project.id)) ?? [])
      .map(({ merge }) => merge?.mergedAt ?? "")
      .concat(since ?? "", (live && order?.live?.since) || "")
      .sort()
      .at(-1) as string;
    const afterIt = ({ check }: AcceptanceOutcomes) => check.startedAt > changedAt;
    const fresh = latest !== undefined && afterIt(latest);
    const sameVersion = checks.filter(
      (one) => one.check.version === latest?.check.version && afterIt(one) === fresh,
    );
    const open = await Promise.all(
      sameVersion
        .filter(({ check }) => check.status === "open")
        .map(({ check }) => desk.line(check.id.slice(projectCheckId("").length))),
    );
    const running = open.some((line) => line?.status === "open");
    const later = laterOn(order ?? { stages: [] });
    const wanted = needed
      ? together(
          (await this.#wholeList(project)).filter(({ id }) => !later.has(id)),
          (await this.#talk.quoted(project)) === undefined ? [] : [USER_WORDS],
          [AFTER_REFUSAL],
        )
      : [];
    const items = wanted.map((requirement, index): AcceptanceOutcomeItem => {
      const found = sameVersion
        .flatMap((one) => one.items)
        .find((item) => item.requirement.id === requirement.id);
      return {
        number: index + 1,
        requirement,
        outcome: found?.outcome ?? null,
        reason: found?.reason ?? null,
      };
    });
    const passed = fresh && !running && items.every(({ outcome }) => outcome === "met");
    const stageOver =
      !live &&
      !running &&
      !passed &&
      order?.stages?.some((stage) => stage.passed === latest?.check.version);
    return { needed, latest: stageOver ? undefined : latest, running, passed, items };
  }

  async #keepForFinal(projectId: string): Promise<void> {
    const project = await this.#projectById(projectId);
    if (!project.order) return;
    const { needed } = await this.#finalState(project);
    await this.#options.store.keepForFinal({
      ...this.#scope,
      projectId,
      requirements: needed ? (await this.#wholeList(project)).length : 0,
      now: this.#options.clock.now(),
    });
  }

  async summaries(): Promise<readonly ProjectSummary[]> {
    const projects = await this.#options.store.list(this.#scope);
    const shown = await Promise.all(projects.map((project) => this.#summary(project)));
    return shown.sort((one, other) => other.updatedAt.localeCompare(one.updatedAt));
  }

  async plan(projectId: string): Promise<ProjectPlanShown | undefined> {
    const project = await this.#options.store.read({ ...this.#scope, projectId });
    if (!project) return undefined;
    const talkThreadId = project.coordinatorThreadId;
    if (!project.order)
      return {
        talkThreadId,
        waitsUntil: null,
        finalCheck: false,
        stages: [],
        checklist: [],
        replaced: [],
      };
    const order = await this.#orderOf(project);
    const stages = order.stages ?? [];
    const later = laterOn(order);
    const whole = await this.#finalState(project);
    const finalCheck = whole.latest !== undefined && later.size === 0;
    const passed = finalCheck
      ? new Set(
          whole.items
            .filter(({ outcome }) => outcome === "met")
            .map(({ requirement }) => requirement.id),
        )
      : await this.#passedBeforeMerging(project);
    const { waits } = order;
    return {
      talkThreadId,
      waitsUntil: waits?.told && waits.until > this.#options.clock.now() ? waits.until : null,
      finalCheck,
      stages: stages.map(({ title, passed: over }, index) => ({
        title,
        state: over !== undefined ? "passed" : nowIn(stages) === index ? "now" : "later",
      })),
      checklist: (await this.#wholeList(project)).map(({ id, text }) => {
        const stage = stages.findIndex(({ covers }) => covers.includes(id));
        return { text, met: passed.has(id), stage: stage < 0 ? null : stage };
      }),
      replaced: await this.#replacedWords(project, order),
    };
  }

  async #replacedWords(
    project: ProjectRecord,
    { requirements, revisions = [] }: ProjectOrder,
  ): Promise<ProjectPlanShown["replaced"]> {
    const now = new Set(requirements.map(({ id }) => id));
    const open = revisions.filter(({ to, byRunId }) => byRunId !== undefined && now.has(to));
    const coordinator = project.coordinatorThreadId;
    if (open.length === 0 || coordinator === null) return [];
    const answers = await this.#options.desk.answered(
      coordinator,
      open.map(({ byRunId }) => byRunId as string),
    );
    return open.flatMap(({ from, byRunId, toldIn = [] }) =>
      [...toldIn, ...answers.flatMap((one) => (one.runId === byRunId ? [one.messageId] : []))].map(
        (messageId) => ({ messageId, text: from.text }),
      ),
    );
  }

  async #toldReplaced(projectId: string, runId: string, messageId: string): Promise<void> {
    const project = await this.#options.store.read({ ...this.#scope, projectId });
    if (!project?.order) return;
    const told = (one: ProjectRevision) => one.byRunId !== runId || one.toldIn !== undefined;
    if (((await this.#orderOf(project)).revisions ?? []).every(told)) return;
    await this.#rewriteOrder(project, [runId, messageId, "told-replaced"], (order) => ({
      ...order,
      revisions: (order.revisions ?? []).map((one) =>
        told(one) ? one : { ...one, toldIn: [messageId] },
      ),
    }));
  }

  async #passedBeforeMerging(project: ProjectRecord): Promise<ReadonlySet<string>> {
    const pieces = await this.#pieces(project);
    const asks = pieces.map((piece) => ({
      over: piece.over,
      ids: [...piece.covers, ...this.#ownAsks(piece).map(({ id }) => id)],
    }));
    const alone = pieces.find(({ job, line }) => job === undefined && line)?.line;
    const [latest] = alone ? await this.#checksOf(alone, 1) : [];
    const met = judged(latest?.items ?? [])
      .filter(({ outcome }) => outcome === "met")
      .map(({ requirement }) => requirement.id);
    const waiting = new Set(asks.filter(({ over }) => !over).flatMap(({ ids }) => ids));
    return new Set([
      ...met,
      ...asks.flatMap(({ over, ids }) => (over ? ids.filter((id) => !waiting.has(id)) : [])),
    ]);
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
    const worthShowing = judged(latest?.items ?? []).filter(
      ({ outcome, requirement }) => outcome === "unmet" || !SHOWN_WHEN_WRONG.has(requirement.id),
    );
    const items = worthShowing.map((item) => ({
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
        text: SHOWN_WHEN_WRONG.get(id) ?? text,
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
    const round = page.line.requirementsRef ? await this.#round(page.line) : undefined;
    const pieces = await this.#pieces(page.record);
    return {
      ...summary,
      steps: round?.steps ?? [],
      takenOver: round?.session !== undefined,
      letters: await this.#letters.shown(
        projectId,
        (id) => pieces.find((piece) => piece.threadId === id)?.title ?? id,
        LETTERS_SHOWN,
        threadId,
      ),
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
      (![projectId, liveSubject(projectId)].includes(view.check.subject.id) &&
        !record?.lines.some(({ threadId }) => threadId === view.check.subject.id))
    )
      return undefined;
    return view.items.find((item) => item.number === number);
  }

  async #summary(project: ProjectRecord): Promise<ProjectSummary> {
    const lines = await this.#lineSummaries(project);
    return {
      id: project.id,
      name: project.name,
      state: await this.#stateOf(project, lines),
      updatedAt: [
        project.createdAt,
        ...lines.map(({ updatedAt }) => updatedAt),
        ...project.versions.map(({ createdAt }) => createdAt),
      ]
        .sort()
        .at(-1) as string,
    };
  }

  async #stateOf(
    project: ProjectRecord,
    lines: readonly ProjectLineSummary[],
  ): Promise<ProjectState> {
    const state = mostUrgent(lines);
    if (state !== "done") return state;
    for (const live of [false, true]) {
      const { needed, latest, running, passed } = await this.#finalState(project, live);
      if (!needed || passed) continue;
      if (running) return "checking";
      return latest?.check.status === "finished" ? "unfinished" : "working";
    }
    return state;
  }

  async #lineSummaries(project: ProjectRecord): Promise<readonly ProjectLineSummary[]> {
    const { desk, github } = this.#options;
    const pulls = (await github?.pulls(project.id)) ?? [];
    const planned = await this.#plansOf(project);
    const held = planned.length > 0 ? ((await this.#orderOf(project)).held ?? []) : [];
    const makers = await Promise.all(
      (await this.#live(project)).map(async (line) => ({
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
      ...planned.map(({ id, plan, afterThreadIds, plannedAt }) => ({
        threadId: null,
        title: plan.title,
        state: held.includes(id) ? ("stopped" as const) : ("waiting" as const),
        after: afterThreadIds[0] ?? null,
        repairsMain: false,
        updatedAt: plannedAt,
      })),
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
    if ((await this.#round(line)).job?.readOnly) return "done";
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
    await this.#talk.putAnswersBack(answer).catch((error: unknown) => failures.push(error));
    for (const run of await this.#options.store.listEndedRuns({
      ...this.#scope,
      kind: "project",
    }))
      try {
        if (await this.#waitsForModel(run)) continue;
        await this.#ended(run, answer);
        await this.#options.store.markReported({
          ...this.#scope,
          threadId: run.threadId,
          runId: run.runId,
        });
      } catch (error) {
        if (!(error instanceof LineToldMore)) failures.push(error);
      }
    for (const pull of (await this.#options.github?.due()) ?? [])
      try {
        await this.#news(pull, answer);
      } catch (error) {
        if (!(error instanceof LineToldMore)) failures.push(error);
      }
    for (const planned of (await this.#options.github?.plannedLines()) ?? [])
      try {
        const project = await this.#projectById(planned.projectId);
        if (project.order && (await this.#orderOf(project)).held?.includes(planned.id)) continue;
        const ready = await this.#ready(project, planned.afterThreadIds);
        if (!ready) continue;
        await this.#openJob(project, await this.#get<ProjectPlan>(planned.contentRef), ready);
        await this.#options.github?.dropPlannedLine(planned.id);
      } catch (error) {
        failures.push(error);
      }
    await this.#askForFinalChecksAgain().catch((error: unknown) => failures.push(error));
    if (failures.length > 0) throw failures[0];
  }

  async #waitsForModel(run: EndedProjectRun): Promise<boolean> {
    const { store, desk, modelBackAt, clock } = this.#options;
    if (run.status === "cancelled") return false;
    const line = await store.readLine({ ...this.#scope, threadId: run.threadId });
    if (!line || (await desk.line(run.threadId))?.status !== "open") return false;
    const project = await this.#projectOf(line);
    if (!project.order) return false;
    const { waits } = await this.#orderOf(project);
    if (run.status === "completed") {
      if (waits?.told)
        await this.#rewriteOrder(project, [run.runId, "model-back"], (order) => ({
          ...order,
          ...(order.waits ? { waits: { ...order.waits, told: false } } : {}),
        }));
      return false;
    }
    if (await desk.overBudget(run.threadId)) return false;
    const known = (await modelBackAt?.()) ?? null;
    const again =
      run.modelRefusedAt === null
        ? null
        : new Date(Date.parse(run.modelRefusedAt) + ASK_MODEL_AGAIN_MS).toISOString();
    const until = known ?? again;
    if (until === null || until <= clock.now()) return false;
    desk.lookAgainAt(until);
    const news =
      !waits?.told || (known !== null && Date.parse(known) - Date.parse(waits.until) > NEW_WAIT_MS);
    if (!news && waits.until === until && waits.runs.includes(run.runId)) return true;
    if (news)
      await this.#talk.speak(
        project,
        { runId: run.runId as RuntimeToolInvocation["runId"], toolCallId: "waits-for-model" },
        "waiting",
        known === null
          ? `模型那边现在不让用，「${project.name}」先停在这儿。我隔一会儿试一次，能用了就自己接着做，不用你管。`
          : `模型额度不多了，剩下的留给你聊天，「${project.name}」先停在这儿。${desk.localTime(known).slice(5, 16)} 恢复，到时候我自己接着做，不用你管。`,
      );
    await this.#rewriteOrder(project, [run.runId, until, "waits-for-model"], (order) => ({
      ...order,
      waits: {
        runs: [...new Set([...(order.waits?.runs ?? []), run.runId])],
        until,
        told: true,
      },
    }));
    return true;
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
      await this.#goOnInstead(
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

  async #plan(
    invocation: RuntimeToolInvocation,
    coordinated: ProjectRecord,
    coordinator: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const { name } = coordinated;
    const order: ProjectOrder = {
      title: this.#title(args["title"]),
      goal: textArgument(args["goal"], TEXT_LIMIT, "goal"),
      background: textArgument(args["background"], TEXT_LIMIT, "background"),
      avoid: textArgument(args["avoid"], TEXT_LIMIT, "avoid"),
      ...this.#requirementsInStages(args),
      since: this.#options.clock.now(),
      ...(args["publish"] === true
        ? { live: { url: null, since: this.#options.clock.now() } }
        : {}),
    };
    const lines = this.#linesAsked(args["lines"], order.requirements);
    if (order.stages && lines.length === 0) throw wrongArgument("lines", "missing");
    const free = await this.#freeBudgetMicros();
    const budgetMicros = budgetArgument(args["budget"]) ?? free;
    if (budgetMicros > free)
      await this.#agreed(coordinated, {
        said: args["said"],
        after: coordinated.order?.agreedAt ?? "",
        subject: budgetSubject(budgetMicros, false),
        names: (words) => mentions(words, budgetMicros),
      });
    const choice = await this.#placeFor(coordinated, args["repository"], args["said"]);
    if (lines.length > 0 && choice?.kind === "none") throw new ProjectToolError("NEEDS_GITHUB");
    await this.#surveyed(
      coordinated,
      lines,
      choice?.kind === "existing" ? choice : undefined,
      order.stages !== undefined,
    );
    const later = laterOn(order);
    const uncovered = order.requirements.filter(
      ({ id }) => !later.has(id) && !lines.some(({ covers }) => covers?.includes(id)),
    );
    if (lines.some(({ readOnly }) => !readOnly) && uncovered.length > 0)
      throw new ProjectToolError(
        "NOT_COVERED",
        undefined,
        uncovered.map(({ text }) => text),
      );
    const laidOut = await this.#layOut(invocation, coordinated, lines, {});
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
    if (laidOut.length > 0) {
      const cap = this.#capOf(project);
      for (const { threadId } of this.#makers(project))
        await this.#options.desk.setBudget(threadId, cap);
      return {
        value: {
          started: true,
          project: name,
          budget_dollars: dollars(budgetMicros),
          lines: await this.#startAll(project, coordinator, laidOut),
        },
      };
    }
    const line = this.#lineOf(project);
    const words = await this.#talk.column(project);
    const text = [
      ...(words === undefined ? [] : [words]),
      renderPrompt(PROJECT_ORDER_BRIEF, {
        project: name,
        goal: order.goal,
        background: order.background,
        requirements: numbered(order.requirements),
        avoid: order.avoid,
      }),
      ...(await this.#noted(project)),
      ...(await this.#githubWords(project.id, line?.threadId ?? subthreadIdOf(openKey))),
    ].join("\n\n");
    const session = line && (await this.#round(line)).session;
    const round: ProjectRound = {
      title: order.title,
      changes: [],
      requirements: [],
      since: this.#options.clock.now(),
      brief: text,
      ...(session === undefined ? {} : { session }),
    };
    const roundRef = await this.#putRound(key, round);
    const cap = this.#capOf(project);
    if (line && line.threadId !== subthreadIdOf(openKey)) {
      await this.#stopCheck(project, line);
      for (const { threadId } of this.#makers(project))
        await this.#options.desk.setBudget(threadId, cap);
      await this.#goOnInstead(line, roundRef, text, key);
      return {
        value: {
          started: true,
          project: name,
          subthread: line.threadId,
          budget_dollars: dollars(budgetMicros),
        },
      };
    }
    const { threadId } = await this.#options.desk.open({
      openKey,
      parentThreadId: coordinator,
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
      value: {
        started: true,
        project: name,
        subthread: threadId,
        budget_dollars: dollars(budgetMicros),
      },
    };
  }

  #requirementsInStages(
    args: Readonly<Record<string, unknown>>,
  ): Pick<ProjectOrder, "requirements" | "stages"> {
    const requirements = requirementsArgument(args["done_when"]);
    if (args["stages"] === undefined) return { requirements };
    const stages = (args["stages"] as readonly Readonly<Record<string, unknown>>[]).map(
      (stage): ProjectStage => ({
        title: this.#title(stage["title"]),
        covers: this.#numbered(
          (stage["covers"] ?? []) as readonly unknown[],
          requirements,
          "stages.covers",
        ),
      }),
    );
    const placed = stages.flatMap(({ covers }) => covers);
    if (new Set(placed).size < placed.length) throw wrongArgument("stages.covers", "used_twice");
    if (placed.length < requirements.length) throw wrongArgument("stages.covers", "missing");
    return { requirements, stages };
  }

  #linesAsked(
    value: unknown,
    whole: readonly AcceptanceRequirement[],
  ): readonly ProjectLineAsked[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw wrongArgument("lines", "not_allowed_value");
    const lines = value.map((item): ProjectLineAsked => {
      const args = item as Readonly<Record<string, unknown>>;
      const readOnly = args["read_only"] === true;
      const list = (name: string) => (args[name] ?? []) as readonly unknown[];
      const paths = (name: string) =>
        list(name).map((path) => textArgument(path, PATH_LIMIT, `lines.${name}`));
      return {
        title: this.#title(args["title"]),
        text: textArgument(args["text"], TEXT_LIMIT, "text"),
        requirements: readOnly ? [] : requirementsArgument(args["done_when"]),
        covers: readOnly ? [] : this.#numbered(list("covers"), whole, "lines.covers"),
        touches: readOnly ? [] : paths("touches"),
        keeps: readOnly ? [] : paths("keeps"),
        uses: readOnly ? [] : paths("uses"),
        ...(readOnly ? { readOnly } : {}),
        after: list("after").map((title) =>
          oneLine(textArgument(title, REPOSITORY_LIMIT, "lines.after")),
        ),
      };
    });
    if (new Set(lines.map(({ title }) => title)).size < lines.length)
      throw wrongArgument("lines.title", "used_twice");
    return lines;
  }

  #numbered(
    numbers: readonly unknown[],
    whole: readonly AcceptanceRequirement[],
    argument: string,
  ): readonly string[] {
    return numbers.map((number) => {
      const requirement = whole[Number(number) - 1];
      if (!requirement) throw wrongArgument(argument, "not_allowed_value");
      return requirement.id;
    });
  }

  async #layOut(
    { runId, toolCallId }: RuntimeToolInvocation,
    project: ProjectRecord,
    lines: readonly ProjectLineAsked[],
    options: { readonly despite?: unknown; readonly replaces?: ReplacedLine | undefined },
  ): Promise<readonly LaidOutLine[]> {
    if (lines.length === 0) return [];
    const { replaces } = options;
    const before = (await this.#pieces(project)).filter(
      ({ threadId }) => threadId !== replaces?.threadId,
    );
    const named = lines.map((line, index) => {
      const key = [runId, toolCallId, index];
      return { ...line, key, threadId: subthreadIdOf(digest(key)) };
    });
    const threads = new Map(before.map(({ title, threadId }) => [title, threadId]));
    const underway = before
      .filter(({ over }) => !over)
      .map((piece) => ({
        ...piece,
        waitsFor: piece.waitsFor.flatMap((threadId) =>
          threadId === replaces?.threadId ? named.map((line) => line.threadId) : [threadId],
        ),
      }));
    for (const { title, threadId } of named) {
      if (threads.has(title)) throw wrongArgument("lines.title", "used_twice");
      threads.set(title, threadId);
    }
    const laid = named.map(({ after, key, threadId, ...job }, index) => ({
      threadId,
      plan: {
        ...job,
        ...(index === 0 && replaces && replaces.asks.length > 0 ? { inherits: replaces.asks } : {}),
        key,
        runId,
        toolCallId,
      },
      waitsFor: after.map((title) => {
        const waited = threads.get(title);
        if (waited === undefined)
          throw new ProjectToolError("UNKNOWN_LINE", undefined, [...threads.keys()]);
        return waited;
      }),
      readOnly: job.readOnly === true,
    }));
    const walked = before.some(
      ({ over, job, threadId }) =>
        over && !job?.readOnly && !laid.some(({ waitsFor }) => waitsFor.includes(threadId)),
    );
    const laidOut = walked ? laid : oneWalksFirst(laid);
    const pieces = laidOut.map(
      ({ threadId, plan, waitsFor }): PlannedPiece => ({
        title: plan.title,
        threadId,
        waitsFor,
        covers: plan.covers ?? [],
        touches: plan.touches ?? [],
        keeps: plan.keeps ?? [],
      }),
    );
    const circle = piecesInACircle([...underway, ...pieces]);
    if (circle.length > 0) throw new ProjectToolError("WAITS_IN_A_CIRCLE", undefined, circle);
    const kept = keptTwice(underway, pieces);
    if (kept.length > 0) throw new ProjectToolError("KEPT_TWICE", undefined, kept);
    if (options.despite === undefined) {
      const doing = alreadyCovered(underway, pieces);
      if (doing.length > 0) throw new ProjectToolError("ALREADY_DOING", undefined, doing);
      const overlaps = overlappingPieces(underway, pieces);
      if (overlaps.length > 0) throw new ProjectToolError("OVERLAPS", undefined, overlaps);
    }
    return laidOut;
  }

  async #contractsInTheWay(
    line: ProjectLineRecord,
    job: ProjectJob | undefined,
  ): Promise<string | undefined> {
    const { github, repository } = this.#options;
    const home = await github?.home(line.projectId);
    if (!home || !job || line.repairsMain) return undefined;
    const pieces = await this.#pieces(await this.#projectOf(line));
    const uses = job.uses ?? [];
    const contracts = new Set([...uses, ...pieces.flatMap(({ keeps }) => keeps)]);
    if (contracts.size === 0) return undefined;
    const { touched, renewed } = await repository.contracts(line, home.defaultBranch, [
      ...contracts,
    ]);
    const mine = pieces.find(({ threadId }) => threadId === line.threadId);
    const own = new Set(
      pieces
        .filter((one) => one === mine || mine?.waitsFor.includes(one.threadId))
        .flatMap(({ keeps }) => keeps),
    );
    const others = touched.filter((path) => !own.has(path));
    if (others.length > 0)
      return renderPrompt(PROJECT_CONTRACT_NOT_YOURS, { contracts: others.join("、") });
    const unread = renewed.filter((path) => uses.includes(path));
    if (unread.length > 0)
      return renderPrompt(PROJECT_CONTRACT_RENEWED, { contracts: unread.join("、") });
    return undefined;
  }

  async #contractsMerged(line: ProjectLineRecord): Promise<void> {
    const pieces = await this.#pieces(await this.#projectOf(line));
    const keeps = pieces.find(({ threadId }) => threadId === line.threadId)?.keeps ?? [];
    for (const { job, line: user, over, threadId } of pieces) {
      const uses = keeps.filter((path) => job?.uses?.includes(path));
      if (over || !user || threadId === line.threadId || uses.length === 0) continue;
      if ((await this.#options.desk.line(threadId))?.status === "stopped") continue;
      await this.#stopCheck(await this.#projectOf(user), user);
      await this.#goOnInstead(
        user,
        user.requirementsRef as string,
        renderPrompt(PROJECT_CONTRACT_RENEWED, { contracts: uses.join("、") }),
        [line.threadId, threadId, "contract-renewed"],
      );
    }
  }

  async #startAll(project: ProjectRecord, parentThreadId: string, laidOut: readonly LaidOutLine[]) {
    const started = [];
    for (const { plan, threadId, waitsFor } of laidOut) {
      const ready = await this.#ready(project, waitsFor);
      if (ready) await this.#openJob(project, plan, ready, parentThreadId, laidOut);
      else await this.#wait(project, plan, waitsFor);
      started.push({ title: plan.title, ...(ready ? { subthread: threadId } : { waits: true }) });
    }
    return started;
  }

  async #wait(
    project: ProjectRecord,
    plan: ProjectPlan,
    afterThreadIds: readonly string[],
  ): Promise<void> {
    const id = digest(plan.key);
    const contentRef = `project-planned-line:${id}`;
    await this.#put(contentRef, plan);
    await this.#options.github?.planLine({
      id,
      projectId: project.id,
      afterThreadIds,
      runId: plan.runId,
      contentRef,
      plannedAt: this.#options.clock.now(),
    });
  }

  async #ready(
    project: ProjectRecord,
    waitsFor: readonly string[],
  ): Promise<ReadyToStart | undefined> {
    const { desk, github } = this.#options;
    const pulls: ProjectPullRecord[] = [];
    const findings: string[] = [];
    for (const threadId of waitsFor) {
      const line = this.#makers(project).find((one) => one.threadId === threadId);
      if (!line) return undefined;
      const { findings: found, job, title } = await this.#round(line);
      if (job?.readOnly) {
        if (found === undefined || (await desk.line(threadId))?.status === "open") return undefined;
        findings.push(`${title}：\n${found}`);
        continue;
      }
      const pull = await github?.latest(line);
      if (!pull || pull.state === "closed" || (!pull.merge && pull.state !== "merged"))
        return undefined;
      pulls.push(pull);
    }
    const open = pulls.filter(({ state }) => state === "open");
    return open.length > 1 ? undefined : { before: open[0] ?? pulls.at(-1), findings };
  }

  async #openJob(
    project: ProjectRecord,
    plan: ProjectPlan,
    { before, findings }: ReadyToStart,
    parentThreadId?: string,
    siblings: readonly LaidOutLine[] = [],
  ): Promise<string> {
    const { clock, desk, github, store } = this.#options;
    const order = await this.#orderOf(project);
    const { key, runId, toolCallId, repairsMain, ...job } = plan;
    const openKey = digest(key);
    const threadId = subthreadIdOf(openKey);
    const first = this.#lineOf(project);
    const parent =
      parentThreadId ??
      project.coordinatorThreadId ??
      (first && (await desk.line(first.threadId))?.parentThreadId);
    const words = repairsMain ? undefined : await this.#talk.column(project);
    if (!parent) throw new Error("PROJECT_LINE_MISSING");
    const note = before?.state === "open" ? await github?.note(before) : undefined;
    const rewritten = (order.revisions ?? []).flatMap(({ from, to }) => {
      const now = order.requirements.find(({ id }) => id === to);
      return now && job.covers?.includes(to) ? [`- 原来：${from.text}\n  现在：${now.text}`] : [];
    });
    const text = [
      ...(words === undefined ? [] : [words]),
      job.readOnly
        ? renderPrompt(PROJECT_LOOK_BRIEF, {
            project: project.name,
            goal: order.goal,
            text: job.text,
          })
        : renderPrompt(PROJECT_LINE_BRIEF, {
            project: project.name,
            goal: order.goal,
            text: job.text,
            requirements: numbered(job.requirements),
            avoid: order.avoid,
          }),
      ...(repairsMain ? [] : await this.#noted(project)),
      ...(repairsMain ? [] : await this.#neighbours(project, plan, threadId, before, siblings)),
      ...(rewritten.length === 0
        ? []
        : [renderPrompt(PROJECT_REQUIREMENTS_REVISED, { revised: rewritten.join("\n") })]),
      ...((job.keeps ?? []).length === 0
        ? []
        : [renderPrompt(PROJECT_CONTRACT_KEEPS, { contracts: (job.keeps ?? []).join("、") })]),
      ...((job.uses ?? []).length === 0
        ? []
        : [renderPrompt(PROJECT_CONTRACT_USES, { contracts: (job.uses ?? []).join("、") })]),
      ...(findings.length === 0
        ? []
        : [renderPrompt(PROJECT_FINDINGS, { findings: findings.join("\n\n") })]),
      ...(note ? [renderPrompt(PROJECT_LINE_AFTER, { url: note.url, branch: note.branch })] : []),
      ...(await this.#githubWords(project.id, threadId)),
    ].join("\n\n");
    const roundRef = await this.#putRound(key, {
      title: job.title,
      changes: [],
      requirements: [],
      since: clock.now(),
      job,
      brief: text,
    });
    await desk.open({
      openKey,
      parentThreadId: parent,
      layers: LINE_LAYERS,
      matter: project.name,
      title: job.title,
      text,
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

  async #neighbours(
    project: ProjectRecord,
    { title, covers = [], touches = [], keeps = [], uses = [] }: ProjectPlan,
    threadId: string,
    before: ProjectPullRecord | undefined,
    siblings: readonly LaidOutLine[],
  ): Promise<readonly string[]> {
    const mine: LetterPiece = {
      title,
      threadId,
      waitsFor: before ? [before.threadId] : [],
      covers,
      touches,
      keeps,
      uses,
      working: true,
    };
    const now = await this.#options.store.read({ ...this.#scope, projectId: project.id });
    const pieces = (await this.#pieces(now ?? project)).filter(({ over }) => !over);
    const others: readonly LetterPiece[] = [
      ...pieces.map((piece) => ({ ...piece, uses: piece.job?.uses ?? [], working: true })),
      ...siblings
        .filter((one) => !pieces.some((piece) => piece.threadId === one.threadId))
        .map(({ plan, threadId: theirs, waitsFor }) => ({
          title: plan.title,
          threadId: theirs,
          waitsFor,
          covers: plan.covers ?? [],
          touches: plan.touches ?? [],
          keeps: plan.keeps ?? [],
          uses: plan.uses ?? [],
          working: true,
        })),
    ];
    const near = others.filter((one) => one.threadId !== threadId && relatedPieces(mine, one));
    const lines = near.map((one) => {
      const how = [
        ...(one.waitsFor.includes(threadId) ? ["等你这件做好再开工"] : []),
        ...(one.keeps.length > 0 ? [`管 ${one.keeps.join("、")}`] : []),
        ...(one.uses.length > 0 ? [`照着做 ${one.uses.join("、")}`] : []),
        ...(one.touches.length > 0 ? [`会改 ${one.touches.join("、")}`] : []),
      ];
      return `- ${one.title}${how.length === 0 ? "" : `：${how.join("；")}`}`;
    });
    return lines.length === 0
      ? []
      : [renderPrompt(PROJECT_NEIGHBOURS, { lines: lines.join("\n") })];
  }

  async #tellAllInMain(projectId: string, again?: string): Promise<void> {
    const { clock, desk, github, payloads, store } = this.#options;
    const project = await this.#projectById(projectId);
    if (!project.order || (await this.#lacking(project)).length > 0) return;
    const last = ((await github?.pulls(projectId)) ?? [])
      .filter(({ merge }) => merge?.mergedAt)
      .sort((one, other) =>
        String(one.merge?.mergedAt).localeCompare(String(other.merge?.mergedAt)),
      )
      .at(-1);
    if (!last) return;
    const { needed, passed, running } = await this.#finalState(project);
    if (running || (needed && passed)) return;
    if (!needed && (await this.#stillToLand(project)) !== undefined) return;
    const told = `project-all-in-main:${digest([projectId, last.threadId, last.number, ...(again === undefined ? [] : [again])])}`;
    if (await payloads.get(told as never)) return;
    const said = renderPrompt(PROJECT_RESULT_ALL_IN_MAIN, {
      next: needed ? PROJECT_NEXT_FINAL_CHECK.text : PROJECT_NEXT_SAY_DONE.text,
    });
    await store.resumeLine({ ...this.#scope, threadId: last.threadId, now: clock.now() });
    await desk.handBack(last.threadId, told, said);
    await this.#put(told, said);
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
    await this.#openJob(
      project,
      {
        title: REPAIR_TITLE,
        text,
        requirements: [requirement],
        key,
        runId: maker.openedByRunId,
        repairsMain: true,
      },
      NOTHING_BEFORE,
    );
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
    project: ProjectRecord,
    coordinator: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const { line } = await this.#started(project);
    const { requirements, stages } = await this.#orderOf(project);
    const lines = this.#linesAsked(args["lines"], requirements);
    if (!(await this.#options.github?.home(project.id))) throw new ProjectToolError("NEEDS_GITHUB");
    await this.#surveyed(project, lines, undefined, stages !== undefined);
    if ((await this.#options.desk.remainingMicros(line.threadId)) <= 0)
      throw new ProjectToolError("OVER_BUDGET");
    const replaces =
      args["instead_of"] === undefined
        ? undefined
        : await this.#replaced(project, args["instead_of"], lines);
    const laidOut = await this.#layOut(invocation, project, lines, {
      despite: args["despite"],
      replaces,
    });
    if (replaces) {
      for (const planned of await this.#plansOf(project))
        if (planned.afterThreadIds.includes(replaces.threadId))
          await this.#wait(project, planned.plan, [
            ...planned.afterThreadIds.filter((threadId) => threadId !== replaces.threadId),
            ...laidOut.map(({ threadId }) => threadId),
          ]);
      await this.#takeAway(project, replaces);
    }
    return {
      value: {
        added: true,
        project: project.name,
        lines: await this.#startAll(project, coordinator, laidOut),
      },
    };
  }

  async #surveyed(
    project: ProjectRecord,
    lines: readonly ProjectLineAsked[],
    chosen: Pick<ProjectRepositoryRecord, "repository" | "defaultBranch"> | undefined,
    staged: boolean,
  ): Promise<void> {
    const making = lines.filter(({ readOnly }) => !readOnly).length;
    if (making === 0 || (making === 1 && !staged)) return;
    const { github } = this.#options;
    const home = await github?.home(project.id);
    const theirs = chosen ?? (home?.madeHere === false ? home : undefined);
    if (!github || !theirs) return;
    const files = await this.#onGithub(() => github.files(theirs));
    if (files < LARGE_REPOSITORY_FILES) return;
    for (const line of this.#makers(project))
      if ((await this.#round(line)).findings !== undefined) return;
    throw new ProjectToolError("SURVEY_FIRST");
  }

  async #replaced(
    project: ProjectRecord,
    wanted: unknown,
    lines: readonly ProjectLineAsked[],
  ): Promise<ReplacedLine> {
    const pieces = await this.#pieces(project);
    const piece = this.#pieceNamed(pieces, wanted);
    if (piece.over) throw new ProjectToolError("NOT_ACCEPTED");
    const kept = [
      ...lines,
      ...pieces.filter(({ threadId }) => threadId !== piece.threadId),
    ].flatMap(({ covers }) => covers ?? []);
    const lost = piece.covers.filter((id) => !kept.includes(id));
    if (lost.length > 0) {
      const { requirements } = await this.#orderOf(project);
      throw new ProjectToolError(
        "NOT_COVERED",
        undefined,
        requirements.filter(({ id }) => lost.includes(id)).map(({ text }) => text),
      );
    }
    return { ...piece, asks: this.#ownAsks(piece) };
  }

  #ownAsks({ added, covers, job }: ProjectPiece): readonly AcceptanceRequirement[] {
    return together(covers.length === 0 && job ? job.requirements : [], job?.inherits ?? [], added);
  }

  #pieceNamed(pieces: readonly ProjectPiece[], value: unknown): ProjectPiece {
    const wanted = oneLine(textArgument(value, REPOSITORY_LIMIT, "line"));
    const found = pieces.filter(({ threadId, title }) => threadId === wanted || title === wanted);
    if (found.length !== 1)
      throw new ProjectToolError(
        found.length === 0 ? "UNKNOWN_LINE" : "WHICH_LINE",
        undefined,
        pieces.map(({ threadId, title }) => `${title}（${threadId}）`),
      );
    return found[0] as ProjectPiece;
  }

  async #takeAway(
    project: ProjectRecord,
    { plannedId, threadId }: Pick<ReplacedLine, "plannedId" | "threadId">,
  ): Promise<void> {
    const { desk, github, store, clock } = this.#options;
    if (plannedId !== undefined) return github?.dropPlannedLine(plannedId);
    const line = this.#makers(project).find((one) => one.threadId === threadId);
    if (!line) return;
    await store.drop({
      ...this.#scope,
      projectId: project.id,
      subject: threadId,
      now: clock.now(),
    });
    await this.#stopCheck(project, line);
    if ((await desk.line(threadId))?.status === "open") await desk.stop(threadId);
    const pull = await github?.latest(line);
    if (pull?.state === "open") await github?.dropMerge(pull);
  }

  async #drop(
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const order = await this.#orderOf(project);
    const numbers = (args["covers"] ?? []) as readonly unknown[];
    const unwanted = this.#numbered(numbers, order.requirements, "covers");
    if (args["line"] === undefined && unwanted.length === 0) throw wrongArgument("line", "missing");
    const pieces = await this.#pieces(project);
    const piece = args["line"] === undefined ? undefined : this.#pieceNamed(pieces, args["line"]);
    const others = pieces.filter(({ threadId }) => threadId !== piece?.threadId);
    if (piece) {
      if (piece.over) throw new ProjectToolError("NOT_ACCEPTED");
      const waiting = others.filter(
        ({ plannedId, waitsFor }) => plannedId !== undefined && waitsFor.includes(piece.threadId),
      );
      if (waiting.length > 0)
        throw new ProjectToolError(
          "WAITED_ON",
          undefined,
          waiting.map(({ title }) => title),
        );
    }
    const orphaned = piece
      ? [
          ...piece.covers.filter((id) => !others.some(({ covers }) => covers.includes(id))),
          ...this.#ownAsks(piece).map(({ id }) => id),
        ]
      : [];
    const gone = [...new Set([...unwanted, ...orphaned])];
    if (gone.length > 0) await this.#agreed(project, { said: args["said"], after: "" });
    for (const subject of gone)
      await this.#options.store.drop({
        ...this.#scope,
        projectId: project.id,
        subject,
        now: this.#options.clock.now(),
      });
    if (piece) await this.#takeAway(project, piece);
    return {
      value: {
        dropped: true,
        project: project.name,
        ...(piece ? { title: piece.title } : {}),
        ...(gone.length > 0 ? { no_longer_wanted: gone.length } : {}),
      },
    };
  }

  async #note(
    invocation: RuntimeToolInvocation,
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const { store, desk, clock } = this.#options;
    const text = textArgument(args["text"], TEXT_LIMIT, "text");
    const pieces = await this.#pieces(project);
    const told = ((args["tell"] ?? []) as readonly unknown[]).map((title) =>
      this.#pieceNamed(pieces, title),
    );
    const key = [invocation.runId, invocation.toolCallId];
    const id = digest(key, 12);
    const contentRef = `project-note-text:${digest(key)}`;
    await this.#put(contentRef, text);
    await store.addNote({
      ...this.#scope,
      id,
      projectId: project.id,
      contentRef,
      now: clock.now(),
    });
    for (const { threadId } of told)
      if ((await desk.line(threadId))?.status === "open")
        await desk.say(threadId, renderPrompt(PROJECT_NOTE_ADDED, { text }), [...key, threadId]);
    return { value: { noted: true, note: id } };
  }

  async #forget(
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const id = textArgument(args["note"], REPOSITORY_LIMIT, "note");
    const at = { ...this.#scope, projectId: project.id, id };
    if (!(await this.#options.store.removeNote(at)))
      throw wrongArgument("note", "not_allowed_value");
    return { value: { forgotten: true, note: id } };
  }

  async #notes(project: ProjectRecord) {
    const notes = await this.#options.store.listNotes({ ...this.#scope, projectId: project.id });
    return Promise.all(
      notes.map(async ({ id, contentRef }) => ({
        note: id,
        text: await this.#get<string>(contentRef),
      })),
    );
  }

  async #noted(project: ProjectRecord): Promise<readonly string[]> {
    const notes = await this.#notes(project);
    if (notes.length === 0) return [];
    return [
      renderPrompt(PROJECT_NOTES, { notes: notes.map(({ text }) => `- ${text}`).join("\n") }),
    ];
  }

  async #wholeList(project: ProjectRecord): Promise<readonly AcceptanceRequirement[]> {
    const { requirements, since = "" } = await this.#orderOf(project);
    const dropped = new Set(await this.#drops(project));
    const pieces = (await this.#pieces(project)).filter((piece) => piece.since >= since);
    return together(
      requirements,
      ...pieces
        .filter(({ line }) => line?.repairsMain !== true)
        .map((piece) => this.#ownAsks(piece)),
    ).filter(({ id }) => !dropped.has(id));
  }

  async #finalCheck(
    invocation: RuntimeToolInvocation,
    project: ProjectRecord,
    coordinator: string,
    site: string | undefined,
  ): Promise<ProjectToolResult> {
    try {
      const opened = await this.#openFinalCheck(invocation, project, coordinator, site);
      await this.#finalCheckOpened(project);
      return opened;
    } catch (error) {
      if (error instanceof ProjectToolError) throw error;
      this.#options.onFailure?.("PROJECT_FINAL_CHECK_NOT_OPENED", error);
      await this.#finalCheckLater(project);
      throw error instanceof GithubAppError && error.code === "GITHUB_UNREACHABLE"
        ? new ProjectToolError("GITHUB_UNAVAILABLE")
        : error;
    }
  }

  async #finalCheckLater(project: ProjectRecord): Promise<void> {
    const { clock, desk, finalCheckAgainMs = FINAL_CHECK_AGAIN_MS } = this.#options;
    const { finalCheckAgain } = await this.#orderOf(await this.#projectById(project.id));
    const tries = finalCheckAgain?.tries ?? 0;
    const waitMs = finalCheckAgainMs * 2 ** Math.min(tries, FINAL_CHECK_DOUBLINGS);
    const at = new Date(Date.parse(clock.now()) + waitMs).toISOString();
    await this.#rewriteOrder(project, [project.id, at, "final-check-again"], (order) => ({
      ...order,
      finalCheckAgain: { tries: tries + 1, at },
    }));
    (await this.#finalChecksWaiting()).set(project.id, at);
    desk.lookAgainAt(at);
  }

  async #finalCheckOpened(project: ProjectRecord): Promise<void> {
    const { finalCheckAgain } = await this.#orderOf(await this.#projectById(project.id));
    if (!finalCheckAgain) return;
    await this.#rewriteOrder(
      project,
      [project.id, finalCheckAgain, "final-check-opened"],
      ({ finalCheckAgain: _over, ...order }) => order,
    );
    (await this.#finalChecksWaiting()).delete(project.id);
  }

  #finalChecksWaiting(): Promise<Map<string, string>> {
    this.#finalAgain ??= this.#readFinalChecksWaiting().catch((error: unknown) => {
      this.#finalAgain = undefined;
      throw error;
    });
    return this.#finalAgain;
  }

  async #readFinalChecksWaiting(): Promise<Map<string, string>> {
    const waiting = new Map<string, string>();
    for (const project of await this.#options.store.list(this.#scope)) {
      const at = project.order && (await this.#orderOf(project)).finalCheckAgain?.at;
      if (!at) continue;
      waiting.set(project.id, at);
      this.#options.desk.lookAgainAt(at);
    }
    return waiting;
  }

  async #askForFinalChecksAgain(): Promise<void> {
    const waiting = await this.#finalChecksWaiting();
    for (const [projectId, at] of [...waiting]) {
      if (at > this.#options.clock.now()) continue;
      const project = await this.#projectById(projectId);
      try {
        await this.#tellAllInMain(projectId, at);
      } catch (error) {
        await this.#finalCheckLater(project);
        throw error;
      }
      waiting.delete(projectId);
      await this.#rewriteOrder(project, [projectId, at, "final-check-asked"], (order) => ({
        ...order,
        ...(order.finalCheckAgain
          ? { finalCheckAgain: { ...order.finalCheckAgain, at: null } }
          : {}),
      }));
    }
  }

  async #openFinalCheck(
    invocation: RuntimeToolInvocation,
    project: ProjectRecord,
    coordinator: string,
    site: string | undefined,
  ): Promise<ProjectToolResult> {
    const { acceptance, desk, github, store, clock } = this.#options;
    const lacking = await this.#lacking(project);
    if (lacking.length > 0) throw new ProjectToolError("NOT_DONE", undefined, lacking);
    const whole = await this.#finalState(project);
    if (whole.running) throw new ProjectToolError("BUSY");
    if (site !== undefined && whole.needed && !whole.passed)
      throw new ProjectToolError("NOT_DONE", undefined, [NO_FINAL_CHECK]);
    const { needed, passed, running, items } =
      site === undefined ? whole : await this.#finalState(await this.#liveAt(project, site), true);
    if (!needed || passed) {
      const landing = await this.#stillToLand(project);
      return {
        value: { needed: false, passed: true, ...(landing ? { not_in_main: landing } : {}) },
      };
    }
    if (running) throw new ProjectToolError("BUSY");
    const home = await github?.home(project.id);
    const pulls = ((await github?.pulls(project.id)) ?? []).filter(({ merge }) => merge?.mergedAt);
    const merged = pulls
      .sort((one, other) =>
        String(one.merge?.mergedAt).localeCompare(String(other.merge?.mergedAt)),
      )
      .at(-1);
    const made = new Set(pulls.map(({ threadId }) => threadId));
    const hosts = this.#makers(project).filter(({ threadId }) => made.has(threadId));
    if (!github || !home || hosts.length === 0 || !merged?.merge)
      throw new ProjectToolError("NOT_DONE", undefined, [NOT_IN_MAIN]);
    if (site === undefined && (await github.bringTargetIn(home)) === "clashes")
      throw new ProjectToolError("MAIN_CLASHES");
    const { goal } = await this.#orderOf(project);
    const words = await this.#talk.quoted(project);
    const requirements = items.map(({ requirement }) => requirement);
    const shares = Math.min(hosts.length, Math.ceil(requirements.length / FINAL_CHECK_SHARE));
    const each = Math.ceil(requirements.length / shares);
    const { commit } = await github.mainChecks(home);
    const keys = Array.from({ length: shares }, (_, index) =>
      digest([invocation.runId, invocation.toolCallId, "final-check", index]),
    );
    const alongside = keys.map((key) => projectCheckId(subthreadIdOf(key)));
    for (const [index, openKey] of keys.entries()) {
      const host = hosts[index] as ProjectLineRecord;
      const share = requirements.slice(index * each, (index + 1) * each);
      const threadId = subthreadIdOf(openKey);
      await acceptance.begin({
        id: projectCheckId(threadId),
        subject: {
          kind: "project_line",
          id: site === undefined ? project.id : liveSubject(project.id),
        },
        version: commit,
        makerRunId: merged.merge.runId,
        requirements: share,
        alongside,
      });
      await desk.open({
        openKey,
        parentThreadId: coordinator,
        layers: LINE_LAYERS,
        matter: project.name,
        title: FINAL_CHECK_TITLE,
        text: acceptanceBrief({
          goal: [goal, PROJECT_CHECK_LATER_WINS.text].join("\n"),
          words,
          requirements: share,
          made: [
            site === undefined
              ? { title: "代码", text: renderPrompt(PROJECT_CHECK_MADE, { changes: "" }) }
              : { title: "网址", text: renderPrompt(PROJECT_CHECK_LIVE, { url: site }) },
          ],
        }),
        runId: invocation.runId,
        toolCallId: invocation.toolCallId,
        budgetMicros: this.#capOf(project),
        register: (opened) =>
          store.openLine({
            ...this.#scope,
            threadId: opened,
            projectId: project.id,
            requirementsRef: null,
            checksThreadId: host.threadId,
            now: clock.now(),
          }),
      });
    }
    return { value: { started: true, checks: requirements.length } };
  }

  async #liveAt(project: ProjectRecord, url: string): Promise<ProjectRecord> {
    if ((await this.#orderOf(project)).live?.url === url) return project;
    const since = this.#options.clock.now();
    await this.#rewriteOrder(project, [project.id, url, since, "live"], (order) => ({
      ...order,
      live: { url, since },
    }));
    return this.#projectById(project.id);
  }

  async #stagePassed(project: ProjectRecord, version: string) {
    const { stages = [] } = await this.#orderOf(project);
    const now = stages.findIndex(({ passed }) => passed === undefined);
    if (now < 0) return undefined;
    const { requirements } = await this.#rewriteOrder(
      project,
      [project.id, version, now],
      (order) => ({
        ...order,
        ...(order.stages
          ? {
              stages: order.stages.map((stage, index) =>
                index === now ? { ...stage, passed: version } : stage,
              ),
            }
          : {}),
      }),
    );
    const next = stages[now + 1];
    return next
      ? {
          stage: (stages[now] as ProjectStage).title,
          next: next.title,
          requirements: requirements
            .flatMap(({ id, text }, index) =>
              next.covers.includes(id) ? [`${index + 1}. ${text}`] : [],
            )
            .join("\n"),
        }
      : undefined;
  }

  #rewriteOrder(
    project: ProjectRecord,
    key: unknown,
    change: (order: ProjectOrder) => ProjectOrder,
  ): Promise<ProjectOrder> {
    const rewritten = this.#rewriting.then(async () => {
      const latest = await this.#projectById(project.id);
      const order = change(await this.#orderOf(latest));
      const { budgetMicros, agreedAt } = latest.order as ProjectOrderRecord;
      const orderKey = digest([key, "order"]);
      const contentRef = `project-order:${orderKey}`;
      await this.#put(contentRef, order);
      await this.#options.store.placeOrder({
        ...this.#scope,
        projectId: latest.id,
        projectName: latest.name,
        orderKey,
        contentRef,
        budgetMicros,
        raisesBudgetOnly: true,
        now: agreedAt,
      });
      return order;
    });
    this.#rewriting = rewritten.catch(() => undefined);
    return rewritten;
  }

  async #revise(
    invocation: RuntimeToolInvocation,
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const { requirements } = await this.#orderOf(project);
    const numbers = args["covers"] as readonly unknown[];
    const [from] = this.#numbered(numbers, requirements, "covers");
    const [to] = requirementsArgument([args["text"]]);
    const old = requirements.find(({ id }) => id === from);
    if (numbers.length !== 1 || !old || !to || requirements.some(({ id }) => id === to.id))
      throw wrongArgument(numbers.length === 1 ? "text" : "covers", "not_allowed_value");
    if ((await this.#drops(project)).includes(old.id))
      throw wrongArgument("covers", "not_allowed_value");
    await this.#agreed(project, { said: args["said"], after: "" });
    const pieces = await this.#pieces(project);
    await this.#rewriteOrder(project, [invocation.runId, invocation.toolCallId], (order) => ({
      ...order,
      requirements: order.requirements.map((one) => (one.id === old.id ? to : one)),
      revisions: [
        ...(order.revisions ?? []).filter((one) => one.from.id !== to.id),
        {
          from: old,
          to: to.id,
          ...((order.revisions ?? []).some((one) => one.from.id === to.id)
            ? {}
            : { byRunId: invocation.runId }),
        },
      ],
      ...(order.stages
        ? {
            stages: order.stages.map((stage) => ({
              ...stage,
              covers: stage.covers.map((id) => (id === old.id ? to.id : id)),
            })),
          }
        : {}),
    }));
    return {
      value: {
        revised: true,
        project: project.name,
        before: old.text,
        now: to.text,
        touches: touchedBy(pieces, old.id).map(({ piece, waits }) => ({
          line: piece.title,
          state: piece.over ? "merged" : piece.plannedId === undefined ? "working" : "not_started",
          ...(waits ? { only_waits_for_it: true } : {}),
        })),
      },
    };
  }

  async #finalChecked(
    check: ProjectLineRecord,
    line: ProjectLineRecord,
    runId: string,
    version: string | null,
    why: string,
  ): Promise<void> {
    const { acceptance, desk, repository } = this.#options;
    const { check: done, items: own } = await acceptance.finish(
      projectCheckId(check.threadId),
      version,
    );
    const project = await this.#projectOf(line);
    const live = done.subject.id === liveSubject(project.id);
    const { items: all, passed, running } = await this.#finalState(project, live);
    const over =
      passed && !live && version !== null ? await this.#stagePassed(project, version) : undefined;
    const items = all.map(itemLine).join("\n");
    const lacking = all.filter(({ outcome }) => outcome !== "met").length;
    const told = () => {
      if (all.every(({ outcome }) => outcome === null || outcome === "unchecked"))
        return renderPrompt(PROJECT_RESULT_FINAL_NOT_CHECKED, { why });
      if (over)
        return renderPrompt(PROJECT_RESULT_STAGE_PASSED, {
          stage: over.stage,
          items,
          next: over.next,
          requirements: over.requirements,
        });
      if (live)
        return passed
          ? renderPrompt(PROJECT_RESULT_LIVE_PASSED, { items })
          : renderPrompt(PROJECT_RESULT_LIVE_FAILED, { count: String(lacking), items });
      return passed
        ? renderPrompt(PROJECT_RESULT_FINAL_PASSED, { items })
        : renderPrompt(PROJECT_RESULT_FINAL_FAILED, { count: String(lacking), items });
    };
    const landing = async () => {
      const { github } = this.#options;
      const home = await github?.home(project.id);
      if (!github || !home || live || !passed || version === null) return "";
      const open = await github.landing(home, over?.stage ?? project.name, version);
      return open ? renderPrompt(PROJECT_RESULT_ASK_TO_LAND, { url: open.url }) : "";
    };
    if (running) await desk.settle(check.threadId, runId, own.map(itemLine).join("\n"));
    else await desk.handBack(check.threadId, runId, told() + (await landing()));
    await repository.clearCheck(line, projectCheckPlace(check.threadId));
  }

  async #mergeAsked(
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const { github } = this.#options;
    const home = await github?.home(project.id);
    const landing =
      github && home && args["line"] === undefined ? await github.askedToLand(home) : undefined;
    if (github && home && landing) return this.#land(project, github, home, landing, args["said"]);
    const { line } = await this.#started(project, args["line"]);
    const pull = await this.#askedPull(line);
    const { url } = await (this.#options.github as ProjectGithub).note(pull);
    await this.#agreed(project, {
      said: args["said"],
      after: (pull.merge as NonNullable<ProjectPullRecord["merge"]>).acceptedAt,
    });
    await this.#merging?.queue(line, pull);
    return { value: { queued: true, project: project.name, pull_request: url } };
  }

  async #land(
    project: ProjectRecord,
    github: ProjectGithub,
    home: ProjectRepositoryRecord,
    landing: ProjectLanding,
    said: unknown,
  ): Promise<ProjectToolResult> {
    await this.#agreed(project, { said, after: landing.since });
    if (landing.checks === "running") throw new ProjectToolError("BUSY");
    if (landing.checks === "failed")
      throw new ProjectToolError(
        "NOT_DONE",
        undefined,
        landing.items
          .filter(({ state, redBefore }) => state === "failed" && !redBefore)
          .map(pullCheckLine),
      );
    const landed = await github.land(home, landing);
    if (landed.kind === "moved") throw new ProjectToolError("BUSY");
    if (landed.kind === "refused") {
      if ((await github.bringTargetIn(home)) === "clashes")
        throw new ProjectToolError("MAIN_CLASHES");
      throw new ProjectToolError("NOT_DONE", undefined, [oneLine(landed.why)]);
    }
    return { value: { merged: true, project: project.name, pull_request: landing.url } };
  }

  async ownerSpoke({
    threadId,
    runId,
  }: {
    readonly threadId: string;
    readonly runId: string;
  }): Promise<boolean> {
    const { desk, github, store } = this.#options;
    const line = await store.readLine({ ...this.#scope, threadId });
    if (line?.kind !== "project" || line.checksThreadId !== null) return false;
    const project = await this.#projectOf(line);
    const coordinator = project.coordinatorThreadId;
    if (coordinator === null) return false;
    const said = await desk.said(runId);
    const round = await this.#round(line);
    const state = await this.#lineState(project, line, await github?.latest(line));
    const makerHeard = !NOBODY_WORKS.has(state) && (await desk.remainingMicros(line.threadId)) > 0;
    if (makerHeard && said.length > 0) {
      const words = said.map(wordsWithFiles);
      const changes = words
        .map((text) => renderPrompt(PROJECT_OWNER_CHANGE, { text }))
        .filter((text) => !round.changes.includes(text));
      await this.#put(ownerWordsRef(runId), true);
      await this.#stopCheck(project, line);
      await this.#goOnInstead(
        line,
        await this.#putRound([threadId, runId, "owner-spoke"], {
          ...round,
          changes: [...round.changes, ...changes],
        }),
        renderPrompt(PROJECT_LINE_OWNER_WORDS, { words: words.join("\n") }),
        [threadId, runId, "owner-spoke"],
      );
    }
    await this.#talk.copyFromLine({
      project,
      coordinator,
      said,
      title: round.title,
      makerHeard,
    });
    return true;
  }

  async #answerOwnerInLine(line: ProjectLineRecord, runId: string, said: string): Promise<void> {
    await this.#talk.sayInLine(
      await this.#projectOf(line),
      line.threadId,
      said,
      [line.threadId, runId, "handed-in"],
      async (asked) => (await this.#get<boolean>(ownerWordsRef(asked)).catch(() => false)) === true,
    );
  }

  async letter(input: {
    readonly threadId: string;
    readonly runId: string;
    readonly toolCallId: string;
    readonly letter: ProjectLetter;
  }): Promise<void> {
    const { threadId, runId, toolCallId, letter } = input;
    const line = await this.#options.store.readLine({ ...this.#scope, threadId });
    if (!line) return;
    const project = await this.#projectOf(line);
    if (letter.to.trim() === "用户") {
      const id = [threadId, runId, toolCallId, "to-owner"];
      if (!(await this.#talk.sayInLine(project, threadId, letter.text, id)))
        await this.#options.desk.say(threadId, PROJECT_LETTER_OWNER_SILENT.text, id);
      return;
    }
    await this.#letters.deliver({
      id: digest([threadId, runId, toolCallId], LETTER_ID),
      projectId: project.id,
      from: threadId,
      pieces: await this.#correspondents(project),
      letter,
    });
  }

  async steps(input: {
    readonly threadId: string;
    readonly runId: string;
    readonly toolCallId: string;
    readonly steps: readonly ProjectStep[];
  }): Promise<void> {
    const { threadId, runId, toolCallId, steps } = input;
    const at = { ...this.#scope, threadId };
    for (let kept = false; !kept; ) {
      const line = await this.#options.store.readLine(at);
      if (!line?.requirementsRef) return;
      const insteadOf = line.requirementsRef;
      const requirementsRef = await this.#putRound([threadId, runId, toolCallId, insteadOf], {
        ...(await this.#round(line)),
        steps,
      });
      kept = await this.#options.store.setRequirements({ ...at, requirementsRef, insteadOf });
    }
  }

  async #correspondents(project: ProjectRecord): Promise<readonly LetterPiece[]> {
    return Promise.all(
      (await this.#pieces(project)).map(async (piece) => ({
        ...piece,
        uses: piece.job?.uses ?? [],
        working:
          piece.line !== undefined &&
          (await this.#options.desk.line(piece.threadId))?.status === "open",
      })),
    );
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
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const on = args["on"];
    if (typeof on !== "boolean") throw wrongArgument("on", "not_allowed_value");
    const home = await this.#options.github?.home(project.id);
    if (!home) throw new ProjectToolError("NEEDS_GITHUB");
    if (on) await this.#agreed(project, { said: args["said"], after: "" });
    await this.setAutoMerge(project.id, on);
    return { value: { project: project.name, auto_merge: on } };
  }

  async #placeFor(
    project: ProjectRecord,
    wanted: unknown,
    said: unknown,
  ): Promise<RepositoryChoice | undefined> {
    const { github } = this.#options;
    const kept = await github?.home(project.id);
    const asked =
      wanted === undefined
        ? undefined
        : oneLine(textArgument(wanted, REPOSITORY_LIMIT, "repository"));
    if (kept) {
      const [, short] = kept.repository.split("/");
      if (
        asked &&
        ![kept.repository, short].some((one) => one?.toLowerCase() === asked.toLowerCase())
      )
        throw new ProjectToolError("REPOSITORY_CHOSEN");
      return undefined;
    }
    if (!github) {
      if (asked !== undefined && asked !== "none")
        throw new ProjectToolError("GITHUB_NOT_CONNECTED");
      return { kind: "none" };
    }
    if (asked === undefined) throw wrongArgument("repository", "missing");
    const choice = await this.#onGithub(() => github.choose(asked));
    if (!choice) throw wrongArgument("repository", "not_allowed_value");
    if (choice.kind === "existing") {
      const [, short = choice.repository] = choice.repository.split("/");
      if (!bare(await this.#talk.everSaid(project)).includes(bare(short)))
        await this.#agreed(project, {
          said,
          after: "",
          subject: repositorySubject(choice.repository),
        });
    }
    return choice;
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
    const { github } = this.#options;
    const home = await github?.home(projectId);
    if (!github || !home) return [];
    const redBefore = await github.redBefore(home);
    return [
      renderPrompt(PROJECT_GITHUB_BRIEF, {
        repository: home.repository,
        branch: home.defaultBranch,
        prefix: lineBranchPrefix(threadId),
      }),
      ...(redBefore.length === 0
        ? []
        : [renderPrompt(PROJECT_RED_BEFORE, { checks: redBefore.map(oneLine).join("、") })]),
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
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const { line } = await this.#started(project, args["line"]);
    const text = textArgument(args["text"], TEXT_LIMIT, "text");
    const added = args["done_when"] === undefined ? [] : requirementsArgument(args["done_when"]);
    const title = added.length === 0 ? undefined : this.#title(args["title"]);
    if ((await this.#options.desk.remainingMicros(line.threadId)) <= 0)
      throw new ProjectToolError("OVER_BUDGET");
    const key = [invocation.runId, invocation.toolCallId];
    await this.#stopCheck(project, line);
    const before = await this.#round(line);
    const words = await this.#talk.column(project, before.since);
    const { github } = this.#options;
    const asking = await github?.latest(line);
    const decides = asking && (await github?.note(asking))?.conflict?.question;
    const round: ProjectRound = {
      ...before,
      title: title ?? before.title,
      changes: added.length === 0 && !decides ? before.changes : [...before.changes, text],
      requirements: together(before.requirements, added),
      added: together(before.added ?? [], added),
      since: this.#options.clock.now(),
    };
    await this.#goOnInstead(
      line,
      await this.#putRound(key, round),
      [
        ...(words === undefined ? [] : [words]),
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
    project: ProjectRecord,
    coordinator: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const { line: first } = await this.#started(project);
    const version = project.versions.find(({ number }) => number === args["version"]);
    if (!version) throw new ProjectToolError("UNKNOWN_VERSION");
    if (await this.#options.github?.home(project.id)) {
      const pulls = (await this.#options.github?.pulls(project.id)) ?? [];
      const merged = pulls.some(({ merge }) => merge?.version === version.number);
      if (!merged) throw new ProjectToolError("NOT_ACCEPTED");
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
        NOTHING_BEFORE,
        coordinator,
      );
      return { value: { started: true, project: project.name, subthread } };
    }
    const line = first;
    if ((await this.#options.desk.line(line.threadId))?.status === "open")
      throw new ProjectToolError("BUSY");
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
    project: ProjectRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<ProjectToolResult> {
    const budgetMicros = budgetArgument(args["budget"]) as number;
    const everyProject = args["every_project"] === true;
    if (everyProject || budgetMicros > (await this.#freeBudgetMicros()))
      await this.#agreed(project, {
        said: args["said"],
        after: everyProject ? "" : (project.order?.agreedAt ?? ""),
        subject: budgetSubject(budgetMicros, everyProject),
        names: (words) => mentions(words, budgetMicros),
      });
    if (everyProject) {
      await this.#setLimit(budgetMicros);
      if (!project.order || project.order.budgetMicros >= budgetMicros)
        return { value: { every_project_dollars: args["budget"] } };
    }
    await this.#started(project);
    const order = project.order as NonNullable<ProjectRecord["order"]>;
    const spent = project.spentMicros - order.spentBeforeMicros;
    if (budgetMicros <= spent) throw new ProjectToolError("BUDGET_TOO_LOW");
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

  async #view(name: unknown): Promise<object> {
    if (name === undefined)
      return {
        projects: await Promise.all(
          (await this.#options.store.list(this.#scope)).map(async (project) => ({
            project: project.name,
            status: await this.#stateOf(project, await this.#lineSummaries(project)),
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
    const pieces = await this.#pieces(project);
    const dropped = await this.#drops(project);
    const notes = await this.#notes(project);
    const whole = await this.#finalState(project);
    const live = await this.#finalState(project, true);
    const maker = this.#makers(project)[0];
    const room =
      maker && (await this.#options.store.readBudget({ ...this.#scope, threadId: maker.threadId }));
    const kept = room ? this.#capOf(project) - room.capMicros : 0;
    const titleOf = (threadId: string) =>
      pieces.find((piece) => piece.threadId === threadId)?.title ?? threadId;
    const letters = await this.#letters.shown(project.id, titleOf, LETTERS_SHOWN);
    return {
      project: project.name,
      status: await this.#stateOf(project, lines),
      spent_dollars: dollars(project.spentMicros),
      ...(order && content
        ? {
            order: {
              goal: content.goal,
              background: content.background,
              avoid: content.avoid,
              done_when: content.requirements.flatMap(({ id, text }, index) =>
                dropped.includes(id) ? [] : [`${index + 1}. ${text}`],
              ),
              ...(content.stages
                ? {
                    stages: content.stages.map(({ title, covers, passed }, index, all) => ({
                      stage: title,
                      covers: content.requirements.flatMap(({ id }, at) =>
                        covers.includes(id) ? [at + 1] : [],
                      ),
                      state:
                        passed !== undefined
                          ? "passed"
                          : all.slice(0, index).every((before) => before.passed !== undefined)
                            ? "now"
                            : "later",
                    })),
                  }
                : {}),
              budget_dollars: dollars(order.budgetMicros),
              ...(content.untold
                ? {
                    not_told_yet: {
                      text: content.untold.text,
                      ...(content.untold.options.length > 0
                        ? { options: content.untold.options }
                        : {}),
                    },
                  }
                : {}),
              ...(content.waits?.told && content.waits.until > this.#options.clock.now()
                ? { waits_for_model_until: this.#options.desk.localTime(content.waits.until) }
                : {}),
              ...(kept > 0 ? { kept_for_final_check_dollars: dollars(kept) } : {}),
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
      ...(notes.length > 0 ? { notes } : {}),
      ...(letters.length > 0 ? { letters } : {}),
      ...(whole.needed && whole.latest ? { final_check: checkShown(whole) } : {}),
      ...(live.needed
        ? {
            live_check: {
              url: content?.live?.url ?? null,
              ...(live.latest ? checkShown(live) : { state: "not_tried" }),
            },
          }
        : {}),
      ...(others.length > 0
        ? {
            lines: await Promise.all(
              lines.map(async ({ title, state, threadId }) => {
                const piece = pieces.find((one) =>
                  threadId === null
                    ? one.plannedId !== undefined && one.title === title
                    : one.threadId === threadId,
                );
                const covers = content
                  ? content.requirements.flatMap(({ id }, index) =>
                      piece?.covers.includes(id) ? [index + 1] : [],
                    )
                  : [];
                return {
                  line: title,
                  status: state,
                  ...(piece?.waitsFor.length ? { after: piece.waitsFor.map(titleOf) } : {}),
                  ...(covers.length > 0 ? { covers } : {}),
                  ...(piece?.touches.length ? { touches: piece.touches } : {}),
                  ...(await this.#lineView(project, threadId)),
                };
              }),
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
    const { steps } = line.requirementsRef ? await this.#round(line) : {};
    return {
      ...(steps ? { steps } : {}),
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
                .filter(({ state, redBefore }) => state === "failed" && !redBefore)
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
        : this.#checked(line, run.runId, said).then(() => this.#keepForFinal(line.projectId));
    if (await this.#options.desk.overBudget(run.threadId)) return;
    const project = await this.#projectOf(line);
    const waited = project.order ? ((await this.#orderOf(project)).waits?.runs ?? []) : [];
    const broke = run.brokeInARow.filter((runId) => !waited.includes(runId));
    if (broke.includes(run.runId) && line.checksThreadId === null)
      return this.#makerStopped(line, run, broke.length);
    if (!broke.includes(run.runId) || broke.length < FAILURES_BEFORE_STUCK)
      return this.#options.desk.continueAfterFailure(
        run.threadId,
        run.runId,
        PROJECT_LINE_CONTINUE.text,
      );
    await this.#checkBroke(line, run.runId, said, PROJECT_NOT_CHECKED_BROKE_OFF.text);
  }

  async #makerStopped(
    line: ProjectLineRecord,
    { runId, threadId }: EndedProjectRun,
    failuresInARow: number,
  ): Promise<void> {
    const { desk, store } = this.#options;
    const turn = failuresInARow % FAILURES_BEFORE_STUCK;
    const round = await this.#round(line);
    if (turn === 1 || (turn > 1 && round.brief === undefined))
      return desk.continueAfterFailure(threadId, runId, PROJECT_LINE_CALLED.text);
    if (turn === 0) {
      const times = failuresInARow / FAILURES_BEFORE_STUCK;
      const words = times < STUCK_BEFORE_ASKING ? PROJECT_LINE_STUCK : PROJECT_LINE_STUCK_AGAIN;
      return desk.stuck(
        threadId,
        runId,
        renderPrompt(words, { title: round.title, times: String(failuresInARow) }),
      );
    }
    const session = `himawari-${digest(runId, SESSION_ID)}`;
    const requirementsRef = await this.#putRound([threadId, runId, "taken-over"], {
      ...round,
      session,
    });
    await store.setRequirements({ ...this.#scope, threadId, requirementsRef });
    const later = [
      ...round.changes,
      ...(round.added ?? []).map(({ text }) => `怎样算做完多了一条：${text}`),
    ];
    return desk.continueAfterFailure(
      threadId,
      runId,
      [
        PROJECT_LINE_TAKEN_OVER.text,
        round.brief as string,
        ...(later.length === 0
          ? []
          : [renderPrompt(PROJECT_LINE_LATER_WORDS, { words: later.join("\n") })]),
        ...(round.steps
          ? [
              renderPrompt(PROJECT_LINE_STEPS_LEFT, {
                steps: round.steps
                  .map(({ text, done }) => `${done ? "做完了" : "没做完"}：${oneLine(text)}`)
                  .join("\n"),
              }),
            ]
          : []),
      ].join("\n\n"),
    );
  }

  async sessionOf(line: ProjectLineRecord): Promise<string | undefined> {
    return line.kind === "project" ? (await this.#round(line)).session : undefined;
  }

  async #made(
    line: ProjectLineRecord,
    runId: string,
    said: string,
    seen?: PullLook,
  ): Promise<void> {
    const { desk, repository, store } = this.#options;
    const toldMore = () => store.toldMoreSince({ ...this.#scope, threadId: line.threadId, runId });
    if (await toldMore()) throw new LineToldMore();
    await this.#answerOwnerInLine(line, runId, said);
    if (await this.#conflictTold(line, runId)) return;
    const asked = await this.#round(line);
    await this.#letters.handedIn(line.projectId, line.threadId, asked.title);
    if (asked.job?.readOnly) {
      const requirementsRef = await this.#putRound([line.threadId, runId, "findings"], {
        ...asked,
        findings: said,
      });
      await store.setRequirements({ ...this.#scope, threadId: line.threadId, requirementsRef });
      return desk.handBack(line.threadId, runId, said);
    }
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
    const contracts = await this.#contractsInTheWay(line, asked.job);
    if (contracts !== undefined)
      return this.#remindOrStop(line, runId, said, contracts, PROJECT_NOT_CHECKED_CONTRACTS.text);
    const passed = await this.#passedOnGithub(line, runId, state.commit, said, seen);
    if (!passed) return;
    const answer = said + (await this.#pullWords(line));
    if (await toldMore()) throw new LineToldMore();
    const project = await this.#projectOf(line);
    const round = await this.#round(line);
    const order = await this.#orderOf(project);
    const base = round.job ? { goal: round.job.text, requirements: round.job.requirements } : order;
    const home = await this.#options.github?.home(line.projectId);
    const words = line.repairsMain ? undefined : await this.#talk.quoted(project);
    const requirements = together(
      base.requirements,
      round.requirements,
      round.borrowed ?? [],
      line.repairsMain || words === undefined ? [] : [USER_WORDS],
      line.repairsMain ? [] : [AFTER_REFUSAL],
      home ? [HONEST_CHECKS, KEPT_AS_TESTS] : [],
      passed.look?.record.checks === "not_started" ? [CHECKS_ON_COMPUTER] : [],
      home ? ADVICE : [],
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
      if (!(await this.#merging?.accepted({ ...work, ...advised(before.items) })))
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
        words,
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
    if (await toldMore()) await desk.stop(checkThreadId);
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
    if ([line.projectId, liveSubject(line.projectId)].includes(open.check.subject.id))
      return this.#finalChecked(
        check,
        line,
        runId,
        changed === "" ? commit : null,
        PROJECT_NOT_CHECKED_CHANGED.text,
      );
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
      ...advised(view?.items ?? []),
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
    const open = await acceptance.outcomes(projectCheckId(check.threadId));
    if (open && [line.projectId, liveSubject(line.projectId)].includes(open.check.subject.id))
      return this.#finalChecked(check, line, runId, null, why);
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

  async #goOnInstead(
    line: ProjectLineRecord,
    roundRef: string,
    text: string,
    key: unknown,
  ): Promise<void> {
    await this.#goOn(line, roundRef, text, key);
    await this.#stopCheck(await this.#projectOf(line), line);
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
    await this.#options.files?.refresh(line);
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
    project: ProjectRecord,
    wanted?: unknown,
  ): Promise<{ readonly line: ProjectLineRecord }> {
    const line = this.#lineOf(project);
    if (!project.order || !line) throw new ProjectToolError("NOT_STARTED");
    if (wanted === undefined) return { line };
    const named = this.#pieceNamed(await this.#pieces(project), wanted);
    if (!named.line) throw new ProjectToolError("NOT_STARTED");
    return { line: named.line };
  }

  async #plansOf(project: ProjectRecord) {
    const planned = ((await this.#options.github?.plannedLines()) ?? []).filter(
      ({ projectId }) => projectId === project.id,
    );
    return Promise.all(
      planned.map(async (one) => ({ ...one, plan: await this.#get<ProjectPlan>(one.contentRef) })),
    );
  }

  #drops(project: ProjectRecord): Promise<readonly string[]> {
    return this.#options.store.listDrops({ ...this.#scope, projectId: project.id });
  }

  async #live(project: ProjectRecord): Promise<readonly ProjectLineRecord[]> {
    const dropped = await this.#drops(project);
    return this.#makers(project).filter(({ threadId }) => !dropped.includes(threadId));
  }

  async #pieces(project: ProjectRecord): Promise<readonly ProjectPiece[]> {
    const { desk, github } = this.#options;
    const pulls = (await github?.pulls(project.id)) ?? [];
    const revisions = project.order ? ((await this.#orderOf(project)).revisions ?? []) : [];
    const made = await Promise.all(
      (await this.#live(project)).map(async (line): Promise<ProjectPiece> => {
        const { added, job, title } = await this.#round(line);
        const open = (await desk.line(line.threadId))?.status === "open";
        const pull = pulls.filter(({ threadId }) => threadId === line.threadId).at(-1);
        const over = !open && (job?.readOnly === true || pull?.state === "merged");
        const covers = job?.covers ?? [];
        return {
          title,
          threadId: line.threadId,
          waitsFor: line.afterThreadId === null ? [] : [line.afterThreadId],
          covers: over ? covers : asRevised(covers, revisions),
          touches: job?.touches ?? [],
          keeps: job?.keeps ?? [],
          plannedId: undefined,
          line,
          job,
          added: added ?? [],
          since: line.createdAt,
          over,
        };
      }),
    );
    const planned = (await this.#plansOf(project)).map(
      ({ id, afterThreadIds, plan, plannedAt }): ProjectPiece => ({
        title: plan.title,
        threadId: subthreadIdOf(id),
        waitsFor: afterThreadIds,
        covers: asRevised(plan.covers ?? [], revisions),
        touches: plan.touches ?? [],
        keeps: plan.keeps ?? [],
        plannedId: id,
        line: undefined,
        job: plan,
        added: [],
        since: plannedAt,
        over: false,
      }),
    );
    return [...made, ...planned];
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
    return oneLine(textArgument(value, NAME_LIMIT, "project"));
  }

  #title(value: unknown): string {
    if (missingArguments({ title: value }, ["title"]).length > 0)
      throw wrongArgument("title", "missing");
    return oneLine(textArgument(value, TITLE_LIMIT, "title"));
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
