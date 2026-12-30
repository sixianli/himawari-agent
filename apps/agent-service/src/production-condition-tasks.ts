import { createHash } from "node:crypto";
import type {
  ActionUndoPlan,
  ClockPort,
  ConditionTaskRecord,
  ConditionTaskRepeat,
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadStorePort,
  RunEndingWait,
  RuntimeCustomToolDescriptor,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
  SubthreadStorePort,
  SubthreadTimerRecord,
} from "@himawari-agent/application";
import {
  CONDITION_BOARD_HEADER,
  CONDITION_BOARD_LINE,
  CONDITION_CHECK_EVERY,
  CONDITION_CHECK_HALTED,
  CONDITION_CHECK_ONCE,
  CONDITION_CHECK_POLLED,
  CONDITION_CHECK_PUSHED,
  CONDITION_CHECK_TASK,
  CONDITION_EXPIRES_AT,
  CONDITION_EXPIRES_NEVER,
  CONDITION_REPEAT_EVERY,
  CONDITION_REPEAT_ONCE,
  renderPrompt,
  TOOL_CREATE_CONDITION_TASK,
  TOOL_STOP_CONDITION_TASK,
  TOOL_UPDATE_CONDITION_TASK,
} from "@himawari-agent/prompt-catalog";
import {
  ActionArgumentsError,
  missingArguments,
  onlyArguments,
  unfitArgument,
  wrongArgument,
} from "./production-action-arguments.js";
import { SubthreadToolError } from "./production-thread-tasks.js";

export const CONDITION_TASK_TOOLS = [
  "condition_task_create",
  "condition_task_update",
  "condition_task_cancel",
] as const;

const TEXT_LIMIT = 2000;
const NOTE_LIMIT = 1000;
const TITLE_LIMIT = 20;
const OWNER_MESSAGES_LIMIT = 20;
const LIST_LIMIT = 200;
const MIN_MINUTES = 5;
const MAX_MINUTES = 525_600;
const BOARD_CHARACTERS = 8000;
const ID_PATTERN = /^c-[0-9a-f]{10}$/u;
const OFFSET_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u;
const CREATORS = ["owner", "agreed", "self"] as const;

type Creator = (typeof CREATORS)[number];
type Scope = OwnerRuleScope;
type Store = Pick<
  SubthreadStorePort,
  | "createCondition"
  | "readCondition"
  | "listConditions"
  | "changeCondition"
  | "noteConditionsChecked"
  | "readTimer"
>;

export interface ConditionTaskDependencies {
  readonly scope: Scope;
  readonly store: Store;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly ownerWords: (main: string, ids: readonly string[]) => Promise<string>;
  readonly schedule: (
    invocation: RuntimeToolInvocation,
    main: string,
    input: {
      readonly task: string;
      readonly title: string;
      readonly everyMinutes: number;
      readonly createdBy: Creator;
      readonly ownerMessages: readonly string[];
    },
  ) => Promise<{ readonly subthread: string; readonly timer: string }>;
  readonly cancelTimer: (id: string) => Promise<unknown>;
  readonly restoreTimer: (id: string) => Promise<SubthreadTimerRecord | undefined>;
}

interface ConditionBefore {
  readonly task: string;
  readonly title: string;
  readonly conditionRef: string;
  readonly actionRef: string;
  readonly expiresAt: string | null;
}

export interface ConditionTaskView {
  readonly task: ConditionTaskRecord;
  readonly condition: string;
  readonly action: string;
  readonly ownerWords: string | null;
  readonly lastMet: { readonly text: string; readonly at: string } | null;
  readonly timer: SubthreadTimerRecord | null;
}

const CHANGES = ["met_note", "title", "condition", "action", "expires_at"];
const CHECKED_BY_TIMER = ["condition", "action"];

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function oneLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function textArgument(value: unknown, limit: number, field: string): string {
  if (typeof value !== "string") throw unfitArgument(field, value);
  const trimmed = value.trim();
  if (trimmed.length === 0 || [...trimmed].length > limit) throw unfitArgument(field, value);
  return trimmed;
}

function optionalText(value: unknown, limit: number, field: string): string | undefined {
  return value === undefined ? undefined : textArgument(value, limit, field);
}

function titleArgument(value: unknown): string {
  const title = oneLine(textArgument(value, TITLE_LIMIT * 4, "title"));
  if ([...title].length > TITLE_LIMIT) throw wrongArgument("title", "not_allowed_value");
  return title;
}

function expiresArgument(value: unknown, now: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string" || !OFFSET_TIME.test(value))
    throw unfitArgument("expires_at", value);
  const at = Date.parse(value);
  if (!Number.isFinite(at) || at <= Date.parse(now))
    throw wrongArgument("expires_at", "not_allowed_value");
  return new Date(at).toISOString();
}

function minutesOf(timer: SubthreadTimerRecord | null): number | null {
  const interval = timer?.schedule["intervalMs"];
  return typeof interval === "number" ? Math.round(interval / 60_000) : null;
}

export function conditionTaskDescriptors(
  descriptor: (
    name: string,
    description: string,
    parameters: RuntimeCustomToolDescriptor["parameters"],
  ) => RuntimeToolDescriptor,
): readonly RuntimeToolDescriptor[] {
  const field = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
  const task = { type: "string", pattern: ID_PATTERN.source };
  return [
    descriptor("condition_task_create", TOOL_CREATE_CONDITION_TASK.text, {
      type: "object",
      properties: {
        condition: field(TEXT_LIMIT),
        action: field(TEXT_LIMIT),
        repeat: { type: "string", enum: ["once", "every"] },
        title: field(TITLE_LIMIT * 4),
        expires_at: field(40),
        check_every_minutes: { type: "integer", minimum: MIN_MINUTES, maximum: MAX_MINUTES },
        created_by: { type: "string", enum: [...CREATORS] },
        owner_messages: {
          type: "array",
          items: field(256),
          maxItems: OWNER_MESSAGES_LIMIT,
          uniqueItems: true,
        },
      },
      required: ["condition", "action", "repeat", "title", "created_by"],
      additionalProperties: false,
    }),
    descriptor("condition_task_update", TOOL_UPDATE_CONDITION_TASK.text, {
      type: "object",
      properties: {
        task,
        met_note: field(NOTE_LIMIT),
        title: field(TITLE_LIMIT * 4),
        condition: field(TEXT_LIMIT),
        action: field(TEXT_LIMIT),
        expires_at: field(40),
      },
      required: ["task"],
      additionalProperties: false,
    }),
    descriptor("condition_task_cancel", TOOL_STOP_CONDITION_TASK.text, {
      type: "object",
      properties: { task, reason: field(NOTE_LIMIT) },
      required: ["task", "reason"],
      additionalProperties: false,
    }),
  ];
}

export class ProductionConditionTasks {
  readonly #deps: ConditionTaskDependencies;

  constructor(deps: ConditionTaskDependencies) {
    this.#deps = deps;
  }

  async run(
    tool: string,
    invocation: RuntimeToolInvocation,
    main: string,
  ): Promise<{ readonly value: unknown }> {
    const args = invocation.arguments;
    if (tool === "condition_task_create") return this.#create(invocation, main, args);
    if (tool === "condition_task_update") return this.#update(invocation, main, args);
    if (tool === "condition_task_cancel") return this.#stop(main, args);
    throw new SubthreadToolError("NOT_HERE");
  }

  async board(main: string, wokenByEvent: boolean): Promise<string | undefined> {
    const waiting = (await this.#waiting()).filter((task) => task.threadId === main);
    if (waiting.length === 0) return undefined;
    if (wokenByEvent) {
      const pushed = waiting.filter((task) => task.timerId === null).map(({ id }) => id);
      await this.#deps.store.noteConditionsChecked({
        ...this.#deps.scope,
        ids: pushed,
        now: this.#deps.clock.now(),
      });
    }
    const lines: string[] = [];
    let used = 0;
    for (const task of waiting) {
      const line = await this.#line(task);
      if (used + line.length > BOARD_CHARACTERS) break;
      used += line.length;
      lines.push(line);
    }
    return [CONDITION_BOARD_HEADER.text, ...lines].join("\n");
  }

  async list(): Promise<readonly ConditionTaskView[]> {
    await this.#waiting();
    const tasks = await this.#deps.store.listConditions({
      ...this.#deps.scope,
      statuses: ["waiting", "done", "stopped", "expired"],
      limit: LIST_LIMIT,
    });
    const views: ConditionTaskView[] = [];
    for (const task of tasks)
      views.push({
        task,
        condition: (await this.#text(task.conditionRef)) ?? "",
        action: (await this.#text(task.actionRef)) ?? "",
        ownerWords: task.ownerWordsRef ? ((await this.#text(task.ownerWordsRef)) ?? null) : null,
        lastMet:
          task.lastMetRef && task.lastMetAt
            ? { text: (await this.#text(task.lastMetRef)) ?? "", at: task.lastMetAt }
            : null,
        timer: await this.#timer(task),
      });
    return views;
  }

  async waitingFor(threadId: string): Promise<readonly RunEndingWait[]> {
    return (await this.#waiting())
      .filter((task) => task.threadId === threadId)
      .map(({ title }) => ({ kind: "condition", title }));
  }

  async planUndoCreate(runId: string, toolCallId: string): Promise<ActionUndoPlan> {
    const task = await this.#read(`c-${digest([runId, toolCallId]).slice(0, 10)}`);
    if (!task || task.status !== "waiting") return "gone";
    return {
      apply: async () => ((await this.#end(task, "stopped")) ? "undone" : "changed"),
    };
  }

  async planUndoUpdate(
    runId: string,
    toolCallId: string,
    settledAt: string,
  ): Promise<ActionUndoPlan> {
    const saved = await this.#text(`condition-before:${digest([runId, toolCallId])}`);
    if (saved === undefined) return "gone";
    const before = JSON.parse(saved) as ConditionBefore;
    const task = await this.#read(before.task);
    if (!task || task.status !== "waiting") return "gone";
    if (task.updatedAt > settledAt) return "changed";
    return {
      apply: async () => {
        const restored = await this.#deps.store.changeCondition({
          ...this.#deps.scope,
          id: task.id,
          revision: task.revision,
          title: before.title,
          conditionRef: before.conditionRef,
          actionRef: before.actionRef,
          expiresAt: before.expiresAt,
          now: this.#deps.clock.now(),
        });
        return restored ? "undone" : "changed";
      },
    };
  }

  async planUndoCancel(id: string, settledAt: string): Promise<ActionUndoPlan> {
    const task = await this.#read(id);
    if (task?.status === "waiting") return "changed";
    if (!task || task.status !== "stopped") return "gone";
    if (task.updatedAt > settledAt) return "changed";
    if (task.expiresAt !== null && Date.parse(task.expiresAt) <= Date.parse(this.#deps.clock.now()))
      return "gone";
    return {
      apply: async () => {
        if (task.timerId && (await this.#deps.restoreTimer(task.timerId))?.status !== "active")
          return "gone";
        const restored = await this.#deps.store.changeCondition({
          ...this.#deps.scope,
          id: task.id,
          revision: task.revision,
          status: "waiting",
          now: this.#deps.clock.now(),
        });
        if (restored) return "undone";
        if (task.timerId) await this.#deps.cancelTimer(task.timerId);
        return "changed";
      },
    };
  }

  async describeAction(input: {
    readonly action: "create" | "update" | "cancel";
    readonly runId: string;
    readonly toolCallId: string;
    readonly task?: string;
  }): Promise<
    | {
        readonly id: string;
        readonly title: string;
        readonly condition: string;
        readonly action: string;
        readonly expiresAt: string | null;
        readonly before: string | null;
        readonly live: boolean;
      }
    | undefined
  > {
    let id = input.task;
    let saved: ConditionBefore | undefined;
    if (input.action === "create") id = `c-${digest([input.runId, input.toolCallId]).slice(0, 10)}`;
    if (input.action === "update") {
      const text = await this.#text(`condition-before:${digest([input.runId, input.toolCallId])}`);
      if (text === undefined) return undefined;
      saved = JSON.parse(text) as ConditionBefore;
      id = saved.task;
    }
    if (id === undefined || !ID_PATTERN.test(id)) return undefined;
    const task = await this.#read(id);
    if (!task) return undefined;
    const condition = (await this.#text(task.conditionRef)) ?? "";
    const action = (await this.#text(task.actionRef)) ?? "";
    let before: string | null = null;
    if (saved) {
      const previousCondition = (await this.#text(saved.conditionRef)) ?? "";
      const previousAction = (await this.#text(saved.actionRef)) ?? "";
      if (previousCondition !== condition) before = previousCondition;
      else if (previousAction !== action) before = previousAction;
      else if (saved.title !== task.title) before = saved.title;
    }
    return {
      id,
      title: task.title,
      condition,
      action,
      expiresAt: task.expiresAt,
      before: before && before.length > 0 ? before : null,
      live: task.status === "waiting",
    };
  }

  async stopByOwner(id: string): Promise<ConditionTaskRecord | undefined> {
    const task = await this.#read(id);
    if (!task || task.status !== "waiting") return task;
    return this.#end(task, "stopped");
  }

  async #create(
    invocation: RuntimeToolInvocation,
    main: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly value: unknown }> {
    onlyArguments(args, [
      "condition",
      "action",
      "repeat",
      "title",
      "expires_at",
      "check_every_minutes",
      "created_by",
      "owner_messages",
    ]);
    const condition = textArgument(args["condition"], TEXT_LIMIT, "condition");
    const action = textArgument(args["action"], TEXT_LIMIT, "action");
    const repeat = args["repeat"];
    if (repeat !== "once" && repeat !== "every") throw unfitArgument("repeat", repeat);
    const title = titleArgument(args["title"]);
    const createdBy = args["created_by"];
    if (!CREATORS.includes(createdBy as Creator)) throw unfitArgument("created_by", createdBy);
    const ids = args["owner_messages"] ?? [];
    if (
      !Array.isArray(ids) ||
      ids.length > OWNER_MESSAGES_LIMIT ||
      !ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256) ||
      new Set(ids).size !== ids.length
    )
      throw wrongArgument("owner_messages", "not_allowed_value");
    const minutes = args["check_every_minutes"];
    if (
      minutes !== undefined &&
      (!Number.isSafeInteger(minutes) ||
        (minutes as number) < MIN_MINUTES ||
        (minutes as number) > MAX_MINUTES)
    )
      throw wrongArgument("check_every_minutes", "not_allowed_value");
    const now = this.#deps.clock.now();
    const expiresAt = expiresArgument(args["expires_at"], now) ?? null;
    const key = digest([invocation.runId, invocation.toolCallId]);
    const id = `c-${key.slice(0, 10)}`;
    const existing = await this.#read(id);
    if (existing) return { value: this.#result(existing) };
    const ownerWordsRef = ids.length > 0 ? `condition-owner-words:${key}` : null;
    if (ownerWordsRef)
      await this.#put(ownerWordsRef, await this.#deps.ownerWords(main, ids as string[]));
    const conditionRef = `condition-text:${key}`;
    const actionRef = `condition-action:${key}`;
    await this.#put(conditionRef, condition);
    await this.#put(actionRef, action);
    const timer =
      minutes === undefined
        ? null
        : await this.#deps.schedule(invocation, main, {
            task: renderPrompt(CONDITION_CHECK_TASK, {
              id,
              condition,
              after: repeat === "once" ? CONDITION_CHECK_ONCE.text : CONDITION_CHECK_EVERY.text,
              action,
            }),
            title,
            everyMinutes: minutes as number,
            createdBy: createdBy as Creator,
            ownerMessages: ids as string[],
          });
    const task = await this.#deps.store.createCondition({
      ...this.#deps.scope,
      id,
      threadId: main,
      title,
      conditionRef,
      actionRef,
      ownerWordsRef,
      repeat: repeat as ConditionTaskRepeat,
      createdBy: createdBy as Creator,
      timerId: timer?.timer ?? null,
      expiresAt,
      now,
    });
    return { value: this.#result(task, timer?.subthread) };
  }

  async #update(
    invocation: RuntimeToolInvocation,
    main: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly value: unknown }> {
    onlyArguments(args, ["task", "met_note", "title", "condition", "action", "expires_at"]);
    const task = await this.#own(args["task"], main);
    const note = optionalText(args["met_note"], NOTE_LIMIT, "met_note");
    const title = args["title"] === undefined ? undefined : titleArgument(args["title"]);
    const condition = optionalText(args["condition"], TEXT_LIMIT, "condition");
    const action = optionalText(args["action"], TEXT_LIMIT, "action");
    const now = this.#deps.clock.now();
    const expiresAt = expiresArgument(args["expires_at"], now);
    if (CHANGES.every((field) => args[field] === undefined))
      throw new ActionArgumentsError(missingArguments(args, CHANGES));
    if (task.status !== "waiting") throw new SubthreadToolError("TASK_CHANGED");
    if (task.timerId !== null)
      onlyArguments(
        args,
        Object.keys(args).filter((field) => !CHECKED_BY_TIMER.includes(field)),
      );
    const change = digest([invocation.runId, invocation.toolCallId]);
    const conditionRef = condition === undefined ? undefined : `condition-text:${change}`;
    const actionRef = action === undefined ? undefined : `condition-action:${change}`;
    const metRef = note === undefined ? undefined : `condition-met:${change}`;
    if (conditionRef && condition !== undefined) await this.#put(conditionRef, condition);
    if (actionRef && action !== undefined) await this.#put(actionRef, action);
    if (metRef && note !== undefined) await this.#put(metRef, note);
    else {
      const before: ConditionBefore = {
        task: task.id,
        title: task.title,
        conditionRef: task.conditionRef,
        actionRef: task.actionRef,
        expiresAt: task.expiresAt,
      };
      await this.#put(`condition-before:${change}`, JSON.stringify(before));
    }
    const changed = await this.#deps.store.changeCondition({
      ...this.#deps.scope,
      id: task.id,
      revision: task.revision,
      ...(title !== undefined ? { title } : {}),
      ...(conditionRef ? { conditionRef } : {}),
      ...(actionRef ? { actionRef } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(metRef ? { met: { ref: metRef } } : {}),
      ...(metRef && task.repeat === "once" ? { status: "done" as const } : {}),
      now,
    });
    if (!changed) throw new SubthreadToolError("TASK_CHANGED");
    if (changed.status === "done" && changed.timerId) await this.#deps.cancelTimer(changed.timerId);
    return { value: this.#result(changed) };
  }

  async #stop(
    main: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly value: unknown }> {
    onlyArguments(args, ["task", "reason"]);
    const task = await this.#own(args["task"], main);
    textArgument(args["reason"], NOTE_LIMIT, "reason");
    if (task.status !== "waiting") return { value: this.#result(task) };
    const stopped = await this.#end(task, "stopped");
    if (!stopped) throw new SubthreadToolError("TASK_CHANGED");
    return { value: this.#result(stopped) };
  }

  async #end(
    task: ConditionTaskRecord,
    status: "stopped" | "expired",
  ): Promise<ConditionTaskRecord | undefined> {
    const ended = await this.#deps.store.changeCondition({
      ...this.#deps.scope,
      id: task.id,
      revision: task.revision,
      status,
      now: this.#deps.clock.now(),
    });
    if (ended?.timerId) await this.#deps.cancelTimer(ended.timerId);
    return ended;
  }

  async #waiting(): Promise<readonly ConditionTaskRecord[]> {
    const now = Date.parse(this.#deps.clock.now());
    const waiting: ConditionTaskRecord[] = [];
    for (const task of await this.#deps.store.listConditions({
      ...this.#deps.scope,
      statuses: ["waiting"],
      limit: LIST_LIMIT,
    })) {
      if (task.expiresAt !== null && Date.parse(task.expiresAt) <= now)
        await this.#end(task, "expired");
      else waiting.push(task);
    }
    return waiting;
  }

  async #own(value: unknown, main: string): Promise<ConditionTaskRecord> {
    if (typeof value !== "string" || !ID_PATTERN.test(value)) throw unfitArgument("task", value);
    const task = await this.#read(value);
    if (!task || task.threadId !== main) throw new SubthreadToolError("UNKNOWN_TASK");
    return task;
  }

  #read(id: string): Promise<ConditionTaskRecord | undefined> {
    return this.#deps.store.readCondition({ ...this.#deps.scope, id });
  }

  async #timer(task: ConditionTaskRecord): Promise<SubthreadTimerRecord | null> {
    if (!task.timerId) return null;
    return (await this.#deps.store.readTimer({ ...this.#deps.scope, id: task.timerId })) ?? null;
  }

  async #line(task: ConditionTaskRecord): Promise<string> {
    const timer = await this.#timer(task);
    const check = !task.timerId
      ? CONDITION_CHECK_PUSHED.text
      : timer && (timer.status === "active" || timer.status === "paused")
        ? renderPrompt(CONDITION_CHECK_POLLED, {
            subthread: timer.threadId,
            minutes: String(minutesOf(timer) ?? ""),
          })
        : renderPrompt(CONDITION_CHECK_HALTED, { subthread: timer?.threadId ?? task.timerId });
    return renderPrompt(CONDITION_BOARD_LINE, {
      id: task.id,
      condition: oneLine((await this.#text(task.conditionRef)) ?? ""),
      action: oneLine((await this.#text(task.actionRef)) ?? ""),
      repeat: task.repeat === "once" ? CONDITION_REPEAT_ONCE.text : CONDITION_REPEAT_EVERY.text,
      check,
      expires: task.expiresAt
        ? renderPrompt(CONDITION_EXPIRES_AT, { at: task.expiresAt })
        : CONDITION_EXPIRES_NEVER.text,
      met: String(task.metCount),
    });
  }

  #result(task: ConditionTaskRecord, subthread?: string) {
    return {
      task: task.id,
      status: task.status,
      repeat: task.repeat,
      met_count: task.metCount,
      expires_at: task.expiresAt,
      ...(subthread ? { subthread } : {}),
    };
  }

  async #text(ref: string): Promise<string | undefined> {
    const payload = await this.#deps.payloads.get(ref as never);
    if (!payload) return undefined;
    return new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#deps.protector.unprotect({ ...this.#deps.scope, payload }),
    );
  }

  async #put(ref: string, text: string): Promise<void> {
    if (await this.#deps.payloads.get(ref as never)) return;
    await this.#deps.payloads.put(
      await this.#deps.protector.protect({
        ...this.#deps.scope,
        ref,
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(text),
        createdAt: this.#deps.clock.now(),
      }),
    );
  }
}
