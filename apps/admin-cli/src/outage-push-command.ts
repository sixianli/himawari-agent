import type { ApplePushEnvironment, WebPushLocale } from "@himawari-agent/application";
import {
  isoTime,
  ownerAlertPaths,
  readOwnerAlertEvent,
  sendOwnerAlert,
} from "./owner-alert-push.js";

export const SERVER_OUTAGE_PUSH_KIND = "server_outage";
const COLLAPSE_ID = "server-outage";
const LIFETIME_SECONDS = 24 * 3_600;
const FAILED_CHECKS_MAXIMUM = 1_000_000;

export const SERVER_OUTAGE_TEXT = {
  "zh-CN": {
    downTitle: "Himawari 服务器没有响应",
    downBody: (failedChecks: number) =>
      `健康检查已连续 ${failedChecks} 次没有通过，恢复后会再通知你`,
    upTitle: "Himawari 服务器已恢复",
    upBody: (minutes: number) => `从第一次检查失败到恢复，约 ${minutes} 分钟`,
  },
  en: {
    downTitle: "Himawari's server is not responding",
    downBody: (failedChecks: number) =>
      `${failedChecks} health checks in a row have failed. You'll hear again when it recovers.`,
    upTitle: "Himawari's server is back",
    upBody: (minutes: number) => `About ${minutes} min from the first failed check to recovery`,
  },
  ja: {
    downTitle: "Himawari のサーバーが応答していません",
    downBody: (failedChecks: number) =>
      `ヘルスチェックが ${failedChecks} 回続けて失敗しました。復旧したらまたお知らせします`,
    upTitle: "Himawari のサーバーが復旧しました",
    upBody: (minutes: number) => `最初の失敗から復旧まで約 ${minutes} 分`,
  },
} as const satisfies Record<WebPushLocale, unknown>;

export interface ServerOutageEvent {
  readonly state: "down" | "up";
  readonly failedChecks: number;
  readonly since: string;
  readonly at: string;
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

export function serverOutagePayload(event: ServerOutageEvent, locale: WebPushLocale): string {
  const text = SERVER_OUTAGE_TEXT[locale];
  const minutes = Math.max(
    1,
    Math.round((Date.parse(event.at) - Date.parse(event.since)) / 60_000),
  );
  return JSON.stringify({
    aps: {
      alert:
        event.state === "down"
          ? { title: text.downTitle, body: text.downBody(event.failedChecks) }
          : { title: text.upTitle, body: text.upBody(minutes) },
      sound: "default",
      "thread-id": SERVER_OUTAGE_PUSH_KIND,
      "interruption-level": event.state === "down" ? "time-sensitive" : "active",
      category: "himawari.plain",
    },
    himawari: {
      v: 1,
      tag: COLLAPSE_ID,
      kind: SERVER_OUTAGE_PUSH_KIND,
      state: event.state,
      navigate: "/",
      actions: [],
    },
  });
}

export async function runOutagePush(
  arguments_: readonly string[],
  options: { readonly origins?: Readonly<Record<ApplePushEnvironment, string>> } = {},
): Promise<unknown> {
  const paths = ownerAlertPaths(arguments_, "outage");
  const event = parseServerOutageEvent(
    await readOwnerAlertEvent(paths.eventFile, "PUSH_OUTAGE_EVENT_INVALID"),
  );
  const outcome = await sendOwnerAlert(
    paths,
    {
      collapseId: COLLAPSE_ID,
      expiresAtSeconds: Math.floor(Date.parse(event.at) / 1_000) + LIFETIME_SECONDS,
      retryCode: "PUSH_OUTAGE_RETRY",
      payload: (locale) => serverOutagePayload(event, locale),
    },
    options,
  );
  return Object.freeze({
    outputSchemaVersion: 1,
    command: "push.outage",
    state: event.state,
    ...outcome,
  });
}
