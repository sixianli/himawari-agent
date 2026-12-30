import type { ActionLedgerEntry, OwedStatus } from "@himawari-agent/application";
import { APP_ACTION_CAPABILITY_REF } from "./production-app-tools.js";
import { BROWSER_CAPABILITY_REF } from "./production-browser-tools.js";
import { FILE_CHANGE_CAPABILITY_REF } from "./production-file-changes.js";
import { MAIL_SEND_CAPABILITY_REF } from "./production-mail-send.js";
import type { MemoryWriteAction } from "./production-memory-write.js";
import {
  MEMORY_FORGET_CAPABILITY_REF,
  MEMORY_IMPORT_CAPABILITY_REF,
  MEMORY_SAVE_CAPABILITY_REF,
  MEMORY_UPDATE_CAPABILITY_REF,
} from "./production-memory-write.js";
import {
  OWED_RECORD_CAPABILITY_REF,
  OWED_UPDATE_CAPABILITY_REF,
  type OwedSaid,
  type OwedState,
} from "./production-owed.js";
import { DEVICE_ACTION_CAPABILITY_REF } from "./production-perception-tools.js";
import { PHONE_CALL_PLACE_CAPABILITY_REF } from "./production-phone-call-tool.js";
import {
  REMINDER_CANCEL_CAPABILITY_REF,
  REMINDER_SET_CAPABILITY_REF,
} from "./production-reminder-writer.js";
import {
  SETTINGS_CHANGE_CAPABILITY_REF,
  SETTINGS_UNDO_CAPABILITY_REF,
} from "./production-settings-tools.js";
import { SKILL_WRITE_CAPABILITY_REF } from "./production-skill-writer.js";
import { SOUL_UPDATE_CAPABILITY_REF } from "./production-soul-writer.js";
import { SUBTHREAD_CAPABILITY_PREFIX } from "./production-subthreads.js";
import { PROJECT_MERGE_CAPABILITY_REF } from "./project-merge-entry.js";

export type Wording = Readonly<{ zh: string; en: string; ja: string }>;

export interface ActionFact {
  readonly label: Wording;
  readonly value: Wording | null;
  readonly at: string | null;
}

export interface ActionOpen {
  readonly screen: "timer";
  readonly id: string;
}

export interface ActionThing {
  readonly text: Wording;
  readonly before: Wording | null;
  readonly facts: readonly ActionFact[];
  readonly live: boolean | null;
  readonly open: ActionOpen | null;
  readonly about: string | null;
}

export type ActionThingReader = (
  entry: ActionLedgerEntry,
  output: () => Promise<unknown>,
) => Promise<ActionThing | undefined>;

const same = (text: string): Wording => ({ zh: text, en: text, ja: text });

const SCHEDULED = `${SUBTHREAD_CAPABILITY_PREFIX}scheduled_task_create`;
const CONDITION_CREATE = `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_create`;
const CONDITION_UPDATE = `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_update`;
const CONDITION_CANCEL = `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_cancel`;

export const ACTION_THING_NAMES: ReadonlyMap<string, Wording> = new Map([
  [MEMORY_SAVE_CAPABILITY_REF, { zh: "新记忆", en: "New memory", ja: "新しい記憶" }],
  [MEMORY_UPDATE_CAPABILITY_REF, { zh: "改了的记忆", en: "Changed memory", ja: "変更した記憶" }],
  [
    MEMORY_FORGET_CAPABILITY_REF,
    { zh: "作废的记忆", en: "Forgotten memory", ja: "無効にした記憶" },
  ],
  [
    MEMORY_IMPORT_CAPABILITY_REF,
    { zh: "从文件存下的记忆", en: "Memories from a file", ja: "ファイルから保存した記憶" },
  ],
  [REMINDER_SET_CAPABILITY_REF, { zh: "提醒", en: "Reminder", ja: "リマインダー" }],
  [
    REMINDER_CANCEL_CAPABILITY_REF,
    { zh: "取消的提醒", en: "Canceled reminder", ja: "取り消したリマインダー" },
  ],
  [SCHEDULED, { zh: "定时任务", en: "Scheduled task", ja: "定期タスク" }],
  [CONDITION_CREATE, { zh: "条件任务", en: "Conditional task", ja: "条件付きタスク" }],
  [
    CONDITION_UPDATE,
    { zh: "改了的条件任务", en: "Changed conditional task", ja: "変更した条件付きタスク" },
  ],
  [
    CONDITION_CANCEL,
    { zh: "停掉的条件任务", en: "Stopped conditional task", ja: "止めた条件付きタスク" },
  ],
  [DEVICE_ACTION_CAPABILITY_REF, { zh: "设备操作", en: "Device action", ja: "デバイス操作" }],
  [APP_ACTION_CAPABILITY_REF, { zh: "应用操作", en: "App action", ja: "アプリ操作" }],
  [SETTINGS_CHANGE_CAPABILITY_REF, { zh: "改了的设置", en: "Changed setting", ja: "変更した設定" }],
  [
    SETTINGS_UNDO_CAPABILITY_REF,
    { zh: "改回的设置", en: "Restored setting", ja: "元に戻した設定" },
  ],
  [
    OWED_RECORD_CAPABILITY_REF,
    { zh: "还没办成，先记着", en: "Not done yet, noted", ja: "まだできていないので記録" },
  ],
  [
    OWED_UPDATE_CAPABILITY_REF,
    {
      zh: "改了的欠着的事",
      en: "Changed owed item",
      ja: "変更した「まだできていないこと」",
    },
  ],
  [MAIL_SEND_CAPABILITY_REF, { zh: "发出的邮件", en: "Sent email", ja: "送信したメール" }],
  [PHONE_CALL_PLACE_CAPABILITY_REF, { zh: "打的电话", en: "Phone call", ja: "かけた電話" }],
  [BROWSER_CAPABILITY_REF, { zh: "网页操作", en: "Web action", ja: "Web 操作" }],
  [SOUL_UPDATE_CAPABILITY_REF, { zh: "Soul", en: "Soul", ja: "Soul" }],
  [SKILL_WRITE_CAPABILITY_REF, { zh: "技能", en: "Skill", ja: "スキル" }],
  [FILE_CHANGE_CAPABILITY_REF, { zh: "文件", en: "File", ja: "ファイル" }],
  [PROJECT_MERGE_CAPABILITY_REF, { zh: "合进去的改动", en: "Merged change", ja: "取り込んだ変更" }],
]);

export const ACTION_REMOVES_THING: ReadonlySet<string> = new Set([
  MEMORY_FORGET_CAPABILITY_REF,
  REMINDER_CANCEL_CAPABILITY_REF,
  CONDITION_CANCEL,
]);

const FACT = {
  stored: { zh: "存下", en: "Saved", ja: "保存" },
  remindAt: { zh: "提醒时间", en: "Reminds you", ja: "通知日時" },
  dueAt: { zh: "事情时间", en: "Happens", ja: "予定日時" },
  repeat: { zh: "重复", en: "Repeats", ja: "繰り返し" },
  yearly: { zh: "每年", en: "Every year", ja: "毎年" },
  schedule: { zh: "什么时候跑", en: "Runs", ja: "実行" },
  next: { zh: "下次", en: "Next", ja: "次回" },
  condition: { zh: "等什么", en: "Waits for", ja: "条件" },
  action: { zh: "到时做什么", en: "Then", ja: "そのとき" },
  until: { zh: "等到", en: "Until", ja: "期限" },
  before: { zh: "原来", en: "Before", ja: "変更前" },
  after: { zh: "改成", en: "Now", ja: "変更後" },
  usedWhen: { zh: "什么时候用", en: "Used for", ja: "使う場面" },
  version: { zh: "版本", en: "Version", ja: "バージョン" },
  removed: { zh: "删掉了", en: "Removed", ja: "削除しました" },
  bundled: { zh: "自带的那份", en: "The built-in one", ja: "標準のもの" },
  state: { zh: "状态", en: "Status", ja: "状態" },
  switchedOff: { zh: "已停用", en: "Turned off", ja: "オフ" },
  on: { zh: "开", en: "On", ja: "オン" },
  off: { zh: "关", en: "Off", ja: "オフ" },
  missing: { zh: "缺的本事", en: "Missing ability", ja: "足りない能力" },
  said: { zh: "你说过", en: "You said", ja: "あなたの言葉" },
  notDone: { zh: "没办成是因为", en: "Not done because", ja: "できなかった理由" },
  onceAble: { zh: "有了以后", en: "Once it can", ja: "できるようになったら" },
  asksFirst: {
    zh: "先来问你还要不要，不会自己动手",
    en: "It asks if you still want this; it won't act on its own",
    ja: "まだ必要かを先に聞きます。勝手には進めません",
  },
  progress: { zh: "做到哪了", en: "Got as far as", ja: "進み具合" },
  why: { zh: "为什么", en: "Why", ja: "理由" },
} as const satisfies Record<string, Wording>;

const versionWords = (version: number): Wording => ({
  zh: `第 ${version} 版`,
  en: String(version),
  ja: `第 ${version} 版`,
});

const OWED_STATUS: Readonly<Record<OwedStatus, Wording>> = {
  owed: { zh: "欠着", en: "Still owed", ja: "まだできていません" },
  asked: { zh: "能办了", en: "Ready", ja: "できるようになりました" },
  doing: { zh: "在办", en: "In progress", ja: "対応中" },
  done: { zh: "办成了", en: "Done", ja: "できました" },
  dropped: { zh: "不要了", en: "Dropped", ja: "不要" },
  outdated: { zh: "过时了", en: "Out of date", ja: "時期を過ぎました" },
};

function saidOn({ day, text }: OwedSaid): Wording {
  const [, month, date] = day.split("-").map(Number);
  return {
    zh: `${month} 月 ${date} 日“${text}”`,
    en: `${day}: “${text}”`,
    ja: `${month}月${date}日「${text}」`,
  };
}

function lacks(missing: string): Wording {
  return {
    zh: `我还缺一样本事：${missing}`,
    en: `It still lacks one ability: ${missing}`,
    ja: `まだ足りない能力：${missing}`,
  };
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

function settingValue(value: unknown): Wording {
  if (value === true) return FACT.on;
  if (value === false) return FACT.off;
  if (typeof value === "string" || typeof value === "number") return same(String(value));
  return same(JSON.stringify(value) ?? "");
}

function settingFacts(values: Readonly<Record<string, unknown>>, label: Wording): ActionFact[] {
  const keys = Object.keys(values);
  return keys.map((key) => {
    const value = settingValue(values[key]);
    return {
      label,
      value:
        keys.length === 1
          ? value
          : { zh: `${key}：${value.zh}`, en: `${key}: ${value.en}`, ja: `${key}：${value.ja}` },
      at: null,
    };
  });
}

export function actionThingReaders(options: {
  readonly memory?: {
    describe(
      action: MemoryWriteAction,
      key: string,
      number: number | undefined,
    ): Promise<
      | { readonly text: string; readonly before: string | null; readonly memoryId: string }
      | undefined
    >;
  };
  readonly memoryImports?: {
    describeBatch(
      batchId: string,
    ): Promise<{ readonly fileName: string; readonly itemCount: number } | undefined>;
  };
  readonly reminders?: {
    describeAction(reminderId: string): Promise<
      | {
          readonly text: string;
          readonly dueAt: string;
          readonly remindAt: string;
          readonly repeat: "none" | "yearly";
          readonly live: boolean;
        }
      | undefined
    >;
  };
  readonly tasks?: {
    describeScheduled(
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
    >;
    readonly conditions: {
      describeAction(input: {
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
      >;
    };
  };
  readonly skills?: {
    describeAction(output: unknown): Promise<
      | {
          readonly title: string;
          readonly description: string;
          readonly version: number | null;
          readonly enabled: boolean;
          readonly live: boolean;
        }
      | undefined
    >;
  };
  readonly soul?: {
    describeAction(output: unknown): Promise<
      | {
          readonly version: number;
          readonly before: string | null;
          readonly after: string | null;
          readonly live: boolean;
        }
      | undefined
    >;
  };
  readonly settings?: {
    describeRecorded(input: { readonly runId: string; readonly toolCallId: string }): Promise<
      | {
          readonly name: Wording;
          readonly values: Readonly<Record<string, unknown>>;
          readonly before: Readonly<Record<string, unknown>>;
          readonly ability:
            | { readonly name: Wording; readonly before: Wording; readonly after: Wording }
            | undefined;
        }
      | undefined
    >;
  };
  readonly owed?: {
    describeAction(input: { readonly runId: string; readonly toolCallId: string }): Promise<
      | {
          readonly now: OwedState;
          readonly before: OwedState | null;
          readonly said: OwedSaid | null;
        }
      | undefined
    >;
  };
}): ReadonlyMap<string, ActionThingReader> {
  const readers = new Map<string, ActionThingReader>();
  const { memory, memoryImports, reminders, tasks, settings, skills, soul, owed } = options;
  if (memory) {
    const remembered =
      (action: MemoryWriteAction): ActionThingReader =>
      async (entry, output) => {
        const number = action === "save" ? undefined : memoryNumber(await output());
        if (action !== "save" && number === undefined) return undefined;
        const found = await memory.describe(action, `${entry.runId}:${entry.toolCallId}`, number);
        return found
          ? {
              text: same(found.text),
              before: found.before === null ? null : same(found.before),
              facts: [],
              live: null,
              open: null,
              about: found.memoryId,
            }
          : undefined;
      };
    readers.set(MEMORY_SAVE_CAPABILITY_REF, remembered("save"));
    readers.set(MEMORY_UPDATE_CAPABILITY_REF, remembered("update"));
    readers.set(MEMORY_FORGET_CAPABILITY_REF, remembered("forget"));
  }
  if (memoryImports)
    readers.set(MEMORY_IMPORT_CAPABILITY_REF, async (_entry, output) => {
      const batchId = field(await output(), "batch");
      if (typeof batchId !== "string") return undefined;
      const found = await memoryImports.describeBatch(batchId);
      if (!found) return undefined;
      const count = String(found.itemCount);
      return {
        text: same(found.fileName),
        before: null,
        facts: [
          {
            label: FACT.stored,
            value: { zh: `${count} 条`, en: `${count} memories`, ja: `${count} 件` },
            at: null,
          },
        ],
        live: null,
        open: null,
        about: null,
      };
    });
  if (reminders) {
    const reminder: ActionThingReader = async (_entry, output) => {
      const reminderId = field(await output(), "reminderId");
      if (typeof reminderId !== "string") return undefined;
      const found = await reminders.describeAction(reminderId);
      if (!found) return undefined;
      const facts: ActionFact[] = [{ label: FACT.remindAt, value: null, at: found.remindAt }];
      if (found.remindAt !== found.dueAt)
        facts.push({ label: FACT.dueAt, value: null, at: found.dueAt });
      if (found.repeat === "yearly")
        facts.push({ label: FACT.repeat, value: FACT.yearly, at: null });
      return {
        text: same(found.text),
        before: null,
        facts,
        live: found.live,
        open: { screen: "timer", id: reminderId },
        about: reminderId,
      };
    };
    readers.set(REMINDER_SET_CAPABILITY_REF, reminder);
    readers.set(REMINDER_CANCEL_CAPABILITY_REF, reminder);
  }
  if (tasks) {
    readers.set(SCHEDULED, async (entry) => {
      const found = await tasks.describeScheduled(entry.runId, entry.toolCallId);
      if (!found || found.task.length === 0) return undefined;
      const facts: ActionFact[] = [{ label: FACT.schedule, value: same(found.schedule), at: null }];
      if (found.nextAt !== null) facts.push({ label: FACT.next, value: null, at: found.nextAt });
      return {
        text: same(found.title ? `${found.title}\n${found.task}` : found.task),
        before: null,
        facts,
        live: found.live,
        open: { screen: "timer", id: found.id },
        about: found.id,
      };
    });
    const condition =
      (action: "create" | "update" | "cancel"): ActionThingReader =>
      async (entry, output) => {
        const task = action === "cancel" ? field(await output(), "task") : undefined;
        const found = await tasks.conditions.describeAction({
          action,
          runId: entry.runId,
          toolCallId: entry.toolCallId,
          ...(typeof task === "string" ? { task } : {}),
        });
        if (!found) return undefined;
        const facts: ActionFact[] = [
          { label: FACT.condition, value: same(found.condition), at: null },
          { label: FACT.action, value: same(found.action), at: null },
        ];
        if (found.expiresAt !== null)
          facts.push({ label: FACT.until, value: null, at: found.expiresAt });
        return {
          text: same(found.title),
          before: found.before === null ? null : same(found.before),
          facts,
          live: found.live,
          open: { screen: "timer", id: found.id },
          about: found.id,
        };
      };
    readers.set(CONDITION_CREATE, condition("create"));
    readers.set(CONDITION_UPDATE, condition("update"));
    readers.set(CONDITION_CANCEL, condition("cancel"));
  }
  if (owed) {
    const thing: ActionThingReader = async (entry) => {
      const found = await owed.describeAction({
        runId: entry.runId,
        toolCallId: entry.toolCallId,
      });
      if (!found) return undefined;
      const { now, before, said } = found;
      if (entry.capabilityRef === OWED_RECORD_CAPABILITY_REF)
        return {
          text: same(now.what),
          before: null,
          facts: [
            ...(said ? [{ label: FACT.said, value: saidOn(said), at: null }] : []),
            { label: FACT.notDone, value: lacks(now.missing), at: null },
            { label: FACT.onceAble, value: FACT.asksFirst, at: null },
          ],
          live: null,
          open: null,
          about: null,
        };
      const facts: ActionFact[] = [];
      if (before && before.status !== now.status)
        facts.push(
          { label: FACT.before, value: OWED_STATUS[before.status], at: null },
          { label: FACT.after, value: OWED_STATUS[now.status], at: null },
        );
      if (now.note !== null && now.note !== before?.note)
        facts.push({ label: FACT.why, value: same(now.note), at: null });
      facts.push(
        { label: FACT.missing, value: same(now.missing), at: null },
        { label: FACT.progress, value: same(now.progress), at: null },
      );
      return {
        text: same(now.what),
        before: before && before.what !== now.what ? same(before.what) : null,
        facts,
        live: null,
        open: null,
        about: null,
      };
    };
    readers.set(OWED_RECORD_CAPABILITY_REF, thing);
    readers.set(OWED_UPDATE_CAPABILITY_REF, thing);
  }
  if (settings) {
    const setting: ActionThingReader = async (entry) => {
      const found = await settings.describeRecorded({
        runId: entry.runId,
        toolCallId: entry.toolCallId,
      });
      if (!found) return undefined;
      const { ability } = found;
      return {
        text: ability?.name ?? found.name,
        before: null,
        facts: ability
          ? [
              { label: FACT.before, value: ability.before, at: null },
              { label: FACT.after, value: ability.after, at: null },
            ]
          : [...settingFacts(found.before, FACT.before), ...settingFacts(found.values, FACT.after)],
        live: null,
        open: null,
        about: null,
      };
    };
    readers.set(SETTINGS_CHANGE_CAPABILITY_REF, setting);
    readers.set(SETTINGS_UNDO_CAPABILITY_REF, setting);
  }
  if (soul)
    readers.set(SOUL_UPDATE_CAPABILITY_REF, async (_entry, output) => {
      const found = await soul.describeAction(await output());
      if (!found) return undefined;
      const { version, before, after, live } = found;
      return {
        text: after === null ? FACT.removed : same(after),
        before: before === null ? null : same(before),
        facts: [{ label: FACT.version, value: versionWords(version), at: null }],
        live,
        open: null,
        about: null,
      };
    });
  if (skills)
    readers.set(SKILL_WRITE_CAPABILITY_REF, async (_entry, output) => {
      const found = await skills.describeAction(await output());
      if (!found) return undefined;
      const { version } = found;
      return {
        text: same(found.title),
        before: null,
        facts: [
          { label: FACT.usedWhen, value: same(found.description), at: null },
          {
            label: FACT.version,
            value: version === null ? FACT.bundled : versionWords(version),
            at: null,
          },
          ...(found.enabled ? [] : [{ label: FACT.state, value: FACT.switchedOff, at: null }]),
        ],
        live: found.live,
        open: null,
        about: null,
      };
    });
  return readers;
}
