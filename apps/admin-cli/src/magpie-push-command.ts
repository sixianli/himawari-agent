import { readFile } from "node:fs/promises";
import type {
  ApplePushEnvironment,
  OwnerNoticeWords,
  PushLocale,
} from "@himawari-agent/application";
import { absoluteOption, broadcastAlert } from "./outage-push-command.js";

export const MAGPIE_ALERT_NOTICE_KIND = "magpie_alert";
const COLLAPSE_ID = "magpie-alert";
const LIFETIME_SECONDS = 12 * 3_600;
const CODES = ["MAGPIE_VERSION_REFUSED", "MAGPIE_CHECK_FAILED"];
const EVENT_FILE_MAXIMUM_BYTES = 1_024;

export type MagpieAlertEvent = {
  readonly state: "failed";
  readonly code: string;
  readonly at: string;
};

const TEXT = {
  "zh-CN": {
    refused: {
      title: "连接模型的程序没换成新版",
      body: "新版试过不能用，已经退回原来那版。聊天不受影响，你不用做什么；以后有更新的版本会再试",
    },
    unchecked: {
      title: "连接模型的程序没查成新版",
      body: "连续 3 天没查成，还在用原来那版。聊天不受影响，你不用做什么",
    },
  },
  en: {
    refused: {
      title: "The part that connects to models kept its old version",
      body: "The new version did not work, so the earlier one is back in use. Chat is not affected and there is nothing to do. A later version will be tried.",
    },
    unchecked: {
      title: "The part that connects to models couldn't look for a new version",
      body: "The look failed 3 days in a row. The earlier version is still in use. Chat is not affected and there is nothing to do.",
    },
  },
  ja: {
    refused: {
      title: "モデルにつなぐプログラムは元のバージョンのままです",
      body: "新しいバージョンが動かなかったため、元に戻しました。チャットに影響はなく、操作は不要です",
    },
    unchecked: {
      title: "モデルにつなぐプログラムの新しいバージョンを確認できません",
      body: "3 日続けて確認に失敗しました。元のバージョンを使っています。チャットに影響はなく、操作は不要です",
    },
  },
} as const satisfies Record<PushLocale, unknown>;

function invalid(): never {
  throw new Error("PUSH_MAGPIE_EVENT_INVALID");
}

function isoTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export function parseMagpieAlertEvent(text: string): MagpieAlertEvent {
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
    !CODES.includes(event["code"]) ||
    !isoTime(event["at"])
  )
    invalid();
  return Object.freeze({
    state: "failed",
    code: event["code"] as string,
    at: event["at"] as string,
  });
}

function magpieAlertWords(event: MagpieAlertEvent, locale: PushLocale): OwnerNoticeWords {
  const text = TEXT[locale][event.code === "MAGPIE_CHECK_FAILED" ? "unchecked" : "refused"];
  return { title: text.title, body: text.body };
}

export async function runMagpiePush(
  arguments_: readonly string[],
  options: { readonly origins?: Readonly<Record<ApplePushEnvironment, string>> } = {},
): Promise<unknown> {
  if (arguments_.length !== 8 || arguments_[1] !== "magpie")
    throw new Error("PUSH_ARGUMENT_INVALID");
  const configurationPath = absoluteOption(arguments_, "--config");
  const secretDirectory = absoluteOption(arguments_, "--secret-dir");
  const raw = await readFile(absoluteOption(arguments_, "--event-file"));
  if (raw.byteLength > EVENT_FILE_MAXIMUM_BYTES) throw new Error("PUSH_MAGPIE_EVENT_INVALID");
  const event = parseMagpieAlertEvent(raw.toString("utf8"));
  const outcome = await broadcastAlert({
    configurationPath,
    secretDirectory,
    collapseId: COLLAPSE_ID,
    expiresAtSeconds: Math.floor(Date.parse(event.at) / 1_000) + LIFETIME_SECONDS,
    kind: MAGPIE_ALERT_NOTICE_KIND,
    occurrence: `${event.code}:${event.at}`,
    at: event.at,
    state: event.state,
    reach: "chat_only",
    words: (locale) => magpieAlertWords(event, locale),
    ...(options.origins ? { origins: options.origins } : {}),
  });
  const header = { outputSchemaVersion: 1, command: "push.magpie", state: event.state };
  if ("skipped" in outcome) return Object.freeze({ ...header, skipped: outcome.skipped });
  if (outcome.retryable) throw new Error("PUSH_MAGPIE_RETRY");
  return Object.freeze({
    ...header,
    registrations: outcome.registrations,
    sent: outcome.sent,
    failures: outcome.failures,
  });
}
