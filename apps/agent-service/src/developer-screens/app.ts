import type {
  DeveloperAppReportFact,
  DeveloperAppScrollFact,
} from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { appScreenName } from "./app-screens.js";
import { mainThreadFrames, type ResolvedFrame, type StackFrame } from "./call-stack.js";
import { type ScreenContext, within } from "./context.js";
import { row, seconds, stamp } from "./format.js";

export const HITCH_TARGET_MS_PER_S = 5;
export const HITCH_WORSE_FACTOR = 1.25;
const TIMELINE_FLOOR = 2 * HITCH_TARGET_MS_PER_S;

export interface AppScreenUse {
  readonly screen: string | null;
  readonly scrollMs: number;
  readonly ratio: number | null;
}

export interface AppBuild {
  readonly version: string;
  readonly build: string;
  readonly scrollMs: number;
  readonly app: number | null;
  readonly apple: number | null;
  readonly screens: readonly AppScreenUse[];
  readonly hangs: readonly DeveloperAppReportFact[];
  readonly lastAt: number;
}

export function msPerSecond(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)} ms/s`;
}

export function scrollTime(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} 秒` : `${Math.round(ms / 60_000)} 分钟`;
}

function measured(scrolls: readonly DeveloperAppScrollFact[]): {
  scrollMs: number;
  ratio: number | null;
} {
  const timed = scrolls.filter(
    (scroll) => scroll.source === "app" && scroll.scrollMs !== null && scroll.hitchMs !== null,
  );
  const scrollMs = timed.reduce((sum, scroll) => sum + (scroll.scrollMs ?? 0), 0);
  const hitchMs = timed.reduce((sum, scroll) => sum + (scroll.hitchMs ?? 0), 0);
  return { scrollMs, ratio: scrollMs > 0 ? (hitchMs * 1000) / scrollMs : null };
}

function appleRatio(scrolls: readonly DeveloperAppScrollFact[]): number | null {
  const days = scrolls.filter((scroll) => scroll.source === "metrickit");
  return days.length
    ? days.reduce((sum, scroll) => sum + scroll.hitchRatioMsPerS, 0) / days.length
    : null;
}

export function scrollsIn(context: ScreenContext): DeveloperAppScrollFact[] {
  return context.facts.appScrolls.filter((scroll) =>
    within(scroll.periodEnd, context.from, context.to),
  );
}

export function reportsIn(context: ScreenContext, kind: string): DeveloperAppReportFact[] {
  return context.facts.appReports.filter(
    (report) => report.kind === kind && within(report.occurredAt, context.from, context.to),
  );
}

export function appBuilds(context: ScreenContext): AppBuild[] {
  const scrolls = scrollsIn(context);
  const hangs = reportsIn(context, "hang");
  const keys = [...new Set(scrolls.map((scroll) => scroll.appBuild))];
  return keys
    .map((build) => {
      const mine = scrolls.filter((scroll) => scroll.appBuild === build);
      const app = mine.filter((scroll) => scroll.source === "app");
      const screens = [...new Set(app.map((scroll) => scroll.screen))]
        .map((screen) => {
          const use = measured(app.filter((scroll) => scroll.screen === screen));
          return { screen, scrollMs: use.scrollMs, ratio: use.ratio };
        })
        .filter((use) => use.scrollMs > 0)
        .sort((left, right) => right.scrollMs - left.scrollMs);
      const total = measured(mine);
      const latest = mine.reduce((last, scroll) =>
        scroll.periodEnd > last.periodEnd ? scroll : last,
      );
      return {
        version: latest.appVersion,
        build,
        scrollMs: total.scrollMs,
        app: total.ratio,
        apple: appleRatio(mine),
        screens,
        hangs: hangs.filter((hang) => hang.appBuild === build),
        lastAt: Date.parse(latest.periodEnd),
      };
    })
    .sort(
      (left, right) =>
        right.build.localeCompare(left.build, "en", { numeric: true }) ||
        right.lastAt - left.lastAt,
    );
}

function tooHigh(value: number | null): boolean {
  return value !== null && value >= HITCH_TARGET_MS_PER_S;
}

export function worseThan(build: AppBuild, previous: AppBuild | undefined): boolean {
  return (
    previous !== undefined &&
    build.app !== null &&
    previous.app !== null &&
    build.app > previous.app * HITCH_WORSE_FACTOR
  );
}

export function latestHitch(context: ScreenContext): AppBuild | null {
  return appBuilds(context).find((build) => build.app !== null) ?? null;
}

function topFrame(context: ScreenContext, hang: DeveloperAppReportFact) {
  const frames = mainThreadFrames(hang.callStack);
  const resolved = frames
    .map((frame) => ({ frame, symbol: context.resolveFrame(frame) }))
    .find((item): item is { frame: StackFrame; symbol: ResolvedFrame } => item.symbol !== null);
  return { frames, resolved };
}

function hangRow(context: ScreenContext, hang: DeveloperAppReportFact): DeveloperRow {
  const { frames, resolved } = topFrame(context, hang);
  const when = stamp(Date.parse(hang.occurredAt), context.timeZone);
  return row({
    title: resolved?.symbol.name ?? frames[0]?.binary ?? "没带调用栈",
    titleTone: resolved || frames.length ? "ink" : "sub",
    detail: [when, ...(resolved?.symbol.location ? [resolved.symbol.location] : [])].join(" · "),
    value: seconds(hang.durationMs),
    valueTone: "red",
    open: { screen: "hang", target: hang.entryId },
  });
}

function newestFirst(hangs: readonly DeveloperAppReportFact[]): DeveloperAppReportFact[] {
  return [...hangs].sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

export function appScreen(context: ScreenContext): DeveloperBlock[] {
  const builds = appBuilds(context);
  const latest = builds.find((build) => build.app !== null) ?? null;
  const apple = scrollsIn(context)
    .filter((scroll) => scroll.source === "metrickit")
    .map((scroll) => ({
      t: Math.round((Date.parse(scroll.periodStart) + Date.parse(scroll.periodEnd)) / 2),
      v: scroll.hitchRatioMsPerS,
    }))
    .sort((left, right) => left.t - right.t);
  const highest = Math.max(TIMELINE_FLOOR, ...apple.map((point) => point.v));
  const crashes = reportsIn(context, "crash").length;
  const hangs = reportsIn(context, "hang").length;
  const offline = reportsIn(context, "server_unreachable").length;
  const launch = median(
    reportsIn(context, "launch_to_usable")
      .map((report) => report.durationMs)
      .filter((ms): ms is number => ms !== null),
  );
  return [
    {
      kind: "headline",
      items: [
        {
          value: msPerSecond(latest?.app ?? null),
          valueTone: tooHigh(latest?.app ?? null) ? "red" : "ink",
          label: latest ? `滚动掉帧 · ${latest.version}` : "滚动掉帧",
          sub: `目标 < ${HITCH_TARGET_MS_PER_S} ms/s`,
          subTone: "sub",
        },
      ],
    },
    ...(apple.length
      ? [
          {
            kind: "timeline" as const,
            title: null,
            header: null,
            from: context.from,
            to: context.to,
            points: apple,
            dots: true,
            minimum: 0,
            maximum: Math.ceil(highest / HITCH_TARGET_MS_PER_S) * HITCH_TARGET_MS_PER_S,
            target: HITCH_TARGET_MS_PER_S,
            redBelow: null,
            redAbove: HITCH_TARGET_MS_PER_S,
            format: "count" as const,
            deploys: [],
          },
        ]
      : []),
    { kind: "section", title: "按版本" },
    {
      kind: "card",
      rows: builds.length
        ? builds.map((build, index) => {
            const previous = builds[index + 1];
            const worse = worseThan(build, previous);
            return row({
              title: `${build.version} (${build.build})`,
              detail: [
                ...(worse && build.app !== null && previous?.app != null
                  ? [`比上一版多 ${(build.app - previous.app).toFixed(1)}`]
                  : []),
                `滚动 ${scrollTime(build.scrollMs)}`,
                `卡死 ${build.hangs.length} 次`,
              ].join(" · "),
              detailTone: worse ? "red" : "sub",
              value: msPerSecond(build.app),
              valueTone: tooHigh(build.app) || worse ? "red" : "ink",
              open: { screen: "appbuild", target: build.build },
            });
          })
        : [row({ title: "这段时间没有", titleTone: "sub" })],
    },
    { kind: "section", title: "其他" },
    {
      kind: "card",
      rows: [
        row({ title: "闪退", value: `${crashes} 次`, valueTone: crashes ? "red" : "ink" }),
        row({
          title: "卡死",
          value: `${hangs} 次`,
          valueTone: hangs ? "red" : "ink",
          open: { screen: "hangs", target: null },
        }),
        row({ title: "连不上服务器", value: `${offline} 次` }),
        row({ title: "打开到能用", value: seconds(launch) }),
      ],
    },
  ];
}

export function appBuildScreen(context: ScreenContext): DeveloperBlock[] {
  const build = appBuilds(context).find((item) => item.build === context.target);
  if (!build)
    return [{ kind: "card", rows: [row({ title: "这段时间没有这一版的数据", titleTone: "sub" })] }];
  return [
    {
      kind: "pairs",
      pairs: [
        { key: "版本", value: `${build.version} (${build.build})`, valueTone: "ink" },
        { key: "滚动", value: scrollTime(build.scrollMs), valueTone: "ink" },
        {
          key: "掉帧（App 量）",
          value: msPerSecond(build.app),
          valueTone: tooHigh(build.app) ? "red" : "ink",
        },
        {
          key: "掉帧（苹果统计）",
          value: msPerSecond(build.apple),
          valueTone: tooHigh(build.apple) ? "red" : "ink",
        },
      ],
    },
    { kind: "section", title: "按页面" },
    {
      kind: "card",
      rows: build.screens.length
        ? build.screens.map((use) =>
            row({
              title: appScreenName(use.screen),
              detail: `滚动 ${scrollTime(use.scrollMs)}`,
              value: msPerSecond(use.ratio),
              valueTone: tooHigh(use.ratio) ? "red" : "ink",
            }),
          )
        : [row({ title: "这一版没有 App 自己量的数", titleTone: "sub" })],
    },
    { kind: "section", title: "卡死" },
    {
      kind: "card",
      rows: build.hangs.length
        ? newestFirst(build.hangs).map((hang) => hangRow(context, hang))
        : [row({ title: "这一版没有", titleTone: "sub" })],
    },
  ];
}

export function hangsScreen(context: ScreenContext): DeveloperBlock[] {
  const hangs = newestFirst(reportsIn(context, "hang"));
  return [
    { kind: "section", title: `${hangs.length} 次` },
    {
      kind: "card",
      rows: hangs.length
        ? hangs.map((hang) => hangRow(context, hang))
        : [row({ title: "这段时间没有", titleTone: "sub" })],
    },
  ];
}

export function hangScreen(context: ScreenContext): DeveloperBlock[] {
  const hang = reportsIn(context, "hang").find((report) => report.entryId === context.target);
  if (!hang)
    return [{ kind: "card", rows: [row({ title: "这段时间没有这一次卡死", titleTone: "sub" })] }];
  const frames = mainThreadFrames(hang.callStack);
  return [
    {
      kind: "pairs",
      pairs: [
        {
          key: "时间",
          value: stamp(Date.parse(hang.occurredAt), context.timeZone, true),
          valueTone: "ink",
        },
        { key: "版本", value: `${hang.appVersion} (${hang.appBuild})`, valueTone: "ink" },
        { key: "卡了", value: seconds(hang.durationMs), valueTone: "red" },
      ],
    },
    { kind: "section", title: "卡住时主线程在做什么" },
    frames.length
      ? {
          kind: "frames",
          frames: frames.map((frame) => {
            const symbol = context.resolveFrame(frame);
            return symbol
              ? { name: symbol.name, location: symbol.location, own: true }
              : { name: frame.binary, location: null, own: false };
          }),
        }
      : { kind: "card", rows: [row({ title: "这次没带调用栈", titleTone: "sub" })] },
  ];
}
