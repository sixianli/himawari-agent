import { createHash } from "node:crypto";
import {
  ACTION_UNDO_CHANGED_ERROR_CODE,
  ACTION_UNDO_FAILED_ERROR_CODE,
  ACTION_UNDO_GONE_ERROR_CODE,
  type ActionLedgerEntry,
  type ActionLedgerScope,
  type ActionLedgerStorePort,
  type ActionUndoResult,
  type ClockPort,
} from "@himawari-agent/application";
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
import { SKILL_WRITE_CAPABILITY_REF } from "./production-skill-writer.js";
import { SUBTHREAD_CAPABILITY_PREFIX } from "./production-subthreads.js";

export interface ActionUndoTarget {
  readonly entry: ActionLedgerEntry;
  readonly output: () => Promise<unknown>;
  readonly sessionId: string | undefined;
}

export interface ActionUndoRequest {
  readonly sessionId?: string;
}

export type ActionUndoHandler = (target: ActionUndoTarget) => Promise<ActionUndoResult>;

export type ActionUndoOutcome =
  | { readonly kind: "not_found" }
  | { readonly kind: "not_undoable" }
  | { readonly kind: "pending" | "settled"; readonly entry: ActionLedgerEntry };

export interface ActionUndoServiceOptions {
  readonly scope: ActionLedgerScope;
  readonly ledger: Pick<ActionLedgerStorePort, "get" | "record" | "settle">;
  readonly handlers: ReadonlyMap<string, ActionUndoHandler>;
  readonly output: (runId: string, toolCallId: string) => Promise<unknown>;
  readonly clock: ClockPort;
}

export function undoEntryId(id: string): string {
  return `action-undo:${createHash("sha256").update(id).digest("hex")}`;
}

const SETTLED: Readonly<Record<Exclude<ActionUndoResult, "pending">, string | null>> =
  Object.freeze({
    undone: null,
    changed: ACTION_UNDO_CHANGED_ERROR_CODE,
    gone: ACTION_UNDO_GONE_ERROR_CODE,
  });

export class ActionUndoService {
  readonly #options: ActionUndoServiceOptions;
  readonly #running = new Map<string, Promise<ActionUndoOutcome>>();

  constructor(options: ActionUndoServiceOptions) {
    this.#options = options;
  }

  handles(capabilityRef: string): boolean {
    return this.#options.handlers.has(capabilityRef);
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
    const undoId = undoEntryId(id);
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
      result = await handler({
        entry: original,
        output: () => this.#options.output(original.runId, original.toolCallId),
        sessionId: request.sessionId,
      });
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
  SKILL_WRITE_CAPABILITY_REF,
]);

type Wording = Readonly<{ zh: string; en: string; ja: string }>;

export interface ActionUndoWording {
  readonly label: Wording;
  readonly destructive: boolean;
  readonly done: Wording;
}

const wording = (label: Wording, done: Wording, destructive = false): ActionUndoWording =>
  Object.freeze({ label, done, destructive });

const CHANGED_BACK: Wording = {
  zh: "已改回原来的样子",
  en: "Changed back",
  ja: "元に戻しました",
};

export const ACTION_UNDO_WORDING: ReadonlyMap<string, ActionUndoWording> = new Map([
  [
    MEMORY_SAVE_CAPABILITY_REF,
    wording(
      { zh: "删除这条记忆", en: "Delete this memory", ja: "この記憶を削除" },
      { zh: "已删除这条记忆", en: "This memory was deleted", ja: "この記憶は削除しました" },
      true,
    ),
  ],
  [
    MEMORY_UPDATE_CAPABILITY_REF,
    wording({ zh: "改回原来的样子", en: "Change it back", ja: "元に戻す" }, CHANGED_BACK),
  ],
  [
    MEMORY_FORGET_CAPABILITY_REF,
    wording(
      { zh: "恢复这条记忆", en: "Restore this memory", ja: "この記憶を戻す" },
      { zh: "已恢复这条记忆", en: "This memory was restored", ja: "この記憶を戻しました" },
    ),
  ],
  [
    REMINDER_SET_CAPABILITY_REF,
    wording(
      { zh: "删除这个提醒", en: "Delete this reminder", ja: "このリマインダーを削除" },
      {
        zh: "已删除，到时不会再提醒你",
        en: "Deleted. You won't be reminded.",
        ja: "削除しました。通知は届きません。",
      },
      true,
    ),
  ],
  [
    REMINDER_CANCEL_CAPABILITY_REF,
    wording(
      { zh: "恢复这个提醒", en: "Restore this reminder", ja: "このリマインダーを戻す" },
      {
        zh: "已恢复，到时照常提醒你",
        en: "Restored. You'll be reminded as planned.",
        ja: "戻しました。予定どおり通知します。",
      },
    ),
  ],
  [
    RULE_SET_CAPABILITY_REF,
    wording(
      { zh: "撤销这条规则", en: "Remove this rule", ja: "このルールを取り消す" },
      { zh: "已撤销这条规则", en: "This rule was removed", ja: "このルールは取り消しました" },
      true,
    ),
  ],
  [
    RULE_UNDO_CAPABILITY_REF,
    wording(
      { zh: "恢复这条规则", en: "Restore this rule", ja: "このルールを戻す" },
      { zh: "已恢复这条规则", en: "This rule was restored", ja: "このルールを戻しました" },
    ),
  ],
  [
    `${SUBTHREAD_CAPABILITY_PREFIX}scheduled_task_create`,
    wording(
      { zh: "停掉这个任务", en: "Stop this task", ja: "このタスクを止める" },
      {
        zh: "已停掉，不会再跑",
        en: "Stopped. It won't run again.",
        ja: "止めました。もう実行しません。",
      },
      true,
    ),
  ],
  [
    `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_create`,
    wording(
      { zh: "停掉这个条件任务", en: "Stop this task", ja: "このタスクを止める" },
      {
        zh: "已停掉，不会再等这个条件",
        en: "Stopped. It no longer waits for this.",
        ja: "止めました。もう待ちません。",
      },
      true,
    ),
  ],
  [
    `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_update`,
    wording({ zh: "改回原来的样子", en: "Change it back", ja: "元に戻す" }, CHANGED_BACK),
  ],
  [
    `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_cancel`,
    wording(
      { zh: "重新开始等这个条件", en: "Start waiting again", ja: "もう一度待つ" },
      { zh: "已重新开始等", en: "Waiting again", ja: "もう一度待っています" },
    ),
  ],
  [
    DEVICE_ACTION_CAPABILITY_REF,
    wording(
      { zh: "把设备改回去", en: "Change the device back", ja: "デバイスを元に戻す" },
      { zh: "已把设备改回去", en: "The device was changed back", ja: "デバイスを元に戻しました" },
    ),
  ],
  [
    SETTINGS_CHANGE_CAPABILITY_REF,
    wording(
      { zh: "改回原来的设置", en: "Change the setting back", ja: "設定を元に戻す" },
      { zh: "已改回原来的设置", en: "The setting was changed back", ja: "設定を元に戻しました" },
    ),
  ],
  [
    SETTINGS_UNDO_CAPABILITY_REF,
    wording(
      { zh: "再改回来", en: "Change it again", ja: "もう一度変更する" },
      { zh: "已改回来", en: "Changed again", ja: "もう一度変更しました" },
    ),
  ],
  [
    FILE_CHANGE_CAPABILITY_REF,
    wording(
      { zh: "把文件改回去", en: "Restore the file", ja: "ファイルを元に戻す" },
      { zh: "已把文件改回去", en: "The file was restored", ja: "ファイルを元に戻しました" },
    ),
  ],
  [
    SKILL_WRITE_CAPABILITY_REF,
    wording(
      {
        zh: "撤回这次对技能的改动",
        en: "Undo this skill change",
        ja: "このスキルの変更を取り消す",
      },
      {
        zh: "已撤回，技能回到这次之前的样子",
        en: "Undone. The skill is back to how it was before.",
        ja: "取り消しました。スキルはこの前の状態に戻りました。",
      },
    ),
  ],
]);

export const ACTION_TRY_UNDO_WORDING: ActionUndoWording = wording(
  { zh: "请 Himawari 试着撤回", en: "Ask Himawari to undo it", ja: "Himawari に取り消しを頼む" },
  {
    zh: "已请 Himawari 试着撤回",
    en: "Himawari was asked to undo it",
    ja: "Himawari に取り消しを頼みました",
  },
);

export function actionUndoHandlers(options: {
  readonly memory?: {
    undoSave(key: string): Promise<ActionUndoResult>;
    undoUpdate(key: string, number: number): Promise<ActionUndoResult>;
    undoForget(number: number): Promise<ActionUndoResult>;
  };
  readonly reminders?: {
    undoCreate(reminderId: string, settledAt: string): Promise<ActionUndoResult>;
    undoCancel(reminderId: string, settledAt: string): Promise<ActionUndoResult>;
  };
  readonly rules?: {
    undoCreate(key: string, settledAt: string): Promise<ActionUndoResult>;
    undoRevoke(ruleId: string, settledAt: string): Promise<ActionUndoResult>;
  };
  readonly tasks?: {
    undoSchedule(runId: string, toolCallId: string): Promise<ActionUndoResult>;
    readonly conditions: {
      undoCreate(runId: string, toolCallId: string): Promise<ActionUndoResult>;
      undoUpdate(runId: string, toolCallId: string, settledAt: string): Promise<ActionUndoResult>;
      undoCancel(id: string, settledAt: string): Promise<ActionUndoResult>;
    };
  };
  readonly devices?: {
    undoInvocation(input: {
      readonly runId: string;
      readonly toolCallId: string;
    }): Promise<ActionUndoResult>;
  };
  readonly settings?: {
    undoRecorded(input: {
      readonly runId: string;
      readonly toolCallId: string;
      readonly sessionId: string | undefined;
    }): Promise<ActionUndoResult>;
  };
  readonly skills?: {
    undo(output: unknown): Promise<ActionUndoResult>;
  };
  readonly files?: {
    undo(entry: ActionLedgerEntry, undoId: string): Promise<ActionUndoResult>;
  };
}): ReadonlyMap<string, ActionUndoHandler> {
  const handlers = new Map<string, ActionUndoHandler>();
  const { memory, reminders, rules, tasks, devices, settings, files, skills } = options;
  if (skills)
    handlers.set(SKILL_WRITE_CAPABILITY_REF, async ({ output }) => skills.undo(await output()));
  if (files)
    handlers.set(FILE_CHANGE_CAPABILITY_REF, async ({ entry }) =>
      files.undo(entry, undoEntryId(entry.id)),
    );
  if (memory) {
    handlers.set(MEMORY_SAVE_CAPABILITY_REF, async ({ entry }) =>
      memory.undoSave(`${entry.runId}:${entry.toolCallId}`),
    );
    handlers.set(MEMORY_UPDATE_CAPABILITY_REF, async ({ entry, output }) => {
      const number = memoryNumber(await output());
      return number === undefined
        ? "gone"
        : memory.undoUpdate(`${entry.runId}:${entry.toolCallId}`, number);
    });
    handlers.set(MEMORY_FORGET_CAPABILITY_REF, async ({ output }) => {
      const number = memoryNumber(await output());
      return number === undefined ? "gone" : memory.undoForget(number);
    });
  }
  if (reminders) {
    const reminder =
      (undo: (id: string, settledAt: string) => Promise<ActionUndoResult>): ActionUndoHandler =>
      async ({ entry, output }) => {
        const reminderId = field(await output(), "reminderId");
        return typeof reminderId === "string" && entry.settledAt !== null
          ? undo(reminderId, entry.settledAt)
          : "gone";
      };
    handlers.set(
      REMINDER_SET_CAPABILITY_REF,
      reminder((id, at) => reminders.undoCreate(id, at)),
    );
    handlers.set(
      REMINDER_CANCEL_CAPABILITY_REF,
      reminder((id, at) => reminders.undoCancel(id, at)),
    );
  }
  if (rules) {
    handlers.set(RULE_SET_CAPABILITY_REF, async ({ entry }) =>
      entry.settledAt === null
        ? "gone"
        : rules.undoCreate(ruleKeyFor(entry.runId, entry.toolCallId), entry.settledAt),
    );
    handlers.set(RULE_UNDO_CAPABILITY_REF, async ({ entry, output }) => {
      const ruleId = field(field(await output(), "undone"), "ruleId");
      return typeof ruleId === "string" && entry.settledAt !== null
        ? rules.undoRevoke(ruleId, entry.settledAt)
        : "gone";
    });
  }
  if (tasks) {
    handlers.set(`${SUBTHREAD_CAPABILITY_PREFIX}scheduled_task_create`, async ({ entry }) =>
      tasks.undoSchedule(entry.runId, entry.toolCallId),
    );
    handlers.set(`${SUBTHREAD_CAPABILITY_PREFIX}condition_task_create`, async ({ entry }) =>
      tasks.conditions.undoCreate(entry.runId, entry.toolCallId),
    );
    handlers.set(`${SUBTHREAD_CAPABILITY_PREFIX}condition_task_update`, async ({ entry }) =>
      entry.settledAt === null
        ? "gone"
        : tasks.conditions.undoUpdate(entry.runId, entry.toolCallId, entry.settledAt),
    );
    handlers.set(
      `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_cancel`,
      async ({ entry, output }) => {
        const id = field(await output(), "task");
        return typeof id === "string" && entry.settledAt !== null
          ? tasks.conditions.undoCancel(id, entry.settledAt)
          : "gone";
      },
    );
  }
  if (devices) {
    handlers.set(DEVICE_ACTION_CAPABILITY_REF, async ({ entry }) =>
      devices.undoInvocation({ runId: entry.runId, toolCallId: entry.toolCallId }),
    );
  }
  if (settings) {
    const setting: ActionUndoHandler = async ({ entry, sessionId }) =>
      settings.undoRecorded({ runId: entry.runId, toolCallId: entry.toolCallId, sessionId });
    handlers.set(SETTINGS_CHANGE_CAPABILITY_REF, setting);
    handlers.set(SETTINGS_UNDO_CAPABILITY_REF, setting);
  }
  for (const capabilityRef of handlers.keys())
    if (!ACTION_UNDO_WORDING.has(capabilityRef))
      throw new Error(`撤回登记表里 ${capabilityRef} 没写按钮文字`);
  return handlers;
}
