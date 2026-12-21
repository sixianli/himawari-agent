import type {
  DeveloperBlock,
  DeveloperRow,
  DeveloperScreenRoute,
} from "@himawari-agent/gateway-contracts";
import { HITCH_TARGET_MS_PER_S, latestHitch, msPerSecond } from "./app.js";
import { avoidableMicros, missShares } from "./cache-misses.js";
import {
  cacheCalls,
  daysInMonth,
  deployTicks,
  FIRST_TEXT_TARGET_SHARE,
  fastShare,
  hitRate,
  isChat,
  isHalted,
  localDays,
  MODEL_ERROR_RATE_RED,
  modelErrorRate,
  monthStart,
  recordedSince,
  runsIn,
  type ScreenContext,
  spendIn,
  unexpectedRestarts,
  within,
} from "./context.js";
import { standings } from "./evals.js";
import { featureRows } from "./features.js";
import { dollars, percent, row, wholeDollars } from "./format.js";
import { skippedMessages } from "./memory.js";
import { commitOfRelease } from "./release-history.js";

interface Metric {
  readonly title: string;
  readonly value: string;
  readonly red: boolean;
  readonly detail?: string;
  readonly spark?: readonly (number | null)[];
  readonly open: DeveloperScreenRoute;
}

export function liveVersion(context: ScreenContext): string | null {
  const latest = context.facts.releases[context.facts.releases.length - 1];
  if (!latest) return null;
  return commitOfRelease(context.history, latest.release)?.version ?? latest.release;
}

function statusRows(context: ScreenContext): DeveloperRow[] {
  const reports = context.facts.appReports;
  const crashes = reports.filter((report) => report.kind === "crash").length;
  const hangs = reports.filter((report) => report.kind === "hang").length;
  const hitch = latestHitch(context)?.app ?? null;
  const appProblems = [
    ...(hitch !== null && hitch >= HITCH_TARGET_MS_PER_S ? [`滚动掉帧 ${msPerSecond(hitch)}`] : []),
    ...(crashes ? [`闪退 ${crashes} 次`] : []),
    ...(hangs ? [`卡死 ${hangs} 次`] : []),
  ];
  const restarts = unexpectedRestarts(context).length;
  const lastAttempt = context.history.attempts
    .filter((attempt) => attempt.outcome !== "skipped")
    .at(-1);
  const serverProblems = [
    ...(restarts ? [`意外重启 ${restarts} 次`] : []),
    ...(lastAttempt?.outcome === "failed" ? ["上线失败"] : []),
  ];
  const version = liveVersion(context);
  const errorRate = modelErrorRate(context);
  const modelBad = errorRate !== null && errorRate > MODEL_ERROR_RATE_RED;
  const skipped = skippedMessages(context).length;
  const state = (problems: readonly string[], suffix: string | null) =>
    [problems.length ? problems.join(" · ") : "正常", ...(suffix ? [suffix] : [])].join(" · ");
  return [
    row({
      title: "App",
      value: state(appProblems, null),
      valueTone: appProblems.length ? "red" : "sub",
      open: { screen: "app", target: null },
    }),
    row({
      title: "服务器",
      value: state(serverProblems, version),
      valueTone: serverProblems.length ? "red" : "sub",
      open: { screen: "server", target: null },
    }),
    row({
      title: "模型服务",
      value: modelBad ? `出错 ${percent(errorRate)}` : "正常",
      valueTone: modelBad ? "red" : "sub",
      open: { screen: "model", target: null },
    }),
    row({
      title: "记忆整理",
      value: skipped ? `跳过 ${skipped} 条消息` : "正常",
      valueTone: skipped ? "red" : "sub",
      open: { screen: "memory", target: null },
    }),
  ];
}

function metrics(context: ScreenContext): Metric[] {
  const all = runsIn(context);
  const chat = all.filter(isChat);
  const days = localDays(context.from, context.to, context.timeZone);
  const runsOn = (day: { start: number; end: number }) =>
    all.filter((run) => within(run.createdAt, day.start, day.end));
  const failed = all.filter((run) => run.status === "failed").length;
  const fast = fastShare(all);
  const calls = cacheCalls(context);
  const hit = hitRate(calls);
  const avoidable = avoidableMicros(missShares(context));
  const floor = context.cacheAlert.floorPermille / 1000;
  const toolRuns = recordedSince(all, context.facts.recordingStarts.toolCalls);
  const toolCalls = toolRuns.reduce((sum, run) => sum + run.toolCalls, 0);
  const toolFailures = toolRuns.reduce((sum, run) => sum + run.toolFailures, 0);
  const stopRuns = recordedSince(chat, context.facts.recordingStarts.ownerStops);
  const halted = stopRuns.filter(isHalted).length;
  const monthFrom = monthStart(context.now, context.timeZone);
  const month = spendIn(context, monthFrom, context.now + 1);
  const cap = context.dailyBudgetMicros * daysInMonth(context.now, context.timeZone);
  return [
    {
      title: "失败",
      value: `${failed} / ${all.length} 轮`,
      red: failed > 0,
      spark: days.map((day) => runsOn(day).filter((run) => run.status === "failed").length),
      open: { screen: "failed", target: null },
    },
    {
      title: "对话 10 秒内出字",
      value: percent(fast),
      red: fast !== null && fast < FIRST_TEXT_TARGET_SHARE,
      spark: days.map((day) => fastShare(runsOn(day))),
      open: { screen: "ttft", target: null },
    },
    evalMetric(context),
    {
      title: "缓存命中率",
      value: percent(hit),
      red: avoidable > 0 || (hit !== null && hit < floor),
      ...(avoidable > 0 ? { detail: `可以避免的重算 ${dollars(avoidable)}` } : {}),
      spark: days.map((day) =>
        hitRate(calls.filter((call) => call.at >= day.start && call.at < day.end)),
      ),
      open: { screen: "cache", target: null },
    },
    {
      title: "工具出错",
      value: `${toolFailures} / ${toolCalls} 次`,
      red: false,
      open: { screen: "tools", target: null },
    },
    {
      title: "你叫停或拒绝",
      value: `${halted} / ${stopRuns.length} 轮`,
      red: false,
      open: { screen: "quality", target: null },
    },
    {
      title: "本月花费",
      value: `${dollars(month)} / ${wholeDollars(cap)}`,
      red: month > cap,
      spark: days.map((day) => spendIn(context, day.start, day.end)),
      open: { screen: "money", target: null },
    },
  ];
}

function evalMetric(context: ScreenContext): Metric {
  const all = standings(context);
  const regressed = all.filter((standing) => standing.regressed).length;
  return {
    title: "评测退步",
    value: all.length ? `${regressed} 套` : "没有成绩",
    red: regressed > 0,
    open: { screen: "evals", target: null },
  };
}

export function homeScreen(context: ScreenContext): DeveloperBlock[] {
  const span = context.to - context.from;
  const ticks = deployTicks(context).map((at) => (at - context.from) / span);
  const metricRow = (metric: Metric): DeveloperRow =>
    row({
      title: metric.title,
      ...(metric.detail ? { detail: metric.detail, detailTone: "red" as const } : {}),
      value: metric.value,
      valueTone: metric.red ? "red" : "ink",
      spark: metric.spark ? { values: metric.spark, ticks } : null,
      open: metric.open,
    });
  const list = metrics(context);
  const bad = list.filter((metric) => metric.red);
  const fine = list.filter((metric) => !metric.red);
  return [
    { kind: "card", rows: statusRows(context) },
    ...(bad.length
      ? [
          { kind: "section" as const, title: `要处理 ${bad.length}` },
          { kind: "card" as const, rows: bad.map(metricRow) },
        ]
      : []),
    ...(fine.length
      ? [
          { kind: "section" as const, title: "正常" },
          { kind: "card" as const, rows: fine.map(metricRow) },
        ]
      : []),
    { kind: "section", title: "功能" },
    { kind: "card", rows: featureRows(context) },
    { kind: "section", title: "轮次" },
    {
      kind: "card",
      rows: [
        row({
          title: "所有轮次",
          value: String(runsIn(context).length),
          valueTone: "sub",
          open: { screen: "runs", target: "all" },
        }),
      ],
    },
  ];
}
