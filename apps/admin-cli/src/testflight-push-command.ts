import { readFile } from "node:fs/promises";
import type {
  ApplePushEnvironment,
  OwnerNoticeWords,
  PushLocale,
} from "@himawari-agent/application";
import { absoluteOption, broadcastAlert } from "./outage-push-command.js";

export const TESTFLIGHT_ALERT_PUSH_KIND = "testflight_alert";
const COLLAPSE_ID = "testflight-alert";
const LIFETIME_SECONDS = 12 * 3_600;
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const EVENT_FILE_MAXIMUM_BYTES = 1_024;

export type TestflightAlertEvent =
  | { readonly state: "failed"; readonly code: string; readonly at: string }
  | { readonly state: "ready"; readonly at: string };

type Reason = "retried" | "running" | "failed" | "other";

const TEXT = {
  "zh-CN": {
    title: "今天的 App 新版还没好",
    body: {
      retried:
        "到 07:50 还没开始做，已经重新开始，大约 80 分钟后好。你先用现在这版，好了这条会自己变",
      running: "到 07:50 还在做，08:30 前可能装不上。你先用现在这版，好了这条会自己变",
      failed: "今天的新版没做成，要修好才能装。你先用现在这版，好了这条会自己变",
      other: "没查到今天的新版做到哪了。你先用现在这版，好了这条会自己变",
    },
    readyTitle: "今天的 App 新版好了",
    readyBody: "过一会儿打开 TestFlight 就能装",
  },
  en: {
    title: "Today's new app version is not ready",
    body: {
      retried:
        "It had not started by 07:50, so it was started again and takes about 80 minutes. Keep using the current version; this notification will change when it's ready.",
      running:
        "It was still being made at 07:50 and may miss 08:30. Keep using the current version; this notification will change when it's ready.",
      failed:
        "Today's version could not be made and needs a fix. Keep using the current version; this notification will change when it's ready.",
      other:
        "It's not clear how far today's version is. Keep using the current version; this notification will change when it's ready.",
    },
    readyTitle: "Today's new app version is ready",
    readyBody: "You can install it from TestFlight in a little while.",
  },
  ja: {
    title: "今日の新しいアプリはまだ準備できていません",
    body: {
      retried:
        "07:50 の時点で始まっていなかったため、やり直しています（約 80 分）。今のバージョンをお使いください。できるとこの通知が変わります",
      running:
        "07:50 の時点でまだ作成中で、8:30 に間に合わない可能性があります。今のバージョンをお使いください。できるとこの通知が変わります",
      failed:
        "今日の新しいアプリは作れず、修正が必要です。今のバージョンをお使いください。できるとこの通知が変わります",
      other:
        "今日の新しいアプリの進み具合を確認できません。今のバージョンをお使いください。できるとこの通知が変わります",
    },
    readyTitle: "今日の新しいアプリができました",
    readyBody: "しばらくすると TestFlight からインストールできます",
  },
} as const satisfies Record<PushLocale, unknown>;

function invalid(): never {
  throw new Error("PUSH_TESTFLIGHT_EVENT_INVALID");
}

function isoTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export function parseTestflightAlertEvent(text: string): TestflightAlertEvent {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    invalid();
  }
  const event = value as Record<string, unknown> | null;
  if (!event || typeof event !== "object" || event["schemaVersion"] !== 1 || !isoTime(event["at"]))
    invalid();
  if (event["state"] === "ready") return Object.freeze({ state: "ready", at: event["at"] });
  if (event["state"] !== "failed" || typeof event["code"] !== "string" || !CODE.test(event["code"]))
    invalid();
  return Object.freeze({
    state: "failed",
    code: event["code"] as string,
    at: event["at"] as string,
  });
}

function reasonOf(code: string): Reason {
  if (code === "TESTFLIGHT_DAILY_NOT_TRIGGERED_RETRIED") return "retried";
  if (code === "TESTFLIGHT_DAILY_STILL_RUNNING") return "running";
  if (code === "TESTFLIGHT_DAILY_RUN_FAILED") return "failed";
  return "other";
}

function testflightAlertWords(event: TestflightAlertEvent, locale: PushLocale): OwnerNoticeWords {
  const text = TEXT[locale];
  return event.state === "ready"
    ? { title: text.readyTitle, body: text.readyBody }
    : { title: text.title, body: text.body[reasonOf(event.code)] };
}

export async function runTestflightPush(
  arguments_: readonly string[],
  options: { readonly origins?: Readonly<Record<ApplePushEnvironment, string>> } = {},
): Promise<unknown> {
  if (arguments_.length !== 8 || arguments_[1] !== "testflight")
    throw new Error("PUSH_ARGUMENT_INVALID");
  const configurationPath = absoluteOption(arguments_, "--config");
  const secretDirectory = absoluteOption(arguments_, "--secret-dir");
  const raw = await readFile(absoluteOption(arguments_, "--event-file"));
  if (raw.byteLength > EVENT_FILE_MAXIMUM_BYTES) throw new Error("PUSH_TESTFLIGHT_EVENT_INVALID");
  const event = parseTestflightAlertEvent(raw.toString("utf8"));
  const outcome = await broadcastAlert({
    configurationPath,
    secretDirectory,
    collapseId: COLLAPSE_ID,
    expiresAtSeconds: Math.floor(Date.parse(event.at) / 1_000) + LIFETIME_SECONDS,
    kind: TESTFLIGHT_ALERT_PUSH_KIND,
    occurrence: `${event.state === "ready" ? "ready" : event.code}:${event.at}`,
    at: event.at,
    state: event.state,
    reach: event.state === "ready" ? "settled" : "waiting_for_it",
    words: (locale) => testflightAlertWords(event, locale),
    ...(options.origins ? { origins: options.origins } : {}),
  });
  const header = { outputSchemaVersion: 1, command: "push.testflight", state: event.state };
  if ("skipped" in outcome) return Object.freeze({ ...header, skipped: outcome.skipped });
  if (outcome.retryable) throw new Error("PUSH_TESTFLIGHT_RETRY");
  return Object.freeze({
    ...header,
    registrations: outcome.registrations,
    sent: outcome.sent,
    failures: outcome.failures,
  });
}
