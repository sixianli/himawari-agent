import {
  CLIENT_CAPABILITY_TABLE,
  type ClientCapabilityEntry,
  requiredClientTier,
} from "./client-capabilities.js";
import { gatewayV2PayloadSchema } from "./contracts-v2.js";
import { describeSchema, type SchemaDescription } from "./validation.js";

export const CHAT_SETTING_TIERS = [1, 2, 3, 4] as const;
export type ChatSettingTier = (typeof CHAT_SETTING_TIERS)[number];

export interface ChatSettingName {
  readonly zh: string;
  readonly en: string;
  readonly ja: string;
}

export interface ChatPayloadTier {
  readonly when: Readonly<Record<string, string | boolean>>;
  readonly tier: ChatSettingTier;
}

export interface ChatSettingRow {
  readonly type: string;
  readonly kind: "setting";
  readonly name: ChatSettingName;
  readonly read: string;
  readonly tier: ChatSettingTier;
  readonly payloadTiers?: readonly ChatPayloadTier[];
  readonly readPayload?: Readonly<Record<string, unknown>>;
}

export interface ChatNotSettingRow {
  readonly type: string;
  readonly kind: "not_setting";
  readonly reason: string;
}

export type ChatSettingsRow = ChatSettingRow | ChatNotSettingRow;

function setting(
  type: string,
  read: string | { readonly type: string; readonly payload: Readonly<Record<string, unknown>> },
  tier: ChatSettingTier,
  name: ChatSettingName,
  payloadTiers?: readonly ChatPayloadTier[],
): ChatSettingRow {
  return {
    type,
    kind: "setting",
    name,
    read: typeof read === "string" ? read : read.type,
    tier,
    ...(payloadTiers ? { payloadTiers } : {}),
    ...(typeof read === "string" ? {} : { readPayload: read.payload }),
  };
}

function notSetting(type: string, reason: string): ChatNotSettingRow {
  return { type, kind: "not_setting", reason };
}

const ANSWERS_A_CARD = "回答一张具体的确认卡或请求，不是设置；在聊天里用卡片本身回答";
const ACTS_ON_ONE_ITEM =
  "对一条具体的提醒、记忆、建议或评分做一次操作，不是设置；聊天里已有专门的工具";
const MEMORY_CONTENT = "改的是记忆内容，不是设置；记忆走记忆工具";
const EXPORT_FILE = "导出的文件要在设置页下载，读回要带导出编号；聊天里先不做";
const CHAT_DELETION = "删聊天要看过单子再刷脸，不是设置；开口让它删时它只准备同一张单子";
const ACTS_ON_ONE_PROJECT =
  "对一个具体的项目做一次操作，不是设置；聊天里用 project_manage 工具做同样的事";
const PAGE_SIGNAL = "设置页自己发的“看过了”信号，不是设置";
const APP_REPORT = "App 自己上报的闪退、卡死、连不上和打开用时，不是设置";
const APP_SCROLL = "App 自己上报的滚动掉帧比例，不是设置";
const APP_DIAGNOSTIC = "App 自己上报的闪退和卡死时的调用栈，不是设置";

export const CHAT_SETTINGS_TABLE: readonly ChatSettingsRow[] = Object.freeze([
  notSetting("approval.respond", ANSWERS_A_CARD),
  notSetting("approval.allowance.set", ANSWERS_A_CARD),
  setting("approval.allowance.days.set", "memory.rules.read", 3, {
    zh: "“几天内都行”默认几天",
    en: "Default days for “allow for a few days”",
    ja: "「数日間許可」の既定日数",
  }),
  setting("approval.allowance.revoke", "memory.rules.read", 1, {
    zh: "撤销一项“以后都行”的预授权",
    en: "Revoke a standing allowance",
    ja: "常時許可を取り消す",
  }),
  setting(
    "search.authorization.set",
    "search.authorization.read",
    3,
    { zh: "联网搜索授权", en: "Web search permission", ja: "ウェブ検索の許可" },
    [{ when: { enabled: false }, tier: 1 }],
  ),
  setting("push.kind.set", "push.status.read", 2, {
    zh: "某一类通知开关",
    en: "Notification kind on or off",
    ja: "通知の種類のオンオフ",
  }),
  setting("proactive.settings.set", "proactive.overview.read", 2, {
    zh: "主动提醒总设置",
    en: "Proactive reminder settings",
    ja: "先回り通知の設定",
  }),
  setting("proactive.pause", "proactive.overview.read", 1, {
    zh: "暂停主动提醒",
    en: "Pause proactive reminders",
    ja: "先回り通知を一時停止",
  }),
  notSetting("perception.place.name", ACTS_ON_ONE_ITEM),
  notSetting("proactive.insight.respond", ACTS_ON_ONE_ITEM),
  notSetting("proactive.review.checkup", ACTS_ON_ONE_ITEM),
  notSetting("projects.merge", ACTS_ON_ONE_PROJECT),
  notSetting("projects.auto_merge.set", ACTS_ON_ONE_PROJECT),
  setting(
    "proactive.source.manage",
    "proactive.sources.read",
    3,
    {
      zh: "断开提醒来源或清空它的记录",
      en: "Disconnect a reminder source or clear its records",
      ja: "通知元の切断・記録の消去",
    },
    [{ when: { action: "clear_records" }, tier: 4 }],
  ),
  setting("proactive.account.disconnect", "proactive.overview.read", 3, {
    zh: "断开一个邮箱账号",
    en: "Disconnect one mailbox account",
    ja: "メールアカウントを1つ切断",
  }),
  setting("proactive.account.set_default", "proactive.overview.read", 2, {
    zh: "更改默认发信邮箱",
    en: "Change the default sending mailbox",
    ja: "既定の送信メールアカウントを変更",
  }),
  setting("proactive.source.settings.set", "proactive.sources.read", 2, {
    zh: "提醒来源的开关和每天条数",
    en: "Reminder source switch and daily limits",
    ja: "通知元のオンオフと1日の件数",
  }),
  setting("proactive.source.switch_off", "proactive.sources.read", 1, {
    zh: "关掉一个提醒来源",
    en: "Switch off a reminder source",
    ja: "通知元をオフにする",
  }),
  setting("owner.preferences.set", "owner.preferences.read", 2, {
    zh: "称呼、回答语言、主题、模型和思考强度",
    en: "Name, answer language, theme, model and thinking level",
    ja: "呼び名・回答言語・テーマ・モデル・思考の深さ",
  }),
  setting(
    "quiet_hours.set",
    "quiet_hours.read",
    2,
    { zh: "勿扰时段", en: "Quiet hours", ja: "おやすみ時間帯" },
    [{ when: { enabled: true }, tier: 1 }],
  ),
  setting("perception.settings.change", "perception.status.read", 3, {
    zh: "感知设置（位置、听等）",
    en: "Perception settings (location, listening)",
    ja: "感知の設定（位置・聞き取りなど）",
  }),
  notSetting(
    "perception.records.delete",
    "删除要先在设置页生成删除计划、核对条数，命令只带计划编号；聊天里先不做",
  ),
  setting("timers.change", "timers.read", 2, {
    zh: "暂停、恢复或取消一个定时任务",
    en: "Pause, resume or cancel a timer",
    ja: "タイマーの一時停止・再開・取消",
  }),
  setting("mailbox.change", "mailbox.read", 2, {
    zh: "停用或重新启用 Himawari 自己的邮箱",
    en: "Turn Himawari's own mailbox off or back on",
    ja: "Himawari のメールボックスの停止・再開",
  }),
  setting("mailbox.signature.change", "mailbox.read", 2, {
    zh: "Himawari 自己写的信，信末写替谁办事",
    en: "Whose name ends the mail Himawari writes from its own mailbox",
    ja: "Himawari が自分のメールボックスから送る文末の名前",
  }),
  setting("mailbox.address.change", "mailbox.read", 2, {
    zh: "关掉或重新打开 Himawari 只给一个网站用的地址",
    en: "Close or reopen the address Himawari uses for one website",
    ja: "Himawari が一つのサイト専用に使うアドレスの停止・再開",
  }),
  setting("phone.change", "phone.read", 2, {
    zh: "停用或重新启用 Himawari 的电话",
    en: "Turn Himawari's phone off or back on",
    ja: "Himawari の電話の停止・再開",
  }),
  setting("phone.limit.change", "phone.read", 3, {
    zh: "Himawari 打电话每月最多花多少日元",
    en: "The most yen Himawari may spend on calls in a month",
    ja: "Himawari の電話代の月ごとの上限（円）",
  }),
  setting("phone.shop.allow", "phone.read", 2, {
    zh: "把一家店从“不接 AI 电话的店”里去掉，以后又能打",
    en: "Take a shop off the list of shops that refuse AI calls",
    ja: "「AI の電話を受けない店」から一軒を外す",
  }),
  notSetting("phone.call.stop", "挂断或取消一通具体的电话，不是设置；聊天里已有专门的工具"),
  notSetting("phone.card.change", "改的是眼前这一张还没点头的卡，只在卡上改"),
  notSetting("phone.call.answer", "店家在电话那头等着，只在通话画面上当场点"),
  setting(
    "actions.hold.set",
    { type: "actions.read", payload: { threadId: null, before: null } },
    2,
    {
      zh: "发信和连接应用的写操作发出前等几秒",
      en: "Seconds to wait before sending mail or changing a connected app",
      ja: "メール送信や連携アプリの変更前に待つ秒数",
    },
  ),
  notSetting(
    "actions.change",
    "撤回和取消是主人在“做过的事”里亲手点的；聊天里要补救就直接用对应的工具，照常走同意",
  ),
  notSetting(
    "owed.change",
    "划掉和放回去是用户在“欠着的事”里亲手点的；聊天里说一声，由工具 owed_update 照用户的话改（ADR 0377）",
  ),
  notSetting(
    "skills.change",
    "聊天里改、停用、恢复和换回技能走技能工具 skill_write；彻底删除只能由用户在技能页上点（ADR 0368 决定 9）",
  ),
  notSetting(
    "skills.import",
    "装别人写的技能要用户在拆开的那一页上自己点；聊天里没有代点的入口（ADR 0368 决定 5、11）",
  ),
  notSetting(
    "skills.package.change",
    "按包停用是用户在插件包那一页上拨的；聊天里停用走技能工具 skill_write，一个个停",
  ),
  notSetting(
    "soul.change",
    "聊天里改 Soul 走工具 soul_update，要核对用户的原话；整页编辑和换回旧版由用户在 Soul 页上做（ADR 0417 决定 7、8）",
  ),
  setting(
    "sensitive.interceptions.clear",
    { type: "sensitive.interceptions.read", payload: { before: null } },
    4,
    {
      zh: "清除拦截记录",
      en: "Clear interception records",
      ja: "遮断記録を消去",
    },
  ),
  notSetting("decision.spoken.rate", ACTS_ON_ONE_ITEM),
  notSetting("memory.reminder.respond", ACTS_ON_ONE_ITEM),
  notSetting("memory.reminder.create", "建提醒走提醒工具 reminder_create"),
  notSetting("memory.rule.respond", ACTS_ON_ONE_ITEM),
  notSetting("memory.create", MEMORY_CONTENT),
  notSetting("memory.category.set", MEMORY_CONTENT),
  setting("memory.settings.set", "memory.overview.read", 2, {
    zh: "暂停或恢复记忆",
    en: "Pause or resume memory",
    ja: "記憶の一時停止・再開",
  }),
  notSetting("memory.page.viewed", PAGE_SIGNAL),
  notSetting("app.report.submit", APP_REPORT),
  notSetting("app.diagnostic.submit", APP_DIAGNOSTIC),
  notSetting("app.scroll.submit", APP_SCROLL),
  notSetting("memory.person.respond", ACTS_ON_ONE_ITEM),
  notSetting("memory.external.respond", ANSWERS_A_CARD),
  notSetting("memory.external.undo", MEMORY_CONTENT),
  notSetting("memory.mcpSync.projectDecide", ANSWERS_A_CARD),
  notSetting("memory.mcpSync.attentionResolve", ANSWERS_A_CARD),
  notSetting("memory.batch.undo", MEMORY_CONTENT),
  notSetting("memory.review.respond", ACTS_ON_ONE_ITEM),
  notSetting("memory.review.reportMissed", ACTS_ON_ONE_ITEM),
  setting("device.rename", "device.list.read", 3, {
    zh: "给设备改名",
    en: "Rename a device",
    ja: "デバイス名の変更",
  }),
  setting("device.ability.set", "device.abilities.read", 3, {
    zh: "Himawari 能替你做的每件事：直接做、先问我、不许",
    en: "Each thing Himawari can do for you: do it, ask me first, or never",
    ja: "Himawari ができること：すぐ実行・先に確認・許可しない",
  }),
  setting("device.revoke", "device.list.read", 4, {
    zh: "移除一台设备",
    en: "Remove a device",
    ja: "デバイスを削除",
  }),
  setting("login.device.revoke", "login.devices.read", 4, {
    zh: "退出一台登录设备",
    en: "Sign out one device",
    ja: "ログイン中の端末をサインアウト",
  }),
  setting("login.devices.revoke_others", "login.devices.read", 4, {
    zh: "退出其他所有设备",
    en: "Sign out all other devices",
    ja: "他のすべての端末をサインアウト",
  }),
  setting("mcp.connection.change", "mcp.connections.read", 3, {
    zh: "改一个外部连接",
    en: "Change an external connection",
    ja: "外部接続を変更",
  }),
  notSetting("mcp.grant.approve", ANSWERS_A_CARD),
  notSetting("mcp.grant.deny", ANSWERS_A_CARD),
  notSetting("data.export.start", EXPORT_FILE),
  notSetting("data.export.cancel", EXPORT_FILE),
  notSetting("chat.deletion.delete", CHAT_DELETION),
  notSetting("chat.deletion.restore", CHAT_DELETION),
  notSetting("chat.deletion.purge", CHAT_DELETION),
  notSetting("memory.import.commit", MEMORY_CONTENT),
  notSetting("memory.import.paste", MEMORY_CONTENT),
  notSetting("memory.import.undo", MEMORY_CONTENT),
  notSetting("memory.mutate", MEMORY_CONTENT),
]);

export function chatSettingsCommands(): readonly ClientCapabilityEntry[] {
  return CLIENT_CAPABILITY_TABLE.filter(
    (entry) => entry.gateway === "v2" && entry.kind === "command" && entry.tier !== "not_on_phone",
  );
}

export interface ChatSetting {
  readonly row: ChatSettingRow;
  readonly entry: ClientCapabilityEntry;
  readonly parameters: SchemaDescription;
}

export const CHAT_SETTINGS_FORBIDDEN = /vault/iu;

function currentShape(description: SchemaDescription): SchemaDescription {
  const { anyOf } = description;
  return Array.isArray(anyOf) ? (anyOf[0] as SchemaDescription) : description;
}

export function chatSettingsCatalog(): readonly ChatSetting[] {
  const commands = new Map(chatSettingsCommands().map((entry) => [entry.type, entry]));
  return CHAT_SETTINGS_TABLE.filter((row): row is ChatSettingRow => row.kind === "setting")
    .filter((row) => commands.has(row.type) && !CHAT_SETTINGS_FORBIDDEN.test(row.type))
    .map((row) => {
      const schema = gatewayV2PayloadSchema(row.type);
      return {
        row,
        entry: commands.get(row.type) as ClientCapabilityEntry,
        parameters: schema ? currentShape(describeSchema(schema)) : {},
      };
    })
    .sort((left, right) => (left.row.type < right.row.type ? -1 : 1));
}

export function findChatSetting(type: string): ChatSetting | undefined {
  return chatSettingsCatalog().find((setting) => setting.row.type === type);
}

function matches(payload: unknown, when: Readonly<Record<string, string | boolean>>): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const fields = payload as Record<string, unknown>;
  return Object.entries(when).every(([key, value]) => fields[key] === value);
}

export function chatSettingTier(setting: ChatSetting, payload: unknown): ChatSettingTier {
  const raised = (setting.row.payloadTiers ?? [])
    .filter((rule) => matches(payload, rule.when))
    .map((rule) => rule.tier);
  if (raised.length > 0) return Math.max(...raised) as ChatSettingTier;
  if (!setting.entry.ownSide && requiredClientTier(setting.entry, payload) === "tighten") return 1;
  return setting.row.tier;
}
