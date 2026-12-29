import type { DeveloperAppReportFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { mainThreadFrames } from "./call-stack.js";
import { type ScreenContext, within } from "./context.js";
import { row } from "./format.js";

type Platform = DeveloperAppReportFact["platform"];
type Standing = "crashing" | "unsure" | "gone";

export interface CrashCause {
  readonly platform: Platform;
  readonly title: string | null;
  readonly times: number;
  readonly timesNow: number;
  readonly builds: readonly string[];
  readonly newest: string;
  readonly launchesSince: number;
  readonly since: string | null;
  readonly returned: boolean;
  readonly standing: Standing;
}

export interface CrashSummary {
  readonly causes: readonly CrashCause[];
  readonly now: number;
  readonly before: number;
  readonly standing: Standing | "none";
}

const PLATFORMS = ["ios", "macos"] as const satisfies readonly Platform[];

export function newestFirstBuild(left: string, right: string): number {
  return right.localeCompare(left, "en", { numeric: true });
}

function buildsUsed(context: ScreenContext, platform: Platform): string[] {
  const facts = [
    ...context.facts.appReports.map((report) => ({ ...report, at: report.occurredAt })),
    ...context.facts.appScrolls.map((scroll) => ({ ...scroll, at: scroll.periodEnd })),
  ];
  return [
    ...new Set(
      facts
        .filter((fact) => fact.platform === platform && within(fact.at, context.from, context.to))
        .map((fact) => fact.appBuild),
    ),
  ].sort(newestFirstBuild);
}

function stoppedAt(context: ScreenContext, crash: DeveloperAppReportFact): string | null {
  const frames = mainThreadFrames(crash.callStack);
  const own = frames.map((frame) => context.resolveFrame(frame)).find((symbol) => symbol !== null);
  return own?.name ?? frames[0]?.binary ?? null;
}

function standingOf(
  context: ScreenContext,
  cause: Pick<CrashCause, "timesNow" | "times" | "launchesSince">,
  launchesThen: number,
): Standing {
  if (cause.timesNow) return "crashing";
  const expected = (cause.times / Math.max(1, launchesThen)) * cause.launchesSince;
  const noneByLuck = Math.exp(-expected);
  return noneByLuck < 1 - context.judgement.confidencePermille / 1000 ? "gone" : "unsure";
}

function causesOn(context: ScreenContext, platform: Platform): CrashCause[] {
  const mine = context.facts.appReports.filter(
    (report) => report.platform === platform && within(report.occurredAt, context.from, context.to),
  );
  const used = buildsUsed(context, platform);
  const newest = used[0];
  if (newest === undefined) return [];
  const launchesOn = (builds: readonly string[]) =>
    mine.filter((report) => report.kind === "launch_to_usable" && builds.includes(report.appBuild))
      .length;
  const groups = new Map<string | null, DeveloperAppReportFact[]>();
  for (const crash of mine.filter((report) => report.kind === "crash")) {
    const title = stoppedAt(context, crash);
    groups.set(title, [...(groups.get(title) ?? []), crash]);
  }
  return [...groups].map(([title, crashes]) => {
    const builds = used.filter((build) => crashes.some((crash) => crash.appBuild === build));
    const newer = used.slice(0, used.indexOf(builds[0] as string));
    const span = used.slice(0, used.indexOf(builds.at(-1) as string) + 1);
    const counted = {
      times: crashes.length,
      timesNow: crashes.filter((crash) => crash.appBuild === newest).length,
      launchesSince: launchesOn(newer),
    };
    return {
      platform,
      title,
      ...counted,
      builds: [...builds].reverse(),
      newest,
      since: newer.at(-1) ?? null,
      returned: builds[0] === newest && span.length > builds.length,
      standing: standingOf(context, counted, launchesOn(builds)),
    };
  });
}

export function crashSummary(context: ScreenContext): CrashSummary {
  const order: readonly Standing[] = ["crashing", "unsure", "gone"];
  const causes = PLATFORMS.flatMap((platform) => causesOn(context, platform)).sort(
    (left, right) =>
      order.indexOf(left.standing) - order.indexOf(right.standing) || right.times - left.times,
  );
  const now = causes.reduce((sum, cause) => sum + cause.timesNow, 0);
  return {
    causes,
    now,
    before: causes.reduce((sum, cause) => sum + cause.times, 0) - now,
    standing: causes[0]?.standing ?? "none",
  };
}

function versions(platform: Platform, builds: readonly string[]): string {
  return `${platform === "macos" ? "Mac " : ""}${builds.join("、")} 版`;
}

function currentVersions(causes: readonly CrashCause[]): string {
  return [...new Set(causes.map((cause) => versions(cause.platform, [cause.newest])))].join("、");
}

export function crashProblem(context: ScreenContext): string | null {
  const { causes, now } = crashSummary(context);
  if (!now) return null;
  const crashing = causes.filter((cause) => cause.timesNow);
  return `闪退 ${now} 次（${currentVersions(crashing)}）`;
}

export function crashDoubt(context: ScreenContext): string | null {
  return crashSummary(context).standing === "unsure" ? "闪退修好没有，还看不出来" : null;
}

function sinceThen(cause: CrashCause): string {
  return `${versions(cause.platform, [cause.since as string])}起启动 ${cause.launchesSince} 次，0 次闪退`;
}

function stayedAway(causes: readonly CrashCause[]): string {
  const only = causes.length === 1 ? causes[0] : undefined;
  return only ? `${versions(only.platform, [only.since as string])}起没再出现` : "都没再出现";
}

export function crashRow(context: ScreenContext): DeveloperRow {
  const { causes, now, before, standing } = crashSummary(context);
  const first = causes[0];
  const open = { screen: "crashes" as const, target: null };
  if (!first) return row({ title: "闪退", value: "0 次", open });
  const older = before ? `旧版 ${before} 次` : null;
  const detail = {
    crashing: [currentVersions(causes.filter((cause) => cause.timesNow)), older],
    unsure: [older, sinceThen(first)],
    gone: [currentVersions(causes), older, stayedAway(causes)],
    none: [],
  }[standing];
  return row({
    title: "闪退",
    value: standing === "unsure" ? "还看不出来" : `${now} 次`,
    valueTone: standing === "crashing" ? "red" : standing === "unsure" ? "sub" : "ink",
    detail: detail.filter((part) => part !== null).join(" · "),
    open,
  });
}

function causeRow(cause: CrashCause): DeveloperRow {
  const value = {
    crashing: cause.returned ? "又出现了" : "还在出现",
    unsure: "还看不出来",
    gone: "没再出现",
  }[cause.standing];
  return row({
    title: cause.title ?? "没带调用栈",
    titleTone: cause.title === null ? "sub" : "ink",
    value,
    valueTone: { crashing: "red", unsure: "sub", gone: "ink" }[
      cause.standing
    ] as DeveloperRow["valueTone"],
    detail: [
      `${cause.times} 次`,
      versions(cause.platform, cause.builds),
      cause.standing === "crashing"
        ? `现在的 ${versions(cause.platform, [cause.newest])} ${cause.timesNow} 次`
        : sinceThen(cause),
    ].join(" · "),
  });
}

export function crashesScreen(context: ScreenContext): DeveloperBlock[] {
  const { causes } = crashSummary(context);
  return [
    { kind: "section", title: "按原因" },
    {
      kind: "card",
      rows: causes.length
        ? causes.map(causeRow)
        : [row({ title: "这段时间没有", titleTone: "sub" })],
    },
  ];
}
