import { readFile } from "node:fs/promises";
import type {
  ApplePushEnvironment,
  OwnerNoticeReach,
  OwnerNoticeWords,
  PushLocale,
} from "@himawari-agent/application";
import { absoluteOption, broadcastAlert } from "./outage-push-command.js";

export const BACKUP_ALERT_PUSH_KIND = "backup_alert";
const LIFETIME_SECONDS = 24 * 3_600;
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const EVENT_FILE_MAXIMUM_BYTES = 1_024;

function isoTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

const BACKUP_REASONS = ["pre-deploy", "manual", "drill"] as const;
type BackupReason = (typeof BACKUP_REASONS)[number];
const COPIES = ["locked", "follow", "every"] as const;
type BackupCopy = (typeof COPIES)[number];

export type BackupAlertEvent =
  | {
      readonly state: "failed";
      readonly job: "backup";
      readonly reason: BackupReason;
      readonly code: string;
      readonly at: string;
    }
  | {
      readonly state: "failed";
      readonly job: "drill" | "check";
      readonly copy?: BackupCopy;
      readonly unfinished?: true;
      readonly code: string;
      readonly at: string;
    }
  | {
      readonly state: "stale";
      readonly copy?: BackupCopy;
      readonly lastSuccessAt: string | null;
      readonly at: string;
    }
  | { readonly state: "uncovered"; readonly count: number; readonly at: string }
  | {
      readonly state: "recovered";
      readonly job?: "drill";
      readonly copy?: BackupCopy;
      readonly since: string;
      readonly steadyHours?: number;
      readonly at: string;
    };

export const BACKUP_ALERT_TEXT = {
  "zh-CN": {
    backupTitle: "有一次备份没成功",
    backupBody: "聊天和数据都不受影响，下一次会自动再试，你不用做什么",
    drillTitle: "备份可能恢复不出来",
    drillBody:
      "用备份试着恢复，没有成功。现在的数据都还在，但服务器要是坏了，可能找不回来。需要你安排修好备份",
    drillUnfinishedTitle: "这次没能试完备份",
    drillUnfinishedBody: "试着用备份恢复，中途断了，下次会自动再试。数据都还在，你不用做什么",
    checkTitle: "这次没查到备份的情况",
    checkBody: "过一会儿会自动再查。聊天不受影响，你不用做什么",
    copies: {
      hourly: "每小时的备份",
      locked: "防误删的那份备份",
      follow: "随写随存的那份备份",
      every: "备份",
    },
    behindTitle: (copy: string) => `${copy}落后了`,
    behindBody: (ago: string | null) =>
      `${ago === null ? "它还没有成功过" : `它最近一次成功是 ${ago}前`}。别的备份还在，聊天不受影响，你不用做什么；好了会在这里说一声`,
    lostTitle: "很久没有新的备份了",
    lostBody: (ago: string | null) =>
      ago === null
        ? "到现在一份备份都没有。数据都还在，但服务器要是坏了就找不回来。需要你安排修好备份"
        : `最近一份是 ${ago}前的。数据都还在，但服务器要是现在坏了，那之后的内容会丢。需要你安排修好备份`,
    minutes: (count: number) => `${count} 分钟`,
    hours: (count: number) => `${count} 小时`,
    recoveredTitle: (copy: string) => `${copy}已恢复`,
    recoveredBody: (hours: number | undefined) =>
      hours === undefined ? "又有新的备份了，不用做什么" : `已经连续 ${hours} 小时没再落后`,
    restorableBody: "刚用备份试着恢复，成功了，不用做什么",
    uncoveredTitle: (count: number) => `有 ${count} 个文件没进备份`,
    uncoveredBody: "其他数据都备好了，聊天不受影响，现在不用你做什么",
  },
  en: {
    backupTitle: "One backup didn't finish",
    backupBody:
      "Chat and your data are not affected. The next one will try again by itself. Nothing to do.",
    drillTitle: "The backup may not be restorable",
    drillBody:
      "A trial restore from the backup failed. Your data is all still here, but if the server broke it might not come back. Please get the backup fixed.",
    drillUnfinishedTitle: "The backup trial didn't finish",
    drillUnfinishedBody:
      "A trial restore was cut off and will run again by itself. Your data is all here. Nothing to do.",
    checkTitle: "The backups couldn't be checked this time",
    checkBody: "It will be checked again by itself soon. Chat is not affected. Nothing to do.",
    copies: {
      hourly: "The hourly backup",
      locked: "The backup kept safe from deletion",
      follow: "The backup that follows every change",
      every: "The backup",
    },
    behindTitle: (copy: string) => `${copy} fell behind`,
    behindBody: (ago: string | null) =>
      `${ago === null ? "It has never succeeded" : `It last succeeded ${ago} ago`}. There are other backups, chat is not affected, and there is nothing to do. You'll see a line here when it's fine again.`,
    lostTitle: "No new backup for a long time",
    lostBody: (ago: string | null) =>
      ago === null
        ? "There is no backup yet. Your data is all still here, but if the server broke it would be lost. Please get the backup fixed."
        : `The latest one is from ${ago} ago. Your data is all still here, but if the server broke now, everything since then would be lost. Please get the backup fixed.`,
    minutes: (count: number) => `${count} min`,
    hours: (count: number) => `${count} h`,
    recoveredTitle: (copy: string) => `${copy} is fine again`,
    recoveredBody: (hours: number | undefined) =>
      hours === undefined
        ? "There is a new backup again. Nothing to do."
        : `It has not fallen behind for ${hours} hours.`,
    restorableBody: "A trial restore from the backup just worked. Nothing to do.",
    uncoveredTitle: (count: number) => `${count} files are not in the backup`,
    uncoveredBody:
      "Everything else is backed up, chat is not affected, and there is nothing to do right now.",
  },
  ja: {
    backupTitle: "バックアップが一度失敗しました",
    backupBody: "チャットにもデータにも影響はありません。次回自動で再試行します。操作は不要です",
    drillTitle: "バックアップから復元できない可能性があります",
    drillBody:
      "バックアップからの復元を試しましたが、失敗しました。データは今もすべてありますが、サーバーが壊れると戻せない恐れがあります。バックアップの修理が必要です",
    drillUnfinishedTitle: "バックアップの試しが終わりませんでした",
    drillUnfinishedBody:
      "復元の試しが途中で止まりました。次回自動で再試行します。データはすべてあり、操作は不要です",
    checkTitle: "今回はバックアップの状態を確認できませんでした",
    checkBody: "しばらくして自動で再確認します。チャットに影響はなく、操作は不要です",
    copies: {
      hourly: "毎時のバックアップ",
      locked: "誤って消せないバックアップ",
      follow: "書き込みごとのバックアップ",
      every: "バックアップ",
    },
    behindTitle: (copy: string) => `${copy}が遅れています`,
    behindBody: (ago: string | null) =>
      `${ago === null ? "まだ一度も成功していません" : `最後の成功は ${ago}前です`}。ほかのバックアップがあり、チャットに影響はなく、操作は不要です。戻ったらここでお知らせします`,
    lostTitle: "長い間、新しいバックアップがありません",
    lostBody: (ago: string | null) =>
      ago === null
        ? "バックアップがまだ一つもありません。データは今もすべてありますが、サーバーが壊れると失われます。バックアップの修理が必要です"
        : `最新のものは ${ago}前です。データは今もすべてありますが、今サーバーが壊れるとそれ以降の内容が失われます。バックアップの修理が必要です`,
    minutes: (count: number) => `${count} 分`,
    hours: (count: number) => `${count} 時間`,
    recoveredTitle: (copy: string) => `${copy}が元に戻りました`,
    recoveredBody: (hours: number | undefined) =>
      hours === undefined
        ? "新しいバックアップができました。操作は不要です"
        : `${hours} 時間続けて遅れはありません`,
    restorableBody: "バックアップからの復元を試し、成功しました。操作は不要です",
    uncoveredTitle: (count: number) => `${count} 個のファイルがバックアップに入っていません`,
    uncoveredBody: "ほかのデータはバックアップ済みで、チャットに影響はなく、今は操作不要です",
  },
} as const satisfies Record<PushLocale, unknown>;

function invalid(): never {
  throw new Error("PUSH_BACKUP_EVENT_INVALID");
}

export function parseBackupAlertEvent(text: string): BackupAlertEvent {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    invalid();
  }
  const event = value as Record<string, unknown> | null;
  if (!event || typeof event !== "object" || event["schemaVersion"] !== 1 || !isoTime(event["at"]))
    invalid();
  const at = event["at"] as string;
  const copy = COPIES.find((known) => known === event["copy"]);
  if (event["copy"] !== undefined && copy === undefined) invalid();
  const named = copy === undefined ? {} : { copy };
  if (event["state"] === "stale") {
    const last = event["lastSuccessAt"];
    if (last !== null && (!isoTime(last) || Date.parse(last) > Date.parse(at))) invalid();
    return Object.freeze({ state: "stale", lastSuccessAt: last as string | null, at, ...named });
  }
  if (event["state"] === "uncovered") {
    const count = event["count"];
    if (!Number.isSafeInteger(count) || (count as number) < 1) invalid();
    return Object.freeze({ state: "uncovered", count: count as number, at });
  }
  if (event["state"] === "recovered") {
    const since = event["since"];
    const hours = event["steadyHours"];
    if (event["job"] !== undefined && event["job"] !== "drill") invalid();
    const job = event["job"] === "drill" ? { job: "drill" as const } : {};
    if (!isoTime(since) || Date.parse(since) > Date.parse(at)) invalid();
    if (hours !== undefined && (!Number.isSafeInteger(hours) || (hours as number) < 1)) invalid();
    const steady = hours === undefined ? {} : { steadyHours: hours as number };
    return Object.freeze({ state: "recovered", since, at, ...job, ...steady, ...named });
  }
  if (event["state"] !== "failed" || typeof event["code"] !== "string" || !CODE.test(event["code"]))
    invalid();
  const code = event["code"] as string;
  if (event["job"] === "backup") {
    const reason = BACKUP_REASONS.find((known) => known === event["reason"]);
    if (reason === undefined) return invalid();
    return Object.freeze({ state: "failed", job: "backup", reason, code, at });
  }
  if (event["unfinished"] !== undefined && event["unfinished"] !== true) invalid();
  const unfinished = event["unfinished"] === true ? { unfinished: true as const } : {};
  if (event["job"] === "drill" || event["job"] === "check")
    return Object.freeze({ state: "failed", job: event["job"], code, at, ...unfinished, ...named });
  return invalid();
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

function longAgo(
  event: { readonly lastSuccessAt: string | null; readonly at: string },
  text: (typeof BACKUP_ALERT_TEXT)[PushLocale],
): string | null {
  if (event.lastSuccessAt === null) return null;
  const elapsed = Date.parse(event.at) - Date.parse(event.lastSuccessAt);
  return elapsed < HOUR_MS
    ? text.minutes(Math.max(1, Math.floor(elapsed / MINUTE_MS)))
    : text.hours(Math.floor(elapsed / HOUR_MS));
}

function backupAlertWords(event: BackupAlertEvent, locale: PushLocale): OwnerNoticeWords {
  const text = BACKUP_ALERT_TEXT[locale];
  if (event.state === "uncovered")
    return { title: text.uncoveredTitle(event.count), body: text.uncoveredBody };
  if (event.state === "recovered")
    return event.job === "drill"
      ? { title: text.recoveredTitle(text.copies.every), body: text.restorableBody }
      : {
          title: text.recoveredTitle(text.copies[event.copy ?? "hourly"]),
          body: text.recoveredBody(event.steadyHours),
        };
  if (event.state === "stale") {
    const ago = longAgo(event, text);
    return event.copy === "every"
      ? { title: text.lostTitle, body: text.lostBody(ago) }
      : {
          title: text.behindTitle(text.copies[event.copy ?? "hourly"]),
          body: text.behindBody(ago),
        };
  }
  if (event.job === "backup") return { title: text.backupTitle, body: text.backupBody };
  if (event.job === "check") return { title: text.checkTitle, body: text.checkBody };
  return event.unfinished
    ? { title: text.drillUnfinishedTitle, body: text.drillUnfinishedBody }
    : { title: text.drillTitle, body: text.drillBody };
}

function dataCouldBeLost(event: BackupAlertEvent): boolean {
  if (event.state === "stale") return event.copy === "every";
  return event.state === "failed" && event.job === "drill" && !event.unfinished;
}

function lossIsOver(event: BackupAlertEvent): boolean {
  return event.state === "recovered" && (event.job === "drill" || event.copy === "every");
}

function reachOf(event: BackupAlertEvent): OwnerNoticeReach {
  if (dataCouldBeLost(event)) return "needs_you";
  return lossIsOver(event) ? "settled" : "chat_only";
}

function collapseIdOf(event: BackupAlertEvent): string {
  return [
    "backup",
    "job" in event ? event.job : undefined,
    "copy" in event ? event.copy : undefined,
  ]
    .filter((part) => part !== undefined)
    .join("-");
}

function occurrenceOf(event: BackupAlertEvent): string {
  if (event.state === "recovered")
    return `recovered:${event.job ?? ""}:${event.copy ?? ""}:${event.since}`;
  return event.state === "stale"
    ? `stale:${event.copy ?? ""}:${event.lastSuccessAt}`
    : JSON.stringify(event);
}

export async function runBackupPush(
  arguments_: readonly string[],
  options: { readonly origins?: Readonly<Record<ApplePushEnvironment, string>> } = {},
): Promise<unknown> {
  if (arguments_.length !== 8 || arguments_[1] !== "backup")
    throw new Error("PUSH_ARGUMENT_INVALID");
  const configurationPath = absoluteOption(arguments_, "--config");
  const secretDirectory = absoluteOption(arguments_, "--secret-dir");
  const raw = await readFile(absoluteOption(arguments_, "--event-file"));
  if (raw.byteLength > EVENT_FILE_MAXIMUM_BYTES) throw new Error("PUSH_BACKUP_EVENT_INVALID");
  const event = parseBackupAlertEvent(raw.toString("utf8"));
  const outcome = await broadcastAlert({
    configurationPath,
    secretDirectory,
    collapseId: collapseIdOf(event),
    expiresAtSeconds: Math.floor(Date.parse(event.at) / 1_000) + LIFETIME_SECONDS,
    kind: BACKUP_ALERT_PUSH_KIND,
    occurrence: occurrenceOf(event),
    at: event.at,
    state: event.state,
    reach: reachOf(event),
    words: (locale) => backupAlertWords(event, locale),
    ...(options.origins ? { origins: options.origins } : {}),
  });
  const header = { outputSchemaVersion: 1, command: "push.backup", state: event.state };
  if ("skipped" in outcome) return Object.freeze({ ...header, skipped: outcome.skipped });
  if (outcome.retryable) throw new Error("PUSH_BACKUP_RETRY");
  return Object.freeze({
    ...header,
    registrations: outcome.registrations,
    sent: outcome.sent,
    failures: outcome.failures,
  });
}
