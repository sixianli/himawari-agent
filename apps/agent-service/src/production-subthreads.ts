import { createHash } from "node:crypto";
import type {
  ActionLedgerEntry,
  ActionLedgerStorePort,
  ActionUndoPlan,
  AuthorizationStorePort,
  BackgroundRounds,
  CancelCoordinatedRunInput,
  CarriedOwnerWord,
  ClockPort,
  DataClassification,
  FinishedRound,
  OwnerRuleScope,
  OwnerTimeZoneReader,
  PayloadProtectorPort,
  PayloadStorePort,
  ProjectRecord,
  ProjectStorePort,
  ResultEntryRecord,
  ResultGoneReason,
  ResultNoticeRecord,
  RoundFacts,
  RunAccount,
  RunEndingWait,
  RuntimeCustomToolDescriptor,
  RuntimeRoundNote,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
  SubthreadRecord,
  SubthreadStarter,
  SubthreadStorePort,
  SubthreadTimerCreator,
  SubthreadTimerRecord,
  SubthreadTimerStatus,
  ThreadCommandService,
  ThreadRepositoryPort,
  ThreadRunAnswersQuery,
  ToolActionRegistry,
  TraceEvent,
  TraceStorePort,
} from "@himawari-agent/application";
import {
  ACTION_WITHDRAWN_ERROR_CODE,
  ApplicationPortError,
  classificationRank,
  type DurableSchedule,
  dateTimeFormat,
  evaluateDurableSchedule,
  executionToolItemId,
  highestClassification,
  inboxSettingDefinition,
  joinedWords,
  modelToolActivity,
  PORT_ERROR_CODES,
  runLogTool,
  SUBTHREAD_STARTERS,
  subthreadLayer,
  supportedTimeZone,
  threadCommandFingerprint,
} from "@himawari-agent/application";
import type { RecordedClassification } from "@himawari-agent/application/runtime-port";
import type {
  ThreadBackgroundWork,
  ThreadOnlineComputer,
  ThreadRounds,
  ThreadTaskTreeRuns,
} from "@himawari-agent/gateway-contracts";
import {
  CHAT_ROUND_FINISHED,
  CHAT_ROUND_SPEND_LIMIT,
  CHAT_ROUND_TOOL_REFUSED,
  RESULT_BOARD_CHANGED,
  RESULT_BOARD_GONE,
  RESULT_BOARD_GONE_RETURNED,
  RESULT_BOARD_GONE_STOPPED,
  RESULT_BOARD_GONE_STUCK,
  RESULT_BOARD_READY,
  renderPrompt,
  SUBTHREAD_APPROVAL_RESULTS,
  SUBTHREAD_APPROVAL_WAITING,
  SUBTHREAD_BRIEF,
  SUBTHREAD_BUDGET_REACHED,
  SUBTHREAD_CONTINUE,
  SUBTHREAD_CONTINUE_CUT_OFF,
  SUBTHREAD_CONTINUE_PLAN_OPEN,
  SUBTHREAD_EVENT,
  SUBTHREAD_MESSAGES_PREFACE,
  SUBTHREAD_NESTED_NOTICE,
  SUBTHREAD_NESTED_OWNER_WORDS,
  SUBTHREAD_NOW_OWNERS,
  SUBTHREAD_OWN_WORK,
  SUBTHREAD_OWN_WORK_WORDS,
  SUBTHREAD_STATUS_BOARD_HEADER,
  SUBTHREAD_STOPPED_BY_OWNER,
  TIMER_BRIEF,
  TIMER_DUE,
  TIMER_SCHEDULE_DAILY,
  TIMER_SCHEDULE_EVERY,
  TIMER_SCHEDULE_ONCE,
  TOOL_OPEN_NESTED_SUBTHREAD,
  TOOL_OPEN_SUBTHREAD,
  TOOL_PASS_OWNER_WORDS,
  TOOL_RECORD_RESULT,
  TOOL_RETURN_RESULT,
  TOOL_SCHEDULE_TASK,
  TOOL_SEND_TO_SUBTHREAD,
  TOOL_STOP_SUBTHREAD,
  TOOL_TELL_MAIN,
  TOOL_VIEW_RESULTS,
  TOOL_VIEW_SUBTHREAD,
  TOOL_WAIT_RESULT,
} from "@himawari-agent/prompt-catalog";
import type { ContextExternalContent } from "./context-external-content.js";
import { onlyArguments, unfitArgument, wrongArgument } from "./production-action-arguments.js";
import { handedOverThreads } from "./production-browser-hand-overs.js";
import {
  CONDITION_TASK_TOOLS,
  conditionTaskDescriptors,
  ProductionConditionTasks,
} from "./production-condition-tasks.js";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import type { ProductionMainThread } from "./production-main-thread.js";
import { REVIEW_EVENT_KIND } from "./production-reviews.js";
import {
  summarizeTaskTree,
  type TaskTreeSummary,
  type TaskTreeToolEvent,
} from "./production-task-tree-summary.js";
import {
  type ConversationKind,
  type ProductionThreadTasks,
  SubthreadToolError,
} from "./production-thread-tasks.js";
import { type WaitingCardScope, withdrawApprovals } from "./production-waiting-cards.js";

type Create = Parameters<ThreadCommandService["create"]>[0];
type OwnerWordsAdmission = Parameters<ThreadCommandService["admitOwnerMessage"]>[0];
type MessagesQuery = Parameters<ThreadRepositoryPort["readCommittedMessagesByIds"]>[0];

export const SUBTHREAD_CAPABILITY_PREFIX = "owner.subthread.";
export const MAIN_SUBTHREAD_TOOLS = [
  "subthread_open",
  "subthread_send",
  "background_job_tell",
  "subthread_stop",
  "subthread_view",
  "scheduled_task_create",
  ...CONDITION_TASK_TOOLS,
] as const;
export const CHILD_SUBTHREAD_TOOLS = [
  "subthread_open",
  "subthread_send",
  "subthread_stop",
  "subthread_view",
] as const;
export const SUBTHREAD_SIDE_TOOLS = [
  "main_thread_notify",
  "subthread_return",
  "result_board_post",
  "result_board_wait",
] as const;
export const SUBTHREAD_EVENT_KIND = "subthread";
export const MAIN_NOTE_EVENT_KIND = "main_note";
export const RESULT_BOARD_EVENT_KIND = "result_board";
export const SUBTHREAD_CONTINUE_EVENT_KIND = "subthread_continue";
export const DEFAULT_SUBTHREAD_BUDGET_MICROS = 500_000;
export const TIMER_EVENT_KIND = "timer";
export const PROJECT_WORDS_EVENT_KIND = "project_words";
const PROJECT_MESSAGE_PREFIX = "message:project:";
export const projectMessageId = (key: string) => PROJECT_MESSAGE_PREFIX + key;
export const isProjectMessage = (id: string) => id.startsWith(PROJECT_MESSAGE_PREFIX);

const FROM_PROJECT_PREFIX = "message:from-project:";
const PROJECT_ID_PREFIX = "project:";
export type MovedShare = "whole" | "part";
export const movedToMainId = (projectId: string, messageId: string, share: MovedShare) =>
  `${FROM_PROJECT_PREFIX}${share}:${projectId.slice(PROJECT_ID_PREFIX.length)}:${createHash(
    "sha256",
  )
    .update(messageId)
    .digest("hex")
    .slice(0, 32)}`;
export const movedFromProject = (
  messageId: string,
): { readonly projectId: string; readonly share: MovedShare } | undefined => {
  if (!messageId.startsWith(FROM_PROJECT_PREFIX)) return undefined;
  const [share, project] = messageId.slice(FROM_PROJECT_PREFIX.length).split(":");
  return {
    projectId: `${PROJECT_ID_PREFIX}${project}`,
    share: share === "whole" ? "whole" : "part",
  };
};
const TIMER_TICK_MS = 10_000;
const MOVE_ATTEMPTS = 5;
const NOT_PASSED_ON = {
  not_in_background: "UNKNOWN_JOB",
  finished: "JOB_FINISHED",
  nothing_said: "NOTHING_SAID",
} as const;
const PASS_ON_ATTEMPTS = 30;
const PASS_ON_RETRY_MS = 100;
const TIMER_MISFIRE_GRACE_MS = 400 * 86_400_000;
const TIMER_MIN_MINUTES = 5;
const TIMER_MAX_MINUTES = 525_600;
const LOOK_AGAIN_WITHIN_MS = 24 * 60 * 60_000;
const TIMER_DUE_BATCH = 50;
const TIMER_LIST_LIMIT = 200;
const TIMER_CREATORS: readonly SubthreadTimerCreator[] = ["owner", "agreed"];
const DAILY_TIME = /^([01][0-9]|2[0-3]):([0-5][0-9])$/u;

const FIELD_LIMIT = 4000;
const BASIS_LIMIT = 500;
const RESULT_LIMIT = 8000;
const MATTER_LIMIT = 64;
const OWNER_MESSAGES_LIMIT = 20;
const LIST_LIMIT = 30;
const ITEMS_LIMIT = 30;
const HISTORY_LIMIT = 100;
const TELL_KINDS = ["progress", "question", "stuck"] as const;
const RESULT_NAME_LIMIT = 64;
const RESULT_SUMMARY_LIMIT = 300;
const RESULT_BODY_LIMIT = 20_000;
const RESULT_NAMES_PER_MATTER = 100;
const RESULT_VERSIONS_PER_NAME = 20;
const CATALOG_LIMIT = 50;
const NOTICE_BATCH = 100;
const BOARD_SUBTHREADS = 20;
const BOARD_TASKS = 30;
const BOARD_PROGRESS = 300;
const FINISHED_RUNS = new Set(["completed", "failed", "cancelled"]);
const REPORTS_BACK: ReadonlySet<BackgroundActivity> = new Set([
  "running",
  "queued",
  "waiting_approval",
  "waiting_result",
]);
const REPORT_REF = /^[a-z]+:(.+):[^:]*$/u;
const BACKGROUND_SUBTHREADS = 50;
const BACKGROUND_RUNS = 20;
const BACKGROUND_EXCHANGES = 50;
const BACKGROUND_EXCHANGE_TEXT = 2000;
const EXCHANGE_DIRECTIONS = ["to_subthread", "to_main"] as const;
const EXCHANGE_KINDS = [
  "brief",
  "message",
  "result_board",
  "progress",
  "question",
  "stuck",
  "result",
  "budget",
] as const;
type ExchangeDirection = (typeof EXCHANGE_DIRECTIONS)[number];
type ExchangeKind = (typeof EXCHANGE_KINDS)[number];
const SUBTHREAD_TITLE_LIMIT = 20;
const MAX_BUDGET_DOLLARS = 1000;
const MICROS = 1_000_000;

type BackgroundActivity =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_answer"
  | "waiting_result"
  | "idle"
  | "over_budget"
  | "finished";
const LAYOUT_CHARACTERS = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

export function oneLine(value: string): string {
  return value.replace(LAYOUT_CHARACTERS, " ").replace(/\s+/gu, " ").trim();
}

const GONE_REASONS: Record<ResultGoneReason, string> = {
  stopped: RESULT_BOARD_GONE_STOPPED.text,
  returned: RESULT_BOARD_GONE_RETURNED.text,
  stuck: RESULT_BOARD_GONE_STUCK.text,
};

export const subthreadIdOf = (openKey: string) => `thread:subthread:${openKey}`;

const digest = (value: unknown, length = 32) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

const field = (maxLength: number) => ({ type: "string", minLength: 1, maxLength }) as const;
const subthreadId = { type: "string", minLength: 1, maxLength: 256 } as const;
const budgetField = { type: "number", exclusiveMinimum: 0, maximum: 1000 } as const;

export function budgetArgument(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value <= 0 ||
    value > MAX_BUDGET_DOLLARS
  )
    throw unfitArgument("budget", value);
  return Math.max(1, Math.round(value * MICROS));
}

function dollars(micros: number): string {
  return (micros / MICROS).toFixed(2);
}

function descriptor(
  name: string,
  description: string,
  parameters: RuntimeCustomToolDescriptor["parameters"],
  handling: Pick<RuntimeCustomToolDescriptor, "contextRetention" | "usedEveryRun"> = {},
): RuntimeToolDescriptor {
  return {
    name,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}${name}`,
    description,
    parameters,
    ...handling,
  };
}

function openDescriptor(nested: boolean): RuntimeToolDescriptor {
  return descriptor(
    "subthread_open",
    nested ? TOOL_OPEN_NESTED_SUBTHREAD.text : TOOL_OPEN_SUBTHREAD.text,
    {
      type: "object",
      properties: {
        objective: field(FIELD_LIMIT),
        background: field(FIELD_LIMIT),
        done_when: field(FIELD_LIMIT),
        avoid: field(FIELD_LIMIT),
        deliver: field(FIELD_LIMIT),
        ...(nested
          ? {}
          : {
              owner_messages: {
                type: "array",
                items: field(256),
                minItems: 1,
                maxItems: OWNER_MESSAGES_LIMIT,
                uniqueItems: true,
              },
              started_by: { type: "string", enum: [...SUBTHREAD_STARTERS] },
              basis: field(BASIS_LIMIT),
            }),
        matter: field(MATTER_LIMIT),
        title: field(SUBTHREAD_TITLE_LIMIT),
        budget: budgetField,
      },
      required: [
        "objective",
        "background",
        "done_when",
        "avoid",
        "deliver",
        "matter",
        "title",
        ...(nested ? [] : ["started_by"]),
      ],
      additionalProperties: false,
    },
  );
}

export function childSubthreadDescriptors(): readonly RuntimeToolDescriptor[] {
  const nested = new Set<string>(CHILD_SUBTHREAD_TOOLS);
  return [
    openDescriptor(true),
    ...mainSubthreadDescriptors().filter(
      (tool) => nested.has(tool.name) && tool.name !== "subthread_open",
    ),
  ];
}

export function mainSubthreadDescriptors(): readonly RuntimeToolDescriptor[] {
  return [
    openDescriptor(false),
    descriptor("subthread_send", TOOL_SEND_TO_SUBTHREAD.text, {
      type: "object",
      properties: { subthread: subthreadId, text: field(FIELD_LIMIT), budget: budgetField },
      required: ["subthread", "text"],
      additionalProperties: false,
    }),
    descriptor("background_job_tell", TOOL_PASS_OWNER_WORDS.text, {
      type: "object",
      properties: { job: field(256), withdraw_approval: { type: "boolean" } },
      required: ["job", "withdraw_approval"],
      additionalProperties: false,
    }),
    descriptor("subthread_stop", TOOL_STOP_SUBTHREAD.text, {
      type: "object",
      properties: { subthread: subthreadId, reason: field(1000) },
      required: ["subthread", "reason"],
      additionalProperties: false,
    }),
    descriptor(
      "subthread_view",
      TOOL_VIEW_SUBTHREAD.text,
      {
        type: "object",
        properties: { subthread: subthreadId, history: { type: "boolean" } },
        additionalProperties: false,
      },
      { contextRetention: "keep" },
    ),
    viewResultsDescriptor(true),
    descriptor("scheduled_task_create", TOOL_SCHEDULE_TASK.text, {
      type: "object",
      properties: {
        task: field(FIELD_LIMIT),
        schedule: {
          type: "object",
          properties: {
            once_at: field(40),
            daily_at: { type: "string", pattern: DAILY_TIME.source },
            every_minutes: {
              type: "integer",
              minimum: TIMER_MIN_MINUTES,
              maximum: TIMER_MAX_MINUTES,
            },
          },
          minProperties: 1,
          maxProperties: 1,
          additionalProperties: false,
        },
        created_by: { type: "string", enum: [...TIMER_CREATORS] },
        owner_messages: {
          type: "array",
          items: field(256),
          maxItems: OWNER_MESSAGES_LIMIT,
          uniqueItems: true,
        },
        matter: field(MATTER_LIMIT),
        title: field(SUBTHREAD_TITLE_LIMIT),
        budget: budgetField,
        time_zone: field(64),
      },
      required: ["task", "schedule", "created_by", "matter", "title"],
      additionalProperties: false,
    }),
    ...conditionTaskDescriptors(descriptor),
  ];
}

type DailySchedule = Extract<DurableSchedule, { kind: "daily" }>;
type TimerSchedule =
  | (Exclude<DurableSchedule, DailySchedule> & { readonly timeZone: string })
  | (Omit<DailySchedule, "timeZone"> & { readonly timeZone?: string });

export function localTime(iso: string, timeZone: string): string {
  const parts = dateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}（${timeZone}）`;
}

function scheduleText(schedule: TimerSchedule, ownerTimeZone: string): string {
  if (schedule.kind === "one_shot")
    return renderPrompt(TIMER_SCHEDULE_ONCE, { at: localTime(schedule.at, schedule.timeZone) });
  if (schedule.kind === "daily")
    return renderPrompt(TIMER_SCHEDULE_DAILY, {
      time: `${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`,
      timeZone: schedule.timeZone ?? ownerTimeZone,
    });
  return renderPrompt(TIMER_SCHEDULE_EVERY, {
    minutes: String(Math.round(schedule.intervalMs / 60_000)),
  });
}

export interface SubthreadTask {
  readonly threadId: string;
  readonly brief: string;
  readonly handedOver: boolean;
  readonly startedBy: SubthreadStarter;
}

export interface SubthreadTimerView {
  readonly timer: SubthreadTimerRecord;
  readonly title: string | null;
  readonly task: string;
  readonly ownerWords: string | null;
  readonly lastResult: { readonly text: string; readonly at: string } | null;
  readonly schedule: string;
  readonly repeats: TimerRepeats | null;
  readonly spentMicros: number;
}

export interface TimerRepeats {
  readonly every: "day" | "minutes";
  readonly minutes: number | null;
}

function timerRepeats(schedule: TimerSchedule): TimerRepeats | null {
  if (schedule.kind === "one_shot") return null;
  if (schedule.kind === "daily") return { every: "day", minutes: null };
  return { every: "minutes", minutes: Math.max(1, Math.round(schedule.intervalMs / 60_000)) };
}

function viewResultsDescriptor(needsMatter: boolean): RuntimeToolDescriptor {
  return descriptor("result_board_read", TOOL_VIEW_RESULTS.text, {
    type: "object",
    properties: {
      matter: field(MATTER_LIMIT),
      subthread: subthreadId,
      name: field(RESULT_NAME_LIMIT * 4),
    },
    ...(needsMatter ? { required: ["matter"] } : {}),
    additionalProperties: false,
  });
}

export function subthreadSideDescriptors(): readonly RuntimeToolDescriptor[] {
  const items = { type: "array", items: field(1000), maxItems: ITEMS_LIMIT } as const;
  return [
    descriptor("main_thread_notify", TOOL_TELL_MAIN.text, {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...TELL_KINDS] },
        text: field(FIELD_LIMIT),
        wake: { type: "boolean" },
      },
      required: ["kind", "text"],
      additionalProperties: false,
    }),
    descriptor(
      "subthread_return",
      TOOL_RETURN_RESULT.text,
      {
        type: "object",
        properties: {
          conclusion: field(RESULT_LIMIT),
          criteria: { ...items, minItems: 1 },
          outputs: items,
          open_issues: items,
          results: {
            type: "array",
            items: field(RESULT_NAME_LIMIT * 4),
            maxItems: ITEMS_LIMIT,
          },
        },
        required: ["conclusion", "criteria"],
        additionalProperties: false,
      },
      { contextRetention: "keep", usedEveryRun: true },
    ),
    descriptor("result_board_post", TOOL_RECORD_RESULT.text, {
      type: "object",
      properties: {
        name: field(RESULT_NAME_LIMIT * 4),
        summary: field(RESULT_SUMMARY_LIMIT * 4),
        body: field(RESULT_BODY_LIMIT),
      },
      required: ["name", "summary", "body"],
      additionalProperties: false,
    }),
    viewResultsDescriptor(false),
    descriptor("result_board_wait", TOOL_WAIT_RESULT.text, {
      type: "object",
      properties: { subthread: subthreadId, name: field(RESULT_NAME_LIMIT * 4) },
      required: ["subthread", "name"],
      additionalProperties: false,
    }),
  ];
}

export function textArgument(value: unknown, maximum: number, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || [...value].length > maximum)
    throw unfitArgument(field, value);
  return value.trim();
}

function listArgument(value: unknown, required: boolean, field: string): readonly string[] {
  if (value === undefined && !required) return [];
  if (
    !Array.isArray(value) ||
    (required && value.length === 0) ||
    value.length > ITEMS_LIMIT ||
    !value.every((item) => typeof item === "string" && item.trim().length > 0)
  )
    throw unfitArgument(field, value);
  return value.map((item: string) => textArgument(item, 1000, field));
}

export function titleArgument(value: unknown): string {
  const title = oneLine(textArgument(value, SUBTHREAD_TITLE_LIMIT * 4, "title"));
  if (title.length === 0 || [...title].length > SUBTHREAD_TITLE_LIMIT)
    throw wrongArgument("title", "not_allowed_value");
  return title;
}

export const matterArgument = (value: unknown) =>
  textArgument(value, MATTER_LIMIT, "matter").replace(/\s+/gu, " ");

export interface SubthreadInboxAttachment {
  readonly inbox: Pick<ProductionInbox, "submit" | "wake">;
  readonly cancelThreadRuns?: (threadId: string, reasonRef: string) => Promise<void>;
}

const ENDED_RUN_STATUSES: readonly string[] = ["completed", "failed", "cancelled"];

export function cancelSubthreadRuns(options: {
  readonly listRuns: (
    threadId: string,
  ) => Promise<readonly { readonly runId: string; readonly status: string }[]>;
  readonly cancelRun: (
    input: Pick<CancelCoordinatedRunInput, "runId" | "command">,
  ) => Promise<unknown>;
  readonly onFailure: (runId: string, error: unknown) => void;
}): (threadId: string, reasonRef: string) => Promise<void> {
  return async (threadId, reasonRef) => {
    for (const run of await options.listRuns(threadId)) {
      if (ENDED_RUN_STATUSES.includes(run.status)) continue;
      await options
        .cancelRun({
          runId: run.runId as CancelCoordinatedRunInput["runId"],
          command: {
            idempotencyKey: `subthread-stop:${run.runId}` as never,
            commandFingerprint: threadCommandFingerprint({
              type: "subthread.stop",
              runId: run.runId,
            }),
            payloadRef: reasonRef as never,
          },
        })
        .catch((error: unknown) => options.onFailure(run.runId, error));
    }
  };
}

function nameArgument(value: unknown, field: string): string {
  if (typeof value !== "string") throw unfitArgument(field, value);
  const name = oneLine(value);
  if (name.length === 0 || [...name].length > RESULT_NAME_LIMIT) throw unfitArgument(field, value);
  return name;
}

function scheduleArgument(
  value: unknown,
  now: string,
  timeZone: string,
  pinnedTimeZone: string | undefined,
): TimerSchedule {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw unfitArgument("schedule", value);
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length !== 1) throw wrongArgument("schedule", "not_allowed_value");
  const [[key, raw]] = entries as [[string, unknown]];
  if (key === "once_at") {
    if (typeof raw !== "string" || raw.length > 40 || !/(Z|[+-]\d{2}:\d{2})$/u.test(raw))
      throw unfitArgument(`schedule.${key}`, raw);
    const at = Date.parse(raw);
    if (!Number.isFinite(at)) throw unfitArgument(`schedule.${key}`, raw);
    return {
      kind: "one_shot",
      at: new Date(Math.max(at, Date.parse(now))).toISOString(),
      misfireGraceMs: TIMER_MISFIRE_GRACE_MS,
      timeZone,
    };
  }
  if (key === "daily_at") {
    const match = typeof raw === "string" ? DAILY_TIME.exec(raw) : null;
    if (!match) throw unfitArgument(`schedule.${key}`, raw);
    return {
      kind: "daily",
      ...(pinnedTimeZone === undefined ? {} : { timeZone: pinnedTimeZone }),
      hour: Number(match[1]),
      minute: Number(match[2]),
      misfireGraceMs: TIMER_MISFIRE_GRACE_MS,
    };
  }
  if (key === "every_minutes") {
    if (
      typeof raw !== "number" ||
      !Number.isSafeInteger(raw) ||
      raw < TIMER_MIN_MINUTES ||
      raw > TIMER_MAX_MINUTES
    )
      throw unfitArgument(`schedule.${key}`, raw);
    return {
      kind: "interval",
      anchorAt: new Date(Date.parse(now) + raw * 60_000).toISOString(),
      intervalMs: raw * 60_000,
      misfireGraceMs: TIMER_MISFIRE_GRACE_MS,
      timeZone,
    };
  }
  throw wrongArgument(`schedule.${key}`, "not_for_this_action");
}

function zonedSchedule(schedule: TimerSchedule, ownerTimeZone: string): DurableSchedule {
  return schedule.kind === "daily"
    ? { ...schedule, timeZone: schedule.timeZone ?? ownerTimeZone }
    : schedule;
}

function localDate(instant: string, timeZone: string): string {
  return localTime(instant, timeZone).slice(0, 10);
}

function storedSchedule(value: Readonly<Record<string, unknown>>): TimerSchedule {
  return value as unknown as TimerSchedule;
}

export interface ProductionSubthreadsOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly mainThread: Pick<ProductionMainThread, "read">;
  readonly threads: Pick<
    ThreadRepositoryPort,
    | "readCommittedMessagesByIds"
    | "listRunAnswers"
    | "read"
    | "listRuns"
    | "listRoundsInBackground"
    | "readRunOwnerMessages"
    | "carryOwnerWords"
    | "readRoundFacts"
  >;
  readonly account?: (runId: string) => Promise<Pick<RunAccount, "said">>;
  readonly ownerWords?: {
    passOn(runId: string, words: readonly CarriedOwnerWord[]): Promise<boolean>;
    meantFor?(runId: string, words: readonly CarriedOwnerWord[]): Promise<void>;
    wakeRuns(): void;
  };
  readonly commands: Pick<ThreadCommandService, "create" | "admitOwnerMessage">;
  readonly store: SubthreadStorePort;
  readonly tasks: Pick<ProductionThreadTasks, "tasks" | "content">;
  readonly externalContent: Pick<ContextExternalContent, "readThread" | "markThread">;
  readonly threadOf: (runId: string) => Promise<string | null | undefined>;
  readonly attached?: (threadId: string, runId: string) => Promise<readonly string[]>;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly defaultBudgetMicros?: number;
  readonly layers?: () => Promise<number | undefined>;
  readonly treeBudgetDollars?: () => Promise<number | undefined>;
  readonly onOrphans?: (threadIds: readonly string[]) => void;
  readonly approvals?: Pick<AuthorizationStorePort, "listApprovals" | "resolveApproval">;
  readonly traces?: Pick<TraceStorePort, "readRun">;
  readonly ledger?: Pick<ActionLedgerStorePort, "list" | "withdraw">;
  readonly toolActions?: Pick<ToolActionRegistry, "forTool" | "forCapability">;
  readonly projects?: Pick<ProjectStorePort, "coordinatedBy" | "read" | "readBudget" | "readLine">;
  readonly timeZone: OwnerTimeZoneReader;
  readonly timerTickMs?: number;
  readonly onTimerFailure?: (error: unknown) => void;
}

export type SubthreadRunEnding = "continued" | "over_budget" | "settled";

export interface SubthreadStopAction {
  readonly subthread: string;
  readonly tool: string;
  readonly detail: string | null;
  readonly state: "done" | "failed" | "running" | "withdrawn";
  readonly undo?: ActionLedgerEntry["undo"];
}

export interface SubthreadStopReport {
  readonly stopped: readonly string[];
  readonly withdrawnApprovals: number;
  readonly actions: readonly SubthreadStopAction[];
  readonly moreActions: number;
}

const STOP_REPORT_ACTIONS = 50;
const STOP_TRACE_PAGE = 1000;
const STOP_TRACE_PAGES = 20;
const STOP_LEDGER_PAGE = 100;
const STOP_DETAIL_LIMIT = 300;
const LAST_STEPS_KEPT = 200;

function stopReportValue(report: SubthreadStopReport) {
  return {
    stopped_subthreads: report.stopped,
    withdrawn_approvals: report.withdrawnApprovals,
    actions: report.actions,
    more_actions: report.moreActions,
  };
}

function jsonObject(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export interface SubthreadOrigin {
  readonly startedBy: SubthreadStarter;
  readonly basis: string;
}

export interface SaidMessage {
  readonly messageId: string;
  readonly runId: string;
  readonly saidAt: string;
  readonly at: string;
  readonly text: string;
  readonly files?: readonly string[];
  readonly question?: { readonly messageId: string; readonly text: string };
}

export interface ProjectDesk {
  mainThread(): Promise<string | undefined>;
  localTime(iso: string): string;
  said(runId: string): Promise<readonly SaidMessage[]>;
  messages(
    threadId: string,
    wanted: readonly {
      readonly messageId: string;
      readonly questionMessageId?: string | undefined;
    }[],
    runId?: string,
  ): Promise<readonly SaidMessage[]>;
  passWords(
    threadId: string,
    words: { readonly sourceRef: string; readonly text: string },
  ): Promise<void>;
  moveToMain(threadId: string, messageId: string, movedId: string): Promise<void>;
  answered(
    threadId: string,
    runIds: readonly string[],
  ): Promise<readonly { readonly runId: string; readonly messageId: string }[]>;
  line(threadId: string): Promise<SubthreadRecord | undefined>;
  open(input: {
    readonly openKey: string;
    readonly parentThreadId: string;
    readonly layers: number;
    readonly matter: string;
    readonly title: string;
    readonly text: string;
    readonly runId: string;
    readonly toolCallId?: string;
    readonly budgetMicros?: number;
    readonly register?: (threadId: string) => Promise<unknown>;
    readonly event?: { readonly kind: string; readonly sourceRef: string };
  }): Promise<SubthreadRecord>;
  conversation(runId: string): ReturnType<ProductionSubthreads["conversation"]>;
  defaultBudgetMicros(): Promise<number>;
  room(
    conversation: { readonly threadId: string; readonly kind: ConversationKind },
    requestedMicros: number | undefined,
  ): Promise<{ readonly layers: number; readonly budgetMicros: number | undefined }>;
  child(parentThreadId: string, threadId: unknown): Promise<SubthreadRecord>;
  fund(line: SubthreadRecord, budgetMicros: number | undefined): Promise<void>;
  say(threadId: string, text: string, key: unknown): Promise<void>;
  setBudget(threadId: string, budgetMicros: number): Promise<void>;
  remainingMicros(threadId: string): Promise<number>;
  overBudget(threadId: string): Promise<boolean>;
  lookAgainAt(at: string): void;
  continueAfterFailure(threadId: string, runId: string, text: string): Promise<void>;
  stuck(threadId: string, runId: string, text: string): Promise<void>;
  settle(threadId: string, runId: string, text: string): Promise<void>;
  handBack(threadId: string, runId: string, text: string): Promise<void>;
  raise(threadId: string, text: string, key: unknown): Promise<void>;
  stop(threadId: string): Promise<void>;
}

export interface ProjectRunEndings {
  settleRuns(answer: (runId: string) => Promise<string | undefined>): Promise<void>;
  isOnline?(threadId: string): Promise<boolean>;
  record?(threadId: string, runIds: readonly string[]): Promise<ThreadOnlineComputer | undefined>;
}

type Result = { readonly value: unknown; readonly contentClassification?: DataClassification };

export class ProductionSubthreads {
  readonly #options: ProductionSubthreadsOptions;
  readonly #lastSteps = new Map<
    string,
    {
      readonly after: number;
      readonly step: { readonly text: string | null; readonly icon: string } | null;
    }
  >();
  #attached: SubthreadInboxAttachment | undefined;
  readonly #lineWork: ProjectRunEndings[] = [];
  #draining: Promise<void> = Promise.resolve();
  #timerLoop: ReturnType<typeof setInterval> | undefined;
  #ticking: Promise<void> | undefined;

  readonly #conditions: ProductionConditionTasks;

  constructor(options: ProductionSubthreadsOptions) {
    this.#options = options;
    this.#conditions = new ProductionConditionTasks({
      scope: { ownerId: options.ownerId, agentId: options.agentId },
      store: options.store,
      payloads: options.payloads,
      protector: options.protector,
      clock: options.clock,
      ownerWords: (main, ids) => this.#ownerWords(main, ids),
      schedule: async (invocation, main, input) => {
        const { value } = await this.#schedule(invocation, main, {
          task: input.task,
          schedule: { every_minutes: input.everyMinutes },
          created_by: input.createdBy,
          owner_messages: [...input.ownerMessages],
          matter: input.title,
          title: input.title,
        });
        const scheduled = value as { readonly subthread: string; readonly timer: string };
        return { subthread: scheduled.subthread, timer: scheduled.timer };
      },
      cancelTimer: (id) => this.cancelTimer(id),
      restoreTimer: (id) => this.restoreTimer(id),
    });
  }

  get conditions(): Pick<
    ProductionConditionTasks,
    | "list"
    | "stopByOwner"
    | "planUndoCreate"
    | "planUndoUpdate"
    | "planUndoCancel"
    | "describeAction"
  > {
    return this.#conditions;
  }

  async conditionBoard(threadId: string, wokenByEvent: boolean): Promise<string | undefined> {
    if ((await this.#options.mainThread.read()) !== threadId) return undefined;
    return this.#conditions.board(threadId, wokenByEvent);
  }

  get #scope() {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
  }

  attach(attachment: SubthreadInboxAttachment): void {
    this.#attached = attachment;
    void this.drainNotices().catch(() => undefined);
  }

  registerSources(registry: InboxSourceRegistry): void {
    registry.register({
      kind: SUBTHREAD_EVENT_KIND,
      describe: "子线程",
      label: {
        zh: "子任务回报后",
        en: "After a subtask reported back",
        ja: "サブタスクの報告を受けて",
      },
      externalContent: false,
      fromOwner: false,
      priority: 4,
      verbatim: true,
    });
    registry.register({
      kind: MAIN_NOTE_EVENT_KIND,
      describe: "主对话",
      label: { zh: "主对话交代的", en: "Asked by the main chat", ja: "メインの会話から頼まれて" },
      externalContent: false,
      fromOwner: false,
      priority: 3,
      verbatim: true,
    });
    registry.register({
      kind: SUBTHREAD_CONTINUE_EVENT_KIND,
      describe: "接着做",
      label: { zh: "接着做时", en: "While continuing", ja: "続きをしているとき" },
      externalContent: false,
      fromOwner: false,
      priority: 2,
      verbatim: true,
    });
    registry.register({
      kind: TIMER_EVENT_KIND,
      describe: "定时",
      label: {
        zh: "定时任务到点后",
        en: "When a scheduled task went off",
        ja: "定期タスクの時刻になって",
      },
      externalContent: false,
      fromOwner: false,
      priority: 2,
      verbatim: true,
    });
    registry.register({
      kind: PROJECT_WORDS_EVENT_KIND,
      describe: "用户对项目说的话",
      label: {
        zh: "你对项目说了话后",
        en: "After you said something about a project",
        ja: "プロジェクトについて話したあと",
      },
      externalContent: false,
      fromOwner: false,
      priority: 4,
      verbatim: true,
    });
    registry.register({
      kind: RESULT_BOARD_EVENT_KIND,
      describe: "结果板",
      label: {
        zh: "后台结果出来后",
        en: "After a background result came in",
        ja: "バックグラウンドの結果が出たあと",
      },
      externalContent: false,
      fromOwner: false,
      priority: 3,
      verbatim: true,
    });
  }

  async kindOfThread(threadId: string): Promise<ConversationKind> {
    if ((await this.#options.mainThread.read()) === threadId) return "main";
    return (await this.#options.store.read({ ...this.#scope, threadId })) ? "subthread" : "other";
  }

  async conversation(runId: string): Promise<
    | {
        readonly threadId: string;
        readonly kind: ConversationKind;
        readonly coordinates?: string;
      }
    | undefined
  > {
    const threadId = await this.#options.threadOf(runId);
    if (!threadId) return undefined;
    const kind = await this.kindOfThread(threadId);
    const project = kind === "subthread" ? await this.#coordinated(threadId) : undefined;
    return { threadId, kind, ...(project ? { coordinates: project.id } : {}) };
  }

  async #coordinated(threadId: string): Promise<ProjectRecord | undefined> {
    return this.#options.projects?.coordinatedBy({ ...this.#scope, threadId });
  }

  async open(threadId: string): Promise<SubthreadRecord | undefined> {
    const subthread = await this.#options.store.read({ ...this.#scope, threadId });
    return subthread?.status === "open" ? subthread : undefined;
  }

  subthreadMessage(
    events: readonly {
      readonly sourceKind: string;
      readonly sourceRef: string;
      readonly text: string;
    }[],
  ) {
    const timers = events.filter((event) => event.sourceKind === TIMER_EVENT_KIND);
    const board = events.filter((event) => event.sourceKind === RESULT_BOARD_EVENT_KIND);
    const continuing = events.filter((event) => event.sourceKind === SUBTHREAD_CONTINUE_EVENT_KIND);
    const words = events.filter((event) => event.sourceKind === PROJECT_WORDS_EVENT_KIND);
    const reports = events.filter((event) => event.sourceKind === SUBTHREAD_EVENT_KIND);
    const notes = events.filter(
      (event) =>
        event.sourceKind !== RESULT_BOARD_EVENT_KIND &&
        event.sourceKind !== SUBTHREAD_CONTINUE_EVENT_KIND &&
        event.sourceKind !== TIMER_EVENT_KIND &&
        event.sourceKind !== PROJECT_WORDS_EVENT_KIND &&
        event.sourceKind !== SUBTHREAD_EVENT_KIND &&
        !event.sourceRef.startsWith("brief:"),
    );
    return [
      ...events.filter((event) => event.sourceRef.startsWith("brief:")).map((event) => event.text),
      ...timers.map((event) => event.text),
      ...board.map((event) => event.text),
      ...continuing.slice(-1).map((event) => event.text),
      ...(notes.length > 0 ? [SUBTHREAD_MESSAGES_PREFACE.text] : []),
      ...notes.map((event) => event.text),
      ...reports.map((event) => event.text),
      ...words.map((event) => event.text),
    ].join("\n\n");
  }

  async drainNotices(): Promise<void> {
    const inbox = this.#attached?.inbox;
    if (!inbox) return;
    const previous = this.#draining;
    const turn = previous.then(() => this.#drain(inbox));
    this.#draining = turn.catch(() => undefined);
    await turn;
  }

  async #drain(inbox: Pick<ProductionInbox, "submit">): Promise<void> {
    const main = await this.#options.mainThread.read();
    for (;;) {
      const notices = await this.#options.store.listResultNotices({
        ...this.#scope,
        limit: NOTICE_BATCH,
      });
      if (notices.length === 0) return;
      for (const notice of notices) {
        const submitted = await inbox.submit({
          sourceKind: RESULT_BOARD_EVENT_KIND,
          sourceRef: notice.id,
          sourceVersion: "1",
          summary: this.#noticeText(notice),
          externalContent: notice.externalContent,
          threadId: notice.receiverThreadId === main ? null : notice.receiverThreadId,
        });
        if (!submitted.accepted) throw new Error(`RESULT_NOTICE_REJECTED:${submitted.reason}`);
        if (notice.receiverThreadId !== main && (await this.open(notice.receiverThreadId)))
          await this.#exchange({
            threadId: notice.receiverThreadId,
            direction: "to_subthread",
            kind: "result_board",
            text: this.#noticeText(notice),
            key: notice.id,
          });
        await this.#options.store.deleteResultNotice({ ...this.#scope, id: notice.id });
      }
      if (notices.length < NOTICE_BATCH) return;
    }
  }

  #noticeText(notice: ResultNoticeRecord): string {
    const values = {
      subthread: notice.writerThreadId,
      name: notice.name,
      version: String(notice.version ?? ""),
    };
    if (notice.kind === "ready") return renderPrompt(RESULT_BOARD_READY, values);
    if (notice.kind === "changed") return renderPrompt(RESULT_BOARD_CHANGED, values);
    return renderPrompt(RESULT_BOARD_GONE, {
      subthread: notice.writerThreadId,
      name: notice.name,
      reason: GONE_REASONS[notice.reason ?? "stopped"],
    });
  }

  async run(invocation: RuntimeToolInvocation): Promise<Result> {
    const tool = invocation.capabilityRef.slice(SUBTHREAD_CAPABILITY_PREFIX.length);
    const conversation = await this.conversation(invocation.runId);
    const mainOnly =
      (MAIN_SUBTHREAD_TOOLS as readonly string[]).includes(tool) &&
      !(CHILD_SUBTHREAD_TOOLS as readonly string[]).includes(tool);
    const side = (SUBTHREAD_SIDE_TOOLS as readonly string[]).includes(tool);
    if (!conversation || (mainOnly && conversation.kind !== "main"))
      throw new SubthreadToolError("NOT_HERE");
    if (side && conversation.kind !== "subthread") throw new SubthreadToolError("NOT_HERE");
    if (!mainOnly && !side && conversation.kind === "other")
      throw new SubthreadToolError("NOT_HERE");
    const args = invocation.arguments;
    switch (tool) {
      case "subthread_open":
        return this.#open(invocation, conversation, args);
      case "subthread_send":
        return this.#send(invocation, conversation.threadId, args);
      case "background_job_tell":
        return this.#passWords(invocation, args);
      case "subthread_stop":
        return this.#stop(conversation.threadId, args);
      case "subthread_view":
        return this.#view(conversation.threadId, args);
      case "scheduled_task_create":
        return this.#schedule(invocation, conversation.threadId, args);
      case "condition_task_create":
      case "condition_task_update":
      case "condition_task_cancel":
        return this.#conditions.run(tool, invocation, conversation.threadId);
      case "main_thread_notify":
        return this.#tellMain(invocation, conversation.threadId, args);
      case "subthread_return":
        return this.#return(invocation, conversation.threadId, args);
      case "result_board_post":
        return this.#record(invocation, conversation.threadId, args);
      case "result_board_read":
        return this.#viewResults(invocation, conversation, args);
      case "result_board_wait":
        return this.#wait(invocation, conversation.threadId, args);
      default:
        throw new SubthreadToolError("NOT_HERE");
    }
  }

  async #layers(): Promise<number> {
    const configured = await this.#options.layers?.();
    const definition = inboxSettingDefinition("subthreadLayers");
    return Math.min(
      definition.maximum,
      Math.max(definition.minimum, configured ?? definition.defaultValue),
    );
  }

  async canOpenSubthreads(threadId: string): Promise<boolean> {
    const record = await this.#options.store.read({ ...this.#scope, threadId });
    if (!record) return false;
    return subthreadLayer(record) + 1 <= record.maxLayers;
  }

  async #upward(subthread: SubthreadRecord): Promise<string | null> {
    if (subthread.parentThreadId !== (await this.#options.mainThread.read()))
      return subthread.parentThreadId;
    const { projects } = this.#options;
    const line = await projects?.readLine({ ...this.#scope, threadId: subthread.threadId });
    const project = line && (await projects?.read({ ...this.#scope, projectId: line.projectId }));
    return project?.coordinatorThreadId ?? null;
  }

  #cap(subthread: SubthreadRecord): number | null {
    if (subthread.budgetMicros !== null) return subthread.budgetMicros;
    return subthread.depth > 1
      ? null
      : (this.#options.defaultBudgetMicros ?? DEFAULT_SUBTHREAD_BUDGET_MICROS);
  }

  #spent(subthread: SubthreadRecord): Promise<number> {
    return this.#options.store.branchSpentMicros({ ...this.#scope, threadId: subthread.threadId });
  }

  async #treeBudgetMicros(): Promise<number> {
    const configured = await this.#options.treeBudgetDollars?.();
    const definition = inboxSettingDefinition("subthreadTreeBudgetDollars");
    return (
      Math.min(
        definition.maximum,
        Math.max(definition.minimum, configured ?? definition.defaultValue),
      ) * MICROS
    );
  }

  async #limits(subthread: SubthreadRecord) {
    const limits: { node: SubthreadRecord; cap: number; spent: number }[] = [];
    let node: SubthreadRecord | undefined = subthread;
    while (node) {
      const cap = (await this.#coordinated(node.threadId)) ? null : this.#cap(node);
      const shared =
        cap === null
          ? undefined
          : await this.#options.projects?.readBudget({ ...this.#scope, threadId: node.threadId });
      if (cap !== null)
        limits.push(
          shared
            ? { node, cap: shared.capMicros, spent: shared.spentMicros }
            : { node, cap, spent: await this.#spent(node) },
        );
      node =
        node.depth > 1
          ? await this.#options.store.read({ ...this.#scope, threadId: node.parentThreadId })
          : undefined;
    }
    return limits;
  }

  async remainingMicros(threadId: string): Promise<number> {
    const subthread = await this.open(threadId);
    return subthread ? this.#remaining(subthread) : 0;
  }

  async #remaining(subthread: SubthreadRecord): Promise<number> {
    return Math.min(...(await this.#limits(subthread)).map(({ cap, spent }) => cap - spent));
  }

  async #budget(subthread: SubthreadRecord): Promise<number> {
    return (await this.#limits(subthread))[0]?.cap ?? (await this.#treeBudgetMicros());
  }

  async #reachedLimit(subthread: SubthreadRecord) {
    return (await this.#limits(subthread)).reverse().find(({ cap, spent }) => spent >= cap);
  }

  async #runSpend(runId: string): Promise<{ readonly cap: number; readonly spent: number }> {
    const { mainRun } = await this.#options.store.taskTreeFacts({ ...this.#scope, runId });
    return { cap: await this.#treeBudgetMicros(), spent: mainRun?.spentMicros ?? 0 };
  }

  async overBudget(threadId: string): Promise<boolean> {
    const subthread = await this.open(threadId);
    if (!subthread) return false;
    const hit = await this.#reachedLimit(subthread);
    if (!hit) return false;
    const { node: reachedBy, cap: budget, spent } = hit;
    if (reachedBy.budgetHitAt === null) {
      await this.#options.store.noteActivity({
        ...this.#scope,
        threadId: reachedBy.threadId,
        budgetHit: true,
        now: this.#options.clock.now(),
      });
      const tasks = (await this.#options.tasks.tasks(reachedBy.threadId)).filter(
        (task) => task.status !== "deleted",
      );
      const reached = renderPrompt(SUBTHREAD_BUDGET_REACHED, {
        spent: dollars(spent),
        budget: dollars(budget),
        total: String(tasks.length),
        done: String(tasks.filter((task) => task.status === "completed").length),
      });
      await this.#exchange({
        threadId: reachedBy.threadId,
        direction: "to_main",
        kind: "budget",
        text: reached,
        key: budget,
      });
      await this.#submit({
        kind: SUBTHREAD_EVENT_KIND,
        sourceRef: `budget:${reachedBy.threadId}:${digest([reachedBy.threadId, budget])}`,
        text: this.#event(reachedBy, "budget", reached),
        threadId: await this.#upward(reachedBy),
        subthreadId: reachedBy.threadId,
        externalContent: await this.#marked(reachedBy.threadId),
      });
    }
    return true;
  }

  async nextRound(finished: FinishedRound): Promise<RuntimeRoundNote> {
    const subthread = finished.threadId ? await this.open(finished.threadId) : undefined;
    const { cap, spent } = subthread
      ? ((await this.#reachedLimit(subthread)) ?? {
          cap: await this.#budget(subthread),
          spent: await this.#spent(subthread),
        })
      : await this.#runSpend(finished.runId);
    if (subthread) await this.overBudget(subthread.threadId);
    return spent >= cap
      ? {
          modelContent: renderPrompt(CHAT_ROUND_SPEND_LIMIT, {
            spent: dollars(spent),
            budget: dollars(cap),
          }),
          refuseTools: CHAT_ROUND_TOOL_REFUSED.text,
        }
      : {
          modelContent: renderPrompt(CHAT_ROUND_FINISHED, {
            minutes: String(Math.max(1, Math.round(finished.elapsedMs / 60_000))),
            spent: dollars(spent),
          }),
        };
  }

  async origin(threadId: string): Promise<
    | {
        readonly mainThreadId: string;
        readonly matter: string;
        readonly title: string | null;
      }
    | undefined
  > {
    let node = await this.#options.store.read({ ...this.#scope, threadId });
    if (!node) return undefined;
    const title = node.title;
    while (node.depth > 1) {
      const above: SubthreadRecord | undefined = await this.#options.store.read({
        ...this.#scope,
        threadId: node.parentThreadId,
      });
      if (!above) return undefined;
      node = above;
    }
    return { mainThreadId: node.parentThreadId, matter: node.matter, title };
  }

  async awaitingApproval(input: { readonly threadId: string; readonly runId: string }) {
    const subthread = await this.open(input.threadId);
    if (!subthread) return;
    if (subthread.approvalRunId !== input.runId)
      await this.#options.store.noteActivity({
        ...this.#scope,
        threadId: input.threadId,
        approvalRunId: input.runId,
        now: this.#options.clock.now(),
      });
    await this.#tellWaiting(subthread, input.runId);
  }

  async #tellWaiting(subthread: SubthreadRecord, runId: string) {
    const results = joinedWords((await this.#options.account?.(runId))?.said ?? []);
    await this.#submit({
      kind: SUBTHREAD_EVENT_KIND,
      sourceRef: `approval:${digest([subthread.threadId, runId, ...(results ? [results] : [])])}`,
      text: this.#event(
        subthread,
        "approval",
        results
          ? `${SUBTHREAD_APPROVAL_WAITING.text}${renderPrompt(SUBTHREAD_APPROVAL_RESULTS, { results })}`
          : SUBTHREAD_APPROVAL_WAITING.text,
      ),
      threadId: null,
      subthreadId: subthread.threadId,
      externalContent: await this.#marked(subthread.threadId),
    });
  }

  async #leftForOwner(): Promise<ReadonlySet<string>> {
    const { approvals, ownerId, agentId } = this.#options;
    if (!approvals) return new Set();
    return handedOverThreads(
      await approvals.listApprovals(ownerId as never, agentId as never, { status: "pending" }),
    );
  }

  listAwaitingApproval(): Promise<readonly SubthreadRecord[]> {
    return this.#options.store.listAwaitingApproval(this.#scope);
  }

  async approvalSettled(threadId: string): Promise<void> {
    await this.#options.store.noteActivity({
      ...this.#scope,
      threadId,
      approvalRunId: null,
      now: this.#options.clock.now(),
    });
  }

  async afterRun(input: {
    readonly threadId: string;
    readonly runId: string;
    readonly cutOff: boolean;
  }): Promise<SubthreadRunEnding> {
    const subthread = await this.open(input.threadId);
    if (!subthread) return "settled";
    if (await this.overBudget(input.threadId)) return "over_budget";
    if (subthread.askedAt !== null || subthread.stuckAt !== null) return "settled";
    const waiting = await this.#options.store.listWaiting({
      ...this.#scope,
      parentThreadId: subthread.parentThreadId,
    });
    if (waiting.includes(subthread.threadId)) return "settled";
    if ((await this.#leftForOwner()).has(input.threadId)) {
      await this.#tellWaiting(subthread, input.runId);
      return "settled";
    }
    const open = (await this.#options.tasks.tasks(input.threadId)).some(
      (task) => task.status === "pending" || task.status === "in_progress",
    );
    if (!input.cutOff && !open) return "settled";
    await this.#submit({
      kind: SUBTHREAD_CONTINUE_EVENT_KIND,
      sourceRef: `continue:${input.threadId}`,
      version: input.runId,
      text: renderPrompt(SUBTHREAD_CONTINUE, {
        reason: input.cutOff ? SUBTHREAD_CONTINUE_CUT_OFF.text : SUBTHREAD_CONTINUE_PLAN_OPEN.text,
      }),
      threadId: input.threadId,
      externalContent: false,
    });
    return "continued";
  }

  async isProjectLine(threadId: string): Promise<boolean> {
    return (await this.#options.projects?.readLine({ ...this.#scope, threadId })) !== undefined;
  }

  attachProjects(work: ProjectRunEndings): void {
    this.#lineWork.push(work);
  }

  projectRunEnded(): void {
    this.#attached?.inbox.wake();
  }

  async onlineComputer(threadId: string): Promise<ThreadOnlineComputer | undefined> {
    if (!(await this.#options.store.read({ ...this.#scope, threadId }))) return undefined;
    const runs = await this.#options.threads.listRuns(
      this.#options.ownerId as never,
      this.#options.agentId as never,
      threadId as never,
    );
    for (const work of this.#lineWork) {
      const record = await work.record?.(
        threadId,
        runs.map(({ runId }) => runId),
      );
      if (record) return record;
    }
    return undefined;
  }

  async #isOnline(threadId: string): Promise<boolean> {
    for (const work of this.#lineWork) if (await work.isOnline?.(threadId)) return true;
    return false;
  }

  async settleProjectRuns(answer: (runId: string) => Promise<string | undefined>): Promise<void> {
    const settled = await Promise.allSettled(this.#lineWork.map((work) => work.settleRuns(answer)));
    const failed = settled.find((one) => one.status === "rejected");
    if (failed) throw failed.reason;
  }

  get projectDesk(): ProjectDesk {
    return {
      mainThread: () => this.#options.mainThread.read(),
      localTime: (iso) => localTime(iso, this.#timeZone),
      said: async (runId) => {
        const threadId = await this.#options.threadOf(runId);
        if (!threadId) return [];
        const ids = await this.#ownerMessagesOf(runId);
        return this.#said(
          threadId,
          ids.map((messageId) => ({ messageId })),
          runId,
        );
      },
      messages: (threadId, wanted) => this.#said(threadId, wanted),
      passWords: async (threadId, { sourceRef, text }) => {
        await this.#exchange({
          threadId,
          direction: "to_subthread",
          kind: "message",
          text,
          key: sourceRef,
        });
        await this.#submit({
          kind: PROJECT_WORDS_EVENT_KIND,
          sourceRef,
          text,
          threadId,
          externalContent: false,
        });
      },
      moveToMain: (threadId, messageId, movedId) => this.#moveToMain(threadId, messageId, movedId),
      answered: async (threadId, runIds) => {
        const last = new Map<string, string>();
        for (const { runId, id, internal } of await this.#options.threads.listRunAnswers({
          ...(this.#scope as Pick<MessagesQuery, "ownerId" | "agentId">),
          threadId: threadId as MessagesQuery["threadId"],
          runIds: runIds as ThreadRunAnswersQuery["runIds"],
        }))
          if (runId && !internal) last.set(runId, id);
        return [...last].map(([runId, messageId]) => ({ runId, messageId }));
      },
      line: (threadId) => this.#options.store.read({ ...this.#scope, threadId }),
      open: async (input) => {
        const above = await this.#options.store.read({
          ...this.#scope,
          threadId: input.parentThreadId,
        });
        return this.#openThread({
          ...input,
          ...(above ? await this.#keepOrigin(input.openKey, await this.#originOf(above)) : {}),
        });
      },
      say: async (threadId, text, key) => {
        const subthread = await this.#options.store.read({ ...this.#scope, threadId });
        if (!subthread) throw new SubthreadToolError("UNKNOWN_SUBTHREAD");
        await this.#say(subthread, text, key, await this.#marked(subthread.parentThreadId));
      },
      setBudget: async (threadId, budgetMicros) => {
        await this.#options.store.noteActivity({
          ...this.#scope,
          threadId,
          budgetMicros,
          now: this.#options.clock.now(),
        });
      },
      conversation: (runId) => this.conversation(runId),
      defaultBudgetMicros: () => this.#treeBudgetMicros(),
      room: (conversation, requestedMicros) => this.#room(conversation, requestedMicros),
      child: (parentThreadId, threadId) => this.#child(parentThreadId, threadId),
      fund: (line, budgetMicros) => this.#fund(line, budgetMicros),
      remainingMicros: async (threadId) => {
        const line = await this.#options.store.read({ ...this.#scope, threadId });
        return line ? this.#remaining(line) : 0;
      },
      overBudget: (threadId) => this.overBudget(threadId),
      lookAgainAt: (at) => {
        const waitMs = Date.parse(at) - Date.parse(this.#options.clock.now());
        setTimeout(
          () => this.projectRunEnded(),
          Math.min(LOOK_AGAIN_WITHIN_MS, Math.max(0, waitMs)),
        ).unref();
      },
      continueAfterFailure: (threadId, runId, text) => this.#continueProject(threadId, runId, text),
      stuck: (threadId, runId, text) => this.#projectStuck(threadId, runId, text),
      settle: (threadId, runId, text) => this.#settleProject(threadId, runId, text),
      handBack: (threadId, runId, text) => this.#handBack(threadId, runId, text),
      raise: (threadId, text, key) => this.#raise(threadId, text, key),
      stop: async (threadId) => {
        await this.stopTree(threadId);
      },
    };
  }

  async #continueProject(threadId: string, runId: string, text: string): Promise<void> {
    await this.#submit({
      kind: SUBTHREAD_CONTINUE_EVENT_KIND,
      sourceRef: `continue:${threadId}`,
      version: runId,
      text,
      threadId,
      externalContent: false,
    });
  }

  async #projectStuck(threadId: string, runId: string, text: string): Promise<void> {
    const line = await this.open(threadId);
    if (!line) return;
    await this.#exchange({
      threadId,
      direction: "to_main",
      kind: "stuck",
      text,
      key: [runId, "stuck"],
    });
    await this.#submit({
      kind: SUBTHREAD_EVENT_KIND,
      sourceRef: `stuck:${threadId}:${digest([runId])}`,
      text: this.#event(line, "stuck", text),
      threadId: await this.#upward(line),
      subthreadId: threadId,
      externalContent: await this.#marked(threadId),
    });
    await this.#options.store.markStuck({
      ...this.#scope,
      threadId,
      stuck: true,
      now: this.#options.clock.now(),
    });
  }

  async #settleProject(threadId: string, runId: string, text: string): Promise<void> {
    const resultRef = `subthread-result:${digest([runId, "project-line"])}`;
    await this.#put(resultRef, text);
    await this.#exchange({
      threadId,
      direction: "to_main",
      kind: "result",
      text,
      key: [runId, "result"],
    });
    await this.#options.store.settle({
      ...this.#scope,
      threadId,
      to: "returned",
      resultRef,
      now: this.#options.clock.now(),
    });
    await this.drainNotices();
  }

  async #raise(threadId: string, text: string, key: unknown): Promise<void> {
    const line = await this.open(threadId);
    if (!line) return;
    await this.#submit({
      kind: SUBTHREAD_EVENT_KIND,
      sourceRef: `letter:${threadId}:${digest(key)}`,
      text: this.#event(line, "message", text),
      threadId: await this.#upward(line),
      subthreadId: threadId,
      externalContent: true,
    });
  }

  async #handBack(threadId: string, runId: string, text: string): Promise<void> {
    const line = await this.open(threadId);
    if (!line) return;
    await this.#submit({
      kind: SUBTHREAD_EVENT_KIND,
      sourceRef: `result:${threadId}:${digest([runId])}`,
      text: this.#event(line, "result", text),
      threadId: await this.#upward(line),
      subthreadId: threadId,
      externalContent: true,
    });
    await this.#settleProject(threadId, runId, text);
  }

  async statusBoard(threadId: string, ceiling: DataClassification): Promise<string | undefined> {
    const open = (await this.#options.store.list({ ...this.#scope, parentThreadId: threadId }))
      .filter((subthread) => subthread.status === "open")
      .slice(-BOARD_SUBTHREADS);
    const unread = await this.#options.store.listOwnUnread({
      ...this.#scope,
      parentThreadId: threadId,
    });
    if (open.length === 0 && unread.length === 0) return undefined;
    const queues = await this.#queues(threadId);
    const visible = (classification: RecordedClassification) =>
      classificationRank(classification) <= classificationRank(ceiling);
    const started = async (subthread: SubthreadRecord) =>
      subthread.startedBy === "self"
        ? ` started_by=self basis=${(await this.#originOf(subthread)).basis}`
        : "";
    const lines = [SUBTHREAD_STATUS_BOARD_HEADER.text];
    for (const subthread of unread)
      lines.push(
        `- subthread ${subthread.threadId} (${oneLine(subthread.matter)}) status=returned${await started(subthread)}`,
      );
    for (const subthread of open) {
      const { activity: status } = await this.#activity(subthread, queues);
      const spending =
        status === "over_budget"
          ? ` spent=${dollars(await this.#spent(subthread))}/${dollars(await this.#budget(subthread))} USD`
          : "";
      lines.push(
        `- subthread ${subthread.threadId} (${oneLine(subthread.matter)}) status=${status}${spending}${await started(subthread)}`,
      );
      if (subthread.progressRef !== null) {
        const payload = await this.#options.payloads.get(subthread.progressRef as never);
        const progress =
          payload && visible(payload.dataClassification)
            ? await this.#text(subthread.progressRef)
            : undefined;
        if (progress !== undefined)
          lines.push(`  progress: ${[...oneLine(progress)].slice(0, BOARD_PROGRESS).join("")}`);
      }
      const tasks = (await this.#options.tasks.tasks(subthread.threadId))
        .filter((task) => task.status !== "deleted")
        .slice(0, BOARD_TASKS);
      for (const task of tasks) {
        const content = visible(task.classification)
          ? await this.#options.tasks.content(task)
          : undefined;
        const wording = task.status === "in_progress" ? content?.activeForm : content?.subject;
        lines.push(
          `  task ${task.number} [${task.status}]${wording ? ` ${oneLine(wording)}` : ""}`,
        );
      }
    }
    return lines.join("\n");
  }

  async waitingFor(threadId: string): Promise<readonly RunEndingWait[]> {
    const own = await this.open(threadId);
    const children = (
      await this.#options.store.list({ ...this.#scope, parentThreadId: threadId })
    ).filter(({ status }) => status === "open");
    const known = new Map(
      [...(own ? [own] : []), ...children].map((subthread) => [subthread.threadId, subthread]),
    );
    const waiting: RunEndingWait[] = [];
    for (const { threadId: timed } of await this.#options.store.listActiveTimers(this.#scope)) {
      const subthread = known.get(timed);
      if (subthread) waiting.push({ kind: "schedule", title: subthread.title ?? subthread.matter });
    }
    const queues = await this.#queues(threadId);
    for (const child of children) {
      const { activity } = await this.#activity(child, queues);
      if (REPORTS_BACK.has(activity))
        waiting.push({ kind: "subthread", title: child.title ?? child.matter });
    }
    if (own && (await this.#queues(own.parentThreadId)).waiting.has(threadId))
      waiting.push({ kind: "subthread", title: own.title ?? own.matter });
    return [...waiting, ...(await this.#conditions.waitingFor(threadId))];
  }

  async taskOf(threadId: string): Promise<SubthreadTask | undefined> {
    const subthread = await this.#options.store.read({ ...this.#scope, threadId });
    if (!subthread) return undefined;
    return {
      threadId,
      brief: (await this.#text(subthread.briefRef)) ?? subthread.matter,
      handedOver:
        subthread.status !== "open" || subthread.askedAt !== null || subthread.stuckAt !== null,
      startedBy: subthread.startedBy,
    };
  }

  async tasksReportedIn(
    events: readonly { readonly sourceKind: string; readonly sourceRef: string }[],
  ): Promise<readonly SubthreadTask[]> {
    const reporting = new Set(
      events.flatMap(({ sourceKind, sourceRef }) =>
        sourceKind === SUBTHREAD_EVENT_KIND ? (REPORT_REF.exec(sourceRef)?.[1] ?? []) : [],
      ),
    );
    const tasks: SubthreadTask[] = [];
    for (const threadId of reporting) {
      const task = await this.taskOf(threadId);
      if (task) tasks.push(task);
    }
    return tasks;
  }

  async #queues(parentThreadId: string) {
    const scope = { ...this.#scope, parentThreadId };
    return {
      left: await this.#leftForOwner(),
      waiting: new Set(await this.#options.store.listWaiting(scope)),
      queued: new Set(await this.#options.store.listQueued(scope)),
    };
  }

  async #activity(
    subthread: SubthreadRecord,
    queues: {
      readonly left: ReadonlySet<string>;
      readonly waiting: ReadonlySet<string>;
      readonly queued: ReadonlySet<string>;
    },
  ): Promise<{
    readonly activity: BackgroundActivity;
    readonly runCount: number;
    readonly runs: Awaited<ReturnType<ThreadRepositoryPort["listRuns"]>>;
  }> {
    const runs = await this.#options.threads.listRuns(
      this.#options.ownerId as never,
      this.#options.agentId as never,
      subthread.threadId as never,
    );
    const active = runs.filter((run) => !FINISHED_RUNS.has(run.status));
    const activity: BackgroundActivity =
      subthread.status !== "open"
        ? "finished"
        : subthread.budgetHitAt !== null
          ? "over_budget"
          : active.some((run) => run.status === "awaiting_approval") ||
              queues.left.has(subthread.threadId)
            ? "waiting_approval"
            : subthread.askedAt !== null
              ? "waiting_answer"
              : queues.waiting.has(subthread.threadId)
                ? "waiting_result"
                : active.some((run) => run.status !== "accepted")
                  ? "running"
                  : active.length > 0 || queues.queued.has(subthread.threadId)
                    ? "queued"
                    : "idle";
    return { activity, runCount: runs.length, runs };
  }

  async #doing(
    runs: Awaited<ReturnType<ThreadRepositoryPort["listRuns"]>>,
  ): Promise<{ readonly text: string | null; readonly icon: string } | null> {
    const traces = this.#options.traces;
    const run = runs.filter((item) => !FINISHED_RUNS.has(item.status)).at(-1);
    if (!traces || !run) return null;
    const seen = this.#lastSteps.get(run.runId) ?? { after: 0, step: null };
    let { after, step } = seen;
    for (let page = 0; page < STOP_TRACE_PAGES; page += 1) {
      const events = await traces.readRun(run.runId as TraceEvent["runId"], after, STOP_TRACE_PAGE);
      for (const event of events) {
        after = event.sequence;
        if (event.eventType !== "runtime.tool_intent") continue;
        const envelope = await this.#tracePayload(event, event.payloadRef);
        const tool = await runLogTool(envelope, (ref) => this.#tracePayload(event, ref), {
          ended: false,
          arguments: true,
        });
        step = modelToolActivity(tool?.arguments, tool?.toolName ?? "");
      }
      if (events.length < STOP_TRACE_PAGE) break;
    }
    this.#lastSteps.delete(run.runId);
    this.#lastSteps.set(run.runId, { after, step });
    for (const key of this.#lastSteps.keys()) {
      if (this.#lastSteps.size <= LAST_STEPS_KEPT) break;
      this.#lastSteps.delete(key);
    }
    return step;
  }

  async backgroundWork(): Promise<ThreadBackgroundWork> {
    const main = await this.#options.mainThread.read();
    if (!main) return { matters: [] };
    const roots = (await this.#options.store.list({ ...this.#scope, parentThreadId: main })).slice(
      -BACKGROUND_SUBTHREADS,
    );
    return this.#matters(roots, main);
  }

  async roundsInBackground(): Promise<BackgroundRounds> {
    const threadId = await this.#options.mainThread.read();
    if (!threadId) return { threadId: null, rounds: [] };
    const runs = await this.#options.threads.listRoundsInBackground(
      this.#options.ownerId as never,
      this.#options.agentId as never,
      threadId as never,
    );
    if (runs.length === 0) return { threadId, rounds: [] };
    const runIds = runs.map(({ runId }) => runId);
    const titles = new Map((await this.rounds(runIds)).map(({ runId, title }) => [runId, title]));
    const sources = new Map<string, RoundFacts>(
      (await this.#roundFacts(runIds)).map((facts) => [facts.runId, facts]),
    );
    return {
      threadId,
      rounds: runs.map((run) => {
        const source = sources.get(run.runId);
        return {
          run,
          title: titles.get(run.runId) ?? null,
          startedBy: source?.messageId
            ? "owner"
            : source?.sourceKind === REVIEW_EVENT_KIND
              ? "self"
              : "other",
        };
      }),
    };
  }

  #roundFacts(runIds: readonly string[]): Promise<readonly RoundFacts[]> {
    return this.#options.threads.readRoundFacts({
      ownerId: this.#options.ownerId as never,
      agentId: this.#options.agentId as never,
      runIds: runIds as never,
    });
  }

  async rounds(runIds: readonly string[]): Promise<ThreadRounds> {
    const summaries = await this.#options.store.roundSummaries({ ...this.#scope, runIds });
    const rounds = [];
    for (const summary of summaries) {
      const title = summary.titleRef ? await this.#text(summary.titleRef) : undefined;
      rounds.push({
        runId: summary.runId,
        title: title?.trim() ? [...title.trim()].slice(0, 120).join("") : null,
        subthreadCount: summary.subthreadCount,
      });
    }
    return rounds;
  }

  async taskTree(
    runId: string,
  ): Promise<{ readonly work: ThreadBackgroundWork; readonly runs: ThreadTaskTreeRuns }> {
    const main = await this.#options.mainThread.read();
    if (!main) return { work: { matters: [] }, runs: [] };
    const facts = await this.#options.store.taskTreeFacts({ ...this.#scope, runId });
    const work = await this.#matters(
      [...facts.nodes, ...facts.followUpNodes].filter((node) => node.parentThreadId === main),
      main,
      Number.POSITIVE_INFINITY,
    );
    const runs: ThreadTaskTreeRuns = [
      ...(facts.mainRun && facts.mainRun.threadId === main
        ? [
            {
              runId: facts.mainRun.runId,
              startedAt: facts.mainRun.createdAt,
              kind: "owner" as const,
              causedBy: [],
            },
          ]
        : []),
      ...facts.followUpRuns.map((run) => ({
        runId: run.runId,
        startedAt: run.createdAt,
        kind: "follow_up" as const,
        causedBy: [...run.causedBy],
      })),
    ];
    return { work, runs };
  }

  async #matters(
    roots: readonly SubthreadRecord[],
    main: string,
    runLimit = BACKGROUND_RUNS,
  ): Promise<ThreadBackgroundWork> {
    const matters = new Map<
      string,
      ThreadBackgroundWork["matters"][number]["subthreads"][number][]
    >();
    const askedBy = new Map<string, string | null>(
      (await this.#roundFacts(roots.map(({ openedByRunId }) => openedByRunId))).map(
        ({ runId, forMessageId }) => [runId, forMessageId],
      ),
    );
    for (const root of roots) {
      const rows = await this.#backgroundBranch(
        root,
        null,
        main,
        runLimit,
        askedBy.get(root.openedByRunId) ?? null,
      );
      matters.set(root.matter, [...(matters.get(root.matter) ?? []), ...rows.rows]);
    }
    return {
      matters: [...matters].map(([matter, subthreads]) => ({ matter, subthreads })),
    };
  }

  async #backgroundBranch(
    subthread: SubthreadRecord,
    parentSubthreadId: string | null,
    parentThreadId: string,
    runLimit: number,
    forMessageId: string | null,
  ): Promise<{
    readonly rows: ThreadBackgroundWork["matters"][number]["subthreads"][number][];
    readonly waitingApproval: boolean;
  }> {
    const queues = await this.#queues(parentThreadId);
    const below: ThreadBackgroundWork["matters"][number]["subthreads"][number][] = [];
    let childWaiting = false;
    for (const child of await this.#options.store.list({
      ...this.#scope,
      parentThreadId: subthread.threadId,
    })) {
      const branch = await this.#backgroundBranch(
        child,
        subthread.threadId,
        subthread.threadId,
        runLimit,
        forMessageId,
      );
      below.push(...branch.rows);
      childWaiting ||= branch.waitingApproval;
    }
    const { activity, runCount, runs } = await this.#activity(subthread, queues);
    const waitingApproval =
      subthread.status === "open" && (activity === "waiting_approval" || childWaiting);
    const tasks = [];
    for (const task of await this.#options.tasks.tasks(subthread.threadId)) {
      if (task.status === "deleted") continue;
      const content = await this.#options.tasks.content(task);
      tasks.push({
        number: task.number,
        status: task.status,
        subject: content?.subject ?? null,
        activeForm: content?.activeForm ?? null,
      });
    }
    const progress =
      subthread.progressRef === null ? undefined : await this.#text(subthread.progressRef);
    const row = {
      subthreadId: subthread.threadId,
      parentSubthreadId,
      openedByRunId: subthread.openedByRunId,
      forMessageId,
      openedByStepId:
        subthread.openedByToolCallId === null
          ? null
          : executionToolItemId(subthread.openedByToolCallId),
      layer: subthreadLayer(subthread),
      onlineComputer: await this.#isOnline(subthread.threadId),
      waitingApproval,
      doing: activity === "running" ? await this.#doing(runs) : null,
      status: subthread.status,
      activity: activity === "waiting_approval" ? "running" : activity,
      openedAt: subthread.createdAt,
      updatedAt: subthread.updatedAt,
      progress: progress === undefined ? null : [...progress].slice(0, 2000).join(""),
      progressAt: subthread.progressAt,
      runCount,
      spentMicros: await this.#spent(subthread),
      budgetMicros: await this.#budget(subthread),
      title: subthread.title,
      startedBy: subthread.startedBy,
      own: await this.#ownIdea(subthread),
      runs: runs.slice(-runLimit).map((run) => ({
        runId: run.runId,
        status: run.status,
        startedAt: run.createdAt,
        updatedAt: run.updatedAt,
      })),
      exchanges: await this.#exchanges(subthread.threadId),
      tasks,
    };
    return { rows: [row, ...below], waitingApproval };
  }

  async #exchange(input: {
    readonly threadId: string;
    readonly direction: ExchangeDirection;
    readonly kind: ExchangeKind;
    readonly text: string;
    readonly key: unknown;
  }): Promise<void> {
    const id = `exchange:${digest([input.threadId, input.direction, input.kind, input.key], 48)}`;
    const textRef = `subthread-${id}`;
    await this.#put(textRef, input.text);
    await this.#options.store.recordExchange({
      ...this.#scope,
      id,
      threadId: input.threadId,
      direction: input.direction,
      kind: input.kind,
      textRef,
      now: this.#options.clock.now(),
    });
  }

  async #exchanges(threadId: string) {
    const rows = [];
    for (const exchange of await this.#options.store.listExchanges({
      ...this.#scope,
      threadId,
      limit: BACKGROUND_EXCHANGES,
    })) {
      const text = await this.#text(exchange.textRef);
      if (
        text === undefined ||
        !(EXCHANGE_DIRECTIONS as readonly string[]).includes(exchange.direction) ||
        !(EXCHANGE_KINDS as readonly string[]).includes(exchange.kind)
      )
        continue;
      rows.push({
        direction: exchange.direction as ExchangeDirection,
        kind: exchange.kind as ExchangeKind,
        text: [...text].slice(0, BACKGROUND_EXCHANGE_TEXT).join(""),
        at: exchange.createdAt,
      });
    }
    return rows;
  }

  async #text(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return undefined;
    return new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({ ...this.#scope, payload }),
    );
  }

  async #put(ref: string, text: string, floor: DataClassification = "private") {
    const dataClassification = highestClassification(floor, ["private"]);
    if (!(await this.#options.payloads.get(ref as never)))
      await this.#options.payloads.put(
        await this.#options.protector.protect({
          ...this.#scope,
          ref,
          contentType: "text/plain",
          dataClassification,
          plaintext: new TextEncoder().encode(text),
          createdAt: this.#options.clock.now(),
        }),
      );
    return dataClassification;
  }

  async #submit(input: {
    readonly kind: string;
    readonly sourceRef: string;
    readonly text: string;
    readonly threadId: string | null;
    readonly subthreadId?: string;
    readonly externalContent: boolean;
    readonly version?: string;
  }): Promise<void> {
    const inbox = this.#attached?.inbox;
    if (!inbox) throw new SubthreadToolError("NOT_HERE");
    const submitted = await inbox.submit({
      sourceKind: input.kind,
      sourceRef: input.sourceRef,
      sourceVersion: input.version ?? "1",
      summary: input.text,
      externalContent: input.externalContent,
      threadId: input.threadId,
      subthreadId: input.subthreadId ?? null,
    });
    if (!submitted.accepted) throw new Error(submitted.reason);
  }

  async #moveToMain(threadId: string, messageId: string, movedId: string): Promise<void> {
    const { threads, commands, mainThread, clock } = this.#options;
    const scope = this.#scope as Pick<MessagesQuery, "ownerId" | "agentId">;
    const main = (await mainThread.read()) as MessagesQuery["threadId"] | undefined;
    const [said] = await threads.readCommittedMessagesByIds({
      ...scope,
      threadId: threadId as MessagesQuery["threadId"],
      messageIds: [messageId] as unknown as MessagesQuery["messageIds"],
    });
    if (main === undefined || said?.role !== "owner" || said.internal)
      throw new SubthreadToolError("NOT_HERE");
    for (let attempt = 1; ; attempt += 1) {
      const thread = await threads.read(scope.ownerId, scope.agentId, main);
      if (!thread) throw new Error("PROJECT_MAIN_THREAD_MISSING");
      try {
        await commands.admitOwnerMessage({
          ...scope,
          threadId: main,
          expectedThreadRevision: thread.revision,
          sessionId: `session:${movedId}` as OwnerWordsAdmission["sessionId"],
          idempotencyKey: movedId,
          contentRef: said.contentRef,
          sourceProofRef: `moved:${messageId}`,
          dataClassification: said.dataClassification as OwnerWordsAdmission["dataClassification"],
          resultRef: said.contentRef,
          messageId: movedId as OwnerWordsAdmission["messageId"] & string,
          occurredAt: clock.now(),
        });
        break;
      } catch (error) {
        if (
          attempt === MOVE_ATTEMPTS ||
          (error as { readonly code?: unknown }).code !== "PORT_CONFLICT"
        )
          throw error;
      }
    }
    this.#attached?.inbox.wake();
  }

  async #marked(threadId: string): Promise<boolean> {
    return (await this.#options.externalContent.readThread(threadId)).length > 0;
  }

  async #child(parent: string, value: unknown): Promise<SubthreadRecord> {
    if (typeof value !== "string" || value.length === 0) throw unfitArgument("subthread", value);
    const subthread = await this.#options.store.read({ ...this.#scope, threadId: value });
    if (!subthread || subthread.parentThreadId !== parent)
      throw new SubthreadToolError("UNKNOWN_SUBTHREAD");
    return subthread;
  }

  async #ownerMessagesOf(runId: string): Promise<readonly string[]> {
    const said = await this.#options.threads.readRunOwnerMessages({
      ...(this.#scope as Pick<MessagesQuery, "ownerId" | "agentId">),
      runId: runId as RuntimeToolInvocation["runId"],
    });
    return said.map(({ messageId }) => messageId);
  }

  async #said(
    threadId: string,
    wanted: Parameters<ProjectDesk["messages"]>[1],
    runId?: string,
  ): Promise<readonly SaidMessage[]> {
    const ids = [
      ...new Set(
        wanted.flatMap(({ messageId, questionMessageId }) => [
          messageId,
          ...(questionMessageId === undefined ? [] : [questionMessageId]),
        ]),
      ),
    ];
    if (ids.length === 0) return [];
    const messages = await this.#options.threads.readCommittedMessagesByIds({
      ...(this.#scope as Pick<MessagesQuery, "ownerId" | "agentId">),
      threadId: threadId as MessagesQuery["threadId"],
      messageIds: ids.map((id) => id as MessagesQuery["messageIds"][number]),
    });
    const found = new Map<string, (typeof messages)[number]>(
      messages.filter(({ internal }) => !internal).map((message) => [message.id, message]),
    );
    const said: SaidMessage[] = [];
    for (const { messageId, questionMessageId } of wanted) {
      const message = found.get(messageId);
      const text = message?.role === "owner" ? await this.#text(message.contentRef) : undefined;
      const run = runId ?? message?.runId;
      if (!message || text === undefined || !run) continue;
      const asking = questionMessageId === undefined ? undefined : found.get(questionMessageId);
      const question =
        asking?.role === "agent" && asking.sequence < message.sequence
          ? await this.#text(asking.contentRef)
          : undefined;
      const files = (await this.#options.attached?.(threadId, run)) ?? [];
      said.push({
        messageId,
        runId: run,
        saidAt: message.committedAt,
        at: localTime(message.committedAt, this.#timeZone),
        text,
        ...(files.length === 0 ? {} : { files }),
        ...(question === undefined || questionMessageId === undefined
          ? {}
          : { question: { messageId: questionMessageId, text: question } }),
      });
    }
    return said.sort((one, other) => one.saidAt.localeCompare(other.saidAt));
  }

  async #ownerWords(main: string, ids: readonly string[]): Promise<string> {
    const messages = await this.#options.threads.readCommittedMessagesByIds({
      ...(this.#scope as Pick<MessagesQuery, "ownerId" | "agentId">),
      threadId: main as MessagesQuery["threadId"],
      messageIds: ids as MessagesQuery["messageIds"],
    });
    const owned = messages.filter((message) => message.role === "owner" && !message.internal);
    if (owned.length !== ids.length) throw wrongArgument("owner_messages", "not_allowed_value");
    const words: string[] = [];
    for (const message of [...owned].sort((a, b) => a.sequence - b.sequence)) {
      const text = await this.#text(message.contentRef);
      if (text === undefined) throw wrongArgument("owner_messages", "not_allowed_value");
      words.push(`- ${text.replace(/\s+/gu, " ").trim()}`);
    }
    return words.join("\n");
  }

  #originArgument(startedBy: unknown, basis: unknown): SubthreadOrigin {
    if (startedBy !== undefined && !SUBTHREAD_STARTERS.includes(startedBy as SubthreadStarter))
      throw wrongArgument("started_by", "not_allowed_value");
    return startedBy === "self"
      ? { startedBy, basis: oneLine(textArgument(basis, BASIS_LIMIT, "basis")) }
      : { startedBy: "owner", basis: "" };
  }

  async #originOf(subthread: SubthreadRecord): Promise<SubthreadOrigin> {
    const basis = subthread.basisRef === null ? undefined : await this.#text(subthread.basisRef);
    return { startedBy: subthread.startedBy, basis: basis ?? "" };
  }

  async #keepOrigin(
    openKey: string,
    { startedBy, basis }: SubthreadOrigin,
  ): Promise<{ readonly startedBy: SubthreadStarter; readonly basisRef?: string }> {
    if (startedBy !== "self") return { startedBy };
    const basisRef = `subthread-basis:${openKey}`;
    await this.#put(basisRef, basis);
    return { startedBy, basisRef };
  }

  async #ownIdea(
    subthread: SubthreadRecord,
  ): Promise<ThreadBackgroundWork["matters"][number]["subthreads"][number]["own"]> {
    if (subthread.startedBy !== "self") return null;
    const { basis } = await this.#originOf(subthread);
    const handed =
      subthread.status === "returned"
        ? await this.#options.store.lastHandedToMain({
            ...this.#scope,
            threadId: subthread.threadId,
          })
        : undefined;
    const told = handed?.outcome === "told" ? true : handed?.outcome === "silent" ? false : null;
    const reason =
      told === false && handed?.silenceRef ? await this.#text(handed.silenceRef) : undefined;
    return {
      basis: basis === "" ? null : basis,
      told,
      reason: reason?.trim() ? [...reason].slice(0, BACKGROUND_EXCHANGE_TEXT).join("") : null,
    };
  }

  async originOfWork(threadId: string): Promise<SubthreadOrigin | undefined> {
    const subthread = await this.#options.store.read({ ...this.#scope, threadId });
    return subthread ? this.#originOf(subthread) : undefined;
  }

  async #wordsAsking(invocation: RuntimeToolInvocation, main: string): Promise<string | undefined> {
    const ids = await this.#ownerMessagesOf(invocation.runId);
    return ids.length === 0 ? undefined : this.#ownerWords(main, ids);
  }

  async #room(
    conversation: { readonly threadId: string; readonly kind: ConversationKind },
    requested: number | undefined,
  ): Promise<{
    readonly layers: number;
    readonly budgetMicros: number | undefined;
    readonly above?: SubthreadRecord;
  }> {
    const layers = await this.#layers();
    if (conversation.kind !== "subthread")
      return { layers, budgetMicros: requested ?? (await this.#treeBudgetMicros()) };
    const above = await this.open(conversation.threadId);
    if (!above) throw new SubthreadToolError("SUBTHREAD_CLOSED");
    if (subthreadLayer(above) + 1 > Math.min(above.maxLayers, layers))
      throw new SubthreadToolError("TOO_DEEP");
    const remaining = await this.#remaining(above);
    if (remaining <= 0) throw new SubthreadToolError("OVER_BUDGET");
    if (requested !== undefined && requested > remaining)
      throw new SubthreadToolError("BUDGET_TOO_HIGH");
    return { layers, budgetMicros: requested, above };
  }

  async #open(
    invocation: RuntimeToolInvocation,
    conversation: { readonly threadId: string; readonly kind: ConversationKind },
    args: Readonly<Record<string, unknown>>,
  ): Promise<Result> {
    const parent = conversation.threadId;
    const nested = conversation.kind === "subthread";
    onlyArguments(args, [
      "objective",
      "background",
      "done_when",
      "avoid",
      "deliver",
      ...(nested ? [] : ["owner_messages", "started_by", "basis"]),
      "matter",
      "budget",
      "title",
    ]);
    const openKey = digest([invocation.runId, invocation.toolCallId]);
    const existing = await this.#options.store.readByOpenKey({ ...this.#scope, openKey });
    if (existing) return { value: { subthread: existing.threadId, matter: existing.matter } };
    const { layers, budgetMicros, above } = await this.#room(
      conversation,
      budgetArgument(args["budget"]),
    );
    const title = titleArgument(args["title"]);
    const brief = {
      objective: textArgument(args["objective"], FIELD_LIMIT, "objective"),
      background: textArgument(args["background"], FIELD_LIMIT, "background"),
      doneWhen: textArgument(args["done_when"], FIELD_LIMIT, "done_when"),
      avoid: textArgument(args["avoid"], FIELD_LIMIT, "avoid"),
      deliver: textArgument(args["deliver"], FIELD_LIMIT, "deliver"),
    };
    const matter = matterArgument(args["matter"]);
    const origin = above
      ? await this.#originOf(above)
      : this.#originArgument(args["started_by"], args["basis"]);
    const ownIdea = !nested && origin.startedBy === "self";
    const ids =
      nested || ownIdea || args["owner_messages"] !== undefined
        ? args["owner_messages"]
        : await this.#ownerMessagesOf(invocation.runId);
    if (
      !nested &&
      !(ownIdea && ids === undefined) &&
      (!Array.isArray(ids) ||
        ids.length === 0 ||
        ids.length > OWNER_MESSAGES_LIMIT ||
        !ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256) ||
        new Set(ids).size !== ids.length)
    )
      throw unfitArgument("owner_messages", ids);
    const ownerWords = nested
      ? SUBTHREAD_NESTED_OWNER_WORDS.text
      : ids === undefined
        ? SUBTHREAD_OWN_WORK_WORDS.text
        : await this.#ownerWords(parent, ids as string[]);
    const kept = await this.#keepOrigin(openKey, origin);
    const { threadId } = await this.#openThread({
      openKey,
      parentThreadId: parent,
      layers,
      matter,
      title,
      text: [
        ...(nested ? [SUBTHREAD_NESTED_NOTICE.text] : []),
        ...(kept.basisRef ? [renderPrompt(SUBTHREAD_OWN_WORK, { basis: origin.basis })] : []),
        renderPrompt(SUBTHREAD_BRIEF, { ...brief, ownerWords }),
      ].join("\n\n"),
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
      ...kept,
      ...(budgetMicros === undefined ? {} : { budgetMicros }),
    });
    return { value: { subthread: threadId, matter } };
  }

  async #openThread(input: {
    readonly openKey: string;
    readonly parentThreadId: string;
    readonly layers: number;
    readonly matter: string;
    readonly title: string;
    readonly text: string;
    readonly runId: string;
    readonly toolCallId?: string;
    readonly startedBy?: SubthreadStarter;
    readonly basisRef?: string;
    readonly budgetMicros?: number;
    readonly register?: (threadId: string) => Promise<unknown>;
    readonly event?: { readonly kind: string; readonly sourceRef: string };
  }): Promise<SubthreadRecord> {
    const { openKey, parentThreadId, runId } = input;
    const threadId = subthreadIdOf(openKey);
    const briefRef = `subthread-brief:${openKey}`;
    const classification = await this.#put(briefRef, input.text);
    await this.#options.commands.create({
      ownerId: this.#options.ownerId as Create["ownerId"],
      agentId: this.#options.agentId as Create["agentId"],
      threadId: threadId as NonNullable<Create["threadId"]>,
      idempotencyKey: `subthread:${openKey}`,
      origin: "think",
      resultRef: briefRef as Create["resultRef"],
    });
    for (const { origin } of await this.#options.externalContent.readThread(parentThreadId))
      await this.#options.externalContent.markThread(threadId, runId as never, origin);
    await input.register?.(threadId);
    const { subthread } = await this.#options.store.open({
      ...this.#scope,
      threadId,
      parentThreadId,
      maxLayers: input.layers,
      matter: input.matter,
      title: input.title,
      openKey,
      openedByRunId: runId,
      ...(input.toolCallId === undefined ? {} : { openedByToolCallId: input.toolCallId }),
      startedBy: input.startedBy ?? "owner",
      ...(input.basisRef === undefined ? {} : { basisRef: input.basisRef }),
      briefRef,
      classification,
      now: this.#options.clock.now(),
    });
    if (input.budgetMicros !== undefined && subthread.budgetMicros === null)
      await this.#options.store.noteActivity({
        ...this.#scope,
        threadId,
        budgetMicros: input.budgetMicros,
        now: this.#options.clock.now(),
      });
    await this.#exchange({
      threadId,
      direction: "to_subthread",
      kind: "brief",
      text: input.text,
      key: "brief",
    });
    await this.#submit({
      kind: input.event?.kind ?? MAIN_NOTE_EVENT_KIND,
      sourceRef: input.event?.sourceRef ?? `brief:${threadId}`,
      text: input.text,
      threadId,
      externalContent: await this.#marked(parentThreadId),
    });
    return subthread;
  }

  async #passWords(
    invocation: RuntimeToolInvocation,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Result> {
    onlyArguments(args, ["job", "withdraw_approval"]);
    const job = args["job"];
    const withdraw = args["withdraw_approval"];
    if (typeof job !== "string" || job.length === 0) throw unfitArgument("job", job);
    if (typeof withdraw !== "boolean") throw unfitArgument("withdraw_approval", withdraw);
    const words = this.#options.ownerWords;
    if (!words) throw new SubthreadToolError("NOT_HERE");
    for (let attempt = 1; ; attempt += 1) {
      const now = this.#options.clock.now();
      const carried = await this.#options.threads.carryOwnerWords({
        ...(this.#scope as Pick<MessagesQuery, "ownerId" | "agentId">),
        fromRunId: invocation.runId,
        runId: job as typeof invocation.runId,
        now,
      });
      if (carried.state !== "carried") throw new SubthreadToolError(NOT_PASSED_ON[carried.state]);
      await words.meantFor?.(job, carried.words);
      if (carried.waitingForOwner) {
        const withdrawn = withdraw ? await this.#withdrawApprovals(new Map([[job, job]]), now) : 0;
        if (withdrawn > 0) words.wakeRuns();
        return { value: { hears: "when_it_continues", withdrawn_approvals: withdrawn } };
      }
      if (await words.passOn(job, carried.words)) return { value: { hears: "now" } };
      if (attempt >= PASS_ON_ATTEMPTS) return { value: { hears: "when_it_continues" } };
      await new Promise((resolve) => setTimeout(resolve, PASS_ON_RETRY_MS));
    }
  }

  async #send(
    invocation: RuntimeToolInvocation,
    main: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Result> {
    onlyArguments(args, ["subthread", "text", "budget"]);
    const subthread = await this.#child(main, args["subthread"]);
    const text = textArgument(args["text"], FIELD_LIMIT, "text");
    const budgetMicros = budgetArgument(args["budget"]);
    if (
      (await this.isProjectLine(subthread.threadId)) ||
      (await this.#coordinated(subthread.threadId))
    )
      throw new SubthreadToolError("PROJECT_LINE");
    if (subthread.status !== "open") throw new SubthreadToolError("SUBTHREAD_CLOSED");
    await this.#fund(subthread, budgetMicros);
    const asking =
      subthread.startedBy === "self" && subthread.depth === 1
        ? await this.#wordsAsking(invocation, main)
        : undefined;
    if (asking !== undefined)
      await this.#options.store.countAsOwners({
        ...this.#scope,
        threadId: subthread.threadId,
        now: this.#options.clock.now(),
      });
    await this.#say(
      subthread,
      text,
      [invocation.runId, invocation.toolCallId],
      await this.#marked(main),
      asking === undefined
        ? text
        : renderPrompt(SUBTHREAD_NOW_OWNERS, { ownerWords: asking, text }),
    );
    return { value: { sent: true, subthread: subthread.threadId } };
  }

  async #fund(subthread: SubthreadRecord, budgetMicros: number | undefined): Promise<void> {
    if (budgetMicros === undefined) {
      if ((await this.#remaining(subthread)) <= 0) throw new SubthreadToolError("OVER_BUDGET");
      return;
    }
    const spent = await this.#spent(subthread);
    if (budgetMicros <= spent) throw new SubthreadToolError("BUDGET_TOO_LOW");
    const above =
      subthread.depth > 1
        ? await this.#options.store.read({ ...this.#scope, threadId: subthread.parentThreadId })
        : undefined;
    if (above && budgetMicros > spent + (await this.#remaining(above)))
      throw new SubthreadToolError("BUDGET_TOO_HIGH");
    await this.#options.store.noteActivity({
      ...this.#scope,
      threadId: subthread.threadId,
      budgetMicros,
      now: this.#options.clock.now(),
    });
  }

  async #say(
    subthread: SubthreadRecord,
    text: string,
    key: unknown,
    externalContent: boolean,
    told = text,
  ): Promise<void> {
    const { threadId } = subthread;
    const now = this.#options.clock.now();
    if (subthread.askedAt !== null)
      await this.#options.store.noteActivity({ ...this.#scope, threadId, asked: false, now });
    if (subthread.stuckAt !== null)
      await this.#options.store.markStuck({ ...this.#scope, threadId, stuck: false, now });
    await this.#exchange({ threadId, direction: "to_subthread", kind: "message", text, key });
    await this.#submit({
      kind: MAIN_NOTE_EVENT_KIND,
      sourceRef: `relay:${digest(key)}`,
      text: told,
      threadId,
      externalContent,
    });
  }

  async #stop(main: string, args: Readonly<Record<string, unknown>>): Promise<Result> {
    onlyArguments(args, ["subthread", "reason"]);
    const subthread = await this.#child(main, args["subthread"]);
    textArgument(args["reason"], 1000, "reason");
    const report = await this.stopTree(subthread.threadId);
    return {
      value: { stopped: true, subthread: subthread.threadId, ...stopReportValue(report) },
    };
  }

  async stopTree(threadId: string): Promise<SubthreadStopReport> {
    const now = this.#options.clock.now();
    const nodes = await this.#options.store.stopTree({ ...this.#scope, threadId, now });
    await this.drainNotices();
    const runs = new Map<string, string>();
    for (const node of nodes)
      for (const run of await this.#options.threads.listRuns(
        this.#scope.ownerId as Parameters<ThreadRepositoryPort["listRuns"]>[0],
        this.#scope.agentId as Parameters<ThreadRepositoryPort["listRuns"]>[1],
        node.threadId as Parameters<ThreadRepositoryPort["listRuns"]>[2],
      ))
        runs.set(run.runId, node.threadId);
    const ledger = await this.#withdrawHeld(runs, now);
    for (const node of nodes)
      await this.#attached?.cancelThreadRuns?.(node.threadId, node.briefRef);
    const withdrawnApprovals = await this.#withdrawApprovals(runs, now);
    for (const node of nodes) {
      if (node.approvalRunId !== null) await this.approvalSettled(node.threadId);
      await this.#cancelTimersOf(node.threadId);
    }
    const actions = await this.#stopActions(runs, ledger);
    return {
      stopped: nodes.filter((node) => node.status === "stopped").map((node) => node.threadId),
      withdrawnApprovals,
      actions: actions.slice(0, STOP_REPORT_ACTIONS),
      moreActions: Math.max(0, actions.length - STOP_REPORT_ACTIONS),
    };
  }

  async stopByOwner(input: {
    readonly threadId: string;
    readonly matter: string | null;
  }): Promise<readonly string[]> {
    const main = await this.#options.mainThread.read();
    const roots =
      input.matter === null
        ? [await this.#options.store.read({ ...this.#scope, threadId: input.threadId })].filter(
            (subthread): subthread is SubthreadRecord => subthread !== undefined,
          )
        : input.threadId === main
          ? (await this.#options.store.list({ ...this.#scope, parentThreadId: main })).filter(
              (subthread) => subthread.matter === input.matter,
            )
          : [];
    if (roots.length === 0)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "SUBTHREAD_NOT_FOUND");
    const stopped: string[] = [];
    for (const root of roots) {
      if (root.status !== "open") continue;
      const report = await this.stopTree(root.threadId);
      stopped.push(...report.stopped);
      await this.#submit({
        kind: SUBTHREAD_EVENT_KIND,
        sourceRef: `owner-stop:${digest([root.threadId])}`,
        text: this.#event(
          root,
          "stopped",
          renderPrompt(SUBTHREAD_STOPPED_BY_OWNER, {
            report: JSON.stringify(stopReportValue(report)),
          }),
        ),
        threadId: await this.#upward(root),
        subthreadId: root.threadId,
        externalContent: await this.#marked(root.threadId),
      });
    }
    return stopped;
  }

  async #withdrawHeld(
    runs: ReadonlyMap<string, string>,
    now: string,
  ): Promise<ReadonlyMap<string, ActionLedgerEntry>> {
    const ledger = this.#options.ledger;
    const direct = new Map<string, ActionLedgerEntry>();
    if (!ledger) return direct;
    for (const runId of runs.keys()) {
      let before: { readonly createdAt: string; readonly id: string } | undefined;
      for (let page = 0; page < STOP_TRACE_PAGES; page += 1) {
        const entries = await ledger.list({
          ...this.#scope,
          runId,
          limit: STOP_LEDGER_PAGE,
          ...(before ? { before } : {}),
        });
        for (const listed of entries) {
          const held =
            listed.state === "started" && listed.holdUntil !== null && listed.holdUntil > now;
          const entry = held
            ? ((await ledger.withdraw({ ...this.#scope, id: listed.id, at: now })) ?? listed)
            : listed;
          if (entry.undoOf === null && entry.step === null)
            direct.set(`${entry.runId}\n${entry.toolCallId}`, entry);
        }
        const last = entries.at(-1);
        if (entries.length < STOP_LEDGER_PAGE || !last) break;
        before = { createdAt: last.createdAt, id: last.id };
      }
    }
    return direct;
  }

  async #withdrawApprovals(runs: ReadonlyMap<string, string>, now: string): Promise<number> {
    const approvals = this.#options.approvals;
    if (!approvals || runs.size === 0) return 0;
    const withdrawn = await withdrawApprovals(
      {
        ownerId: this.#scope.ownerId as WaitingCardScope["ownerId"],
        agentId: this.#scope.agentId as WaitingCardScope["agentId"],
        approvals,
        clock: { now: () => now },
      },
      ({ runId }) => runs.has(runId),
    );
    return withdrawn.length;
  }

  async taskTreeSummary(runId: string): Promise<TaskTreeSummary | undefined> {
    return summarizeTaskTree(await this.#options.store.taskTreeFacts({ ...this.#scope, runId }), {
      text: (ref) => this.#text(ref),
      toolEvents: (id) => this.#toolEvents(id),
    });
  }

  async #toolEvents(runId: string): Promise<TaskTreeToolEvent[]> {
    const traces = this.#options.traces;
    if (!traces) return [];
    const found: TaskTreeToolEvent[] = [];
    let after = 0;
    for (let page = 0; page < STOP_TRACE_PAGES; page += 1) {
      const events = await traces.readRun(runId as TraceEvent["runId"], after, STOP_TRACE_PAGE);
      for (const event of events) {
        if (event.eventType !== "runtime.tool_intent" && event.eventType !== "runtime.tool_result")
          continue;
        const envelope = await this.#tracePayload(event, event.payloadRef);
        const tool = await runLogTool(envelope, (ref) => this.#tracePayload(event, ref), {
          ended: event.eventType === "runtime.tool_result",
          arguments: false,
        });
        if (!tool) continue;
        found.push({
          runId,
          sequence: event.sequence,
          occurredAt: event.occurredAt,
          kind: event.eventType === "runtime.tool_intent" ? "intent" : "result",
          toolName: tool.toolName,
          failed: tool.outcome !== null && tool.outcome.outcome !== "succeeded",
          errorCode: tool.outcome?.errorCode ?? "",
        });
      }
      if (events.length < STOP_TRACE_PAGE) break;
      after = events.at(-1)?.sequence ?? after;
    }
    return found;
  }

  async #stopActions(
    runs: ReadonlyMap<string, string>,
    ledger: ReadonlyMap<string, ActionLedgerEntry>,
  ): Promise<SubthreadStopAction[]> {
    const traces = this.#options.traces;
    if (!traces) return [];
    const actions: SubthreadStopAction[] = [];
    for (const [runId, subthread] of runs) {
      const calls = new Map<string, { tool: string; detail: string | null; ended?: boolean }>();
      let after = 0;
      for (let page = 0; page < STOP_TRACE_PAGES; page += 1) {
        const events = await traces.readRun(runId as TraceEvent["runId"], after, STOP_TRACE_PAGE);
        for (const event of events) {
          if (
            event.eventType !== "runtime.tool_intent" &&
            event.eventType !== "runtime.tool_result"
          )
            continue;
          const envelope = await this.#tracePayload(event, event.payloadRef);
          const tool = await runLogTool(envelope, (ref) => this.#tracePayload(event, ref), {
            ended: event.eventType === "runtime.tool_result",
            arguments: event.eventType === "runtime.tool_intent",
          });
          if (!tool) continue;
          const callId = tool.toolCallId;
          const name = tool.toolName;
          const capabilityRef = envelope["capabilityRef"];
          const row =
            this.#options.toolActions?.forTool(name) ??
            (typeof capabilityRef === "string"
              ? this.#options.toolActions?.forCapability(capabilityRef)
              : undefined);
          if (row?.himawariSideOnly || (row?.actionKind === "READ" && row.sideEffect === "none"))
            continue;
          if (event.eventType === "runtime.tool_intent") {
            let detail: string | null = null;
            try {
              detail = row ? row.detail(jsonObject(tool.arguments) as never, "zh") : null;
            } catch {
              detail = null;
            }
            calls.set(callId, {
              tool: name,
              detail: detail === null ? null : [...detail].slice(0, STOP_DETAIL_LIMIT).join(""),
            });
          } else {
            const call = calls.get(callId) ?? { tool: name, detail: null };
            calls.set(callId, {
              ...call,
              ended: tool.outcome !== null && tool.outcome.outcome !== "succeeded",
            });
          }
        }
        const last = events.at(-1);
        if (events.length < STOP_TRACE_PAGE || !last) break;
        after = last.sequence;
      }
      for (const [callId, call] of calls) {
        const entry = ledger.get(`${runId}\n${callId}`);
        const withdrawn =
          entry?.state === "not_done" && entry.errorCode === ACTION_WITHDRAWN_ERROR_CODE;
        actions.push({
          subthread,
          tool: call.tool,
          detail: call.detail,
          state: withdrawn
            ? "withdrawn"
            : call.ended === undefined
              ? "running"
              : call.ended
                ? "failed"
                : "done",
          ...(entry && !withdrawn ? { undo: entry.undo } : {}),
        });
      }
    }
    return actions;
  }

  async #tracePayload(event: TraceEvent, ref: unknown): Promise<Readonly<Record<string, unknown>>> {
    if (typeof ref !== "string") return {};
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload || payload.contentType !== "application/json") return {};
    try {
      const bytes = await this.#options.protector.unprotect({
        ownerId: event.ownerId,
        agentId: event.agentId,
        payload,
      });
      return jsonObject(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    } catch {
      return {};
    }
  }

  async #schedule(
    invocation: RuntimeToolInvocation,
    main: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Result> {
    onlyArguments(args, [
      "task",
      "schedule",
      "created_by",
      "owner_messages",
      "matter",
      "title",
      "budget",
      "time_zone",
    ]);
    const ids = args["owner_messages"] ?? [];
    if (
      !Array.isArray(ids) ||
      ids.length > OWNER_MESSAGES_LIMIT ||
      !ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256) ||
      new Set(ids).size !== ids.length
    )
      throw wrongArgument("owner_messages", "not_allowed_value");
    const runBudgetMicros =
      budgetArgument(args["budget"]) ??
      this.#options.defaultBudgetMicros ??
      DEFAULT_SUBTHREAD_BUDGET_MICROS;
    const title = titleArgument(args["title"]);
    const task = textArgument(args["task"], FIELD_LIMIT, "task");
    const matter = matterArgument(args["matter"]);
    const createdBy = args["created_by"];
    if (!TIMER_CREATORS.includes(createdBy as SubthreadTimerCreator))
      throw unfitArgument("created_by", createdBy);
    const now = this.#options.clock.now();
    const pinnedTimeZone = args["time_zone"];
    if (pinnedTimeZone !== undefined && !supportedTimeZone(pinnedTimeZone))
      throw wrongArgument("time_zone", "not_allowed_value");
    const schedule = scheduleArgument(
      args["schedule"],
      now,
      pinnedTimeZone ?? this.#timeZone,
      pinnedTimeZone,
    );
    const openKey = digest([invocation.runId, invocation.toolCallId]);
    const timerId = `timer:${openKey}`;
    const existing = await this.#options.store.readTimer({ ...this.#scope, id: timerId });
    if (existing)
      return {
        value: { subthread: existing.threadId, timer: existing.id, next_at: existing.nextAt },
      };
    const threadId = `thread:subthread:${openKey}`;
    const briefRef = `subthread-brief:${openKey}`;
    const briefText = renderPrompt(TIMER_BRIEF, {
      task,
      schedule: scheduleText(schedule, this.#timeZone),
    });
    const classification = await this.#put(briefRef, briefText);
    const taskRef = `timer-task:${openKey}`;
    await this.#put(taskRef, task);
    const ownerWordsRef = ids.length > 0 ? `timer-owner-words:${openKey}` : null;
    if (ownerWordsRef)
      await this.#put(ownerWordsRef, await this.#ownerWords(main, ids as string[]));
    await this.#options.commands.create({
      ownerId: this.#options.ownerId as Create["ownerId"],
      agentId: this.#options.agentId as Create["agentId"],
      threadId: threadId as NonNullable<Create["threadId"]>,
      idempotencyKey: `subthread:${openKey}`,
      origin: "think",
      resultRef: briefRef as Create["resultRef"],
    });
    for (const { origin } of await this.#options.externalContent.readThread(main))
      await this.#options.externalContent.markThread(threadId, invocation.runId, origin);
    await this.#options.store.open({
      ...this.#scope,
      threadId,
      parentThreadId: main,
      maxLayers: await this.#layers(),
      matter,
      title,
      openKey,
      openedByRunId: invocation.runId,
      openedByToolCallId: invocation.toolCallId,
      briefRef,
      classification,
      now,
    });
    await this.#exchange({
      threadId,
      direction: "to_subthread",
      kind: "brief",
      text: briefText,
      key: "brief",
    });
    const timer = await this.#options.store.createTimer({
      ...this.#scope,
      id: timerId,
      threadId,
      schedule: schedule as unknown as Readonly<Record<string, unknown>>,
      taskRef,
      ownerWordsRef,
      createdBy: createdBy as SubthreadTimerCreator,
      nextAt: this.#nextFrom(schedule, now),
      runBudgetMicros,
      now,
    });
    return {
      value: {
        subthread: threadId,
        timer: timer.id,
        next_at: timer.nextAt,
        next_local: timer.nextAt ? localTime(timer.nextAt, this.#timeZone) : null,
      },
    };
  }

  get #timeZone(): string {
    return this.#options.timeZone.current();
  }

  #nextFrom(schedule: TimerSchedule, now: string): string | null {
    if (schedule.kind === "one_shot") return schedule.at < now ? now : schedule.at;
    return evaluateDurableSchedule(zonedSchedule(schedule, this.#timeZone), {
      now,
      lastScheduledAt: null,
    }).nextAt;
  }

  #evaluate(timer: SubthreadTimerRecord, now: string) {
    const schedule = storedSchedule(timer.schedule);
    const floating = schedule.kind === "daily" && schedule.timeZone === undefined;
    return evaluateDurableSchedule(zonedSchedule(schedule, this.#timeZone), {
      now,
      lastScheduledAt: timer.lastScheduledAt,
      ...(floating && timer.lastScheduledAt !== null
        ? {
            lastLocalDate: localDate(
              timer.lastScheduledAt,
              this.#options.timeZone.at(timer.lastScheduledAt),
            ),
          }
        : {}),
    });
  }

  async followOwnerTimeZone(): Promise<void> {
    const now = this.#options.clock.now();
    for (const timer of await this.#options.store.listActiveTimers(this.#scope)) {
      const schedule = storedSchedule(timer.schedule);
      if (schedule.kind !== "daily" || schedule.timeZone !== undefined) continue;
      const evaluation = this.#evaluate(timer, now);
      await this.#options.store.advanceTimer({
        ...this.#scope,
        id: timer.id,
        scheduledAt: null,
        nextAt: evaluation.outcome === "due" ? evaluation.scheduledAt : evaluation.nextAt,
        finished: false,
        now,
      });
    }
  }

  startTimers(): void {
    if (this.#timerLoop) return;
    this.#timerLoop = setInterval(() => {
      void this.tickTimers().catch((error: unknown) => this.#options.onTimerFailure?.(error));
    }, this.#options.timerTickMs ?? TIMER_TICK_MS);
    this.#timerLoop.unref?.();
    void this.tickTimers().catch((error: unknown) => this.#options.onTimerFailure?.(error));
  }

  stopTimers(): void {
    if (this.#timerLoop) clearInterval(this.#timerLoop);
    this.#timerLoop = undefined;
  }

  tickTimers(): Promise<void> {
    if (this.#ticking) return this.#ticking;
    const tick = this.#tick().finally(() => {
      this.#ticking = undefined;
    });
    this.#ticking = tick;
    return tick;
  }

  async patrolOrphans(): Promise<readonly string[]> {
    const orphans = await this.#options.store.listOrphans(this.#scope);
    if (orphans.length === 0) return orphans;
    this.#options.onOrphans?.(orphans);
    for (const threadId of orphans) await this.stopTree(threadId);
    return orphans;
  }

  async #tick(): Promise<void> {
    if (!this.#attached?.inbox) return;
    await this.patrolOrphans();
    const now = this.#options.clock.now();
    const due = await this.#options.store.listDueTimers({
      ...this.#scope,
      now,
      limit: TIMER_DUE_BATCH,
    });
    for (const timer of due) await this.#fire(timer, now);
  }

  async #fire(timer: SubthreadTimerRecord, now: string): Promise<void> {
    const subthread = await this.open(timer.threadId);
    if (!subthread) {
      await this.#setTimer(timer.id, ["active", "paused"], "cancelled");
      return;
    }
    const schedule = storedSchedule(timer.schedule);
    const evaluation = this.#evaluate(timer, now);
    if (evaluation.outcome !== "due" || evaluation.scheduledAt === null) {
      await this.#options.store.advanceTimer({
        ...this.#scope,
        id: timer.id,
        scheduledAt: null,
        nextAt: evaluation.nextAt,
        finished: schedule.kind === "one_shot" && evaluation.nextAt === null,
        now,
      });
      return;
    }
    const spent = await this.#spent(subthread);
    await this.#options.store.noteActivity({
      ...this.#scope,
      threadId: subthread.threadId,
      budgetMicros: Math.min(MAX_BUDGET_DOLLARS * MICROS, spent + timer.runBudgetMicros),
      now,
    });
    const due = renderPrompt(TIMER_DUE, {
      run: String(timer.runCount + 1),
      due: localTime(
        evaluation.scheduledAt,
        schedule.kind === "daily" && schedule.timeZone !== undefined
          ? schedule.timeZone
          : this.#timeZone,
      ),
    });
    const brief = timer.runCount === 0 ? await this.#text(subthread.briefRef) : undefined;
    await this.#submit({
      kind: TIMER_EVENT_KIND,
      sourceRef: timer.id,
      version: evaluation.scheduledAt,
      text: brief === undefined ? due : `${brief}\n\n${due}`,
      threadId: subthread.threadId,
      externalContent: false,
    });
    await this.#options.store.advanceTimer({
      ...this.#scope,
      id: timer.id,
      scheduledAt: evaluation.scheduledAt,
      nextAt: schedule.kind === "one_shot" ? null : evaluation.nextAt,
      finished: schedule.kind === "one_shot",
      now,
    });
  }

  async #setTimer(
    id: string,
    from: readonly SubthreadTimerStatus[],
    to: SubthreadTimerStatus,
    nextAt?: string | null,
  ): Promise<SubthreadTimerRecord | undefined> {
    return this.#options.store.setTimerStatus({
      ...this.#scope,
      id,
      from,
      to,
      ...(nextAt !== undefined ? { nextAt } : {}),
      now: this.#options.clock.now(),
    });
  }

  async #cancelTimersOf(threadId: string): Promise<void> {
    for (const timer of await this.#options.store.listTimers({
      ...this.#scope,
      limit: TIMER_LIST_LIMIT,
    }))
      if (timer.threadId === threadId)
        await this.#setTimer(timer.id, ["active", "paused"], "cancelled");
  }

  async listTimers(): Promise<readonly SubthreadTimerView[]> {
    const views: SubthreadTimerView[] = [];
    for (const timer of await this.#options.store.listTimers({
      ...this.#scope,
      limit: TIMER_LIST_LIMIT,
    })) {
      const subthread = await this.#options.store.read({
        ...this.#scope,
        threadId: timer.threadId,
      });
      views.push({
        timer,
        title: subthread?.title ?? null,
        task: (await this.#text(timer.taskRef)) ?? "",
        ownerWords: timer.ownerWordsRef ? ((await this.#text(timer.ownerWordsRef)) ?? null) : null,
        lastResult: await this.#lastResult(timer),
        schedule: scheduleText(storedSchedule(timer.schedule), this.#timeZone),
        repeats: timerRepeats(storedSchedule(timer.schedule)),
        spentMicros: await this.#options.store.spentMicros({
          ...this.#scope,
          threadId: timer.threadId,
        }),
      });
    }
    return views;
  }

  async #lastResult(
    timer: SubthreadTimerRecord,
  ): Promise<{ readonly text: string; readonly at: string } | null> {
    if (timer.lastScheduledAt === null) return null;
    const exchanges = await this.#options.store.listExchanges({
      ...this.#scope,
      threadId: timer.threadId,
      limit: BACKGROUND_EXCHANGES,
    });
    const last = [...exchanges]
      .filter(
        (exchange) =>
          exchange.direction === "to_main" &&
          exchange.kind !== "budget" &&
          exchange.createdAt >= (timer.lastScheduledAt ?? ""),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .at(-1);
    if (!last) return null;
    const text = await this.#text(last.textRef);
    return text === undefined ? null : { text, at: last.createdAt };
  }

  async pauseTimer(id: string): Promise<SubthreadTimerRecord | undefined> {
    return this.#setTimer(id, ["active"], "paused");
  }

  async resumeTimer(id: string): Promise<SubthreadTimerRecord | undefined> {
    const timer = await this.#options.store.readTimer({ ...this.#scope, id });
    if (!timer || timer.status !== "paused") return timer;
    return this.#setTimer(
      id,
      ["paused"],
      "active",
      this.#nextFrom(storedSchedule(timer.schedule), this.#options.clock.now()),
    );
  }

  async describeScheduled(
    runId: string,
    toolCallId: string,
  ): Promise<
    | {
        readonly id: string;
        readonly title: string | null;
        readonly task: string;
        readonly schedule: string;
        readonly nextAt: string | null;
        readonly live: boolean;
      }
    | undefined
  > {
    const timer = await this.#options.store.readTimer({
      ...this.#scope,
      id: `timer:${digest([runId, toolCallId])}`,
    });
    if (!timer) return undefined;
    const subthread = await this.#options.store.read({ ...this.#scope, threadId: timer.threadId });
    const live = timer.status === "active" || timer.status === "paused";
    return {
      id: timer.id,
      title: subthread?.title ?? null,
      task: (await this.#text(timer.taskRef)) ?? "",
      schedule: scheduleText(storedSchedule(timer.schedule), this.#timeZone),
      nextAt: live ? timer.nextAt : null,
      live,
    };
  }

  async planUndoSchedule(runId: string, toolCallId: string): Promise<ActionUndoPlan> {
    const timer = await this.#options.store.readTimer({
      ...this.#scope,
      id: `timer:${digest([runId, toolCallId])}`,
    });
    if (!timer || (timer.status !== "active" && timer.status !== "paused")) return "gone";
    return {
      apply: async () =>
        (await this.cancelTimer(timer.id))?.status === "cancelled" ? "undone" : "changed",
    };
  }

  async restoreTimer(id: string): Promise<SubthreadTimerRecord | undefined> {
    const timer = await this.#options.store.readTimer({ ...this.#scope, id });
    if (!timer || timer.status !== "cancelled") return timer;
    const now = this.#options.clock.now();
    const subthread = await this.#options.store.reopen({
      ...this.#scope,
      threadId: timer.threadId,
      now,
    });
    if (subthread?.status !== "open") return timer;
    return this.#setTimer(
      id,
      ["cancelled"],
      "active",
      this.#nextFrom(storedSchedule(timer.schedule), now),
    );
  }

  async cancelTimer(id: string): Promise<SubthreadTimerRecord | undefined> {
    const timer = await this.#setTimer(id, ["active", "paused"], "cancelled");
    if (timer?.status === "cancelled") await this.stopTree(timer.threadId);
    return timer;
  }

  async #view(main: string, args: Readonly<Record<string, unknown>>): Promise<Result> {
    onlyArguments(args, ["subthread", "history"]);
    if (args["history"] !== undefined && typeof args["history"] !== "boolean")
      throw wrongArgument("history", "not_allowed_value");
    if (args["subthread"] === undefined) {
      const all = await this.#options.store.list({ ...this.#scope, parentThreadId: main });
      return {
        value: {
          subthreads: all.slice(-LIST_LIMIT).map((subthread) => ({
            subthread: subthread.threadId,
            matter: subthread.matter,
            status: subthread.status,
            started_by: subthread.startedBy,
            opened_at: subthread.createdAt,
          })),
          ...(all.length > LIST_LIMIT ? { not_listed: all.length - LIST_LIMIT } : {}),
        },
      };
    }
    const subthread = await this.#child(main, args["subthread"]);
    const tasks = await this.#options.tasks.tasks(subthread.threadId);
    const rows = [];
    const classifications: DataClassification[] = [subthread.classification];
    for (const task of tasks) {
      const content = await this.#options.tasks.content(task);
      classifications.push(task.classification);
      rows.push({
        task: task.number,
        subject: content?.subject ?? null,
        active_form: content?.activeForm ?? null,
        status: task.status,
        blocked_by: task.blockedBy,
      });
    }
    const history =
      args["history"] === true
        ? await this.#history(subthread.threadId, classifications)
        : undefined;
    const result = subthread.resultRef ? await this.#text(subthread.resultRef) : undefined;
    return {
      value: {
        subthread: subthread.threadId,
        matter: subthread.matter,
        status: subthread.status,
        started_by: subthread.startedBy,
        brief: (await this.#text(subthread.briefRef)) ?? null,
        tasks: rows,
        ...(result === undefined ? {} : { result }),
        ...(history ? { history } : {}),
      },
      contentClassification: highestClassification("private", classifications),
    };
  }

  async #history(threadId: string, classifications: DataClassification[]) {
    const changes = await this.#options.store.listTaskChanges({
      ...this.#scope,
      threadId,
      limit: HISTORY_LIMIT,
    });
    const rows = [];
    for (const change of changes) {
      const content = await this.#options.tasks.content(change);
      classifications.push(change.classification);
      rows.push({
        task: change.number,
        revision: change.revision,
        at: change.changedAt,
        ...(content
          ? { subject: content.subject, status: content.status, blocked_by: content.blockedBy }
          : {}),
      });
    }
    return rows;
  }

  #event(subthread: SubthreadRecord, kind: string, body: string): string {
    return renderPrompt(SUBTHREAD_EVENT, {
      subthread: subthread.threadId,
      matter: subthread.matter,
      kind,
      body,
    });
  }

  async #tellMain(
    invocation: RuntimeToolInvocation,
    threadId: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Result> {
    onlyArguments(args, ["kind", "text", "wake"]);
    const kind = args["kind"];
    if (!(TELL_KINDS as readonly unknown[]).includes(kind)) throw unfitArgument("kind", kind);
    const text = textArgument(args["text"], FIELD_LIMIT, "text");
    if (args["wake"] !== undefined && typeof args["wake"] !== "boolean")
      throw wrongArgument("wake", "not_allowed_value");
    const subthread = await this.open(threadId);
    if (!subthread) throw new SubthreadToolError("SUBTHREAD_CLOSED");
    const wake = kind !== "progress" || args["wake"] === true;
    if (kind === "progress") {
      const progressRef = `subthread-progress:${digest([invocation.runId, invocation.toolCallId])}`;
      await this.#put(progressRef, text);
      await this.#options.store.noteActivity({
        ...this.#scope,
        threadId,
        progressRef,
        now: this.#options.clock.now(),
      });
    }
    if (kind === "question")
      await this.#options.store.noteActivity({
        ...this.#scope,
        threadId,
        asked: true,
        now: this.#options.clock.now(),
      });
    if (kind === "stuck") {
      await this.#options.store.markStuck({
        ...this.#scope,
        threadId,
        stuck: true,
        now: this.#options.clock.now(),
      });
      await this.drainNotices();
    }
    await this.#exchange({
      threadId,
      direction: "to_main",
      kind: kind as ExchangeKind,
      text,
      key: [invocation.runId, invocation.toolCallId],
    });
    if (wake)
      await this.#submit({
        kind: SUBTHREAD_EVENT_KIND,
        sourceRef: `${kind as string}:${threadId}:${digest([invocation.runId, invocation.toolCallId])}`,
        text: this.#event(subthread, kind as string, text),
        threadId: await this.#upward(subthread),
        subthreadId: threadId,
        externalContent: await this.#marked(threadId),
      });
    return { value: { told: true, woke_main: wake } };
  }

  async #return(
    invocation: RuntimeToolInvocation,
    threadId: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Result> {
    onlyArguments(args, ["conclusion", "criteria", "outputs", "open_issues", "results"]);
    const conclusion = textArgument(args["conclusion"], RESULT_LIMIT, "conclusion");
    const criteria = listArgument(args["criteria"], true, "criteria");
    const outputs = listArgument(args["outputs"], false, "outputs");
    const issues = listArgument(args["open_issues"], false, "open_issues");
    if (args["results"] !== undefined && !Array.isArray(args["results"]))
      throw wrongArgument("results", "not_allowed_value");
    const results = [
      ...new Set(
        ((args["results"] as unknown[] | undefined) ?? []).map((name) =>
          nameArgument(name, "results"),
        ),
      ),
    ];
    if (results.length > ITEMS_LIMIT) throw wrongArgument("results", "not_allowed_value");
    const subthread = await this.open(threadId);
    if (!subthread) throw new SubthreadToolError("SUBTHREAD_CLOSED");
    const own = new Set(
      (
        await this.#options.store.listResults({
          ...this.#scope,
          parentThreadId: subthread.parentThreadId,
          matter: subthread.matter,
          writerThreadId: threadId,
        })
      ).map((entry) => entry.name),
    );
    if (results.some((name) => !own.has(name))) throw new SubthreadToolError("UNKNOWN_RESULT");
    const below = await this.#options.store.list({ ...this.#scope, parentThreadId: threadId });
    if (below.some((child) => child.status === "open"))
      throw new SubthreadToolError("CHILDREN_OPEN");
    const tasks = await this.#options.tasks.tasks(threadId);
    if (tasks.some((task) => task.status !== "completed" && task.status !== "deleted"))
      throw new SubthreadToolError("TASKS_OPEN");
    const body = JSON.stringify(
      {
        conclusion,
        criteria,
        ...(outputs.length > 0 ? { outputs } : {}),
        ...(issues.length > 0 ? { open_issues: issues } : {}),
        ...(results.length > 0 ? { results } : {}),
      },
      null,
      2,
    );
    const resultRef = `subthread-result:${digest([invocation.runId, invocation.toolCallId])}`;
    await this.#put(resultRef, body);
    await this.#exchange({
      threadId,
      direction: "to_main",
      kind: "result",
      text: conclusion,
      key: "result",
    });
    await this.#submit({
      kind: SUBTHREAD_EVENT_KIND,
      sourceRef: `result:${threadId}:`,
      text: this.#event(subthread, "result", body),
      threadId: await this.#upward(subthread),
      subthreadId: threadId,
      externalContent: await this.#marked(threadId),
    });
    await this.#options.store.settle({
      ...this.#scope,
      threadId,
      to: "returned",
      resultRef,
      now: this.#options.clock.now(),
    });
    await this.drainNotices();
    return { value: { returned: true } };
  }

  async #record(
    invocation: RuntimeToolInvocation,
    threadId: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Result> {
    onlyArguments(args, ["name", "summary", "body"]);
    const name = nameArgument(args["name"], "name");
    if (typeof args["summary"] !== "string") throw unfitArgument("summary", args["summary"]);
    const summary = oneLine(args["summary"]);
    if (summary.length === 0 || [...summary].length > RESULT_SUMMARY_LIMIT)
      throw unfitArgument("summary", summary);
    const body = textArgument(args["body"], RESULT_BODY_LIMIT, "body");
    if (!(await this.open(threadId))) throw new SubthreadToolError("SUBTHREAD_CLOSED");
    const key = digest([invocation.runId, invocation.toolCallId]);
    const summaryRef = `result-summary:${key}`;
    const bodyRef = `result-body:${key}`;
    const classification = highestClassification("private", [
      await this.#put(summaryRef, summary),
      await this.#put(bodyRef, body),
    ]);
    const outcome = await this.#options.store.recordResult({
      ...this.#scope,
      writerThreadId: threadId,
      name,
      summaryRef,
      bodyRef,
      classification,
      externalContent: await this.#marked(threadId),
      maxNames: RESULT_NAMES_PER_MATTER,
      maxVersions: RESULT_VERSIONS_PER_NAME,
      now: this.#options.clock.now(),
    });
    if (outcome.outcome === "closed") throw new SubthreadToolError("SUBTHREAD_CLOSED");
    if (outcome.outcome !== "recorded") throw new SubthreadToolError("RESULT_LIMIT");
    await this.drainNotices();
    return { value: { recorded: true, name, version: outcome.entry.version } };
  }

  async #board(
    conversation: { readonly threadId: string; readonly kind: ConversationKind },
    args: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly parentThreadId: string; readonly matter: string }> {
    if (conversation.kind === "main") {
      if (args["matter"] === undefined) throw wrongArgument("matter", "missing");
      return {
        parentThreadId: conversation.threadId,
        matter: matterArgument(args["matter"]),
      };
    }
    const own = await this.#options.store.read({ ...this.#scope, threadId: conversation.threadId });
    if (!own) throw new SubthreadToolError("NOT_HERE");
    if (
      args["matter"] !== undefined &&
      textArgument(args["matter"], MATTER_LIMIT, "matter") !== own.matter
    )
      throw new SubthreadToolError("OTHER_MATTER");
    return { parentThreadId: own.parentThreadId, matter: own.matter };
  }

  async #markFrom(readerThreadId: string, runId: string, entries: readonly ResultEntryRecord[]) {
    for (const writer of new Set(
      entries.filter((entry) => entry.externalContent).map((entry) => entry.writerThreadId),
    ))
      for (const { origin } of await this.#options.externalContent.readThread(writer))
        await this.#options.externalContent.markThread(readerThreadId, runId as never, origin);
  }

  async #viewResults(
    invocation: RuntimeToolInvocation,
    conversation: { readonly threadId: string; readonly kind: ConversationKind },
    args: Readonly<Record<string, unknown>>,
  ): Promise<Result> {
    onlyArguments(args, ["matter", "subthread", "name"]);
    if (args["name"] !== undefined && args["subthread"] === undefined)
      throw wrongArgument("subthread", "missing");
    if (args["subthread"] !== undefined && typeof args["subthread"] !== "string")
      throw wrongArgument("subthread", "not_allowed_value");
    const named =
      typeof args["subthread"] === "string"
        ? await this.#options.store.read({ ...this.#scope, threadId: args["subthread"] })
        : undefined;
    const ownChild =
      conversation.kind === "subthread" && named?.parentThreadId === conversation.threadId;
    const board = ownChild
      ? { parentThreadId: conversation.threadId, matter: (named as SubthreadRecord).matter }
      : await this.#board(conversation, args);
    let writer: string | null = null;
    if (args["subthread"] !== undefined) {
      if (!named || named.parentThreadId !== board.parentThreadId || named.matter !== board.matter)
        throw new SubthreadToolError("OTHER_MATTER");
      writer = named.threadId;
    }
    if (writer !== null && args["name"] !== undefined) {
      const name = nameArgument(args["name"], "name");
      const found = await this.#options.store.readResult({
        ...this.#scope,
        readerThreadId: conversation.threadId,
        writerThreadId: writer,
        name,
        now: this.#options.clock.now(),
      });
      if (!found) throw new SubthreadToolError("UNKNOWN_RESULT");
      await this.#markFrom(conversation.threadId, invocation.runId, [found]);
      return {
        value: {
          subthread: found.writerThreadId,
          name: found.name,
          version: found.version,
          recorded_at: found.createdAt,
          summary: (await this.#text(found.summaryRef)) ?? null,
          body: (await this.#text(found.bodyRef)) ?? null,
        },
        contentClassification: found.classification,
      };
    }
    const entries = await this.#options.store.listResults({
      ...this.#scope,
      ...board,
      writerThreadId: writer,
    });
    const listed = entries.slice(0, CATALOG_LIMIT);
    await this.#markFrom(conversation.threadId, invocation.runId, listed);
    const rows = [];
    for (const entry of listed)
      rows.push({
        subthread: entry.writerThreadId,
        name: entry.name,
        summary: (await this.#text(entry.summaryRef)) ?? null,
        version: entry.version,
        recorded_at: entry.createdAt,
      });
    return {
      value: {
        matter: board.matter,
        results: rows,
        ...(entries.length > listed.length ? { not_listed: entries.length - listed.length } : {}),
      },
      contentClassification: highestClassification(
        "private",
        listed.map((entry) => entry.classification),
      ),
    };
  }

  async #wait(
    invocation: RuntimeToolInvocation,
    threadId: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Result> {
    onlyArguments(args, ["subthread", "name"]);
    if (typeof args["subthread"] !== "string" || args["subthread"].length === 0)
      throw unfitArgument("subthread", args["subthread"]);
    const name = nameArgument(args["name"], "name");
    if (!(await this.open(threadId))) throw new SubthreadToolError("SUBTHREAD_CLOSED");
    const outcome = await this.#options.store.waitResult({
      ...this.#scope,
      waitId: `wait:${digest([invocation.runId, invocation.toolCallId])}`,
      waiterThreadId: threadId,
      writerThreadId: args["subthread"],
      name,
      now: this.#options.clock.now(),
    });
    switch (outcome.outcome) {
      case "available":
        return { value: { available: true, version: outcome.version } };
      case "gone":
        return { value: { unavailable: GONE_REASONS[outcome.reason] } };
      case "waiting":
        return { value: { waiting: true } };
      case "cycle":
        throw new SubthreadToolError("WAIT_CYCLE");
      default:
        throw new SubthreadToolError("OTHER_MATTER");
    }
  }
}
