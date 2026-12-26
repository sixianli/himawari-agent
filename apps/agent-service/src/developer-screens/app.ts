import type {
  DeveloperAppReportFact,
  DeveloperAppScrollFact,
} from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { appScreenName } from "./app-screens.js";
import { mainThreadFrames, type ResolvedFrame, type StackFrame } from "./call-stack.js";
import { type ScreenContext, within } from "./context.js";
import { localParts, row, seconds, stamp } from "./format.js";
import { median } from "./numbers.js";

export const HITCH_TARGET_MS_PER_S = 5;
export const HITCH_WORSE_FACTOR = 1.25;
const TIMELINE_FLOOR = 2 * HITCH_TARGET_MS_PER_S;

interface Scrolling {
  readonly scrollMs: number;
  readonly ratio: number | null;
}

interface PageScrolling extends Scrolling {
  readonly screen: string;
}

interface AppBuild extends Scrolling {
  readonly version: string;
  readonly build: string;
  readonly pages: readonly PageScrolling[];
  readonly hangs: readonly DeveloperAppReportFact[];
}

interface MeasuredDay {
  readonly at: number;
  readonly ratio: number;
}

export function msPerSecond(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)} ms/s`;
}

export function scrollTime(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} 秒` : `${Math.round(ms / 60_000)} 分钟`;
}

function measuredByApple(
  context: ScreenContext,
  platform: DeveloperAppScrollFact["platform"],
): DeveloperAppScrollFact[] {
  return context.facts.appScrolls.filter(
    (scroll) =>
      scroll.source === "metrickit" &&
      scroll.platform === platform &&
      within(scroll.periodEnd, context.from, context.to),
  );
}

function wholeAppDays(
  context: ScreenContext,
  platform: DeveloperAppScrollFact["platform"],
): MeasuredDay[] {
  return measuredByApple(context, platform)
    .filter((scroll) => scroll.screen === null)
    .map((scroll) => ({
      at: Math.round((Date.parse(scroll.periodStart) + Date.parse(scroll.periodEnd)) / 2),
      ratio: scroll.hitchRatioMsPerS,
    }))
    .sort((left, right) => left.at - right.at);
}

function together(context: ScreenContext, scrolls: readonly DeveloperAppScrollFact[]): Scrolling {
  const scrollMs = scrolls.reduce((sum, scroll) => sum + (scroll.scrollMs ?? 0), 0);
  const hitched = scrolls.reduce(
    (sum, scroll) => sum + scroll.hitchRatioMsPerS * (scroll.scrollMs ?? 0),
    0,
  );
  const enough = scrollMs >= context.judgement.scrollSecondsToJudge * 1000;
  return { scrollMs, ratio: enough ? hitched / scrollMs : null };
}

function byPage(
  context: ScreenContext,
  scrolls: readonly DeveloperAppScrollFact[],
): PageScrolling[] {
  const screens = new Set(scrolls.flatMap((scroll) => (scroll.screen ? [scroll.screen] : [])));
  return [...screens]
    .map((screen) => ({
      screen,
      ...together(
        context,
        scrolls.filter((scroll) => scroll.screen === screen),
      ),
    }))
    .sort(
      (left, right) => (right.ratio ?? -1) - (left.ratio ?? -1) || right.scrollMs - left.scrollMs,
    );
}

function pageScrolls(context: ScreenContext): DeveloperAppScrollFact[] {
  return measuredByApple(context, "ios").filter((scroll) => scroll.screen !== null);
}

export function reportsIn(
  context: ScreenContext,
  kind: string,
  platform?: DeveloperAppReportFact["platform"],
): DeveloperAppReportFact[] {
  return context.facts.appReports.filter(
    (report) =>
      report.kind === kind &&
      (platform === undefined || report.platform === platform) &&
      within(report.occurredAt, context.from, context.to),
  );
}

function newestFirstBuild(left: string, right: string): number {
  return right.localeCompare(left, "en", { numeric: true });
}

function appBuilds(context: ScreenContext): AppBuild[] {
  const scrolls = pageScrolls(context);
  const hangs = reportsIn(context, "hang", "ios");
  const used = new Map(
    [
      ...context.facts.appScrolls.filter(
        (scroll) => scroll.platform === "ios" && within(scroll.periodEnd, context.from, context.to),
      ),
      ...context.facts.appReports.filter(
        (report) =>
          report.platform === "ios" && within(report.occurredAt, context.from, context.to),
      ),
    ].map((fact) => [fact.appBuild, fact.appVersion]),
  );
  const newest = [...used.keys()].sort(newestFirstBuild)[0];
  return [...used]
    .map(([build, version]) => {
      const mine = scrolls.filter((scroll) => scroll.appBuild === build);
      return {
        version,
        build,
        ...together(context, mine),
        pages: byPage(context, mine),
        hangs: hangs.filter((hang) => hang.appBuild === build),
      };
    })
    .filter((build) => build.build === newest || build.pages.length || build.hangs.length)
    .sort((left, right) => newestFirstBuild(left.build, right.build));
}

function tooHigh(value: number | null): boolean {
  return value !== null && value >= HITCH_TARGET_MS_PER_S;
}

function worseThan(build: Scrolling, previous: Scrolling | undefined): boolean {
  return (
    build.ratio !== null &&
    previous !== undefined &&
    previous.ratio !== null &&
    tooHigh(build.ratio) &&
    build.ratio > previous.ratio * HITCH_WORSE_FACTOR
  );
}

export function hitchProblem(context: ScreenContext): string | null {
  const whole = wholeAppDays(context, "ios").at(-1)?.ratio ?? null;
  if (tooHigh(whole)) return `滚动掉帧 ${msPerSecond(whole)}`;
  const worst = byPage(context, pageScrolls(context))[0];
  return worst && tooHigh(worst.ratio)
    ? `滚动掉帧 ${msPerSecond(worst.ratio)}（${appScreenName(worst.screen)}）`
    : null;
}

function scrolled(scrolling: Scrolling): string {
  const time = `滚动 ${scrollTime(scrolling.scrollMs)}`;
  return scrolling.ratio === null ? `${time}，太短不判断` : time;
}

function pageRows(pages: readonly PageScrolling[]): DeveloperRow[] {
  return pages.map((page) =>
    row({
      title: appScreenName(page.screen),
      detail: scrolled(page),
      value: msPerSecond(page.ratio),
      valueTone: page.ratio === null ? "sub" : tooHigh(page.ratio) ? "red" : "ink",
    }),
  );
}

function buildValue(build: AppBuild, newest: boolean): Pick<DeveloperRow, "value" | "valueTone"> {
  if (build.ratio !== null)
    return { value: msPerSecond(build.ratio), valueTone: tooHigh(build.ratio) ? "red" : "ink" };
  return { value: newest && !build.pages.length ? "等苹果的数" : "—", valueTone: "sub" };
}

function measuredOn(day: MeasuredDay, timeZone: string): string {
  const local = localParts(day.at, timeZone);
  return `${local.month} 月 ${local.date} 日`;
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
    detail: [
      when,
      ...(hang.platform === "macos" ? ["Mac"] : []),
      ...(resolved?.symbol.location ? [resolved.symbol.location] : []),
    ].join(" · "),
    value: seconds(hang.durationMs),
    valueTone: "red",
    open: { screen: "hang", target: hang.entryId },
  });
}

function newestFirst(hangs: readonly DeveloperAppReportFact[]): DeveloperAppReportFact[] {
  return [...hangs].sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
}

export function appScreen(context: ScreenContext): DeveloperBlock[] {
  const builds = appBuilds(context);
  const days = wholeAppDays(context, "ios");
  const latest = days.at(-1);
  const mac = wholeAppDays(context, "macos").at(-1);
  const pages = byPage(context, pageScrolls(context));
  const highest = Math.max(TIMELINE_FLOOR, ...days.map((day) => day.ratio));
  const crashes = reportsIn(context, "crash").length;
  const hangs = reportsIn(context, "hang").length;
  const offline = reportsIn(context, "server_unreachable", "ios").length;
  const launch = median(
    reportsIn(context, "launch_to_usable", "ios")
      .map((report) => report.durationMs)
      .filter((ms): ms is number => ms !== null),
  );
  return [
    {
      kind: "headline",
      items: [
        {
          value: msPerSecond(latest?.ratio ?? null),
          valueTone: tooHigh(latest?.ratio ?? null) ? "red" : "ink",
          label: latest
            ? `iPhone 滚动掉帧 · ${measuredOn(latest, context.timeZone)}`
            : "iPhone 滚动掉帧",
          sub: `目标 < ${HITCH_TARGET_MS_PER_S} ms/s`,
          subTone: "sub",
        },
      ],
    },
    ...(days.length
      ? [
          {
            kind: "timeline" as const,
            title: "苹果每天统计一次",
            header: null,
            from: context.from,
            to: context.to,
            points: days.map((day) => ({ t: day.at, v: day.ratio })),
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
    ...(pages.length
      ? [
          { kind: "section" as const, title: "按页面" },
          { kind: "card" as const, rows: pageRows(pages) },
        ]
      : []),
    { kind: "section", title: "按版本" },
    {
      kind: "card",
      rows: builds.length
        ? builds.map((build, index) => {
            const previous = builds.slice(index + 1).find((older) => older.ratio !== null);
            const worse = worseThan(build, previous);
            return row({
              title: `${build.version} (${build.build})`,
              detail: [
                ...(worse && build.ratio !== null && previous?.ratio != null
                  ? [`比上一版多 ${(build.ratio - previous.ratio).toFixed(1)}`]
                  : []),
                ...(build.pages.length ? [scrolled(build)] : []),
                `卡死 ${build.hangs.length} 次`,
              ].join(" · "),
              detailTone: worse ? "red" : "sub",
              ...buildValue(build, index === 0),
              open: { screen: "appbuild", target: build.build },
            });
          })
        : [row({ title: "这段时间没有", titleTone: "sub" })],
    },
    { kind: "section", title: "其他" },
    {
      kind: "card",
      rows: [
        ...(mac
          ? [
              row({
                title: "Mac 滚动掉帧",
                detail: measuredOn(mac, context.timeZone),
                value: msPerSecond(mac.ratio),
                valueTone: tooHigh(mac.ratio) ? "red" : "ink",
              }),
            ]
          : []),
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
  const builds = appBuilds(context);
  const build = builds.find((item) => item.build === context.target);
  if (!build)
    return [{ kind: "card", rows: [row({ title: "这段时间没有这一版的数据", titleTone: "sub" })] }];
  const { value, valueTone } = buildValue(build, build === builds[0]);
  return [
    {
      kind: "pairs",
      pairs: [
        { key: "版本", value: `${build.version} (${build.build})`, valueTone: "ink" },
        { key: "滚动掉帧", value: value ?? "—", valueTone },
      ],
    },
    ...(build.pages.length
      ? [
          { kind: "section" as const, title: "按页面" },
          { kind: "card" as const, rows: pageRows(build.pages) },
        ]
      : []),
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
