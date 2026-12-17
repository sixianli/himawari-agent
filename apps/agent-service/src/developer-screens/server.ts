import type {
  DeveloperMachine,
  DeveloperMachineBucket,
} from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import {
  deployTicks,
  MODEL_ERROR_RATE_RED,
  type ScreenContext,
  unexpectedRestarts,
  within,
} from "./context.js";
import { standingsAt } from "./evals.js";
import { row, stamp } from "./format.js";
import { liveVersion } from "./home.js";
import { commitOfRelease, mergedNotLive } from "./release-history.js";
import { TARGET_SEPARATOR, targetParts } from "./run.js";
import { listRow } from "./runs.js";

export const MERGED_NOT_LIVE_RED = 5;
export const CPU_ALERT_PERMILLE = 800;
export const MACHINE_POINTS = 72;
const MODEL_POINTS = 48;
const RELEASES_SHOWN = 20;
const MINUTE_MS = 60_000;
const DEPLOY_PRODUCTION: Readonly<Record<string, string>> = {
  changed: "生产换了版本",
  unchanged: "生产没动",
  restored: "已退回原版本",
  unknown: "生产状态不明",
};

export function machineBucketMinutes(from: number, to: number): number {
  return Math.max(1, Math.ceil((to - from) / MINUTE_MS / MACHINE_POINTS));
}

export function availability(
  context: ScreenContext,
  machine: DeveloperMachine | null,
): number | null {
  if (!machine?.firstMinute) return null;
  const start = Math.max(context.from, Date.parse(machine.firstMinute));
  const end = Math.min(context.to, context.now);
  const minutes = Math.floor((end - start) / MINUTE_MS) + 1;
  return minutes > 0 ? Math.min(1, machine.sampledMinutes / minutes) : null;
}

function releaseLabel(context: ScreenContext, release: string): string {
  return commitOfRelease(context.history, release)?.version ?? release;
}

export function releaseWindow(
  context: ScreenContext,
  release: { readonly release: string; readonly startedAt: string },
): { readonly start: number; readonly end: number } | null {
  const releases = context.facts.releases;
  const index = releases.findIndex(
    (entry) => entry.release === release.release && entry.startedAt === release.startedAt,
  );
  const found = releases[index];
  if (!found) return null;
  const next = releases[index + 1];
  return {
    start: Date.parse(found.startedAt),
    end: next ? Date.parse(next.startedAt) : context.now + 1,
  };
}

export function versionTarget(release: { release: string; startedAt: string }): string {
  return `${release.startedAt}${TARGET_SEPARATOR}${release.release}`;
}

export function versionStart(target: string | null): string | null {
  const start = targetParts(target)[0] ?? "";
  return Number.isFinite(Date.parse(start)) ? start : null;
}

export function regressedAt(context: ScreenContext, release: string): number | null {
  const commit = commitOfRelease(context.history, release)?.sha;
  if (!commit) return null;
  const at = standingsAt(context, commit);
  return at.length ? at.filter((standing) => standing.regressed).length : null;
}

function releaseRows(context: ScreenContext): { at: number; row: DeveloperRow }[] {
  return context.facts.releases
    .filter((release) => within(release.startedAt, context.from, context.to))
    .map((release) => {
      const window = releaseWindow(context, release);
      const runs = window
        ? context.facts.runs.filter((run) => within(run.createdAt, window.start, window.end))
        : [];
      const failed = runs.filter((run) => run.status === "failed").length;
      const regressed = regressedAt(context, release.release);
      const commit = commitOfRelease(context.history, release.release);
      const at = Date.parse(release.startedAt);
      const problems = [
        ...(regressed ? [`评测 ${regressed} 套退步`] : []),
        ...(failed ? [`失败 ${failed} 轮`] : []),
      ];
      return {
        at,
        row: row({
          title: releaseLabel(context, release.release),
          detail: [
            stamp(at, context.timeZone),
            ...(commit ? [`${commit.pr === null ? "" : `#${commit.pr} `}${commit.title}`] : []),
          ].join(" · "),
          value: problems.length ? problems.join("、") : null,
          valueTone: "red",
          open: { screen: "version", target: versionTarget(release) },
        }),
      };
    });
}

function failedDeployRows(context: ScreenContext): { at: number; row: DeveloperRow }[] {
  return context.history.attempts
    .filter(
      (attempt) =>
        attempt.outcome === "failed" && within(attempt.finishedAt, context.from, context.to),
    )
    .map((attempt) => {
      const at = Date.parse(attempt.finishedAt);
      return {
        at,
        row: row({
          title: `${stamp(at, context.timeZone)} 上线失败`,
          detail: [
            ...(attempt.reason ? [attempt.reason] : []),
            DEPLOY_PRODUCTION[attempt.production] ?? attempt.production,
          ].join(" · "),
          value: "失败",
          valueTone: "red",
        }),
      };
    });
}

type Reading = (bucket: DeveloperMachineBucket) => number | null;

function machineChart(
  context: ScreenContext,
  machine: DeveloperMachine,
  title: string,
  read: Reading,
  format: "permille" | "bytes" | "bytesPerSecond",
  alert: number | null,
  ceiling: number | null,
): DeveloperBlock {
  const step = machineBucketMinutes(context.from, context.to) * MINUTE_MS;
  const points = machine.buckets.map((bucket) => ({
    t: Math.min(Date.parse(bucket.at) + step / 2, context.to),
    v: read(bucket),
  }));
  const values = points.map((point) => point.v).filter((value): value is number => value !== null);
  const latest = [...points].reverse().find((point) => point.v !== null)?.v ?? null;
  const highest = values.length ? Math.max(...values) : null;
  const lowest = values.length ? Math.min(...values) : 0;
  return {
    kind: "timeline",
    title,
    header:
      latest === null || highest === null
        ? "这段时间没有采样"
        : `现在 ${formatValue(latest, format)} · 最高 ${formatValue(highest, format)}`,
    from: context.from,
    to: context.to,
    points,
    dots: false,
    minimum: ceiling === null ? Math.max(0, lowest * 0.9) : 0,
    maximum: ceiling ?? Math.max(1, (highest ?? 0) * 1.15),
    target: alert,
    redBelow: null,
    redAbove: alert,
    format,
    deploys: deployTicks(context),
  };
}

export function formatValue(
  value: number,
  format: "permille" | "bytes" | "bytesPerSecond",
): string {
  if (format === "permille") return `${Math.round(value / 10)}%`;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let scaled = value;
  let unit = 0;
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  const text = `${scaled >= 100 || unit === 0 ? Math.round(scaled) : scaled.toFixed(1)} ${units[unit]}`;
  return format === "bytesPerSecond" ? `${text}/s` : text;
}

function dependencyRows(context: ScreenContext): DeveloperRow[] {
  const broken = context.facts.usage.reconnects;
  if (!broken.length) return [row({ title: "接的应用", value: "正常", valueTone: "sub" })];
  return broken.map((connection) =>
    row({
      title: `${connection.name} 要重新授权`,
      detail: `从 ${stamp(Date.parse(connection.since), context.timeZone)} 起`,
      value: "坏了",
      valueTone: "red",
    }),
  );
}

export function serverScreen(context: ScreenContext): DeveloperBlock[] {
  const latest = context.facts.releases[context.facts.releases.length - 1];
  const behind = mergedNotLive(context.history, latest?.release ?? null);
  const machine = context.machine;
  const up = availability(context, machine);
  const restarts = unexpectedRestarts(context).length;
  const records = [...failedDeployRows(context), ...releaseRows(context)]
    .sort((left, right) => right.at - left.at)
    .slice(0, RELEASES_SHOWN)
    .map((entry) => entry.row);
  const blocks: DeveloperBlock[] = [
    {
      kind: "card",
      rows: [
        row({ title: "在跑", value: liveVersion(context) ?? "没记下" }),
        row({
          title: "已合并没上线",
          value: behind === null ? "—" : `${behind} 次`,
          valueTone: behind !== null && behind > MERGED_NOT_LIVE_RED ? "red" : "ink",
        }),
      ],
    },
    { kind: "section", title: "能不能用" },
    {
      kind: "card",
      rows: [
        row({
          title: "可用时间",
          value: up === null ? "—" : `${(up * 100).toFixed(2)}%`,
        }),
        row({ title: "意外重启", value: String(restarts), valueTone: restarts ? "red" : "ink" }),
      ],
    },
    { kind: "section", title: "上线记录" },
    {
      kind: "card",
      rows: records.length ? records : [row({ title: "这段时间没有上线", titleTone: "sub" })],
    },
  ];
  if (machine) {
    blocks.push(
      { kind: "section", title: "机器资源" },
      machineChart(
        context,
        machine,
        "CPU",
        (bucket) => bucket.cpuPermille,
        "permille",
        CPU_ALERT_PERMILLE,
        1000,
      ),
      machineChart(
        context,
        machine,
        "内存（服务进程）",
        (bucket) => bucket.serviceMemoryBytes,
        "bytes",
        null,
        null,
      ),
      machineChart(
        context,
        machine,
        "磁盘剩余",
        (bucket) => bucket.diskFreeBytes,
        "bytes",
        null,
        null,
      ),
      machineChart(
        context,
        machine,
        "数据库大小",
        (bucket) => bucket.databaseBytes,
        "bytes",
        null,
        null,
      ),
      machineChart(
        context,
        machine,
        "网络",
        (bucket) => bucket.networkBytesPerSecond,
        "bytesPerSecond",
        null,
        null,
      ),
    );
  }
  blocks.push(
    { kind: "section", title: "其他依赖" },
    { kind: "card", rows: dependencyRows(context) },
  );
  return blocks;
}

function modelBuckets(context: ScreenContext): { start: number; end: number }[] {
  const step = Math.ceil((context.to - context.from) / MODEL_POINTS);
  return Array.from({ length: MODEL_POINTS }, (_, index) => ({
    start: context.from + index * step,
    end: Math.min(context.from + (index + 1) * step, context.to),
  })).filter((bucket) => bucket.start < context.to);
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

export function modelScreen(context: ScreenContext): DeveloperBlock[] {
  const ended = context.facts.invocations.filter(
    (invocation) =>
      invocation.status === "settled" ||
      (invocation.status === "unknown" && invocation.reasonCode !== null),
  );
  const buckets = modelBuckets(context);
  const errorPoints = buckets.map((bucket) => {
    const inside = ended.filter((invocation) =>
      within(invocation.startedAt, bucket.start, bucket.end),
    );
    return {
      t: Math.round((bucket.start + bucket.end) / 2),
      v: inside.length
        ? inside.filter((invocation) => invocation.status === "unknown").length / inside.length
        : null,
    };
  });
  const chunkPoints = buckets.map((bucket) => ({
    t: Math.round((bucket.start + bucket.end) / 2),
    v: median(
      context.facts.invocations
        .filter(
          (invocation) =>
            invocation.firstChunkAt !== null &&
            within(invocation.startedAt, bucket.start, bucket.end),
        )
        .map(
          (invocation) =>
            Date.parse(invocation.firstChunkAt as string) - Date.parse(invocation.startedAt),
        ),
    ),
  }));
  const errors = errorPoints
    .map((point) => point.v)
    .filter((value): value is number => value !== null);
  const chunks = chunkPoints
    .map((point) => point.v)
    .filter((value): value is number => value !== null);
  const last = (values: readonly (number | null)[]) =>
    [...values].reverse().find((value): value is number => value !== null) ?? null;
  const percentText = (value: number) => `${(value * 100).toFixed(1)}%`;
  const secondsText = (value: number) => `${(value / 1000).toFixed(1)} 秒`;
  const header = (
    values: readonly number[],
    latest: number | null,
    text: (value: number) => string,
  ) =>
    latest === null
      ? "这段时间没有调用"
      : `现在 ${text(latest)} · 最高 ${text(Math.max(...values))}`;
  return [
    {
      kind: "timeline",
      title: "调用出错率",
      header: header(errors, last(errorPoints.map((point) => point.v)), percentText),
      from: context.from,
      to: context.to,
      points: errorPoints,
      dots: true,
      minimum: 0,
      maximum: Math.max(MODEL_ERROR_RATE_RED * 4, ...errors),
      target: MODEL_ERROR_RATE_RED,
      redBelow: null,
      redAbove: MODEL_ERROR_RATE_RED,
      format: "percent",
      deploys: deployTicks(context),
    },
    {
      kind: "timeline",
      title: "服务商回第一个字（P50）",
      header: header(chunks, last(chunkPoints.map((point) => point.v)), secondsText),
      from: context.from,
      to: context.to,
      points: chunkPoints,
      dots: true,
      minimum: 0,
      maximum: Math.max(1000, ...chunks) * 1.15,
      target: null,
      redBelow: null,
      redAbove: null,
      format: "seconds",
      deploys: deployTicks(context),
    },
  ];
}

export function versionScreen(context: ScreenContext): DeveloperBlock[] {
  const release = targetParts(context.target).slice(1).join(TARGET_SEPARATOR);
  const window = releaseWindow(context, { release, startedAt: versionStart(context.target) ?? "" });
  const commit = commitOfRelease(context.history, release);
  if (!window)
    return [{ kind: "card", rows: [row({ title: "找不到这一版的上线记录", titleTone: "sub" })] }];
  const runs = context.facts.runs
    .filter((run) => within(run.createdAt, window.start, window.end))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const failed = runs.filter((run) => run.status === "failed").length;
  const regressed = regressedAt(context, release);
  return [
    {
      kind: "pairs",
      pairs: [
        { key: "上线", value: stamp(window.start, context.timeZone, true), valueTone: "ink" },
        { key: "提交", value: commit ? commit.sha.slice(0, 12) : "—", valueTone: "ink" },
      ],
    },
    ...(commit
      ? [
          {
            kind: "text" as const,
            label: null,
            body: `${commit.pr === null ? "" : `#${commit.pr} `}${commit.title}`,
            style: "body" as const,
            mark: null,
          },
        ]
      : []),
    {
      kind: "card",
      rows: [
        row({
          title: "评测",
          value:
            regressed === null ? "这一版没跑评测" : regressed ? `${regressed} 套退步` : "没有退步",
          valueTone: regressed ? "red" : regressed === null ? "sub" : "ink",
          open: { screen: "evals", target: null },
        }),
        row({
          title: "失败",
          value: `${failed} / ${runs.length} 轮`,
          valueTone: failed ? "red" : "ink",
        }),
      ],
    },
    { kind: "section", title: `这一版期间的轮次 · ${runs.length}` },
    {
      kind: "card",
      rows: runs.length
        ? runs.slice(0, 40).map((run) => listRow(context, run))
        : [row({ title: "没有", titleTone: "sub" })],
    },
  ];
}
