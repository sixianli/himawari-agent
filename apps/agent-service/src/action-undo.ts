import {
  ACTION_UNDO_CHANGED_ERROR_CODE,
  ACTION_UNDO_FAILED_ERROR_CODE,
  ACTION_UNDO_GONE_ERROR_CODE,
  type ActionLedgerEntry,
  type ActionLedgerScope,
  type ActionLedgerStorePort,
  type ActionUndoPlan,
  type ActionUndoResult,
  type ClockPort,
} from "@himawari-agent/application";
import { undoEntryId } from "./action-undo-id.js";
import { FILE_CHANGE_CAPABILITY_REF } from "./production-file-changes.js";
import {
  MEMORY_FORGET_CAPABILITY_REF,
  MEMORY_SAVE_CAPABILITY_REF,
  MEMORY_UPDATE_CAPABILITY_REF,
} from "./production-memory-write.js";
import {
  RULE_SET_CAPABILITY_REF,
  RULE_UNDO_CAPABILITY_REF,
  ruleKeyFor,
} from "./production-owner-rules.js";
import { DEVICE_ACTION_CAPABILITY_REF } from "./production-perception-tools.js";
import {
  REMINDER_CANCEL_CAPABILITY_REF,
  REMINDER_SET_CAPABILITY_REF,
} from "./production-reminder-writer.js";
import {
  SETTINGS_CHANGE_CAPABILITY_REF,
  SETTINGS_UNDO_CAPABILITY_REF,
} from "./production-settings-tools.js";
import { SUBTHREAD_CAPABILITY_PREFIX } from "./production-subthreads.js";

export interface ActionUndoTarget {
  readonly entry: ActionLedgerEntry;
  readonly output: () => Promise<unknown>;
  readonly sessionId: string | undefined;
}

export interface ActionUndoRequest {
  readonly sessionId?: string;
}

export type ActionUndoHandler = (target: ActionUndoTarget) => Promise<ActionUndoPlan>;

export type ActionUndoStatus = "available" | "undoing" | "undone" | "changed" | "gone" | "failed";

export type ActionUndoOutcome =
  | { readonly kind: "not_found" }
  | { readonly kind: "not_undoable" }
  | { readonly kind: "pending" | "settled"; readonly entry: ActionLedgerEntry };

export interface ActionUndoServiceOptions {
  readonly scope: ActionLedgerScope;
  readonly ledger: Pick<ActionLedgerStorePort, "get" | "latestUndo" | "record" | "settle">;
  readonly handlers: ReadonlyMap<string, ActionUndoHandler>;
  readonly output: (runId: string, toolCallId: string) => Promise<unknown>;
  readonly clock: ClockPort;
}

const SETTLED: Readonly<Record<Exclude<ActionUndoResult, "pending">, string | null>> =
  Object.freeze({
    undone: null,
    changed: ACTION_UNDO_CHANGED_ERROR_CODE,
    gone: ACTION_UNDO_GONE_ERROR_CODE,
  });

function recordedStatus(attempt: ActionLedgerEntry | undefined): ActionUndoStatus {
  if (attempt === undefined) return "available";
  if (attempt.state === "done") return "undone";
  if (attempt.state === "started") return "undoing";
  if (attempt.errorCode === ACTION_UNDO_CHANGED_ERROR_CODE) return "changed";
  if (attempt.errorCode === ACTION_UNDO_GONE_ERROR_CODE) return "gone";
  return "failed";
}

export class ActionUndoService {
  readonly #options: ActionUndoServiceOptions;
  readonly #running = new Map<string, Promise<ActionUndoOutcome>>();

  constructor(options: ActionUndoServiceOptions) {
    this.#options = options;
  }

  async status(
    entry: ActionLedgerEntry,
    request: ActionUndoRequest = {},
  ): Promise<{ readonly undo: ActionUndoStatus | "none"; readonly undoneAt: string | null }> {
    const { scope, ledger } = this.#options;
    const handler = this.#options.handlers.get(entry.capabilityRef);
    if (entry.undo !== "program" || entry.state !== "done" || !handler)
      return { undo: "none", undoneAt: null };
    const attempt = await ledger.latestUndo({ ...scope, undoOf: entry.id });
    if (attempt?.state === "done") return { undo: "undone", undoneAt: attempt.settledAt };
    if (this.#running.has(entry.id)) return { undo: "undoing", undoneAt: null };
    return { undo: await this.#current(entry, attempt, handler, request), undoneAt: null };
  }

  async #current(
    entry: ActionLedgerEntry,
    attempt: ActionLedgerEntry | undefined,
    handler: ActionUndoHandler,
    request: ActionUndoRequest,
  ): Promise<ActionUndoStatus> {
    try {
      const plan = await handler(this.#target(entry, request));
      if (plan === "pending") return "undoing";
      if (typeof plan === "string") return plan;
      if (attempt === undefined) return "available";
      if (attempt.state !== "not_done") return "failed";
      return (await plan.verify?.()) ?? "available";
    } catch {
      return recordedStatus(attempt);
    }
  }

  #target(entry: ActionLedgerEntry, request: ActionUndoRequest): ActionUndoTarget {
    return {
      entry,
      output: () => this.#options.output(entry.runId, entry.toolCallId),
      sessionId: request.sessionId,
    };
  }

  undo(id: string, request: ActionUndoRequest = {}): Promise<ActionUndoOutcome> {
    const running = this.#running.get(id);
    if (running) return running;
    const started = this.#undo(id, request).finally(() => this.#running.delete(id));
    this.#running.set(id, started);
    return started;
  }

  async #undo(id: string, request: ActionUndoRequest): Promise<ActionUndoOutcome> {
    const { scope, ledger, clock } = this.#options;
    const original = await ledger.get({ ...scope, id });
    if (!original || original.undoOf !== null) return { kind: "not_found" };
    const handler = this.#options.handlers.get(original.capabilityRef);
    if (original.undo !== "program" || original.state !== "done" || !handler)
      return { kind: "not_undoable" };
    const attempt = await ledger.latestUndo({ ...scope, undoOf: id });
    if (attempt?.state === "done") return { kind: "settled", entry: attempt };
    const undoId = attempt?.state === "started" ? attempt.id : undoEntryId(id, attempt?.id);
    const recorded = await ledger.record({
      ...scope,
      id: undoId,
      runId: original.runId,
      toolCallId: undoId,
      step: null,
      threadId: original.threadId,
      tool: original.tool,
      capabilityRef: original.capabilityRef,
      detail: original.detail,
      title: original.title,
      preview: original.preview,
      undo: "none",
      undoOf: original.id,
      createdAt: clock.now(),
      state: "started",
      basis: "approved",
      basisRef: null,
      holdUntil: null,
    });
    if (recorded.state !== "started") return { kind: "settled", entry: recorded };
    let result: ActionUndoResult | undefined;
    try {
      const plan = await handler(this.#target(original, request));
      result = typeof plan === "string" ? plan : await plan.apply(undoId);
    } catch {
      result = undefined;
    }
    if (result === "pending") return { kind: "pending", entry: recorded };
    const [settled] = await ledger.settle({
      ...scope,
      runId: recorded.runId,
      toolCallId: recorded.toolCallId,
      state: result === "undone" ? "done" : result === undefined ? "unknown" : "not_done",
      errorCode: result === undefined ? ACTION_UNDO_FAILED_ERROR_CODE : SETTLED[result],
      at: clock.now(),
    });
    return { kind: "settled", entry: settled ?? recorded };
  }
}

function field(output: unknown, name: string): unknown {
  return output !== null && typeof output === "object" && !Array.isArray(output)
    ? (output as Record<string, unknown>)[name]
    : undefined;
}

function memoryNumber(output: unknown): number | undefined {
  const number = field(output, "number");
  return typeof number === "number" && Number.isSafeInteger(number) && number > 0
    ? number
    : undefined;
}

export const ONE_TAP_UNDO_CAPABILITY_REFS: ReadonlySet<string> = new Set([
  MEMORY_SAVE_CAPABILITY_REF,
  MEMORY_UPDATE_CAPABILITY_REF,
  MEMORY_FORGET_CAPABILITY_REF,
  REMINDER_SET_CAPABILITY_REF,
  REMINDER_CANCEL_CAPABILITY_REF,
  RULE_SET_CAPABILITY_REF,
  RULE_UNDO_CAPABILITY_REF,
  `${SUBTHREAD_CAPABILITY_PREFIX}scheduled_task_create`,
  `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_create`,
  `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_update`,
  `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_cancel`,
  DEVICE_ACTION_CAPABILITY_REF,
  SETTINGS_CHANGE_CAPABILITY_REF,
  SETTINGS_UNDO_CAPABILITY_REF,
  FILE_CHANGE_CAPABILITY_REF,
]);

export function actionUndoHandlers(options: {
  readonly memory?: {
    planUndoSave(key: string): Promise<ActionUndoPlan>;
    planUndoUpdate(key: string, number: number): Promise<ActionUndoPlan>;
    planUndoForget(number: number): Promise<ActionUndoPlan>;
  };
  readonly reminders?: {
    planUndoCreate(reminderId: string, settledAt: string): Promise<ActionUndoPlan>;
    planUndoCancel(reminderId: string, settledAt: string): Promise<ActionUndoPlan>;
  };
  readonly rules?: {
    planUndoCreate(key: string, settledAt: string): Promise<ActionUndoPlan>;
    planUndoRevoke(ruleId: string, settledAt: string): Promise<ActionUndoPlan>;
  };
  readonly tasks?: {
    planUndoSchedule(runId: string, toolCallId: string): Promise<ActionUndoPlan>;
    readonly conditions: {
      planUndoCreate(runId: string, toolCallId: string): Promise<ActionUndoPlan>;
      planUndoUpdate(runId: string, toolCallId: string, settledAt: string): Promise<ActionUndoPlan>;
      planUndoCancel(id: string, settledAt: string): Promise<ActionUndoPlan>;
    };
  };
  readonly devices?: {
    planUndoInvocation(input: {
      readonly runId: string;
      readonly toolCallId: string;
    }): Promise<ActionUndoPlan>;
  };
  readonly settings?: {
    planUndoRecorded(input: {
      readonly runId: string;
      readonly toolCallId: string;
      readonly sessionId: string | undefined;
    }): Promise<ActionUndoPlan>;
  };
  readonly files?: {
    planUndo(entry: ActionLedgerEntry): Promise<ActionUndoPlan>;
  };
}): ReadonlyMap<string, ActionUndoHandler> {
  const handlers = new Map<string, ActionUndoHandler>();
  const { memory, reminders, rules, tasks, devices, settings, files } = options;
  if (files) handlers.set(FILE_CHANGE_CAPABILITY_REF, async ({ entry }) => files.planUndo(entry));
  if (memory) {
    handlers.set(MEMORY_SAVE_CAPABILITY_REF, async ({ entry }) =>
      memory.planUndoSave(`${entry.runId}:${entry.toolCallId}`),
    );
    handlers.set(MEMORY_UPDATE_CAPABILITY_REF, async ({ entry, output }) => {
      const number = memoryNumber(await output());
      return number === undefined
        ? "gone"
        : memory.planUndoUpdate(`${entry.runId}:${entry.toolCallId}`, number);
    });
    handlers.set(MEMORY_FORGET_CAPABILITY_REF, async ({ output }) => {
      const number = memoryNumber(await output());
      return number === undefined ? "gone" : memory.planUndoForget(number);
    });
  }
  if (reminders) {
    const reminder =
      (undo: (id: string, settledAt: string) => Promise<ActionUndoPlan>): ActionUndoHandler =>
      async ({ entry, output }) => {
        const reminderId = field(await output(), "reminderId");
        return typeof reminderId === "string" && entry.settledAt !== null
          ? undo(reminderId, entry.settledAt)
          : "gone";
      };
    handlers.set(
      REMINDER_SET_CAPABILITY_REF,
      reminder((id, at) => reminders.planUndoCreate(id, at)),
    );
    handlers.set(
      REMINDER_CANCEL_CAPABILITY_REF,
      reminder((id, at) => reminders.planUndoCancel(id, at)),
    );
  }
  if (rules) {
    handlers.set(RULE_SET_CAPABILITY_REF, async ({ entry }) =>
      entry.settledAt === null
        ? "gone"
        : rules.planUndoCreate(ruleKeyFor(entry.runId, entry.toolCallId), entry.settledAt),
    );
    handlers.set(RULE_UNDO_CAPABILITY_REF, async ({ entry, output }) => {
      const ruleId = field(field(await output(), "undone"), "ruleId");
      return typeof ruleId === "string" && entry.settledAt !== null
        ? rules.planUndoRevoke(ruleId, entry.settledAt)
        : "gone";
    });
  }
  if (tasks) {
    handlers.set(`${SUBTHREAD_CAPABILITY_PREFIX}scheduled_task_create`, async ({ entry }) =>
      tasks.planUndoSchedule(entry.runId, entry.toolCallId),
    );
    handlers.set(`${SUBTHREAD_CAPABILITY_PREFIX}condition_task_create`, async ({ entry }) =>
      tasks.conditions.planUndoCreate(entry.runId, entry.toolCallId),
    );
    handlers.set(`${SUBTHREAD_CAPABILITY_PREFIX}condition_task_update`, async ({ entry }) =>
      entry.settledAt === null
        ? "gone"
        : tasks.conditions.planUndoUpdate(entry.runId, entry.toolCallId, entry.settledAt),
    );
    handlers.set(
      `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_cancel`,
      async ({ entry, output }) => {
        const id = field(await output(), "task");
        return typeof id === "string" && entry.settledAt !== null
          ? tasks.conditions.planUndoCancel(id, entry.settledAt)
          : "gone";
      },
    );
  }
  if (devices) {
    handlers.set(DEVICE_ACTION_CAPABILITY_REF, async ({ entry }) =>
      devices.planUndoInvocation({ runId: entry.runId, toolCallId: entry.toolCallId }),
    );
  }
  if (settings) {
    const setting: ActionUndoHandler = async ({ entry, sessionId }) =>
      settings.planUndoRecorded({ runId: entry.runId, toolCallId: entry.toolCallId, sessionId });
    handlers.set(SETTINGS_CHANGE_CAPABILITY_REF, setting);
    handlers.set(SETTINGS_UNDO_CAPABILITY_REF, setting);
  }
  return handlers;
}
