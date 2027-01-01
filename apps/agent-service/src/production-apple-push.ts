import { createHash, randomBytes } from "node:crypto";
import {
  APPLE_LIVE_ACTIVITY_ATTRIBUTES_TYPE,
  type AppleLiveActivityPhase,
  type ApplePushActivityRun,
  type ApplePushConfiguration,
  type ApplePushDue,
  type ApplePushRegistration,
  type ApplePushSenderPort,
  type ApplePushSendResult,
  type ApplePushStorePort,
  type ApprovalRequest,
  type BackgroundWorkActivityRegistration,
  type DeviceActionRecord,
  type GovernedApprovalRequest,
  HER_WORDS_PUSH_PREFIX,
  interruptionOf,
  type LockScreenReason,
  type MemoryReminder,
  type MessageUrgency,
  type NotificationAction,
  type NotificationActionTokenInput,
  type OwnerNoticeOccurrence,
  type OwnerNoticeWords,
  type PairedDeviceScope,
  type PushClass,
  type PushLanding,
  type PushLocale,
  type PushOutboxItem,
  type PushReason,
  pushClassOf,
  systemNoticeId,
} from "@himawari-agent/application";
import { approvalHandsOver } from "@himawari-agent/application/action-intent-snapshot";
import type { ThreadBackgroundWork } from "@himawari-agent/gateway-contracts";
import { notificationActionHash } from "@himawari-agent/platform-node";
import {
  BACKGROUND_WORK_ACTIVITY_ATTRIBUTES_TYPE,
  type BackgroundWorkEntry,
  backgroundWorkContentState,
  backgroundWorkEntries,
  backgroundWorkStateDigest,
  isBackgroundWorkFinished,
  isBackgroundWorkLive,
} from "./background-work-activity.js";
import { DATA_EXPORT_RETENTION_MS } from "./data-pack/data-export-jobs.js";
import { PLACED_ON_MAC } from "./mac-placement.js";
import type { ModelRouteAnnouncement } from "./model-route-monitor.js";
import {
  type PhoneRequestKind,
  type PhoneRequests,
  phoneRequestNotificationId,
} from "./phone-requests.js";
import type { MemoryBackgroundAnnouncement } from "./production-memory-background-status.js";
import {
  PUSH_TEXT,
  type PushCompanionChannel,
  type PushContent,
  type PushWords,
  pushTopic,
} from "./production-push-outbox.js";

const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
const RATE_LIMIT_DELAY_MS = 60_000;
const PAYLOAD_BYTES = 4_096;
const WIDGET_EXPIRY_SECONDS = 3_600;
const BADGE_EXPIRY_SECONDS = 30 * 86_400;
const BADGE_COLLAPSE_ID = "himawari-badge";
const ACTIVITY_BATCH = 20;
const ACTIVITY_READ_BATCH = 500;
const BACKGROUND_END_LINGER_SECONDS = 30;
const SHOWN_WATCH_MS = 48 * 3_600_000;
const SHOWN_BATCH = 200;
const EXPIRED_IN_PLACE_WITHIN_MS = 3_600_000;
const CONCLUSION_LIFETIME_SECONDS = 24 * 3_600;
const TOKEN_PRUNE_AFTER_MS = 7 * 24 * 3_600_000;
const TERMINAL_PHASES: ReadonlySet<AppleLiveActivityPhase> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

const MODEL_REFUSAL_TEXT = {
  "zh-CN": {
    quota: "模型的额度用完了，要你去充值或调高花费上限",
    key: "模型服务不认现在的密钥或套餐，多半要你去续费或换密钥",
    busy: "模型服务现在太忙，过一会儿会自己好，你不用做什么",
    broken: "模型服务那边出了故障，等它修好就行，你不用做什么",
    other: "模型服务拒绝了请求，还不知道原因，先等一等",
  },
  en: {
    quota: "The model's quota is used up. Please add credit or raise the spend limit",
    key: "The model service doesn't accept the current key or plan. You probably need to renew it or change the key",
    busy: "The model service is too busy right now. It clears up by itself and there is nothing to do",
    broken: "The model service is having trouble. Just wait for it; there is nothing to do",
    other:
      "The model service refused the request and the reason isn't known yet. Please wait a bit",
  },
  ja: {
    quota: "モデルの利用枠を使い切りました。チャージするか上限を上げてください",
    key: "モデルサービスが今のキーかプランを受け付けません。更新かキーの変更が必要な可能性が高いです",
    busy: "モデルサービスが混み合っています。しばらくすると戻ります。操作は不要です",
    broken: "モデルサービス側で障害が起きています。復旧をお待ちください。操作は不要です",
    other: "モデルサービスに拒否されました。原因はまだわかりません。しばらくお待ちください",
  },
} as const satisfies Record<PushLocale, unknown>;

interface RefusedCall {
  readonly httpStatus: number | null;
  readonly quotaExceeded: boolean;
}

function modelRefusal(
  locale: PushLocale,
  { httpStatus: status, quotaExceeded }: RefusedCall,
): string {
  const text = MODEL_REFUSAL_TEXT[locale];
  if (quotaExceeded) return text.quota;
  if (status === 401 || status === 402 || status === 403) return text.key;
  if (status === 429) return text.busy;
  if (status !== null && status >= 500) return text.broken;
  return text.other;
}

export const APPLE_PUSH_TEXT = {
  "zh-CN": {
    approve: "同意",
    deny: "不同意",
    approveInApp: "看内容再定",
    progress: "Himawari 正在处理",
    untitled: "新对话",
    openTitle: "Himawari 想请你点开一下",
    openBody: "这台设备上有一件事在等着做",
    vaultTitle: "Himawari 请你批准一次使用",
    vaultBody: "点开后刷脸批准或拒绝",
    codeTitle: "Himawari 需要一个验证码",
    codeBody: (purpose: string, host: string) => `${purpose}（${host}）`,
    mcpGrantTitle: "有 agent 想接入 Himawari",
    mcpGrantBody: (name: string, host: string) =>
      `「${name}」（${host}）。点开后用面容 ID 批准或拒绝`,
    mcpGrantExpiredBody: (name: string) => `「${name}」想接入 Himawari`,
    signedInTitle: "新设备已登录",
    exportReadyTitle: "你的数据打包好了",
    exportReadyBody: (hours: number) => `${hours} 小时内存到手机上，之后服务器上的这份会删掉。`,
    exportFailedTitle: "数据没有打包成功",
    exportFailedBody: "点开可以再试一次。",
    modelDownTitle: "Himawari 现在回答不了",
    modelDownBody: (refused: RefusedCall) =>
      `${modelRefusal("zh-CN", refused)}。好了这条会自己变成“已恢复”`,
    modelUpTitle: "Himawari 已恢复",
    modelUpBody: (minutes: number) =>
      `刚才约 ${minutes < 60 ? `${minutes} 分钟` : `${Math.round(minutes / 60)} 小时`}回答不了，现在可以照常聊`,
    memoryBackgroundDownTitle: "整理记忆的活停了",
    memoryBackgroundDownBody: (since: string) =>
      `${since} 之后没再整理过。聊天不受影响，你不用做什么；好了会在这里说一声`,
    memoryBackgroundUpTitle: "整理记忆的活恢复了",
    memoryBackgroundUpBody: (minutes: number) =>
      `停了约 ${minutes < 60 ? `${minutes} 分钟` : `${Math.round(minutes / 60)} 小时`}，停着时攒下的会接着做`,
  },
  en: {
    approve: "Approve",
    deny: "Decline",
    approveInApp: "Review to approve",
    progress: "Himawari is working",
    untitled: "New chat",
    openTitle: "Himawari needs you to open the app",
    openBody: "Something is waiting to be done on this device",
    vaultTitle: "Himawari needs your approval",
    vaultBody: "Open to approve or decline with Face ID",
    codeTitle: "Himawari needs a verification code",
    codeBody: (purpose: string, host: string) => `${purpose} (${host})`,
    mcpGrantTitle: "An agent wants to connect to Himawari",
    mcpGrantBody: (name: string, host: string) =>
      `“${name}” (${host}). Open to approve or decline with Face ID`,
    mcpGrantExpiredBody: (name: string) => `“${name}” wanted to connect to Himawari`,
    signedInTitle: "New device signed in",
    exportReadyTitle: "Your data is ready",
    exportReadyBody: (hours: number) =>
      `Save it within ${hours} hours. After that the copy on the server is deleted.`,
    exportFailedTitle: "Your data couldn't be packed",
    exportFailedBody: "Open to try again.",
    modelDownTitle: "Himawari can't answer right now",
    modelDownBody: (refused: RefusedCall) =>
      `${modelRefusal("en", refused)}. This notification will change when it's back.`,
    modelUpTitle: "Himawari is back",
    modelUpBody: (minutes: number) =>
      `It couldn't answer for about ${minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`}. You can chat as usual.`,
    memoryBackgroundDownTitle: "Tidying up memories has stopped",
    memoryBackgroundDownBody: (since: string) =>
      `Nothing has been tidied since ${since}. Chat is not affected and there is nothing to do. You'll see a line here when it's fine again.`,
    memoryBackgroundUpTitle: "Tidying up memories is running again",
    memoryBackgroundUpBody: (minutes: number) =>
      `It was stopped for about ${minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`}. What piled up will be done next.`,
  },
  ja: {
    approve: "承認",
    deny: "承認しない",
    approveInApp: "内容を見て決める",
    progress: "Himawari が処理しています",
    untitled: "新しいチャット",
    openTitle: "Himawari を開いてください",
    openBody: "このデバイスで行う操作が待っています",
    vaultTitle: "Himawari が使用の承認を求めています",
    vaultBody: "開いて Face ID で承認または拒否",
    codeTitle: "Himawari が確認コードを求めています",
    codeBody: (purpose: string, host: string) => `${purpose}（${host}）`,
    mcpGrantTitle: "エージェントが Himawari への接続を求めています",
    mcpGrantBody: (name: string, host: string) =>
      `「${name}」（${host}）。開いて Face ID で承認または拒否`,
    mcpGrantExpiredBody: (name: string) => `「${name}」が Himawari への接続を求めていました`,
    signedInTitle: "新しいデバイスがログインしました",
    exportReadyTitle: "データの準備ができました",
    exportReadyBody: (hours: number) =>
      `${hours} 時間以内に保存してください。その後サーバー上のコピーは削除されます。`,
    exportFailedTitle: "データをまとめられませんでした",
    exportFailedBody: "開いてもう一度お試しください。",
    modelDownTitle: "Himawari は今答えられません",
    modelDownBody: (refused: RefusedCall) =>
      `${modelRefusal("ja", refused)}。復旧するとこの通知が変わります`,
    modelUpTitle: "Himawari が復旧しました",
    modelUpBody: (minutes: number) =>
      `約 ${minutes < 60 ? `${minutes} 分` : `${Math.round(minutes / 60)} 時間`}答えられませんでしたが、今は普通に話せます`,
    memoryBackgroundDownTitle: "記憶の整理が止まっています",
    memoryBackgroundDownBody: (since: string) =>
      `${since} 以降、整理していません。チャットに影響はなく、操作は不要です。戻ったらここでお知らせします`,
    memoryBackgroundUpTitle: "記憶の整理が再開しました",
    memoryBackgroundUpBody: (minutes: number) =>
      `約 ${minutes < 60 ? `${minutes} 分` : `${Math.round(minutes / 60)} 時間`}止まっていました。たまった分を続けて行います`,
  },
} as const satisfies Record<PushLocale, unknown>;

export interface ApplePushAction {
  readonly action: NotificationAction;
  readonly label: string;
  readonly labelBasis: "catalog" | "model";
  readonly polarity: "positive" | "negative";
  readonly token: string;
  readonly ownerPresence: boolean;
}

function clip(text: string, bytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= bytes) return text;
  let result = "";
  for (const character of text) {
    if (Buffer.byteLength(`${result}${character}…`, "utf8") > bytes) break;
    result += character;
  }
  return `${result}…`;
}

const INTERRUPTION_LEVELS = Object.freeze({
  low: "passive",
  normal: "active",
  high: "time-sensitive",
} as const satisfies Record<MessageUrgency, string>);

const LOCK_SCREEN_REASONS = Object.freeze({
  approval: "needs_you",
  scheduled_reminder: "needs_you",
  mail_reminder: "needs_you",
  proposal: "needs_you",
  her_words: "waiting_for_it",
  run_result: "waiting_for_it",
  unknown: "needs_you",
} as const satisfies Record<PushClass, LockScreenReason>);

export function applePushAlertPayload(input: {
  readonly title: string;
  readonly body: string;
  readonly landing: PushLanding;
  readonly tag: string;
  readonly kind: PushOutboxItem["kind"];
  readonly approvalRequestId?: string | undefined;
  readonly badge?: number | undefined;
  readonly actions: readonly ApplePushAction[];
  readonly urgency?: MessageUrgency | undefined;
  readonly reason: PushReason;
}): string {
  const build = (title: string, body: string) =>
    JSON.stringify({
      aps: {
        alert: { title, body },
        ...interruptionOf(
          input.reason,
          input.urgency !== undefined
            ? INTERRUPTION_LEVELS[input.urgency]
            : input.kind === "approval"
              ? "time-sensitive"
              : "active",
        ),
        ...(input.badge === undefined ? {} : { badge: input.badge }),
        "thread-id": input.kind,
        "mutable-content": 1,
        category: input.actions.length > 0 ? "himawari.actions" : "himawari.plain",
      },
      notificationId: input.tag,
      himawari: {
        v: 1,
        tag: input.tag,
        kind: input.kind,
        reason: input.reason,
        landing: input.landing,
        ...(input.approvalRequestId === undefined
          ? {}
          : { approvalRequestId: input.approvalRequestId }),
        actions: input.actions,
      },
    });
  const excess = (title: string, body: string) =>
    Buffer.byteLength(build(title, body), "utf8") - PAYLOAD_BYTES;
  const shorten = (text: string, overflow: number) =>
    clip(text, Math.max(0, Buffer.byteLength(text, "utf8") - overflow - 8));
  const bodyOverflow = excess(input.title, input.body);
  if (bodyOverflow <= 0) return build(input.title, input.body);
  const body = shorten(input.body, bodyOverflow);
  const titleOverflow = excess(input.title, body);
  if (titleOverflow <= 0) return build(input.title, body);
  return build(shorten(input.title, titleOverflow), body);
}

export function applePushOpenRequestPayload(input: {
  readonly title: string;
  readonly body: string;
  readonly tag: string;
  readonly actionId: string;
  readonly ownerPresence: boolean;
}): string {
  const reason: LockScreenReason = "needs_you";
  return JSON.stringify({
    aps: {
      alert: { title: input.title, body: input.body },
      ...interruptionOf(reason, input.ownerPresence ? "time-sensitive" : "active"),
      "thread-id": "device_action",
      category: "himawari.plain",
    },
    notificationId: phoneRequestNotificationId("device_action", input.actionId),
    himawari: {
      v: 1,
      tag: input.tag,
      kind: "device_action",
      reason,
      landing: { to: "device_action" } satisfies PushLanding,
      actionId: input.actionId,
      actions: [],
    },
  });
}

export const DEVICE_SIGNED_IN_PUSH_KIND = "device_signed_in" as const;
const DEVICE_SIGNED_IN_PUSH_LIFETIME_SECONDS = 86_400;

export function applePushDeviceSignedInPayload(input: {
  readonly title: string;
  readonly body: string;
  readonly deviceId: string;
}): string {
  const reason: LockScreenReason = "needs_you";
  return JSON.stringify({
    aps: {
      alert: { title: input.title, body: input.body },
      ...interruptionOf(reason, "active"),
      "thread-id": DEVICE_SIGNED_IN_PUSH_KIND,
      category: "himawari.plain",
    },
    himawari: {
      v: 1,
      tag: `device-signed-in-${input.deviceId}`,
      kind: DEVICE_SIGNED_IN_PUSH_KIND,
      reason,
      landing: { to: "device", deviceId: input.deviceId } satisfies PushLanding,
      deviceId: input.deviceId,
      actions: [],
    },
  });
}

export const DATA_EXPORT_PUSH_KIND = "data_export" as const;

export function applePushDataExportPayload(input: {
  readonly title: string;
  readonly body: string;
  readonly exportId: string;
}): string {
  const reason: LockScreenReason = "waiting_for_it";
  return JSON.stringify({
    aps: {
      alert: { title: input.title, body: input.body },
      ...interruptionOf(reason, "active"),
      "thread-id": DATA_EXPORT_PUSH_KIND,
      category: "himawari.plain",
    },
    himawari: {
      v: 1,
      tag: input.exportId,
      kind: DATA_EXPORT_PUSH_KIND,
      reason,
      landing: { to: "data_export" } satisfies PushLanding,
      actions: [],
    },
  });
}

export const VAULT_APPROVAL_PUSH_KIND = "vault_approval" as const;

export function applePushVaultApprovalPayload(input: {
  readonly title: string;
  readonly body: string;
  readonly requestId: string;
  readonly expired?: boolean;
}): string {
  const reason: PushReason = input.expired ? "settled" : "needs_you";
  return JSON.stringify({
    aps: {
      alert: { title: input.title, body: input.body },
      ...interruptionOf(reason, "time-sensitive"),
      "thread-id": VAULT_APPROVAL_PUSH_KIND,
      category: "himawari.plain",
    },
    notificationId: phoneRequestNotificationId("vault_approval", input.requestId),
    himawari: {
      v: 1,
      tag: `vault-${input.requestId}`,
      kind: VAULT_APPROVAL_PUSH_KIND,
      reason,
      landing: { to: "vault" } satisfies PushLanding,
      vaultRequestId: input.requestId,
      actions: [],
    },
  });
}

export const VAULT_CODE_PUSH_KIND = "vault_code" as const;
export const VAULT_CODE_PUSH_CATEGORY = "himawari.vault-code" as const;
const VAULT_CODE_BODY_BYTES = 360;

export function applePushVaultCodePayload(input: {
  readonly title: string;
  readonly body: string;
  readonly requestId: string;
}): string {
  const reason: LockScreenReason = "needs_you";
  return JSON.stringify({
    aps: {
      alert: { title: input.title, body: clip(input.body, VAULT_CODE_BODY_BYTES) },
      ...interruptionOf(reason, "time-sensitive"),
      "thread-id": VAULT_CODE_PUSH_KIND,
      category: VAULT_CODE_PUSH_CATEGORY,
    },
    notificationId: phoneRequestNotificationId("vault_code", input.requestId),
    himawari: {
      v: 1,
      tag: `vault-code-${input.requestId}`,
      kind: VAULT_CODE_PUSH_KIND,
      reason,
      landing: { to: "vault" } satisfies PushLanding,
      vaultCodeRequestId: input.requestId,
      actions: [],
    },
  });
}

export const MODEL_ROUTE_PUSH_KIND = "model_route" as const;
const MODEL_ROUTE_COLLAPSE_ID = "model-route";
const MODEL_ROUTE_LIFETIME_SECONDS = 24 * 3_600;

export function applePushModelRoutePayload(input: {
  readonly title: string;
  readonly body: string;
  readonly state: "down" | "up";
  readonly landing: PushLanding;
}): string {
  const reason: PushReason = input.state === "down" ? "waiting_for_it" : "settled";
  return JSON.stringify({
    aps: {
      alert: { title: input.title, body: input.body },
      ...interruptionOf(reason, "active"),
      "thread-id": MODEL_ROUTE_PUSH_KIND,
      category: "himawari.plain",
    },
    notificationId: systemNoticeId(MODEL_ROUTE_COLLAPSE_ID, reason),
    himawari: {
      v: 1,
      tag: MODEL_ROUTE_COLLAPSE_ID,
      kind: MODEL_ROUTE_PUSH_KIND,
      reason,
      state: input.state,
      landing: input.landing,
      actions: [],
    },
  });
}

const MEMORY_BACKGROUND_NOTICE_KIND = "memory_background";

export const MCP_GRANT_PUSH_KIND = "mcp_grant" as const;
const MCP_GRANT_NAME_BYTES = 120;

export function applePushMcpGrantPayload(input: {
  readonly title: string;
  readonly body: string;
  readonly grantId: string;
  readonly expired?: boolean;
}): string {
  const reason: PushReason = input.expired ? "settled" : "needs_you";
  return JSON.stringify({
    aps: {
      alert: { title: input.title, body: input.body },
      ...interruptionOf(reason, "time-sensitive"),
      "thread-id": MCP_GRANT_PUSH_KIND,
      category: "himawari.plain",
    },
    notificationId: phoneRequestNotificationId("mcp_grant", input.grantId),
    himawari: {
      v: 1,
      tag: `mcp-grant-${input.grantId}`,
      kind: MCP_GRANT_PUSH_KIND,
      reason,
      landing: { to: "agent_grant" } satisfies PushLanding,
      mcpGrantId: input.grantId,
      actions: [],
    },
  });
}

export function liveActivityPhase(status: string): AppleLiveActivityPhase {
  if (status === "completed" || status === "failed" || status === "cancelled") return status;
  if (status === "awaiting_approval") return "waiting_for_owner";
  if (status === "accepted" || status === "building_context") return "preparing";
  return "working";
}

function outageMinutes(outage: { readonly since: string; readonly recoveredAt: string }): number {
  return Math.max(
    1,
    Math.round((Date.parse(outage.recoveredAt) - Date.parse(outage.since)) / 60_000),
  );
}

export interface ProductionApplePushOptions extends PairedDeviceScope {
  readonly store: ApplePushStorePort;
  readonly sender: ApplePushSenderPort;
  readonly configuration: () => ApplePushConfiguration;
  readonly threadTitle: (threadId: string) => Promise<{ readonly title: string | null } | null>;
  readonly backgroundWork?: () => Promise<ThreadBackgroundWork>;
  readonly phoneRequests?: PhoneRequests;
  readonly keepNotice: (notice: OwnerNoticeOccurrence) => Promise<PushLanding>;
  readonly messageUrgency?: (messageId: string) => Promise<MessageUrgency | undefined>;
  readonly now: () => string;
  readonly randomBytes?: (size: number) => Buffer;
  readonly onDelivery?: (outcome: {
    readonly pushType: string;
    readonly kind: string;
    readonly code?: string;
  }) => void;
  readonly onFailure: (error: unknown) => void;
}

interface AskedOnPhone {
  readonly kind: PhoneRequestKind;
  readonly id: string;
  readonly expiresAt: string;
  readonly collapseId: string;
  readonly expired?: (locale: PushLocale) => string;
}

export class ProductionApplePush implements PushCompanionChannel {
  readonly #options: ProductionApplePushOptions;
  readonly #startedAt: string;
  readonly #widgetSentAt = new Map<string, number>();
  readonly #widgetDirty = new Set<string>();
  readonly #activityStarts = new Map<
    string,
    { readonly attempts: number; readonly notBefore: number }
  >();
  readonly #activitySent = new Map<string, { readonly phase: string; readonly at: number }>();
  readonly #activityRetries = new Map<
    string,
    { readonly phase: string; readonly attempts: number; readonly notBefore: number }
  >();
  readonly #backgroundStarts = new Map<
    string,
    { readonly attempts: number; readonly notBefore: number }
  >();
  readonly #backgroundLiveSince = new Map<string, number>();
  readonly #backgroundIdleSince = new Map<string, number>();
  readonly #badges = new Map<
    string,
    { readonly shown?: number; readonly attempts: number; readonly notBefore: number }
  >();
  readonly #concludeAgainAt = new Map<string, number>();
  readonly #asked = new Map<string, AskedOnPhone>();
  #widgetsDirtyForAll = true;
  #homeDigest: string | undefined;

  constructor(options: ProductionApplePushOptions) {
    this.#options = options;
    this.#startedAt = options.now();
  }

  #scope(): PairedDeviceScope {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
  }

  #configured(registration: Pick<ApplePushRegistration, "topic" | "environment">): boolean {
    const configuration = this.#options.configuration();
    return (
      configuration.topics.includes(registration.topic) &&
      configuration.environments.includes(registration.environment)
    );
  }

  requestWidgetRefresh(): void {
    this.#widgetsDirtyForAll = true;
  }

  async prepareWipe(deviceId: string): Promise<() => Promise<void>> {
    const registrations = (
      await this.#options.store.listRegistrations({
        ...this.#scope(),
        pushType: "alert",
        deviceId,
      })
    ).filter((registration) => this.#configured(registration));
    return async () => {
      const now = this.#options.now();
      for (const registration of registrations)
        await this.#transmit("background", "wipe", {
          token: registration.token,
          environment: registration.environment,
          topic: registration.topic,
          pushType: "background",
          priority: 5,
          expiresAtSeconds: Math.floor(Date.parse(now) / 1_000) + 30 * 86_400,
          collapseId: null,
          payload: JSON.stringify({
            aps: { "content-available": 1 },
            himawari: { v: 1, command: "wipe_local_data", deviceId },
          }),
        });
    };
  }

  async requestOpen(input: { readonly record: DeviceActionRecord }): Promise<void> {
    const { record } = input;
    try {
      const registrations = (
        await this.#options.store.listRegistrations({
          ...this.#scope(),
          pushType: "alert",
          deviceId: record.deviceId,
        })
      ).filter(
        (registration) => registration.status === "active" && this.#configured(registration),
      );
      const now = this.#options.now();
      const tag = `device-action-${record.id}`;
      this.#watch({
        kind: "device_action",
        id: record.id,
        expiresAt: record.expiresAt,
        collapseId: tag,
      });
      for (const registration of registrations) {
        const text = APPLE_PUSH_TEXT[registration.locale];
        const result = await this.#transmit("alert", "device_action", {
          token: registration.token,
          environment: registration.environment,
          topic: registration.topic,
          pushType: "alert",
          priority: 10,
          expiresAtSeconds: Math.floor(Date.parse(record.expiresAt) / 1_000),
          collapseId: tag,
          payload: applePushOpenRequestPayload({
            title: text.openTitle,
            body: text.openBody,
            tag,
            actionId: record.id,
            ownerPresence: record.ownerPresence,
          }),
        });
        await this.#applyRegistrationOutcome(registration, result, now);
      }
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  async announceSignedIn(device: { readonly id: string; readonly name: string }): Promise<void> {
    try {
      const registrations = (
        await this.#options.store.listRegistrations({ ...this.#scope(), pushType: "alert" })
      ).filter(
        (registration) =>
          registration.status === "active" &&
          registration.deviceId !== device.id &&
          this.#configured(registration),
      );
      const now = this.#options.now();
      for (const registration of registrations) {
        const text = APPLE_PUSH_TEXT[registration.locale];
        const result = await this.#transmit("alert", DEVICE_SIGNED_IN_PUSH_KIND, {
          token: registration.token,
          environment: registration.environment,
          topic: registration.topic,
          pushType: "alert",
          priority: 10,
          expiresAtSeconds:
            Math.floor(Date.parse(now) / 1_000) + DEVICE_SIGNED_IN_PUSH_LIFETIME_SECONDS,
          collapseId: `device-signed-in-${device.id}`,
          payload: applePushDeviceSignedInPayload({
            title: text.signedInTitle,
            body: device.name,
            deviceId: device.id,
          }),
        });
        await this.#applyRegistrationOutcome(registration, result, now);
      }
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  async announceDataExport(outcome: {
    readonly exportId: string;
    readonly state: "ready" | "failed";
  }): Promise<void> {
    try {
      const registrations = (
        await this.#options.store.listRegistrations({ ...this.#scope(), pushType: "alert" })
      ).filter(
        (registration) => registration.status === "active" && this.#configured(registration),
      );
      const now = this.#options.now();
      const ready = outcome.state === "ready";
      for (const registration of registrations) {
        const text = APPLE_PUSH_TEXT[registration.locale];
        const result = await this.#transmit("alert", DATA_EXPORT_PUSH_KIND, {
          token: registration.token,
          environment: registration.environment,
          topic: registration.topic,
          pushType: "alert",
          priority: 10,
          expiresAtSeconds: Math.floor(Date.parse(now) / 1_000) + DATA_EXPORT_RETENTION_MS / 1_000,
          collapseId: outcome.exportId,
          payload: applePushDataExportPayload({
            title: ready ? text.exportReadyTitle : text.exportFailedTitle,
            body: ready
              ? text.exportReadyBody(DATA_EXPORT_RETENTION_MS / 3_600_000)
              : text.exportFailedBody,
            exportId: outcome.exportId,
          }),
        });
        await this.#applyRegistrationOutcome(registration, result, now);
      }
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  async requestVaultApproval(input: {
    readonly requestId: string;
    readonly expiresAt: string;
  }): Promise<void> {
    try {
      const registrations = (
        await this.#options.store.listRegistrations({ ...this.#scope(), pushType: "alert" })
      ).filter(
        (registration) => registration.status === "active" && this.#configured(registration),
      );
      const collapseId = `vault-${input.requestId}`;
      this.#watch({
        kind: "vault_approval",
        id: input.requestId,
        expiresAt: input.expiresAt,
        collapseId,
        expired: (locale) =>
          applePushVaultApprovalPayload({
            title: PUSH_TEXT[locale].approvalExpired,
            body: APPLE_PUSH_TEXT[locale].vaultTitle,
            requestId: input.requestId,
            expired: true,
          }),
      });
      const now = this.#options.now();
      for (const registration of registrations) {
        const text = APPLE_PUSH_TEXT[registration.locale];
        const result = await this.#transmit("alert", VAULT_APPROVAL_PUSH_KIND, {
          token: registration.token,
          environment: registration.environment,
          topic: registration.topic,
          pushType: "alert",
          priority: 10,
          expiresAtSeconds: Math.floor(Date.parse(input.expiresAt) / 1_000),
          collapseId,
          payload: applePushVaultApprovalPayload({
            title: text.vaultTitle,
            body: text.vaultBody,
            requestId: input.requestId,
          }),
        });
        await this.#applyRegistrationOutcome(registration, result, now);
      }
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  async requestVaultCode(input: {
    readonly requestId: string;
    readonly origin: string;
    readonly purpose: string;
    readonly expiresAt: string;
  }): Promise<void> {
    const registrations = (
      await this.#options.store.listRegistrations({ ...this.#scope(), pushType: "alert" })
    ).filter((registration) => registration.status === "active" && this.#configured(registration));
    if (registrations.length === 0) throw new Error("VAULT_CODE_NO_PHONE");
    const collapseId = `vault-code-${input.requestId}`;
    this.#watch({
      kind: "vault_code",
      id: input.requestId,
      expiresAt: input.expiresAt,
      collapseId,
    });
    const now = this.#options.now();
    const host = new URL(input.origin).host;
    let delivered = 0;
    for (const registration of registrations) {
      const text = APPLE_PUSH_TEXT[registration.locale];
      const result = await this.#transmit("alert", VAULT_CODE_PUSH_KIND, {
        token: registration.token,
        environment: registration.environment,
        topic: registration.topic,
        pushType: "alert",
        priority: 10,
        expiresAtSeconds: Math.floor(Date.parse(input.expiresAt) / 1_000),
        collapseId,
        payload: applePushVaultCodePayload({
          title: text.codeTitle,
          body: text.codeBody(input.purpose, host),
          requestId: input.requestId,
        }),
      });
      if (result.kind === "sent") delivered += 1;
      await this.#applyRegistrationOutcome(registration, result, now);
    }
    if (delivered === 0) throw new Error("VAULT_CODE_NOT_DELIVERED");
  }

  async requestMcpGrant(input: {
    readonly id: string;
    readonly clientName: string;
    readonly clientHost: string;
    readonly expiresAt: string;
  }): Promise<void> {
    try {
      const registrations = (
        await this.#options.store.listRegistrations({ ...this.#scope(), pushType: "alert" })
      ).filter(
        (registration) => registration.status === "active" && this.#configured(registration),
      );
      const collapseId = `mcp-grant-${input.id}`.slice(0, 64);
      this.#watch({
        kind: "mcp_grant",
        id: input.id,
        expiresAt: input.expiresAt,
        collapseId,
        expired: (locale) =>
          applePushMcpGrantPayload({
            title: PUSH_TEXT[locale].approvalExpired,
            body: APPLE_PUSH_TEXT[locale].mcpGrantExpiredBody(
              clip(input.clientName, MCP_GRANT_NAME_BYTES),
            ),
            grantId: input.id,
            expired: true,
          }),
      });
      const now = this.#options.now();
      for (const registration of registrations) {
        const text = APPLE_PUSH_TEXT[registration.locale];
        const result = await this.#transmit("alert", MCP_GRANT_PUSH_KIND, {
          token: registration.token,
          environment: registration.environment,
          topic: registration.topic,
          pushType: "alert",
          priority: 10,
          expiresAtSeconds: Math.floor(Date.parse(input.expiresAt) / 1_000),
          collapseId,
          payload: applePushMcpGrantPayload({
            title: text.mcpGrantTitle,
            body: text.mcpGrantBody(
              clip(input.clientName, MCP_GRANT_NAME_BYTES),
              clip(input.clientHost, MCP_GRANT_NAME_BYTES),
            ),
            grantId: input.id,
          }),
        });
        await this.#applyRegistrationOutcome(registration, result, now);
      }
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  async announceMemoryBackground(
    announcement: MemoryBackgroundAnnouncement,
    timeZone: string,
  ): Promise<void> {
    await this.#options.keepNotice({
      kind: MEMORY_BACKGROUND_NOTICE_KIND,
      occurrence: `${announcement.state}:${announcement.since}`,
      at: this.#options.now(),
      words: (locale) => {
        const text = APPLE_PUSH_TEXT[locale];
        return announcement.state === "down"
          ? {
              title: text.memoryBackgroundDownTitle,
              body: text.memoryBackgroundDownBody(
                new Intl.DateTimeFormat(locale, {
                  timeZone,
                  hour: "2-digit",
                  minute: "2-digit",
                  hourCycle: "h23",
                }).format(new Date(announcement.since)),
              ),
            }
          : {
              title: text.memoryBackgroundUpTitle,
              body: text.memoryBackgroundUpBody(outageMinutes(announcement)),
            };
      },
    });
  }

  async announceModelRoute(announcement: ModelRouteAnnouncement): Promise<void> {
    const words = (locale: PushLocale): OwnerNoticeWords => {
      const text = APPLE_PUSH_TEXT[locale];
      return announcement.state === "down"
        ? { title: text.modelDownTitle, body: text.modelDownBody(announcement) }
        : { title: text.modelUpTitle, body: text.modelUpBody(outageMinutes(announcement)) };
    };
    const now = this.#options.now();
    const landing = await this.#options.keepNotice({
      kind: MODEL_ROUTE_PUSH_KIND,
      occurrence: `${announcement.state}:${announcement.since}`,
      at: now,
      words,
    });
    const registrations = (
      await this.#options.store.listRegistrations({ ...this.#scope(), pushType: "alert" })
    ).filter((registration) => registration.status === "active" && this.#configured(registration));
    for (const registration of registrations) {
      const result = await this.#transmit("alert", MODEL_ROUTE_PUSH_KIND, {
        token: registration.token,
        environment: registration.environment,
        topic: registration.topic,
        pushType: "alert",
        priority: announcement.state === "down" ? 10 : 5,
        expiresAtSeconds: Math.floor(Date.parse(now) / 1_000) + MODEL_ROUTE_LIFETIME_SECONDS,
        collapseId: MODEL_ROUTE_COLLAPSE_ID,
        payload: applePushModelRoutePayload({
          ...words(registration.locale),
          state: announcement.state,
          landing,
        }),
      });
      await this.#applyRegistrationOutcome(registration, result, now);
    }
  }

  async #transmit(
    pushType: string,
    kind: string,
    request: Parameters<ApplePushSenderPort["send"]>[0],
  ): Promise<ApplePushSendResult> {
    let result: ApplePushSendResult;
    try {
      result = await this.#options.sender.send(request);
    } catch (error) {
      this.#options.onFailure(error);
      result = { kind: "retry", code: "APNS_NETWORK" };
    }
    this.#options.onDelivery?.({
      pushType,
      kind: `${kind}.${result.kind}`,
      ...("code" in result ? { code: result.code } : {}),
    });
    return result;
  }

  async #applyRegistrationOutcome(
    registration: ApplePushRegistration,
    result: ApplePushSendResult,
    now: string,
  ): Promise<void> {
    if (result.kind === "sent")
      await this.#options.store.markRegistration({
        ...this.#scope(),
        registrationId: registration.id,
        status: "active",
        failureCode: null,
        deliveredAt: now,
        now,
      });
    else if (result.kind === "gone")
      await this.#options.store.markRegistration({
        ...this.#scope(),
        registrationId: registration.id,
        status: "disabled",
        failureCode: result.code,
        deliveredAt: null,
        now,
      });
  }

  async deliver(input: Parameters<PushCompanionChannel["deliver"]>[0]): Promise<void> {
    const { store } = this.#options;
    const { now } = input;
    await store.routeOutbox({ ...this.#scope(), now });
    const due = await store.listDue({ ...this.#scope(), now, limit: input.batch });
    for (const entry of due) {
      const { item } = entry;
      const placedBefore = entry.attempt?.lastCode === PLACED_ON_MAC;
      if (placedBefore) input.placedBefore(item);
      if (Date.parse(now) >= Date.parse(item.expiresAt)) {
        await this.#record(entry, now, "expired", null);
        continue;
      }
      if (!input.kinds.includes(item.kind)) {
        await this.#record(entry, now, "suppressed", "PUSH_KIND_OFF");
        continue;
      }
      let content: Awaited<ReturnType<typeof input.content>>;
      try {
        content = await input.content(item);
      } catch (error) {
        this.#options.onFailure(error);
        await this.#retryLater(entry, now, "PUSH_CONTENT_UNREADABLE");
        continue;
      }
      if (content.expired) {
        await this.#record(entry, now, "expired", null);
        continue;
      }
      const route = await input.route(item);
      if (route === "mac" && !placedBefore)
        await this.#record(entry, now, "pending", PLACED_ON_MAC);
      if (route !== "phone") continue;
      const onlyOn = input.answeredOnlyOn(item);
      if (onlyOn !== null && onlyOn !== entry.registration.deviceId) {
        await this.#record(entry, now, "suppressed", "PUSH_ANSWERED_ELSEWHERE");
        continue;
      }
      if (input.visible(item)) {
        await this.#record(entry, now, "suppressed", null);
        continue;
      }
      if (!this.#configured(entry.registration)) {
        await this.#record(entry, now, "failed", "APNS_TOPIC_NOT_CONFIGURED", 1);
        continue;
      }
      const locale = input.accountLocale ?? entry.registration.locale;
      await this.#sendAlert(entry, now, content, await input.badge(), locale, input.approvals);
    }
    await store.routeOutbox({ ...this.#scope(), now });
    await store.prune({
      ...this.#scope(),
      expiredBefore: new Date(Date.parse(now) - TOKEN_PRUNE_AFTER_MS).toISOString(),
      limit: 200,
    });
  }

  async conclude(input: Parameters<PushCompanionChannel["conclude"]>[0]): Promise<void> {
    const { store } = this.#options;
    const { now } = input;
    await this.#concludeRequests(now, input.accountLocale);
    const shown = await store.listShown({
      ...this.#scope(),
      since: new Date(Date.parse(now) - SHOWN_WATCH_MS).toISOString(),
      limit: SHOWN_BATCH,
    });
    for (const entry of shown) {
      const { item, registration } = entry;
      const key = `${item.sourceKey} ${registration.id}`;
      if (Date.parse(now) < (this.#concludeAgainAt.get(key) ?? 0)) continue;
      const fate = await input.fate(item);
      if (fate.now === "waiting") continue;
      const locale = input.accountLocale ?? registration.locale;
      const tooLate =
        fate.now === "expired" &&
        Date.parse(now) - Date.parse(fate.since) > EXPIRED_IN_PLACE_WITHIN_MS;
      const result =
        tooLate || !this.#configured(registration)
          ? undefined
          : fate.now === "expired"
            ? await this.#sayExpired(entry, now, fate.build(locale))
            : await this.#withdraw(registration, pushTopic(item.sourceKey), now);
      if (result?.kind === "retry" || result?.kind === "rate_limited") {
        this.#concludeAgainAt.set(key, Date.parse(now) + RETRY_DELAYS_MS[0]);
        continue;
      }
      this.#concludeAgainAt.delete(key);
      if (result) await this.#applyRegistrationOutcome(registration, result, now);
      await store.concludeShown({
        ...this.#scope(),
        sourceKey: item.sourceKey,
        registrationId: registration.id,
        code: fate.now === "expired" ? "PUSH_EXPIRED_IN_PLACE" : "PUSH_WITHDRAWN",
        now,
      });
    }
  }

  #watch(asked: AskedOnPhone): void {
    if (this.#options.phoneRequests) this.#asked.set(asked.collapseId, asked);
  }

  async settledRequests(notificationIds: readonly string[]): Promise<readonly string[]> {
    return (await this.#options.phoneRequests?.settled(notificationIds)) ?? [];
  }

  async #concludeRequests(now: string, accountLocale: PushLocale | null): Promise<void> {
    const { phoneRequests } = this.#options;
    if (!phoneRequests || this.#asked.size === 0) return;
    for (const asked of [...this.#asked.values()]) {
      if (await phoneRequests.isWaiting(asked.kind, asked.id)) continue;
      this.#asked.delete(asked.collapseId);
      const { expired } = asked;
      const ranOut = Date.parse(now) >= Date.parse(asked.expiresAt);
      const registrations = (
        await this.#options.store.listRegistrations({ ...this.#scope(), pushType: "alert" })
      ).filter(
        (registration) => registration.status === "active" && this.#configured(registration),
      );
      for (const registration of registrations) {
        const result =
          ranOut && expired
            ? await this.#transmit("alert", `${asked.kind}-expired`, {
                token: registration.token,
                environment: registration.environment,
                topic: registration.topic,
                pushType: "alert",
                priority: 5,
                expiresAtSeconds: Math.floor(Date.parse(now) / 1_000) + CONCLUSION_LIFETIME_SECONDS,
                collapseId: asked.collapseId,
                payload: expired(accountLocale ?? registration.locale),
              })
            : await this.#withdraw(
                registration,
                phoneRequestNotificationId(asked.kind, asked.id),
                now,
              );
        await this.#applyRegistrationOutcome(registration, result, now);
      }
    }
  }

  async #sayExpired(
    { item, registration }: ApplePushDue,
    now: string,
    content: PushWords,
  ): Promise<ApplePushSendResult> {
    const tag = pushTopic(item.sourceKey);
    return this.#transmit("alert", `${item.kind}-expired`, {
      token: registration.token,
      environment: registration.environment,
      topic: registration.topic,
      pushType: "alert",
      priority: 5,
      expiresAtSeconds: Math.floor(Date.parse(now) / 1_000) + CONCLUSION_LIFETIME_SECONDS,
      collapseId: tag,
      payload: applePushAlertPayload({
        title: content.title,
        body: content.body,
        landing: content.landing,
        tag,
        kind: item.kind,
        reason: "settled",
        actions: [],
      }),
    });
  }

  async #withdraw(
    registration: ApplePushRegistration,
    notificationId: string,
    now: string,
  ): Promise<ApplePushSendResult> {
    return this.#transmit("background", "withdraw", {
      token: registration.token,
      environment: registration.environment,
      topic: registration.topic,
      pushType: "background",
      priority: 5,
      expiresAtSeconds: Math.floor(Date.parse(now) / 1_000) + CONCLUSION_LIFETIME_SECONDS,
      collapseId: null,
      payload: JSON.stringify({ aps: { "content-available": 1 }, notificationId }),
    });
  }

  async #actions(
    entry: ApplePushDue,
    now: string,
    locale: PushLocale,
    approval: ApprovalRequest | undefined,
  ): Promise<readonly ApplePushAction[]> {
    if (entry.item.kind !== "approval" || !approval) return [];
    const { display } = approval as GovernedApprovalRequest;
    if (approvalHandsOver(display) || display?.purchase) return [];
    const ownerPresence =
      (approval as ApprovalRequest & { recentAuthenticationRequired?: boolean })
        .recentAuthenticationRequired === true;
    const text = APPLE_PUSH_TEXT[locale];
    const random = this.#options.randomBytes ?? randomBytes;
    const bound = {
      requestId: approval.id,
      revision: approval.revision,
      snapshotHash: approval.semanticSnapshotHash,
    };
    const actions: ApplePushAction[] = [
      {
        action: "approve",
        label: ownerPresence ? text.approveInApp : text.approve,
        labelBasis: "catalog",
        polarity: "positive",
        token: random(32).toString("base64url"),
        ownerPresence,
      },
      {
        action: "deny",
        label: text.deny,
        labelBasis: "catalog",
        polarity: "negative",
        token: random(32).toString("base64url"),
        ownerPresence: false,
      },
    ];
    const lifetime = this.#options.configuration().actionTokenLifetimeSeconds * 1_000;
    await this.#options.store.issueActionTokens({
      ...this.#scope(),
      deviceId: entry.registration.deviceId,
      sourceKey: entry.item.sourceKey,
      tokens: actions.map(
        ({ action, token, ownerPresence: presence }): NotificationActionTokenInput => ({
          tokenHash: notificationActionHash(token),
          action,
          ownerPresence: presence,
          approval: bound,
        }),
      ),
      now,
      expiresAt: new Date(
        Math.min(Date.parse(approval.expiresAt), Date.parse(now) + lifetime),
      ).toISOString(),
    });
    return actions;
  }

  async #sendAlert(
    entry: ApplePushDue,
    now: string,
    content: Extract<PushContent, { expired: false }>,
    badge: number | undefined,
    locale: PushLocale,
    approvals: readonly ApprovalRequest[],
  ): Promise<void> {
    const { item, registration, attempt } = entry;
    const tag = pushTopic(item.sourceKey);
    const built = content.build(locale);
    const urgency = item.sourceKey.startsWith(HER_WORDS_PUSH_PREFIX)
      ? await this.#options.messageUrgency?.(item.sourceRef)
      : undefined;
    const approval =
      item.kind === "approval" ? approvals.find(({ id }) => id === item.sourceRef) : undefined;
    const result = await this.#transmit("alert", item.kind, {
      token: registration.token,
      environment: registration.environment,
      topic: registration.topic,
      pushType: "alert",
      priority: item.kind === "run" || urgency === "low" ? 5 : 10,
      expiresAtSeconds: Math.floor(Date.parse(item.expiresAt) / 1_000),
      collapseId: tag,
      payload: applePushAlertPayload({
        title: built.title,
        body: built.body,
        landing: built.landing,
        tag,
        kind: item.kind,
        approvalRequestId: approval?.id,
        badge,
        urgency,
        reason: LOCK_SCREEN_REASONS[pushClassOf(item)],
        actions: await this.#actions(entry, now, locale, approval),
      }),
    });
    const attempts = (attempt?.attempts ?? 0) + 1;
    if (result.kind === "sent" && badge !== undefined)
      this.#badges.set(registration.id, { shown: badge, attempts: 0, notBefore: 0 });
    if (result.kind === "sent") await this.#record(entry, now, "sent", null, attempts);
    else if (result.kind === "gone") await this.#record(entry, now, "gone", result.code, attempts);
    else if (result.kind === "rejected" || result.kind === "too_large")
      await this.#record(entry, now, "failed", result.code, attempts);
    else
      await this.#retryLater(
        entry,
        now,
        result.code,
        attempts,
        result.kind === "rate_limited" ? RATE_LIMIT_DELAY_MS : undefined,
      );
    await this.#applyRegistrationOutcome(registration, result, now);
  }

  async #retryLater(
    entry: ApplePushDue,
    now: string,
    code: string,
    attempts = (entry.attempt?.attempts ?? 0) + 1,
    delayMs?: number,
  ): Promise<void> {
    if (attempts > RETRY_DELAYS_MS.length) await this.#record(entry, now, "failed", code, attempts);
    else
      await this.#record(entry, now, "pending", code, attempts, {
        delayMs: delayMs ?? RETRY_DELAYS_MS[attempts - 1] ?? RETRY_DELAYS_MS[0],
      });
  }

  async #record(
    entry: ApplePushDue,
    now: string,
    status: "pending" | "sent" | "suppressed" | "expired" | "gone" | "failed",
    code: string | null,
    attempts = entry.attempt?.attempts ?? 0,
    retry?: { readonly delayMs: number },
  ): Promise<void> {
    await this.#options.store.recordAttempt({
      ...this.#scope(),
      sourceKey: entry.item.sourceKey,
      registrationId: entry.registration.id,
      status,
      attempts,
      nextAttemptAt: retry ? new Date(Date.parse(now) + retry.delayMs).toISOString() : null,
      lastCode: code,
      tag: pushTopic(entry.item.sourceKey),
      now,
    });
  }

  async maintain(input: Parameters<PushCompanionChannel["maintain"]>[0]): Promise<void> {
    const digest = homeDigest(input.approvals, input.reminders);
    if (digest !== this.#homeDigest) {
      this.#homeDigest = digest;
      this.#widgetsDirtyForAll = true;
    }
    await this.#refreshBadges(input.now, input.badge);
    await this.#refreshWidgets(input.now);
    await this.#updateActivities(input.now, input.accountLocale, input.visible);
    await this.#updateBackgroundActivities(input.now, input.accountLocale, input.visible);
  }

  async #refreshBadges(now: string, count: () => Promise<number | undefined>): Promise<void> {
    const registrations = (
      await this.#options.store.listRegistrations({
        ...this.#scope(),
        pushType: "alert",
        deviceKind: "iphone",
      })
    ).filter((registration) => registration.status === "active" && this.#configured(registration));
    const registered = new Set(registrations.map(({ id }) => id));
    for (const id of this.#badges.keys()) if (!registered.has(id)) this.#badges.delete(id);
    if (registrations.length === 0) return;
    const badge = await count();
    if (badge === undefined) return;
    const at = Date.parse(now);
    for (const registration of registrations) {
      const last = this.#badges.get(registration.id);
      if (last && (last.shown === badge || at < last.notBefore)) continue;
      const result = await this.#transmit("alert", "badge", {
        token: registration.token,
        environment: registration.environment,
        topic: registration.topic,
        pushType: "alert",
        priority: 5,
        expiresAtSeconds: Math.floor(at / 1_000) + BADGE_EXPIRY_SECONDS,
        collapseId: BADGE_COLLAPSE_ID,
        payload: JSON.stringify({ aps: { badge } }),
      });
      if (result.kind === "sent")
        this.#badges.set(registration.id, { shown: badge, attempts: 0, notBefore: 0 });
      else {
        const attempts = (last?.attempts ?? 0) + 1;
        const delay = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1] ?? 0;
        this.#badges.set(registration.id, {
          ...(last?.shown === undefined ? {} : { shown: last.shown }),
          attempts,
          notBefore: at + delay,
        });
      }
      await this.#applyRegistrationOutcome(registration, result, now);
    }
  }

  async #refreshWidgets(now: string): Promise<void> {
    if (!this.#widgetsDirtyForAll && this.#widgetDirty.size === 0) return;
    const registrations = await this.#options.store.listRegistrations({
      ...this.#scope(),
      pushType: "widgets",
    });
    if (this.#widgetsDirtyForAll) {
      for (const { deviceId } of registrations) this.#widgetDirty.add(deviceId);
      this.#widgetsDirtyForAll = false;
    }
    const at = Date.parse(now);
    const minimum = this.#options.configuration().widgetRefreshMinimumSeconds * 1_000;
    for (const deviceId of [...this.#widgetDirty]) {
      const registration = registrations.find((candidate) => candidate.deviceId === deviceId);
      if (!registration || !this.#configured(registration)) {
        this.#widgetDirty.delete(deviceId);
        continue;
      }
      const last = this.#widgetSentAt.get(deviceId);
      if (last !== undefined && at - last < minimum) continue;
      this.#widgetDirty.delete(deviceId);
      this.#widgetSentAt.set(deviceId, at);
      const result = await this.#transmit("widgets", "refresh", {
        token: registration.token,
        environment: registration.environment,
        topic: registration.topic,
        pushType: "widgets",
        priority: 5,
        expiresAtSeconds: Math.floor(at / 1_000) + WIDGET_EXPIRY_SECONDS,
        collapseId: null,
        payload: JSON.stringify({ aps: { "content-changed": true } }),
      });
      await this.#applyRegistrationOutcome(registration, result, now);
    }
  }

  async #title(threadId: string, locale: PushLocale): Promise<string> {
    return (await this.#options.threadTitle(threadId))?.title ?? APPLE_PUSH_TEXT[locale].untitled;
  }

  async #updateBackgroundActivities(
    now: string,
    accountLocale: PushLocale | null,
    visible: boolean,
  ): Promise<void> {
    const { store, backgroundWork } = this.#options;
    if (!backgroundWork) return;
    const registrations = await store.listBackgroundActivities(this.#scope());
    if (registrations.length === 0) {
      this.#backgroundStarts.clear();
      this.#backgroundLiveSince.clear();
      this.#backgroundIdleSince.clear();
      return;
    }
    let entries: readonly BackgroundWorkEntry[];
    try {
      entries = backgroundWorkEntries(await backgroundWork());
    } catch (error) {
      this.#options.onFailure(error);
      return;
    }
    const configuration = this.#options.configuration();
    const at = Date.parse(now);
    const seconds = Math.floor(at / 1_000);
    const bySubthread = new Map(entries.map((entry) => [entry.subthread.subthreadId, entry]));
    for (const [id, entry] of bySubthread) {
      const { subthread } = entry;
      if (isBackgroundWorkLive(subthread)) {
        if (!this.#backgroundLiveSince.has(id)) this.#backgroundLiveSince.set(id, at);
        this.#backgroundIdleSince.delete(id);
      } else {
        this.#backgroundLiveSince.delete(id);
        if (!this.#backgroundIdleSince.has(id)) this.#backgroundIdleSince.set(id, at);
      }
    }
    for (const map of [this.#backgroundLiveSince, this.#backgroundIdleSince])
      for (const id of map.keys()) if (!bySubthread.has(id)) map.delete(id);
    const starters = registrations.filter(({ subthreadId }) => subthreadId === "");
    const running = registrations.filter(({ subthreadId }) => subthreadId !== "");
    const startAfter = configuration.liveActivityStartAfterSeconds * 1_000;
    const minimum = configuration.liveActivityUpdateMinimumSeconds * 1_000;
    for (const registration of running) {
      const entry = bySubthread.get(registration.subthreadId);
      if (registration.token === null) {
        const waiting = this.#backgroundIdleSince.get(registration.subthreadId);
        if (
          !entry ||
          isBackgroundWorkFinished(entry.subthread) ||
          (waiting !== undefined && at - waiting >= startAfter)
        )
          await this.#dropBackgroundActivity(registration.deviceId, registration.subthreadId);
        continue;
      }
      const idleSince = this.#backgroundIdleSince.get(registration.subthreadId);
      const ended =
        !entry ||
        isBackgroundWorkFinished(entry.subthread) ||
        (idleSince !== undefined && at - idleSince >= startAfter);
      if (!this.#configured(registration)) {
        if (ended)
          await this.#dropBackgroundActivity(registration.deviceId, registration.subthreadId);
        continue;
      }
      const state = entry
        ? backgroundWorkContentState(entry.subthread, clip)
        : {
            phase: "finished" as const,
            step: 0,
            stepCount: 0,
            completedCount: 0,
            activity: null,
            updatedAt: now,
          };
      const finalState = ended ? { ...state, phase: "finished" as const } : state;
      const digest = backgroundWorkStateDigest(finalState);
      if (!ended) {
        if (registration.stateDigest === digest) continue;
        if (registration.pushedAt !== null && at - Date.parse(registration.pushedAt) < minimum)
          continue;
      }
      const result = await this.#transmit(
        "liveactivity",
        ended ? "background_end" : "background_update",
        {
          token: registration.token,
          environment: registration.environment,
          topic: registration.topic,
          pushType: "liveactivity",
          priority: ended || finalState.phase === "waiting_for_owner" ? 10 : 5,
          expiresAtSeconds: seconds + configuration.liveActivityStaleAfterSeconds,
          collapseId: null,
          payload: JSON.stringify({
            aps: {
              timestamp: seconds,
              event: ended ? "end" : "update",
              "content-state": finalState,
              ...(ended
                ? { "dismissal-date": seconds + BACKGROUND_END_LINGER_SECONDS }
                : { "stale-date": seconds + configuration.liveActivityStaleAfterSeconds }),
            },
          }),
        },
      );
      if (ended || result.kind === "gone") {
        await this.#dropBackgroundActivity(registration.deviceId, registration.subthreadId);
        continue;
      }
      await store.markBackgroundActivity({
        ...this.#scope(),
        registrationId: registration.id,
        stateDigest: result.kind === "retry" || result.kind === "rate_limited" ? null : digest,
        pushedAt: now,
      });
    }
    const live = [...bySubthread.values()].filter(({ subthread }) => {
      const since = this.#backgroundLiveSince.get(subthread.subthreadId);
      return subthread.startedBy === "owner" && since !== undefined && at - since >= startAfter;
    });
    if (starters.length === 0 || visible || live.length === 0) {
      this.#pruneBackgroundStarts(starters, live);
      return;
    }
    const limit = configuration.liveActivityRegistrationsPerDevice;
    let started = 0;
    for (const starter of starters) {
      const present = new Set(
        registrations
          .filter(
            ({ deviceId, subthreadId }) => deviceId === starter.deviceId && subthreadId !== "",
          )
          .map(({ subthreadId }) => subthreadId),
      );
      for (const entry of live) {
        const { subthread } = entry;
        const key = `${starter.deviceId}\n${subthread.subthreadId}`;
        const remembered = this.#backgroundStarts.get(key);
        if (
          started >= ACTIVITY_BATCH ||
          present.size >= limit ||
          present.has(subthread.subthreadId) ||
          (remembered !== undefined && at < remembered.notBefore) ||
          starter.token === null ||
          !this.#configured(starter)
        )
          continue;
        const locale = accountLocale ?? starter.locale;
        const state = backgroundWorkContentState(subthread, clip);
        const pending = await store.saveBackgroundActivity({
          ...this.#scope(),
          id: `bwa_${(this.#options.randomBytes ?? randomBytes)(16).toString("base64url")}`,
          deviceId: starter.deviceId,
          subthreadId: subthread.subthreadId,
          token: null,
          environment: starter.environment,
          topic: starter.topic,
          locale: starter.locale,
          startedAt: now,
          activityLimit: limit,
          now,
        });
        started += 1;
        const result = await this.#transmit("liveactivity", "background_start", {
          token: starter.token,
          environment: starter.environment,
          topic: starter.topic,
          pushType: "liveactivity",
          priority: 10,
          expiresAtSeconds: seconds + configuration.liveActivityStaleAfterSeconds,
          collapseId: null,
          payload: JSON.stringify({
            aps: {
              timestamp: seconds,
              event: "start",
              "content-state": state,
              "stale-date": seconds + configuration.liveActivityStaleAfterSeconds,
              "attributes-type": BACKGROUND_WORK_ACTIVITY_ATTRIBUTES_TYPE,
              attributes: {
                subthreadId: subthread.subthreadId,
                matter: entry.matter,
                title: subthread.title,
              },
              alert: {
                title: APPLE_PUSH_TEXT[locale].progress,
                body: clip(subthread.title ?? entry.matter, 120),
              },
            },
          }),
        });
        if (result.kind === "sent") {
          present.add(subthread.subthreadId);
          this.#backgroundStarts.delete(key);
          await store.markBackgroundActivity({
            ...this.#scope(),
            registrationId: pending.id,
            stateDigest: backgroundWorkStateDigest(state),
            pushedAt: now,
          });
          continue;
        }
        await this.#dropBackgroundActivity(starter.deviceId, subthread.subthreadId);
        const attempts = (remembered?.attempts ?? 0) + 1;
        this.#backgroundStarts.set(key, {
          attempts,
          notBefore:
            (result.kind === "rate_limited" || result.kind === "retry") &&
            attempts <= RETRY_DELAYS_MS.length
              ? at + (RETRY_DELAYS_MS[attempts - 1] ?? RATE_LIMIT_DELAY_MS)
              : Number.POSITIVE_INFINITY,
        });
        if (result.kind === "gone")
          await store.removeBackgroundActivity({
            ...this.#scope(),
            deviceId: starter.deviceId,
            subthreadId: "",
          });
      }
    }
    this.#pruneBackgroundStarts(starters, live);
  }

  #pruneBackgroundStarts(
    starters: readonly BackgroundWorkActivityRegistration[],
    live: readonly BackgroundWorkEntry[],
  ): void {
    const devices = new Set(starters.map(({ deviceId }) => deviceId));
    const subthreads = new Set(live.map(({ subthread }) => subthread.subthreadId));
    for (const key of this.#backgroundStarts.keys()) {
      const separator = key.indexOf("\n");
      if (!devices.has(key.slice(0, separator)) || !subthreads.has(key.slice(separator + 1)))
        this.#backgroundStarts.delete(key);
    }
  }

  async #dropBackgroundActivity(deviceId: string, subthreadId: string): Promise<void> {
    await this.#options.store.removeBackgroundActivity({
      ...this.#scope(),
      deviceId,
      subthreadId,
    });
  }

  async #updateActivities(
    now: string,
    accountLocale: PushLocale | null,
    visible: boolean,
  ): Promise<void> {
    const { store } = this.#options;
    const registrations = await store.listRegistrations({
      ...this.#scope(),
      pushType: "liveactivity",
    });
    const registered = new Set(registrations.map(({ id }) => id));
    for (const sent of [this.#activitySent, this.#activityRetries])
      for (const id of sent.keys()) if (!registered.has(id)) sent.delete(id);
    if (registrations.length === 0) {
      this.#activityStarts.clear();
      return;
    }
    const configuration = this.#options.configuration();
    const at = Date.parse(now);
    const seconds = Math.floor(at / 1_000);
    const starters = registrations.filter(({ activityRef }) => activityRef === "");
    const running = registrations.filter(({ activityRef }) => activityRef !== "");
    if (starters.length === 0) this.#activityStarts.clear();
    if (starters.length > 0 && (!visible || this.#activityStarts.size > 0)) {
      const runs = await store.listActivityRuns({
        ...this.#scope(),
        createdAfter: this.#startedAt,
        createdBefore: new Date(
          at - configuration.liveActivityStartAfterSeconds * 1_000,
        ).toISOString(),
        limit: ACTIVITY_BATCH,
      });
      const devices = new Set(starters.map(({ deviceId }) => deviceId));
      const remembered = [...this.#activityStarts.keys()].slice(0, ACTIVITY_READ_BATCH);
      const unfinished = new Set(
        (
          await store.readActivityRuns({
            ...this.#scope(),
            runIds: [...new Set(remembered.map((key) => key.slice(key.indexOf("\n") + 1)))],
          })
        )
          .filter(({ status }) => !TERMINAL_PHASES.has(liveActivityPhase(status)))
          .map(({ runId }) => runId),
      );
      for (const key of remembered) {
        const separator = key.indexOf("\n");
        if (!unfinished.has(key.slice(separator + 1)) || !devices.has(key.slice(0, separator)))
          this.#activityStarts.delete(key);
      }
      for (const run of visible ? [] : runs)
        for (const registration of starters) {
          const key = `${registration.deviceId}\n${run.runId}`;
          const started = this.#activityStarts.get(key);
          if (
            (started !== undefined && at < started.notBefore) ||
            running.some(
              (candidate) =>
                candidate.deviceId === registration.deviceId && candidate.activityRef === run.runId,
            ) ||
            !this.#configured(registration)
          )
            continue;
          const locale = accountLocale ?? registration.locale;
          const title = await this.#title(run.threadId, locale);
          const result = await this.#transmit("liveactivity", "start", {
            token: registration.token,
            environment: registration.environment,
            topic: registration.topic,
            pushType: "liveactivity",
            priority: 10,
            expiresAtSeconds: seconds + configuration.liveActivityStaleAfterSeconds,
            collapseId: null,
            payload: JSON.stringify({
              aps: {
                timestamp: seconds,
                event: "start",
                "content-state": activityState(run),
                "stale-date": seconds + configuration.liveActivityStaleAfterSeconds,
                "attributes-type": APPLE_LIVE_ACTIVITY_ATTRIBUTES_TYPE,
                attributes: { runId: run.runId, threadId: run.threadId, title },
                alert: { title: APPLE_PUSH_TEXT[locale].progress, body: title },
              },
            }),
          });
          const attempts = (started?.attempts ?? 0) + 1;
          this.#activityStarts.set(key, {
            attempts,
            notBefore:
              (result.kind === "rate_limited" || result.kind === "retry") &&
              attempts <= RETRY_DELAYS_MS.length
                ? at + (RETRY_DELAYS_MS[attempts - 1] ?? RATE_LIMIT_DELAY_MS)
                : Number.POSITIVE_INFINITY,
          });
          await this.#applyRegistrationOutcome(registration, result, now);
        }
    }
    if (running.length === 0) return;
    const runs = new Map(
      (
        await store.readActivityRuns({
          ...this.#scope(),
          runIds: running.map(({ activityRef }) => activityRef),
        })
      ).map((run) => [run.runId, run]),
    );
    const minimum = configuration.liveActivityUpdateMinimumSeconds * 1_000;
    for (const registration of running) {
      const run = runs.get(registration.activityRef);
      const phase: AppleLiveActivityPhase = run ? liveActivityPhase(run.status) : "cancelled";
      const terminal = TERMINAL_PHASES.has(phase);
      const sent = this.#activitySent.get(registration.id);
      if (sent?.phase === phase) continue;
      if (!terminal && sent && at - sent.at < minimum) continue;
      if (!this.#configured(registration)) continue;
      const retried = this.#activityRetries.get(registration.id);
      const earlier = retried?.phase === phase ? retried : undefined;
      if (earlier && at < earlier.notBefore) continue;
      const result = await this.#transmit("liveactivity", terminal ? "end" : "update", {
        token: registration.token,
        environment: registration.environment,
        topic: registration.topic,
        pushType: "liveactivity",
        priority: terminal || phase === "waiting_for_owner" ? 10 : 5,
        expiresAtSeconds: seconds + configuration.liveActivityStaleAfterSeconds,
        collapseId: null,
        payload: JSON.stringify({
          aps: {
            timestamp: seconds,
            event: terminal ? "end" : "update",
            "content-state": {
              phase,
              updatedAt: run?.updatedAt ?? now,
            },
            ...(terminal
              ? {}
              : { "stale-date": seconds + configuration.liveActivityStaleAfterSeconds }),
          },
        }),
      });
      const attempts = (earlier?.attempts ?? 0) + 1;
      if (
        (result.kind === "retry" || result.kind === "rate_limited") &&
        attempts <= RETRY_DELAYS_MS.length
      ) {
        this.#activityRetries.set(registration.id, {
          phase,
          attempts,
          notBefore: at + (RETRY_DELAYS_MS[attempts - 1] ?? RATE_LIMIT_DELAY_MS),
        });
        continue;
      }
      this.#activityRetries.delete(registration.id);
      this.#activitySent.set(registration.id, { phase, at });
      if (terminal || result.kind === "gone") {
        this.#activitySent.delete(registration.id);
        await store.removeRegistration({
          ...this.#scope(),
          deviceId: registration.deviceId,
          pushType: "liveactivity",
          activityRef: registration.activityRef,
        });
      }
    }
  }
}

function activityState(run: ApplePushActivityRun) {
  return { phase: liveActivityPhase(run.status), updatedAt: run.updatedAt };
}

export function homeDigest(
  approvals: readonly ApprovalRequest[],
  reminders: readonly MemoryReminder[],
): string {
  const next = [...reminders].sort(
    (left, right) => left.remindAt.localeCompare(right.remindAt) || left.id.localeCompare(right.id),
  )[0];
  return createHash("sha256")
    .update(
      JSON.stringify([
        approvals.map(({ id, revision }) => `${id}:${revision}`).sort(),
        next ? [next.id, next.remindAt] : null,
      ]),
    )
    .digest("hex");
}
