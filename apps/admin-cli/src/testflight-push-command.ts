import { readFile } from "node:fs/promises";
import type { ApplePushEnvironment, WebPushLocale } from "@himawari-agent/application";
import { absoluteOption, broadcastAlert } from "./outage-push-command.js";

export const TESTFLIGHT_ALERT_PUSH_KIND = "testflight_alert";
const COLLAPSE_ID = "testflight-alert";
const LIFETIME_SECONDS = 12 * 3_600;
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const EVENT_FILE_MAXIMUM_BYTES = 1_024;

export type TestflightAlertEvent = {
  readonly state: "failed";
  readonly code: string;
  readonly at: string;
};

type Reason = "retried" | "running" | "failed" | "other";

const TEXT = {
  "zh-CN": {
    title: "今天的 TestFlight 包还没准备好",
    body: (reason: Reason, code: string) =>
      ({
        retried: "07:50 查到今天没有出包，已重新触发，约 80 分钟后再查",
        running: "07:50 还在出包，可能赶不上 08:30",
        failed: "今天的出包失败了，需要看一下运行记录",
        other: `出包的定时检查报错（${code}），需要看一下`,
      })[reason],
  },
  en: {
    title: "Today's TestFlight build is not ready",
    body: (reason: Reason, code: string) =>
      ({
        retried:
          "At 07:50 there was no build today. It was started again and will take about 80 minutes.",
        running: "The build is still running at 07:50 and may miss 08:30.",
        failed: "Today's build failed. The run needs a look.",
        other: `The daily build check reported ${code}.`,
      })[reason],
  },
  ja: {
    title: "今日の TestFlight ビルドがまだ準備できていません",
    body: (reason: Reason, code: string) =>
      ({
        retried: "07:50 の時点でビルドがありませんでした。再実行しました（約 80 分かかります）",
        running: "07:50 の時点でまだビルド中です。8:30 に間に合わない可能性があります",
        failed: "今日のビルドが失敗しました。実行記録の確認が必要です",
        other: `毎日のビルド確認でエラーが出ました（${code}）`,
      })[reason],
  },
} as const satisfies Record<WebPushLocale, unknown>;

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
  if (
    !event ||
    typeof event !== "object" ||
    event["schemaVersion"] !== 1 ||
    event["state"] !== "failed" ||
    typeof event["code"] !== "string" ||
    !CODE.test(event["code"]) ||
    !isoTime(event["at"])
  )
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

export function testflightAlertPayload(event: TestflightAlertEvent, locale: WebPushLocale): string {
  const text = TEXT[locale];
  return JSON.stringify({
    aps: {
      alert: { title: text.title, body: text.body(reasonOf(event.code), event.code) },
      sound: "default",
      "thread-id": TESTFLIGHT_ALERT_PUSH_KIND,
      "interruption-level": "active",
      category: "himawari.plain",
    },
    himawari: {
      v: 1,
      tag: COLLAPSE_ID,
      kind: TESTFLIGHT_ALERT_PUSH_KIND,
      state: event.state,
      navigate: "/",
      actions: [],
    },
  });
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
    payload: (locale) => testflightAlertPayload(event, locale),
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
