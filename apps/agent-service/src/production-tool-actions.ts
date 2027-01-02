import path from "node:path";
import {
  type CapabilityAuthorizationFacts,
  type DataClassification,
  DEVICE_ACTION_REGISTRY,
  type JsonObject,
  type RunPolicyConfiguration,
  type ToolActionLocale,
  ToolActionRegistry,
  type ToolActionRow,
  validateDeviceActionArguments,
} from "@himawari-agent/application";
import { DATA_CLASSIFICATIONS, findChatSetting } from "@himawari-agent/gateway-contracts";
import { ONE_TAP_UNDO_CAPABILITY_REFS } from "./action-undo.js";
import { APP_ACTION_CAPABILITY_REF } from "./production-app-tools.js";
import { APPROVAL_WITHDRAW_CAPABILITY_REF } from "./production-approval-withdraw.js";
import { BROWSER_CAPABILITY_REF } from "./production-browser-tools.js";
import { CHAT_DELETION_OFFER_CAPABILITY_REF } from "./production-chat-deletion-offer.js";
import {
  END_CALL_CAPABILITY_REF,
  OWNER_TELL_CAPABILITY_REF,
  REPLY_SKIP_CAPABILITY_REF,
  RUNTIME_CONTEXT_EXECUTOR,
  TOOL_RESULT_RECALL_CAPABILITY_REF,
  TOOL_SEARCH_CAPABILITY_REF,
} from "./production-context-recall.js";
import {
  CONVERSATION_OPEN_CAPABILITY_REF,
  CONVERSATION_SEARCH_CAPABILITY_REF,
} from "./production-conversation-tools.js";
import { FILE_APPLY_CAPABILITY_REF } from "./production-file-changes.js";
import { MAIL_READ_CAPABILITY_REF } from "./production-mail-read.js";
import { MAIL_SEND_CAPABILITY_REF } from "./production-mail-send.js";
import { MANAGED_TASK_ACTIONS } from "./production-managed-tasks.js";
import { MEMORY_OPEN_CAPABILITY_REF } from "./production-memory-open.js";
import { MEMORY_RECALL_CAPABILITY_REF } from "./production-memory-recall.js";
import {
  MEMORY_FORGET_CAPABILITY_REF,
  MEMORY_IMPORT_CAPABILITY_REF,
  MEMORY_SAVE_CAPABILITY_REF,
  MEMORY_UPDATE_CAPABILITY_REF,
} from "./production-memory-write.js";
import { OFFER_OPTIONS_CAPABILITY_REF } from "./production-message-options.js";
import { MISSED_RECORD_CAPABILITY_REF } from "./production-missed-records.js";
import { ONLINE_CAPABILITY_REF } from "./production-online-work.js";
import {
  ABILITY_LIST_CAPABILITY_REF,
  OWED_RECORD_CAPABILITY_REF,
  OWED_REVIEW_DONE_CAPABILITY_REF,
  OWED_UPDATE_CAPABILITY_REF,
} from "./production-owed.js";
import { PASSWORD_ASK_CAPABILITY_REF } from "./production-password-asks.js";
import {
  DEVICE_ACTION_CAPABILITY_REF,
  PERCEPTION_READ_CAPABILITY_REF,
} from "./production-perception-tools.js";
import {
  PHONE_CALL_PLACE_CAPABILITY_REF,
  PHONE_CALL_STOP_CAPABILITY_REF,
} from "./production-phone-call-tool.js";
import { PROJECT_CAPABILITY_REF } from "./production-project-work.js";
import { RECORD_PROPOSAL_OUTCOME_CAPABILITY_REF } from "./production-proposals.js";
import {
  REMINDER_CANCEL_CAPABILITY_REF,
  REMINDER_LIST_CAPABILITY_REF,
  REMINDER_SET_CAPABILITY_REF,
} from "./production-reminder-writer.js";
import { REVIEW_CAPABILITY_REF } from "./production-reviews.js";
import {
  SETTINGS_CHANGE_CAPABILITY_REF,
  SETTINGS_LIST_CAPABILITY_REF,
  SETTINGS_UNDO_CAPABILITY_REF,
} from "./production-settings-tools.js";
import { SKILL_WRITE_CAPABILITY_REF } from "./production-skill-writer.js";
import { SKILL_CAPABILITY_REF } from "./production-skills.js";
import { SOUL_PROPOSE_CAPABILITY_REF } from "./production-soul-proposals.js";
import { SOUL_UPDATE_CAPABILITY_REF } from "./production-soul-writer.js";
import { SUBTHREAD_CAPABILITY_PREFIX } from "./production-subthreads.js";
import { TELL_OWNER_CAPABILITY_REF } from "./production-tell-owner.js";
import { THREAD_TASK_CAPABILITY_PREFIX } from "./production-thread-tasks.js";
import {
  RECOVERY_WAIT_CANCEL_CAPABILITY_REF,
  RECOVERY_WAIT_CREATE_CAPABILITY_REF,
} from "./production-tool-recovery.js";
import {
  ACCEPTANCE_REPORT_CAPABILITY_REF,
  TRIAL_WORK_CAPABILITY_REF,
} from "./production-trial-checks.js";
import { VAULT_LIST_CAPABILITY_REF } from "./production-vault-tools.js";
import {
  VIEW_CLOSE_CAPABILITY_REF,
  VIEW_KEEP_CAPABILITY_REF,
  VIEW_LOOK_CAPABILITY_REF,
} from "./production-view-look.js";
import {
  SKILL_CHOICE_CAPABILITY_REF,
  SKILL_DESCRIPTION_CAPABILITY_REF,
} from "./skill-reading-test.js";
import { SKILL_TRIAL_PLAN_CAPABILITY_REF } from "./skill-trial-planner.js";

export const BUILT_IN_CAPABILITY_VERSION = "1.0.0";
export const WEB_SEND_CAPABILITY_REF = "web.send";

const ALL_CLASSIFICATIONS: readonly DataClassification[] = Object.freeze([...DATA_CLASSIFICATIONS]);

type Wording = Readonly<Record<ToolActionLocale, string>>;

const DETAIL_LIMIT = 120;

function clip(value: unknown): string {
  const text = typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
  return text.length > DETAIL_LIMIT ? `${text.slice(0, DETAIL_LIMIT)}…` : text;
}

const SKILL_WRITE_WORDING: Readonly<Record<string, Wording>> = {
  create: { zh: "存技能", en: "Save a skill", ja: "スキルを保存" },
  propose: {
    zh: "存自己总结的技能",
    en: "Save a skill of her own",
    ja: "自分でまとめたスキルを保存",
  },
  change: { zh: "改技能", en: "Change a skill", ja: "スキルを変更" },
  disable: { zh: "停用技能", en: "Turn a skill off", ja: "スキルを無効化" },
  enable: { zh: "启用技能", en: "Turn a skill on", ja: "スキルを有効化" },
  restore: { zh: "换回技能的旧版本", en: "Restore a skill version", ja: "スキルの版を戻す" },
};

export function skillTrialRow(row: ToolActionRow): ToolActionRow {
  return { ...row, undo: "not_listed" };
}

const skillWriteDetail: ToolActionRow["detail"] = (input, locale) => {
  const wording = SKILL_WRITE_WORDING[String(input["action"])] ?? {
    zh: "写技能",
    en: "Write a skill",
    ja: "スキルを書く",
  };
  return detail(wording, input["title"] === undefined ? "name" : "title")(input, locale);
};

export const SPOKEN_ARGUMENTS = [
  "about",
  "command",
  "name",
  "note",
  "objective",
  "path",
  "pattern",
  "project",
  "publish_what",
  "purpose",
  "query",
  "question",
  "reason",
  "shop",
  "subject",
  "task",
  "text",
  "title",
  "url",
  "what",
] as const;

const deviceDetail: ToolActionRow["detail"] = (input, locale) => {
  const { action, arguments: given } = input;
  const wording = { zh: "让设备做一件事", en: "Ask a device to act", ja: "デバイスに操作を依頼" };
  const registration = typeof action === "string" ? DEVICE_ACTION_REGISTRY.get(action) : undefined;
  if (!registration) return wording[locale];
  const shown = locale === "zh" ? "zh-CN" : locale;
  if (registration.target !== null) return registration.title[shown];
  const known = validateDeviceActionArguments(
    registration.parameters,
    (typeof given === "object" && given !== null && !Array.isArray(given)
      ? given
      : {}) as JsonObject,
  );
  return known
    ? clip(registration.detail(known, { target: null, localTime: String })[shown])
    : registration.title[shown];
};

function settingDetail(wording: Wording): ToolActionRow["detail"] {
  return (input, locale) => {
    const { setting } = input;
    const name = typeof setting === "string" ? findChatSetting(setting)?.row.name[locale] : "";
    return name ? `${wording[locale]}: ${name}` : wording[locale];
  };
}

function detail(
  wording: Wording,
  field?: (typeof SPOKEN_ARGUMENTS)[number],
): ToolActionRow["detail"] {
  return (input: JsonObject, locale: ToolActionLocale) => {
    const value = field === undefined ? "" : clip(input[field]);
    return value.length === 0 ? wording[locale] : `${wording[locale]}: ${value}`;
  };
}

const MAIL_WORDING: Wording = { zh: "发邮件", en: "Send an email", ja: "メールを送る" };

const MAIL_TO: Readonly<Record<ToolActionLocale, (names: string) => string>> = {
  zh: (names) => `发邮件给 ${names}`,
  en: (names) => `${MAIL_WORDING.en} to ${names}`,
  ja: (names) => `${names} に${MAIL_WORDING.ja}`,
};

const mailDetail: ToolActionRow["detail"] = (input, locale) => {
  const to = clip(
    (Array.isArray(input["to"]) ? input["to"] : [])
      .filter((address) => typeof address === "string")
      .join(", "),
  );
  return detail({ ...MAIL_WORDING, ...(to ? { [locale]: MAIL_TO[locale](to) } : {}) }, "subject")(
    input,
    locale,
  );
};

const REMINDER_DUE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?$/u;

const ZONES: ReadonlySet<string> = new Set(Intl.supportedValuesOf("timeZone"));

const REMINDER_WORDING = {
  create: { zh: "建提醒", en: "Set reminder", ja: "リマインダーを作成" },
  date: {
    zh: (month: number, day: number) => `${month}月${day}日`,
    en: (month: number, day: number) => `${month}/${day}`,
    ja: (month: number, day: number) => `${month}月${day}日`,
  },
  before: {
    zh: (minutes: number) => `提前 ${minutes} 分钟`,
    en: (minutes: number) => `${minutes} min early`,
    ja: (minutes: number) => `${minutes}分前`,
  },
  yearly: { zh: "每年", en: "every year", ja: "毎年" },
} as const;

function zoneName(value: unknown, locale: ToolActionLocale): string {
  if (typeof value !== "string" || !ZONES.has(value)) return "";
  const parts = new Intl.DateTimeFormat(locale, {
    timeZone: value,
    timeZoneName: "longGeneric",
  }).formatToParts(0);
  return parts.find(({ type }) => type === "timeZoneName")?.value ?? "";
}

const reminderDetail: ToolActionRow["detail"] = (input, locale) => {
  const due = REMINDER_DUE.exec(typeof input["due"] === "string" ? input["due"].trim() : "");
  const before = input["remindBefore"];
  const zone = zoneName(input["timeZone"], locale);
  const when = due
    ? [
        ...(input["repeat"] === "yearly" ? [REMINDER_WORDING.yearly[locale]] : []),
        REMINDER_WORDING.date[locale](Number(due[2]), Number(due[3])),
        ...(zone ? [zone] : []),
        ...(due[4] ? [due[4]] : []),
        ...(typeof before === "number" && before > 0
          ? [REMINDER_WORDING.before[locale](before)]
          : []),
      ].join(" ")
    : "";
  const what = clip(input["text"]);
  const heading = [REMINDER_WORDING.create[locale], when].filter(Boolean).join(" ");
  return what.length === 0 ? heading : `${heading}: ${what}`;
};

const READ_DEFAULTS = {
  actionKind: "READ",
  reversible: true,
  sideEffect: "none",
  disclosure: "none",
  ownerPresenceRequired: false,
  standingRuleChange: false,
  mayFollowExternalContent: true,
} as const;

const OWNER_WRITE_DEFAULTS = {
  family: "builtin",
  actionKind: "CREATE_OR_UPDATE",
  reversible: true,
  sideEffect: "reversible",
  disclosure: "none",
  ownerPresenceRequired: false,
  resultOrigin: "owner_data",
  mayFollowExternalContent: true,
  authorization: "owner_scope",
  executor: "owner_scoped",
  deduplication: "run_and_tool_call",
} as const;

const TRIAL_ANSWER_DEFAULTS = {
  ...OWNER_WRITE_DEFAULTS,
  undo: "not_listed",
  himawariSideOnly: true,
  ownThreadOnly: true,
  operation: "record",
  targetType: "himawari-trial",
  standingRuleChange: false,
} as const;

const GOVERNED_DEFAULTS = {
  capabilityRef: null,
  disclosure: "named_recipients",
  ownerPresenceRequired: false,
  standingRuleChange: false,
  mayFollowExternalContent: true,
  authorization: "governed_workflow",
} as const;

function codingRead(tool: "read" | "ls" | "find" | "grep", wording: Wording): ToolActionRow {
  return {
    ...GOVERNED_DEFAULTS,
    tool,
    family: "coding",
    operation: tool,
    actionKind: "READ",
    reversible: true,
    sideEffect: "none",
    targetType: "workspace-file",
    resultOrigin: "workspace",
    executor: "coding_workflow",
    deduplication: "coding_intent",
    detail: detail(wording, tool === "read" ? "path" : tool === "ls" ? "path" : "pattern"),
  };
}

function codingWrite(tool: "write" | "edit", wording: Wording): ToolActionRow {
  return {
    ...GOVERNED_DEFAULTS,
    tool,
    family: "coding",
    operation: tool,
    actionKind: "CREATE_OR_UPDATE",
    reversible: true,
    sideEffect: "reversible",
    undo: "not_listed",
    targetType: "workspace-file",
    resultOrigin: "owner_data",
    executor: "coding_workflow",
    deduplication: "coding_intent",
    detail: detail(wording, "path"),
  };
}

function taskManagement(action: (typeof MANAGED_TASK_ACTIONS)[number]): ToolActionRow {
  const wording: Readonly<Record<(typeof MANAGED_TASK_ACTIONS)[number], Wording>> = {
    status: { zh: "查看任务状态", en: "Check task status", ja: "タスクの状態を確認" },
    output: { zh: "读取任务输出", en: "Read task output", ja: "タスクの出力を読む" },
    cancel: { zh: "停止任务", en: "Stop task", ja: "タスクを停止" },
  };
  return {
    ...GOVERNED_DEFAULTS,
    tool: `background_task_${action}`,
    family: "task_management",
    capabilityRef: `execution.task.${action}`,
    operation: action,
    actionKind: action === "cancel" ? "CREATE_OR_UPDATE" : "READ",
    reversible: action !== "cancel",
    sideEffect: action === "cancel" ? "irreversible" : "none",
    ...(action === "cancel" ? { undo: "not_listed" as const } : {}),
    disclosure: "none",
    targetType: "managed-task",
    resultOrigin: action === "cancel" ? "owner_data" : "external",
    ...(action === "cancel" ? { authorization: "owner_scope" as const } : {}),
    executor: "managed_tasks",
    deduplication: "task_resource_authority",
    detail: detail(wording[action]),
  };
}

export const PRODUCTION_TOOL_ACTION_ROWS: readonly ToolActionRow[] = Object.freeze([
  codingRead("read", { zh: "读文件", en: "Read file", ja: "ファイルを読む" }),
  codingRead("ls", { zh: "列目录", en: "List folder", ja: "フォルダを一覧" }),
  codingRead("find", { zh: "找文件", en: "Find files", ja: "ファイルを探す" }),
  codingRead("grep", { zh: "搜文件内容", en: "Search file contents", ja: "ファイル内を検索" }),
  codingWrite("write", { zh: "写文件", en: "Write file", ja: "ファイルを書く" }),
  codingWrite("edit", { zh: "改文件", en: "Edit file", ja: "ファイルを編集" }),
  {
    ...GOVERNED_DEFAULTS,
    tool: "bash",
    undo: "not_listed",
    family: "coding",
    operation: "bash",
    actionKind: "INSTALL_OR_EXECUTE_CODE",
    reversible: false,
    sideEffect: "irreversible",
    targetType: "workspace-command",
    resultOrigin: "workspace",
    executor: "coding_workflow",
    deduplication: "coding_intent",
    detail: detail({ zh: "运行命令", en: "Run command", ja: "コマンドを実行" }, "command"),
  },
  {
    ...GOVERNED_DEFAULTS,
    tool: "web_search",
    family: "web",
    operation: "web_search",
    actionKind: "READ",
    reversible: true,
    sideEffect: "none",
    targetType: "web",
    resultOrigin: "external",
    executor: "coding_workflow",
    deduplication: "coding_intent",
    detail: detail({ zh: "联网搜索", en: "Web search", ja: "ウェブ検索" }, "query"),
  },
  {
    ...GOVERNED_DEFAULTS,
    tool: "web_fetch",
    family: "web",
    operation: "web_fetch",
    actionKind: "READ",
    reversible: true,
    sideEffect: "none",
    targetType: "web",
    resultOrigin: "external",
    executor: "coding_workflow",
    deduplication: "coding_intent",
    detail: detail({ zh: "打开网页", en: "Open web page", ja: "ウェブページを開く" }, "url"),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "web_send",
    family: "web",
    capabilityRef: WEB_SEND_CAPABILITY_REF,
    operation: "send",
    sideEffect: "none",
    undo: "not_listed",
    targetType: "web",
    resultOrigin: "external",
    standingRuleChange: false,
    detail: detail({
      zh: "把内容发给网站",
      en: "Send content to a website",
      ja: "サイトに内容を送る",
    }),
  },
  {
    ...GOVERNED_DEFAULTS,
    tool: "authorized_",
    undo: "not_listed",
    toolIsPrefix: true,
    family: "authorized_handle",
    operation: "invoke",
    actionKind: "INSTALL_OR_EXECUTE_CODE",
    reversible: false,
    sideEffect: "irreversible",
    targetType: "capability-handle",
    resultOrigin: "external",
    executor: "capability_handle",
    deduplication: "capability_invocation_receipt",
    detail: detail({
      zh: "使用已授权的能力",
      en: "Use an authorized capability",
      ja: "許可済みの機能を使う",
    }),
  },
  {
    ...GOVERNED_DEFAULTS,
    tool: "background_task_start",
    undo: "not_listed",
    family: "task_management",
    capabilityRef: "execution.task.start",
    operation: "start",
    actionKind: "INSTALL_OR_EXECUTE_CODE",
    reversible: false,
    sideEffect: "irreversible",
    targetType: "capability-handle",
    resultOrigin: "external",
    executor: "capability_handle",
    deduplication: "capability_invocation_receipt",
    detail: detail({ zh: "启动任务", en: "Start task", ja: "タスクを開始" }),
  },
  ...MANAGED_TASK_ACTIONS.map(taskManagement),
  {
    ...READ_DEFAULTS,
    tool: "memory_search",
    family: "builtin",
    capabilityRef: MEMORY_RECALL_CAPABILITY_REF,
    operation: "recall",
    targetType: "owner-memory",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "查记忆", en: "Search memories", ja: "記憶を検索" }, "query"),
  },
  {
    ...READ_DEFAULTS,
    tool: "conversation_search",
    family: "builtin",
    capabilityRef: CONVERSATION_SEARCH_CAPABILITY_REF,
    operation: "search",
    targetType: "owner-conversation",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail(
      { zh: "搜以前的对话", en: "Search past conversations", ja: "過去の会話を検索" },
      "query",
    ),
  },
  {
    ...READ_DEFAULTS,
    tool: "conversation_open",
    family: "builtin",
    capabilityRef: CONVERSATION_OPEN_CAPABILITY_REF,
    operation: "open",
    targetType: "owner-conversation",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "打开以前的对话",
      en: "Open a past conversation",
      ja: "過去の会話を開く",
    }),
  },
  {
    ...READ_DEFAULTS,
    tool: "memory_open",
    family: "builtin",
    capabilityRef: MEMORY_OPEN_CAPABILITY_REF,
    operation: "open",
    targetType: "owner-memory-record",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "打开一条记忆", en: "Open a memory", ja: "記憶を開く" }),
  },
  {
    ...READ_DEFAULTS,
    tool: "view_look",
    family: "builtin",
    capabilityRef: VIEW_LOOK_CAPABILITY_REF,
    operation: "read",
    targetType: "owner-view",
    resultOrigin: "external",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail(
      { zh: "看你给它看的画面", en: "Look at what you are showing", ja: "見せている画面を見る" },
      "question",
    ),
  },
  {
    ...READ_DEFAULTS,
    tool: "view_close",
    family: "builtin",
    capabilityRef: VIEW_CLOSE_CAPABILITY_REF,
    operation: "write",
    targetType: "owner-view",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "不再看你的画面",
      en: "Stop looking at what you show",
      ja: "画面を見るのをやめる",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "view_keep",
    himawariSideOnly: true,
    capabilityRef: VIEW_KEEP_CAPABILITY_REF,
    operation: "create",
    undo: "not_listed",
    targetType: "owner-view",
    standingRuleChange: false,
    detail: detail({ zh: "留下这张画面", en: "Keep this picture", ja: "この画面を残す" }, "name"),
  },
  {
    ...READ_DEFAULTS,
    tool: "mail_read",
    family: "builtin",
    capabilityRef: MAIL_READ_CAPABILITY_REF,
    operation: "read",
    targetType: "owner-mail",
    resultOrigin: "external",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "读整串邮件", en: "Read mail thread", ja: "メールのスレッドを読む" }),
  },
  {
    tool: "mail_send",
    undo: "none",
    family: "builtin",
    capabilityRef: MAIL_SEND_CAPABILITY_REF,
    operation: "send",
    actionKind: "CREATE_OR_UPDATE",
    reversible: false,
    sideEffect: "irreversible",
    targetType: "owner-mail-send",
    disclosure: "named_recipients",
    ownerPresenceRequired: false,
    standingRuleChange: false,
    resultOrigin: "owner_data",
    mayFollowExternalContent: true,
    authorization: "owner_scope",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: mailDetail,
  },
  {
    tool: "phone_call_place",
    undo: "none",
    family: "builtin",
    capabilityRef: PHONE_CALL_PLACE_CAPABILITY_REF,
    operation: "call",
    actionKind: "CREATE_OR_UPDATE",
    reversible: false,
    sideEffect: "irreversible",
    targetType: "owner-phone-call",
    disclosure: "named_recipients",
    ownerPresenceRequired: false,
    standingRuleChange: false,
    resultOrigin: "owner_data",
    mayFollowExternalContent: true,
    authorization: "owner_scope",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "打电话", en: "Make a phone call", ja: "電話をかける" }, "shop"),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "phone_call_stop",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: PHONE_CALL_STOP_CAPABILITY_REF,
    operation: "stop",
    targetType: "owner-phone-call",
    standingRuleChange: false,
    detail: detail({ zh: "停下电话", en: "Stop a phone call", ja: "電話を止める" }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "user_notify",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: TELL_OWNER_CAPABILITY_REF,
    operation: "tell",
    targetType: "owner-message",
    standingRuleChange: false,
    detail: detail({ zh: "告诉你", en: "Tell you", ja: "あなたに伝える" }, "text"),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "review_schedule",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: REVIEW_CAPABILITY_REF,
    operation: "schedule",
    targetType: "owner-review",
    standingRuleChange: false,
    detail: detail({ zh: "给自己定回顾", en: "Set herself a review", ja: "見直しを予定" }, "about"),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "skill_write",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: SKILL_WRITE_CAPABILITY_REF,
    operation: "write",
    targetType: "owner-skill",
    standingRuleChange: false,
    detail: skillWriteDetail,
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "soul_update",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: SOUL_UPDATE_CAPABILITY_REF,
    operation: "update",
    targetType: "owner-soul",
    standingRuleChange: false,
    detail: detail({ zh: "改 Soul", en: "Change the Soul", ja: "Soul を変更" }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "soul_propose",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: SOUL_PROPOSE_CAPABILITY_REF,
    operation: "propose",
    targetType: "owner-soul",
    standingRuleChange: false,
    detail: detail({
      zh: "提议改 Soul",
      en: "Suggest a Soul change",
      ja: "Soul の変更を提案",
    }),
  },
  {
    ...READ_DEFAULTS,
    tool: "trial_work",
    family: "builtin",
    capabilityRef: TRIAL_WORK_CAPABILITY_REF,
    operation: "view",
    targetType: "himawari-trial",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "打开试跑做出来的东西",
      en: "Open what the trial made",
      ja: "試行の成果を開く",
    }),
  },
  {
    ...TRIAL_ANSWER_DEFAULTS,
    tool: "acceptance_report",
    capabilityRef: ACCEPTANCE_REPORT_CAPABILITY_REF,
    detail: detail({ zh: "记一条验收结果", en: "Record a check result", ja: "確認の結果を記録" }),
  },
  {
    ...TRIAL_ANSWER_DEFAULTS,
    tool: "skill_choice",
    capabilityRef: SKILL_CHOICE_CAPABILITY_REF,
    detail: detail({
      zh: "答会先读哪个技能",
      en: "Say which skill to read",
      ja: "どのスキルを読むか答える",
    }),
  },
  {
    ...TRIAL_ANSWER_DEFAULTS,
    tool: "skill_trial_plan",
    capabilityRef: SKILL_TRIAL_PLAN_CAPABILITY_REF,
    detail: detail({
      zh: "给技能出试跑的题",
      en: "Write a skill's trial tasks",
      ja: "スキルの試し課題を作る",
    }),
  },
  {
    ...TRIAL_ANSWER_DEFAULTS,
    tool: "skill_description",
    capabilityRef: SKILL_DESCRIPTION_CAPABILITY_REF,
    detail: detail({
      zh: "重写技能的简介",
      en: "Rewrite a skill's summary",
      ja: "スキルの紹介を書き直す",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "missed_record",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: MISSED_RECORD_CAPABILITY_REF,
    operation: "record",
    targetType: "owner-review",
    standingRuleChange: false,
    detail: detail(
      {
        zh: "记下一件本该早说的事",
        en: "Note something she should have said sooner",
        ja: "早く言うべきだったことを記録",
      },
      "what",
    ),
  },
  {
    ...READ_DEFAULTS,
    tool: "ability_list",
    family: "builtin",
    capabilityRef: ABILITY_LIST_CAPABILITY_REF,
    operation: "list",
    targetType: "owner-owed",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "看自己现在会什么",
      en: "Check what it can do right now",
      ja: "いまできることを確認",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "owed_record",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: OWED_RECORD_CAPABILITY_REF,
    operation: "record",
    targetType: "owner-owed",
    standingRuleChange: false,
    detail: detail(
      { zh: "记下欠着的事", en: "Note something it still owes you", ja: "できなかったことを記録" },
      "what",
    ),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "owed_update",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: OWED_UPDATE_CAPABILITY_REF,
    operation: "update",
    targetType: "owner-owed",
    standingRuleChange: false,
    detail: detail(
      {
        zh: "更新欠着的事",
        en: "Update something it still owes you",
        ja: "できなかったことを更新",
      },
      "note",
    ),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "recovery_wait_create",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: RECOVERY_WAIT_CREATE_CAPABILITY_REF,
    operation: "create",
    targetType: "owner-recovery",
    standingRuleChange: false,
    detail: detail(
      { zh: "等工具恢复再接着办", en: "Wait for a tool to work again", ja: "ツールの復旧を待つ" },
      "what",
    ),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "recovery_wait_cancel",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: RECOVERY_WAIT_CANCEL_CAPABILITY_REF,
    operation: "cancel",
    targetType: "owner-recovery",
    standingRuleChange: false,
    detail: detail(
      { zh: "不再等工具恢复", en: "Stop waiting for a tool", ja: "ツールの復旧待ちをやめる" },
      "reason",
    ),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "owed_review_done",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: OWED_REVIEW_DONE_CAPABILITY_REF,
    operation: "settle_review",
    targetType: "owner-owed",
    standingRuleChange: false,
    detail: detail({
      zh: "看完有没有漏记的欠着的事",
      en: "Finish checking for things it forgot to note",
      ja: "記録漏れの確認を終える",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "reply_options_create",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: OFFER_OPTIONS_CAPABILITY_REF,
    operation: "offer",
    targetType: "owner-options",
    standingRuleChange: false,
    detail: detail({ zh: "给你选项", en: "Offer you choices", ja: "選択肢を出す" }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "chat_deletion_offer",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: CHAT_DELETION_OFFER_CAPABILITY_REF,
    operation: "offer",
    targetType: "owner-chats",
    standingRuleChange: false,
    detail: detail({
      zh: "找出要删的聊天给你看",
      en: "Show you the chats to delete",
      ja: "削除するチャットを見せる",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "approval_withdraw",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: APPROVAL_WITHDRAW_CAPABILITY_REF,
    operation: "withdraw",
    targetType: "owner-approval-card",
    standingRuleChange: false,
    detail: detail({
      zh: "收掉一张用不着的卡",
      en: "Remove a card no longer needed",
      ja: "不要になったカードを片付ける",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "proposal_outcome_record",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: RECORD_PROPOSAL_OUTCOME_CAPABILITY_REF,
    operation: "record",
    targetType: "owner-options",
    standingRuleChange: false,
    detail: detail({
      zh: "记下你对提案的回应",
      en: "Record your answer to a proposal",
      ja: "提案への返事を記録する",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "project_manage",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: PROJECT_CAPABILITY_REF,
    operation: "manage",
    targetType: "owner-project",
    standingRuleChange: false,
    detail: detail({ zh: "管理项目", en: "Manage a project", ja: "プロジェクトを管理" }, "project"),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "online_computer",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: ONLINE_CAPABILITY_REF,
    operation: "use",
    targetType: "owner-online-computer",
    standingRuleChange: false,
    detail: detail(
      {
        zh: "用能上网的电脑做一件活",
        en: "Do a piece of work on an online computer",
        ja: "ネットにつながるパソコンで作業する",
      },
      "title",
    ),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "subthread_open",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}subthread_open`,
    operation: "open",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail(
      {
        zh: "在后台开始办一件事",
        en: "Start background work",
        ja: "バックグラウンドで作業を始める",
      },
      "objective",
    ),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "subthread_send",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}subthread_send`,
    operation: "send",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail({
      zh: "给后台的事补充要求",
      en: "Update background work",
      ja: "バックグラウンド作業に指示を追加",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "background_job_tell",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}background_job_tell`,
    operation: "tell",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail({
      zh: "把你的话带给还在办的那件事",
      en: "Pass your words to the job in progress",
      ja: "進行中の作業にあなたの言葉を伝える",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "subthread_stop",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}subthread_stop`,
    operation: "stop",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail({
      zh: "停下后台的事",
      en: "Stop background work",
      ja: "バックグラウンド作業を止める",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "scheduled_task_create",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}scheduled_task_create`,
    operation: "schedule",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail(
      {
        zh: "定一个跟进或周期任务",
        en: "Schedule a follow-up or recurring task",
        ja: "フォローアップや定期タスクを設定する",
      },
      "task",
    ),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "condition_task_create",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_create`,
    operation: "create",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail({
      zh: "设一个条件任务：某件事发生了就做一件事",
      en: "Set a task that runs when something happens",
      ja: "何かが起きたら動くタスクを設定する",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "condition_task_update",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_update`,
    operation: "update",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail({
      zh: "记下条件任务满足了一次，或改条件任务",
      en: "Record that a conditional task was met, or change it",
      ja: "条件付きタスクの成立を記録する、または変更する",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "condition_task_cancel",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_cancel`,
    operation: "stop",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail({
      zh: "停掉一个条件任务",
      en: "Stop a conditional task",
      ja: "条件付きタスクを止める",
    }),
  },
  {
    ...READ_DEFAULTS,
    tool: "subthread_view",
    family: "builtin",
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}subthread_view`,
    operation: "view",
    targetType: "owner-subthread",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "看后台的事",
      en: "View background work",
      ja: "バックグラウンド作業を見る",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "main_thread_notify",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}main_thread_notify`,
    operation: "tell",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail({ zh: "向主对话报告", en: "Report to the main chat", ja: "メインの会話に報告" }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "subthread_return",
    undo: "not_listed",
    himawariSideOnly: true,
    ownThreadOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}subthread_return`,
    operation: "return",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail({ zh: "交回结果", en: "Hand back the result", ja: "結果を返す" }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "result_board_post",
    undo: "not_listed",
    himawariSideOnly: true,
    ownThreadOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}result_board_post`,
    operation: "record",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail({ zh: "记下一条结果", en: "Record a result", ja: "結果を記録する" }, "name"),
  },
  {
    ...READ_DEFAULTS,
    tool: "result_board_read",
    family: "builtin",
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}result_board_read`,
    operation: "view",
    targetType: "owner-subthread",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "看后台的结果",
      en: "View background results",
      ja: "バックグラウンドの結果を見る",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "result_board_wait",
    undo: "not_listed",
    himawariSideOnly: true,
    capabilityRef: `${SUBTHREAD_CAPABILITY_PREFIX}result_board_wait`,
    operation: "wait",
    targetType: "owner-subthread",
    standingRuleChange: false,
    detail: detail({ zh: "等一条结果", en: "Wait for a result", ja: "結果を待つ" }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "plan_item_create",
    undo: "not_listed",
    himawariSideOnly: true,
    ownThreadOnly: true,
    capabilityRef: `${THREAD_TASK_CAPABILITY_PREFIX}plan_item_create`,
    operation: "create",
    targetType: "owner-plan",
    standingRuleChange: false,
    detail: detail({ zh: "建待办", en: "Add to-do", ja: "ToDo を追加" }, "subject"),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "plan_item_update",
    undo: "not_listed",
    himawariSideOnly: true,
    ownThreadOnly: true,
    capabilityRef: `${THREAD_TASK_CAPABILITY_PREFIX}plan_item_update`,
    operation: "update",
    targetType: "owner-plan",
    standingRuleChange: false,
    detail: detail({ zh: "改待办", en: "Update to-do", ja: "ToDo を更新" }),
  },
  {
    ...READ_DEFAULTS,
    tool: "plan_item_list",
    family: "builtin",
    capabilityRef: `${THREAD_TASK_CAPABILITY_PREFIX}plan_item_list`,
    operation: "list",
    targetType: "owner-plan",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "列出待办", en: "List to-dos", ja: "ToDo を一覧" }),
  },
  {
    ...READ_DEFAULTS,
    tool: "plan_item_get",
    family: "builtin",
    capabilityRef: `${THREAD_TASK_CAPABILITY_PREFIX}plan_item_get`,
    operation: "get",
    targetType: "owner-plan",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "看待办", en: "View to-do", ja: "ToDo を見る" }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "memory_create",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: MEMORY_SAVE_CAPABILITY_REF,
    operation: "save",
    targetType: "owner-memory-write",
    standingRuleChange: false,
    detail: detail({ zh: "存一条记忆", en: "Save a memory", ja: "記憶を保存" }, "text"),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "memory_update",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: MEMORY_UPDATE_CAPABILITY_REF,
    operation: "update",
    targetType: "owner-memory-write",
    standingRuleChange: false,
    detail: detail({ zh: "改一条记忆", en: "Update a memory", ja: "記憶を更新" }, "text"),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "memory_delete",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: MEMORY_FORGET_CAPABILITY_REF,
    operation: "forget",
    targetType: "owner-memory-write",
    standingRuleChange: false,
    detail: detail({ zh: "作废一条记忆", en: "Forget a memory", ja: "記憶を無効化" }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "memory_import",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: MEMORY_IMPORT_CAPABILITY_REF,
    operation: "import",
    targetType: "owner-memory-write",
    standingRuleChange: false,
    detail: (input, locale) => {
      const wording = {
        zh: "把文件存成记忆",
        en: "Save a file as memories",
        ja: "ファイルを記憶に保存",
      }[locale];
      const file = clip(
        typeof input["path"] === "string" ? path.posix.basename(input["path"]) : "",
      );
      return file.length === 0 ? wording : `${wording}: ${file}`;
    },
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "reminder_create",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: REMINDER_SET_CAPABILITY_REF,
    operation: "set",
    targetType: "owner-reminder",
    standingRuleChange: false,
    detail: reminderDetail,
  },
  {
    ...READ_DEFAULTS,
    tool: "reminder_list",
    family: "builtin",
    capabilityRef: REMINDER_LIST_CAPABILITY_REF,
    operation: "list",
    targetType: "owner-reminder",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "列出提醒", en: "List reminders", ja: "リマインダーを一覧" }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "reminder_cancel",
    undo: "program",
    capabilityRef: REMINDER_CANCEL_CAPABILITY_REF,
    operation: "cancel",
    targetType: "owner-reminder",
    standingRuleChange: false,
    detail: detail({ zh: "取消提醒", en: "Cancel reminder", ja: "リマインダーを取り消す" }),
  },
  {
    ...READ_DEFAULTS,
    tool: "tool_result_get",
    family: "builtin",
    capabilityRef: TOOL_RESULT_RECALL_CAPABILITY_REF,
    operation: "read",
    targetType: "conversation-context",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: RUNTIME_CONTEXT_EXECUTOR,
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "取回已清理的工具结果",
      en: "Recall a cleared tool result",
      ja: "整理済みのツール結果を取り戻す",
    }),
  },
  {
    ...READ_DEFAULTS,
    tool: "user_tell",
    family: "builtin",
    capabilityRef: OWNER_TELL_CAPABILITY_REF,
    operation: "write",
    targetType: "conversation-context",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: RUNTIME_CONTEXT_EXECUTOR,
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "先告诉你已有的结果",
      en: "Tell you the results so far",
      ja: "ここまでの結果を伝える",
    }),
  },
  {
    ...READ_DEFAULTS,
    tool: "reply_skip",
    family: "builtin",
    capabilityRef: REPLY_SKIP_CAPABILITY_REF,
    operation: "write",
    targetType: "conversation-context",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: RUNTIME_CONTEXT_EXECUTOR,
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "这次没有要补充的",
      en: "Nothing to add this time",
      ja: "今回は付け加えることなし",
    }),
  },
  {
    ...READ_DEFAULTS,
    tool: "end_call",
    family: "builtin",
    capabilityRef: END_CALL_CAPABILITY_REF,
    operation: "write",
    targetType: "conversation-context",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: RUNTIME_CONTEXT_EXECUTOR,
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "挂断通话",
      en: "End the call",
      ja: "通話を終える",
    }),
  },
  {
    ...READ_DEFAULTS,
    tool: "tool_search",
    family: "builtin",
    capabilityRef: TOOL_SEARCH_CAPABILITY_REF,
    operation: "read",
    targetType: "conversation-context",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: RUNTIME_CONTEXT_EXECUTOR,
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "找工具", en: "Find a tool", ja: "ツールを探す" }, "query"),
  },
  {
    ...READ_DEFAULTS,
    tool: "perception_read",
    family: "builtin",
    capabilityRef: PERCEPTION_READ_CAPABILITY_REF,
    operation: "read",
    targetType: "owner-perception",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail(
      { zh: "查感知记录", en: "Read perception records", ja: "感知の記録を調べる" },
      "query",
    ),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "device_action",
    undo: "program",
    capabilityRef: DEVICE_ACTION_CAPABILITY_REF,
    operation: "act",
    targetType: "owner-perception",
    standingRuleChange: false,
    detail: deviceDetail,
  },
  {
    tool: "app_action",
    undo: "assisted",
    family: "builtin",
    capabilityRef: APP_ACTION_CAPABILITY_REF,
    operation: "call",
    actionKind: "CREATE_OR_UPDATE",
    reversible: false,
    sideEffect: "irreversible",
    targetType: "owner-app",
    disclosure: "same_owner",
    ownerPresenceRequired: false,
    standingRuleChange: false,
    resultOrigin: "owner_data",
    mayFollowExternalContent: true,
    authorization: "owner_scope",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({
      zh: "用连接的应用做事",
      en: "Use a connected app",
      ja: "連携したアプリを使う",
    }),
  },
  {
    ...READ_DEFAULTS,
    tool: "settings_list",
    family: "builtin",
    capabilityRef: SETTINGS_LIST_CAPABILITY_REF,
    operation: "list",
    targetType: "owner-settings",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: settingDetail({
      zh: "看 Himawari 的设置",
      en: "List Himawari settings",
      ja: "Himawari の設定を見る",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "settings_change",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: SETTINGS_CHANGE_CAPABILITY_REF,
    operation: "change",
    targetType: "owner-settings",
    standingRuleChange: false,
    detail: settingDetail({
      zh: "改 Himawari 的设置",
      en: "Change a Himawari setting",
      ja: "Himawari の設定を変える",
    }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "workspace_file_apply",
    undo: "not_listed",
    capabilityRef: FILE_APPLY_CAPABILITY_REF,
    operation: "apply",
    targetType: "owner-file",
    standingRuleChange: false,
    detail: detail(
      {
        zh: "把草稿里的改动收进你的文件",
        en: "Apply a drafted change to your file",
        ja: "下書きの変更をファイルに反映",
      },
      "path",
    ),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "settings_undo",
    undo: "program",
    himawariSideOnly: true,
    capabilityRef: SETTINGS_UNDO_CAPABILITY_REF,
    operation: "undo",
    targetType: "owner-settings",
    standingRuleChange: false,
    detail: detail({
      zh: "撤销改过的设置",
      en: "Undo a settings change",
      ja: "設定の変更を取り消す",
    }),
  },
  {
    ...READ_DEFAULTS,
    tool: "skill",
    family: "builtin",
    capabilityRef: SKILL_CAPABILITY_REF,
    operation: "read",
    targetType: "himawari-skill",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "读技能", en: "Read a skill", ja: "スキルを読む" }, "name"),
  },
  {
    ...READ_DEFAULTS,
    tool: "vault_list",
    family: "builtin",
    capabilityRef: VAULT_LIST_CAPABILITY_REF,
    operation: "list",
    targetType: "owner-vault",
    resultOrigin: "owner_data",
    authorization: "read",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "看保险箱里有哪些项", en: "List vault items", ja: "保管庫の項目を一覧" }),
  },
  {
    ...OWNER_WRITE_DEFAULTS,
    tool: "password_ask",
    undo: "not_listed",
    himawariSideOnly: true,
    sideEffect: "none",
    capabilityRef: PASSWORD_ASK_CAPABILITY_REF,
    operation: "ask",
    targetType: "owner-password",
    standingRuleChange: false,
    detail: detail(
      { zh: "请你填一次密码", en: "Ask you for a password", ja: "パスワードの入力をお願い" },
      "path",
    ),
  },
  {
    ...GOVERNED_DEFAULTS,
    tool: "browser",
    undo: "assisted",
    family: "builtin",
    capabilityRef: BROWSER_CAPABILITY_REF,
    operation: "use_site",
    actionKind: "CREATE_OR_UPDATE",
    reversible: false,
    sideEffect: "irreversible",
    targetType: "owner-browser",
    disclosure: "none",
    resultOrigin: "external",
    authorization: "owner_scope",
    executor: "owner_scoped",
    deduplication: "run_and_tool_call",
    detail: detail({ zh: "用浏览器", en: "Use the browser", ja: "ブラウザを使う" }, "url"),
  },
] satisfies ToolActionRow[]);

export function browserHandOverRow(row: ToolActionRow): ToolActionRow {
  return {
    ...row,
    reversible: true,
    sideEffect: "none",
    undo: "none",
    detail: detail(
      {
        zh: "请你接手浏览器",
        en: "Ask you to take over the browser",
        ja: "ブラウザの操作を代わってもらう",
      },
      "reason",
    ),
  };
}

export function connectRow(row: ToolActionRow): ToolActionRow {
  return {
    ...row,
    ...READ_DEFAULTS,
    authorization: "owner_scope",
    undo: "not_listed",
    detail: detail({
      zh: "请你连接一个应用",
      en: "Ask you to connect an app",
      ja: "アプリをつなぐお願い",
    }),
  };
}

export function browserMacAwayRow(row: ToolActionRow): ToolActionRow {
  return {
    ...row,
    reversible: true,
    sideEffect: "none",
    undo: "not_listed",
    detail: detail(
      {
        zh: "等你的 Mac 连上",
        en: "Wait for your Mac",
        ja: "Mac がつながるのを待つ",
      },
      "purpose",
    ),
  };
}

function browserPageRow(row: ToolActionRow, signedIn: boolean): ToolActionRow {
  return {
    ...row,
    reversible: true,
    sideEffect: "none",
    undo: signedIn ? "assisted" : "not_listed",
    detail: signedIn
      ? detail({
          zh: "在你登录着的网站上操作",
          en: "Act on a site where you are signed in",
          ja: "ログイン中のサイトで操作する",
        })
      : detail({
          zh: "在网页上操作",
          en: "Act on a web page",
          ja: "ウェブページで操作する",
        }),
  };
}

export function browserSignInRow(row: ToolActionRow, onMac: boolean): ToolActionRow {
  return {
    ...browserPageRow(row, false),
    usesSignIn: onMac ? "mac_chrome" : "cloud_browser",
    detail: detail({
      zh: "用你登录着的网站",
      en: "Use a site where you are signed in",
      ja: "ログイン中のサイトを使う",
    }),
  };
}

export function onlineFilesRow(row: ToolActionRow): ToolActionRow {
  const { himawariSideOnly: _side, ...rest } = row;
  return {
    ...rest,
    outsideEffect: "certain",
    detail: detail({
      zh: "把你的文件放进能上网的电脑",
      en: "Put your files on an online computer",
      ja: "あなたのファイルをネットにつながるパソコンに入れる",
    }),
  };
}

export function onlineSubmitRow(row: ToolActionRow): ToolActionRow {
  const { himawariSideOnly: _side, ...rest } = row;
  return {
    ...rest,
    reversible: false,
    sideEffect: "irreversible",
    undo: "none",
    detail: detail(
      {
        zh: "用能上网的电脑提交到网上",
        en: "Submit something online from an online computer",
        ja: "ネットにつながるパソコンからネットに送信する",
      },
      "publish_what",
    ),
  };
}

export function browserStepRow(
  row: ToolActionRow,
  step: { readonly signedIn: boolean; readonly givesFile: boolean },
): ToolActionRow {
  const page = browserPageRow(row, step.signedIn);
  return step.givesFile
    ? { ...page, outsideEffect: "certain" }
    : { ...page, outsideEffect: "judged", asksWithCard: true };
}

export function browserPaymentRow(row: ToolActionRow): ToolActionRow {
  return {
    ...row,
    actionKind: "PURCHASE_OR_FUNDS",
    ownerPresenceRequired: true,
    detail: detail({ zh: "付款", en: "Pay", ja: "支払う" }),
  };
}

export function browserCardRow(row: ToolActionRow, signedIn: boolean): ToolActionRow {
  return {
    ...row,
    ...(signedIn ? {} : { reversible: true, sideEffect: "none" as const }),
    detail: detail({
      zh: "在网页上填写并提交",
      en: "Fill in and submit a page",
      ja: "ページに記入して送信する",
    }),
  };
}

export function productionToolActionRegistry(
  extra: readonly ToolActionRow[] = [],
): ToolActionRegistry {
  return new ToolActionRegistry([...PRODUCTION_TOOL_ACTION_ROWS, ...extra], {
    oneTapUndo: ONE_TAP_UNDO_CAPABILITY_REFS,
  });
}

export function builtInCapabilityFacts(
  registry: ToolActionRegistry,
  capabilityRef: string,
): CapabilityAuthorizationFacts | undefined {
  const row = registry.forCapability(capabilityRef);
  if (!row || (row.family !== "builtin" && row.authorization !== "owner_scope")) return undefined;
  return Object.freeze({
    version: BUILT_IN_CAPABILITY_VERSION,
    operations: Object.freeze([row.operation]),
    dataClassifications: ALL_CLASSIFICATIONS,
  });
}

export function configuredRouteCapabilityFacts(
  runPolicy: RunPolicyConfiguration | undefined,
  capabilityRef: string,
): CapabilityAuthorizationFacts | undefined {
  const routes = [
    runPolicy?.coding
      ? { route: runPolicy.coding, operations: runPolicy.coding.enabledTools }
      : null,
    runPolicy?.publicSearch ? { route: runPolicy.publicSearch, operations: ["web_search"] } : null,
    runPolicy?.publicFetch ? { route: runPolicy.publicFetch, operations: ["web_fetch"] } : null,
  ];
  const found = routes.find((entry) => entry?.route.capabilityRef === capabilityRef);
  if (!found) return undefined;
  return Object.freeze({
    version: found.route.capabilityVersion,
    operations: Object.freeze([...found.operations]),
    dataClassifications: ALL_CLASSIFICATIONS,
  });
}
