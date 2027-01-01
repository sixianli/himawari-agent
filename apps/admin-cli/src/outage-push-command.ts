import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  type ApplePushEnvironment,
  type ApplePushSendResult,
  interruptionOf,
  type OwnerNoticeReach,
  type OwnerNoticeWords,
  ownerNoticeMessageId,
  type PushLanding,
  type PushLocale,
  type PushReason,
  systemNoticeId,
} from "@himawari-agent/application";
import { readActiveAlertRegistrations } from "@himawari-agent/persistence-sqlite";
import {
  APPLE_PUSH_SECRET_PURPOSE,
  createApplePushSender,
  JsonFileConfigurationPort,
  keepOwnerNotice,
  ownerNotice,
  readRestrictedPrivateKeyPem,
  stableErrorCode,
} from "@himawari-agent/platform-node";

export const SERVER_OUTAGE_PUSH_KIND = "server_outage";
const COLLAPSE_ID = "server-outage";
const LIFETIME_SECONDS = 24 * 3_600;
const EVENT_FILE_MAXIMUM_BYTES = 1_024;
const FAILED_CHECKS_MAXIMUM = 1_000_000;

export const SERVER_OUTAGE_TEXT = {
  "zh-CN": {
    downTitle: "Himawari 现在用不了",
    downBody: "服务器没有响应，现在发消息会失败。先等一等就行，好了这条会自己变成“已恢复”",
    upTitle: "Himawari 已恢复",
    upBody: (minutes: number) => `刚才约 ${minutes} 分钟用不了，现在可以照常用`,
  },
  en: {
    downTitle: "Himawari can't be used right now",
    downBody:
      "The server is not responding, so messages will fail. Just wait; this notification will change when it's back.",
    upTitle: "Himawari is back",
    upBody: (minutes: number) => `It was down for about ${minutes} min. You can use it again.`,
  },
  ja: {
    downTitle: "Himawari は今使えません",
    downBody:
      "サーバーが応答せず、メッセージを送れません。そのままお待ちください。復旧するとこの通知が変わります",
    upTitle: "Himawari が復旧しました",
    upBody: (minutes: number) => `約 ${minutes} 分使えませんでしたが、今は使えます`,
  },
} as const satisfies Record<PushLocale, unknown>;

const TEST_PUSH_KIND = "push_test";
const TEST_PUSH_COLLAPSE_ID = "push-test";
const TEST_PUSH_LIFETIME_SECONDS = 3_600;

export const TEST_PUSH_TEXT = {
  "zh-CN": {
    title: "Himawari 测试推送",
    body: "这是一条测试推送，收到说明推送通道正常，不用处理",
  },
  en: {
    title: "Himawari test push",
    body: "This is a test push. If you can see it, notifications work. Nothing to do.",
  },
  ja: {
    title: "Himawari のテスト通知",
    body: "これはテスト通知です。届いていれば通知は正常です。操作は不要です",
  },
} as const satisfies Record<PushLocale, unknown>;

export interface ServerOutageEvent {
  readonly state: "down" | "up";
  readonly failedChecks: number;
  readonly since: string;
  readonly at: string;
}

function isoTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export function parseServerOutageEvent(text: string): ServerOutageEvent {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("PUSH_OUTAGE_EVENT_INVALID");
  }
  const event = value as Record<string, unknown> | null;
  if (
    !event ||
    typeof event !== "object" ||
    event["schemaVersion"] !== 1 ||
    (event["state"] !== "down" && event["state"] !== "up") ||
    !Number.isInteger(event["failedChecks"]) ||
    (event["failedChecks"] as number) < 1 ||
    (event["failedChecks"] as number) > FAILED_CHECKS_MAXIMUM ||
    !isoTime(event["since"]) ||
    !isoTime(event["at"]) ||
    Date.parse(event["since"]) > Date.parse(event["at"])
  )
    throw new Error("PUSH_OUTAGE_EVENT_INVALID");
  return Object.freeze({
    state: event["state"],
    failedChecks: event["failedChecks"] as number,
    since: event["since"],
    at: event["at"],
  });
}

function serverOutageWords(event: ServerOutageEvent, locale: PushLocale): OwnerNoticeWords {
  const text = SERVER_OUTAGE_TEXT[locale];
  const minutes = Math.max(
    1,
    Math.round((Date.parse(event.at) - Date.parse(event.since)) / 60_000),
  );
  return event.state === "down"
    ? { title: text.downTitle, body: text.downBody }
    : { title: text.upTitle, body: text.upBody(minutes) };
}

export function absoluteOption(arguments_: readonly string[], name: string): string {
  const index = arguments_.indexOf(name);
  const value = index >= 0 ? arguments_[index + 1] : undefined;
  if (!value || !path.isAbsolute(value)) throw new Error("PUSH_ARGUMENT_INVALID");
  return value;
}

export interface AlertBroadcast {
  readonly configurationPath: string;
  readonly secretDirectory: string;
  readonly collapseId: string;
  readonly expiresAtSeconds: number;
  readonly kind: string;
  readonly occurrence: string;
  readonly at: string;
  readonly state?: string;
  readonly urgent?: boolean;
  readonly reach: OwnerNoticeReach;
  readonly words: (locale: PushLocale) => OwnerNoticeWords;
  readonly origins?: Readonly<Record<ApplePushEnvironment, string>>;
}

type BroadcastOutcome =
  | { readonly skipped: "APPLE_PUSH_NOT_CONFIGURED" }
  | {
      readonly registrations: number;
      readonly sent: number;
      readonly failures: readonly string[];
      readonly retryable: boolean;
      readonly devices: readonly AlertDeviceOutcome[];
    };

interface AlertDeviceOutcome {
  readonly environment: ApplePushEnvironment;
  readonly topic: string;
  readonly locale: PushLocale;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastDeliveredAt: string | null;
  readonly result: string;
}

export function alertPayload(
  broadcast: Pick<AlertBroadcast, "words" | "kind" | "urgent" | "collapseId" | "state"> & {
    readonly reason: PushReason;
  },
  locale: PushLocale,
  landing: PushLanding,
): string {
  return JSON.stringify({
    aps: {
      alert: broadcast.words(locale),
      ...interruptionOf(broadcast.reason, broadcast.urgent ? "time-sensitive" : "active"),
      "thread-id": broadcast.kind,
      category: "himawari.plain",
    },
    notificationId: systemNoticeId(broadcast.collapseId, broadcast.reason),
    himawari: {
      v: 1,
      tag: broadcast.collapseId,
      kind: broadcast.kind,
      reason: broadcast.reason,
      ...(broadcast.state === undefined ? {} : { state: broadcast.state }),
      landing,
      actions: [],
    },
  });
}

async function keepInChat(stateRoot: string, broadcast: AlertBroadcast): Promise<PushLanding> {
  const notice = ownerNotice(broadcast);
  await keepOwnerNotice(stateRoot, notice).catch((error: unknown) => {
    process.stderr.write(`OWNER_NOTICE_NOT_KEPT ${stableErrorCode(error)}\n`);
  });
  return { to: "message", messageId: ownerNoticeMessageId(notice.id) };
}

export async function broadcastAlert(broadcast: AlertBroadcast): Promise<BroadcastOutcome> {
  const configuration = await new JsonFileConfigurationPort(broadcast.configurationPath).load();
  const applePush = configuration.runPolicy?.applePush;
  const secret = applePush
    ? configuration.secretReferences.find(
        ({ ref, purpose }) => ref === applePush.secretRef && purpose === APPLE_PUSH_SECRET_PURPOSE,
      )
    : undefined;
  if (!applePush || !secret) return { skipped: "APPLE_PUSH_NOT_CONFIGURED" };
  const landing = await keepInChat(configuration.stateRoot, broadcast);
  const { reach } = broadcast;
  if (reach === "chat_only")
    return { registrations: 0, sent: 0, failures: [], retryable: false, devices: [] };
  const registrations = readActiveAlertRegistrations(
    path.join(configuration.stateRoot, "data", "product.sqlite"),
    { ownerId: configuration.ownerId, agentId: configuration.agentId },
  ).filter(
    (registration) =>
      applePush.topics.includes(registration.topic) &&
      applePush.environments.includes(registration.environment),
  );
  if (registrations.length === 0)
    return { registrations: 0, sent: 0, failures: [], retryable: false, devices: [] };
  const sender = createApplePushSender({
    teamId: applePush.teamId,
    keyId: applePush.keyId,
    signingKey: await readRestrictedPrivateKeyPem(
      broadcast.secretDirectory,
      secret.ref,
      secret.version,
    ),
    requestTimeoutSeconds: applePush.requestTimeoutSeconds,
    ...(broadcast.origins ? { origins: broadcast.origins } : {}),
  });
  const outcomes: ApplePushSendResult[] = [];
  const devices: AlertDeviceOutcome[] = [];
  try {
    for (const registration of registrations) {
      const outcome = await sender.send({
        token: registration.token,
        environment: registration.environment,
        topic: registration.topic,
        pushType: "alert",
        priority: reach === "settled" ? 5 : 10,
        expiresAtSeconds: broadcast.expiresAtSeconds,
        collapseId: broadcast.collapseId,
        payload: alertPayload({ ...broadcast, reason: reach }, registration.locale, landing),
      });
      outcomes.push(outcome);
      devices.push({
        environment: registration.environment,
        topic: registration.topic,
        locale: registration.locale,
        createdAt: registration.createdAt,
        updatedAt: registration.updatedAt,
        lastDeliveredAt: registration.lastDeliveredAt,
        result: outcome.kind === "sent" ? "sent" : outcome.code,
      });
    }
  } finally {
    sender.close();
  }
  const sent = outcomes.filter((outcome) => outcome.kind === "sent").length;
  return {
    registrations: registrations.length,
    sent,
    failures: outcomes.flatMap((outcome) => (outcome.kind === "sent" ? [] : [outcome.code])),
    retryable:
      sent === 0 &&
      outcomes.some((outcome) => outcome.kind === "retry" || outcome.kind === "rate_limited"),
    devices,
  };
}

export async function runOutagePush(
  arguments_: readonly string[],
  options: { readonly origins?: Readonly<Record<ApplePushEnvironment, string>> } = {},
): Promise<unknown> {
  if (arguments_.length !== 8 || arguments_[1] !== "outage")
    throw new Error("PUSH_ARGUMENT_INVALID");
  const configurationPath = absoluteOption(arguments_, "--config");
  const secretDirectory = absoluteOption(arguments_, "--secret-dir");
  const eventFile = absoluteOption(arguments_, "--event-file");
  const raw = await readFile(eventFile);
  if (raw.byteLength > EVENT_FILE_MAXIMUM_BYTES) throw new Error("PUSH_OUTAGE_EVENT_INVALID");
  const event = parseServerOutageEvent(raw.toString("utf8"));
  const outcome = await broadcastAlert({
    configurationPath,
    secretDirectory,
    collapseId: COLLAPSE_ID,
    expiresAtSeconds: Math.floor(Date.parse(event.at) / 1_000) + LIFETIME_SECONDS,
    kind: SERVER_OUTAGE_PUSH_KIND,
    occurrence: `${event.state}:${event.since}`,
    at: event.at,
    state: event.state,
    urgent: event.state === "down",
    reach: event.state === "down" ? "waiting_for_it" : "settled",
    words: (locale) => serverOutageWords(event, locale),
    ...(options.origins ? { origins: options.origins } : {}),
  });
  const header = { outputSchemaVersion: 1, command: "push.outage", state: event.state };
  if ("skipped" in outcome) return Object.freeze({ ...header, skipped: outcome.skipped });
  if (outcome.retryable) throw new Error("PUSH_OUTAGE_RETRY");
  return Object.freeze({
    ...header,
    registrations: outcome.registrations,
    sent: outcome.sent,
    failures: outcome.failures,
  });
}

export async function runTestPush(
  arguments_: readonly string[],
  options: {
    readonly origins?: Readonly<Record<ApplePushEnvironment, string>>;
    readonly now?: () => number;
  } = {},
): Promise<unknown> {
  if (arguments_.length !== 6 || arguments_[1] !== "test") throw new Error("PUSH_ARGUMENT_INVALID");
  const configurationPath = absoluteOption(arguments_, "--config");
  const secretDirectory = absoluteOption(arguments_, "--secret-dir");
  const now = (options.now ?? Date.now)();
  const outcome = await broadcastAlert({
    configurationPath,
    secretDirectory,
    collapseId: TEST_PUSH_COLLAPSE_ID,
    expiresAtSeconds: Math.floor(now / 1_000) + TEST_PUSH_LIFETIME_SECONDS,
    kind: TEST_PUSH_KIND,
    occurrence: String(now),
    at: new Date(now).toISOString(),
    reach: "waiting_for_it",
    words: (locale) => TEST_PUSH_TEXT[locale],
    ...(options.origins ? { origins: options.origins } : {}),
  });
  const header = { outputSchemaVersion: 1, command: "push.test" };
  if ("skipped" in outcome) return Object.freeze({ ...header, skipped: outcome.skipped });
  if (outcome.retryable) throw new Error("PUSH_TEST_RETRY");
  return Object.freeze({
    ...header,
    registrations: outcome.registrations,
    sent: outcome.sent,
    failures: outcome.failures,
    devices: outcome.devices,
  });
}
