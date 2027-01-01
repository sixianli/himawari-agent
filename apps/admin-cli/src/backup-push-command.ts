import { readFile } from "node:fs/promises";
import type {
  ApplePushEnvironment,
  OwnerNoticeWords,
  PushLocale,
} from "@himawari-agent/application";
import { absoluteOption, broadcastAlert } from "./outage-push-command.js";

export const BACKUP_ALERT_PUSH_KIND = "backup_alert";
const COLLAPSE_ID = "backup-alert";
const LIFETIME_SECONDS = 24 * 3_600;
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const EVENT_FILE_MAXIMUM_BYTES = 1_024;

function isoTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

type BackupReason = "pre-deploy" | "manual";
const COPIES = ["locked", "follow"] as const;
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
      readonly copy?: BackupCopy;
      readonly since: string;
      readonly steadyHours?: number;
      readonly at: string;
    };

export const BACKUP_ALERT_TEXT = {
  "zh-CN": {
    backupTitle: "Himawari 备份没有成功",
    backupBody: (reason: BackupReason, code: string) =>
      `${{ "pre-deploy": "上线前", manual: "手动" }[reason]}备份失败（${code}）。服务器上的数据不受影响，下一次备份会再试`,
    drillTitle: "Himawari 恢复演练没有通过",
    drillBody: (code: string) =>
      `用最近一份备份试着恢复，没有成功（${code}）。这份备份可能恢复不出来，需要检查`,
    checkTitle: "Himawari 查不到备份",
    checkBody: (code: string) => `读不到机外备份的快照列表（${code}），需要检查`,
    staleTitle: "Himawari 很久没有备份了",
    staleBody: (hours: number | null) =>
      hours === null ? "还没有一次成功的备份" : `已经 ${hours} 小时没有成功的备份`,
    copies: { locked: "Cloudflare 上锁的那份", follow: "Cloudflare 跟写的那份" },
    behindTitle: "Himawari 的跟写备份落后了",
    behindBody: (minutes: number | null) =>
      `Cloudflare 跟写的那份${minutes === null ? "还没有传成功过" : `已经 ${minutes} 分钟没跟上`}。聊天不受影响，连上后会自己补齐，其他备份照常`,
    inCopy: (copy: string, body: string) => `${copy}：${body}`,
    recoveredTitle: (copy: string | undefined) => `${copy ?? "每小时的备份"}恢复正常了`,
    recoveredBody: (hours: number | undefined) =>
      hours === undefined ? "又有成功的备份了" : `已经连续 ${hours} 小时没再落后`,
    uncoveredTitle: "Himawari 有文件没备份",
    uncoveredBody: (count: number) =>
      `${count} 个文件既没进备份，也没登记为不用备，需要检查。其他数据已经备好`,
  },
  en: {
    backupTitle: "Himawari's backup did not finish",
    backupBody: (reason: BackupReason, code: string) =>
      `The ${{ "pre-deploy": "pre-deploy", manual: "manual" }[reason]} backup failed (${code}). Data on the server is not affected; the next backup will try again.`,
    drillTitle: "Himawari's restore drill failed",
    drillBody: (code: string) =>
      `Restoring the latest backup did not work (${code}). That backup may not be restorable and needs a look.`,
    checkTitle: "Himawari can't see its backups",
    checkBody: (code: string) => `The off-site snapshot list could not be read (${code}).`,
    staleTitle: "Himawari hasn't backed up in a while",
    staleBody: (hours: number | null) =>
      hours === null
        ? "There is no successful backup yet."
        : `No successful backup for ${hours} hours.`,
    copies: { locked: "The locked copy at Cloudflare", follow: "The live copy at Cloudflare" },
    behindTitle: "Himawari's live copy fell behind",
    behindBody: (minutes: number | null) =>
      `The live copy at Cloudflare ${minutes === null ? "has not gone through yet" : `is ${minutes} minutes behind`}. Chatting is not affected, it catches up by itself, and the other backups go on.`,
    inCopy: (copy: string, body: string) => `${copy}: ${body}`,
    recoveredTitle: (copy: string | undefined) =>
      `${copy ?? "The hourly backup"} is back to normal`,
    recoveredBody: (hours: number | undefined) =>
      hours === undefined
        ? "There is a successful backup again."
        : `It has not fallen behind for ${hours} hours.`,
    uncoveredTitle: "Himawari left files out of the backup",
    uncoveredBody: (count: number) =>
      `${count} files are neither backed up nor listed as not needed, and need a look. Everything else is backed up.`,
  },
  ja: {
    backupTitle: "Himawari のバックアップが完了しませんでした",
    backupBody: (reason: BackupReason, code: string) =>
      `${{ "pre-deploy": "リリース前の", manual: "手動の" }[reason]}バックアップが失敗しました（${code}）。サーバー上のデータには影響ありません。次回のバックアップで再試行します`,
    drillTitle: "Himawari の復元テストが失敗しました",
    drillBody: (code: string) =>
      `最新のバックアップから復元できませんでした（${code}）。このバックアップは復元できない可能性があり、確認が必要です`,
    checkTitle: "Himawari のバックアップを確認できません",
    checkBody: (code: string) => `外部バックアップの一覧を読めませんでした（${code}）`,
    staleTitle: "Himawari のバックアップがしばらく行われていません",
    staleBody: (hours: number | null) =>
      hours === null
        ? "成功したバックアップがまだありません"
        : `${hours} 時間、バックアップが成功していません`,
    copies: { locked: "Cloudflare のロック済みコピー", follow: "Cloudflare の追従コピー" },
    behindTitle: "Himawari の追従コピーが遅れています",
    behindBody: (minutes: number | null) =>
      `Cloudflare の追従コピーは${minutes === null ? "まだ一度も送れていません" : ` ${minutes} 分遅れています`}。チャットに影響はなく、接続が戻れば自動で追いつきます。ほかのバックアップは通常どおりです`,
    inCopy: (copy: string, body: string) => `${copy}：${body}`,
    recoveredTitle: (copy: string | undefined) =>
      `${copy ?? "毎時のバックアップ"}が正常に戻りました`,
    recoveredBody: (hours: number | undefined) =>
      hours === undefined
        ? "バックアップが再び成功しました"
        : `${hours} 時間続けて遅れはありません`,
    uncoveredTitle: "Himawari のバックアップに漏れがあります",
    uncoveredBody: (count: number) =>
      `${count} 個のファイルがバックアップされておらず、対象外の登録もありません。確認が必要です。ほかのデータはバックアップ済みです`,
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
    if (!isoTime(since) || Date.parse(since) > Date.parse(at)) invalid();
    if (hours !== undefined && (!Number.isSafeInteger(hours) || (hours as number) < 1)) invalid();
    const steady = hours === undefined ? {} : { steadyHours: hours as number };
    return Object.freeze({ state: "recovered", since, at, ...steady, ...named });
  }
  if (event["state"] !== "failed" || typeof event["code"] !== "string" || !CODE.test(event["code"]))
    invalid();
  const code = event["code"] as string;
  if (event["job"] === "backup") {
    const reason = event["reason"];
    if (reason !== "pre-deploy" && reason !== "manual") invalid();
    return Object.freeze({ state: "failed", job: "backup", reason, code, at });
  }
  if (event["job"] === "drill" || event["job"] === "check")
    return Object.freeze({ state: "failed", job: event["job"], code, at, ...named });
  return invalid();
}

function longAgo(event: { lastSuccessAt: string | null; at: string }, unitMs: number) {
  return event.lastSuccessAt === null
    ? null
    : Math.max(1, Math.floor((Date.parse(event.at) - Date.parse(event.lastSuccessAt)) / unitMs));
}

function backupAlertWords(event: BackupAlertEvent, locale: PushLocale): OwnerNoticeWords {
  const text = BACKUP_ALERT_TEXT[locale];
  if (event.state === "recovered")
    return {
      title: text.recoveredTitle(event.copy && text.copies[event.copy]),
      body: text.recoveredBody(event.steadyHours),
    };
  const followBehind = event.state === "stale" && event.copy === "follow";
  const written =
    event.state === "stale"
      ? followBehind
        ? { title: text.behindTitle, body: text.behindBody(longAgo(event, 60_000)) }
        : { title: text.staleTitle, body: text.staleBody(longAgo(event, 3_600_000)) }
      : event.state === "uncovered"
        ? { title: text.uncoveredTitle, body: text.uncoveredBody(event.count) }
        : event.job === "backup"
          ? { title: text.backupTitle, body: text.backupBody(event.reason, event.code) }
          : event.job === "drill"
            ? { title: text.drillTitle, body: text.drillBody(event.code) }
            : { title: text.checkTitle, body: text.checkBody(event.code) };
  return "copy" in event && event.copy !== undefined && !followBehind
    ? { ...written, body: text.inCopy(text.copies[event.copy], written.body) }
    : written;
}

function occurrenceOf(event: BackupAlertEvent): string {
  if (event.state === "recovered") return `recovered:${event.copy ?? ""}:${event.since}`;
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
    collapseId: COLLAPSE_ID,
    expiresAtSeconds: Math.floor(Date.parse(event.at) / 1_000) + LIFETIME_SECONDS,
    kind: BACKUP_ALERT_PUSH_KIND,
    occurrence: occurrenceOf(event),
    at: event.at,
    state: event.state,
    onlyInChat: event.state === "recovered",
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
