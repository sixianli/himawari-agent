import type { DeveloperRunFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { causeOf } from "./causes.js";
import {
  confirmedCosts,
  firstTextMs,
  heldUpRuns,
  isChat,
  isHalted,
  runDurationMs,
  runsIn,
  type ScreenContext,
  toolKind,
  within,
} from "./context.js";
import { dollars, row, seconds, stamp } from "./format.js";
import { type Finding, thisRange, verdict } from "./say.js";
import {
  compactedBeforeSpeaking,
  compactedRuns,
  isSlow,
  SLOW_PARTS,
  type SlowPart,
  slowPart,
} from "./speed.js";
import { mainWakes, SPOKEN, wakeName } from "./wakes.js";

const PAGE = 60;
const TARGET_JOINER = "|";
const SMALLEST_SHOWN_MICROS = 5_000;

export function runTitle(context: ScreenContext, run: DeveloperRunFact): string {
  return context.questions.get(run.id) ?? (isChat(run) ? "你的一句话" : "它自己处理的一件事");
}

export function money(micros: number): string {
  if (micros === 0) return "$0";
  return micros < SMALLEST_SHOWN_MICROS ? `$${(micros / 1e6).toFixed(3)}` : dollars(micros);
}

function pace(run: DeveloperRunFact): string | null {
  if (run.status === "failed") return "失败";
  if (isHalted(run)) return run.denied > 0 ? "你拒绝了" : "你叫停了";
  if (!isChat(run)) return `用了 ${seconds(runDurationMs(run))}`;
  const first = firstTextMs(run);
  return first === null ? null : `${seconds(first)}开口`;
}

export function runRow(
  context: ScreenContext,
  run: DeveloperRunFact,
  extra: {
    readonly value?: string | null;
    readonly tag?: string | null;
    readonly bar?: DeveloperRow["bar"];
    readonly costMicros?: number | undefined;
  } = {},
): DeveloperRow {
  return row({
    title: runTitle(context, run),
    icon: isChat(run) ? "chat" : "bolt",
    detail: [
      stamp(Date.parse(run.createdAt), context.timeZone),
      pace(run),
      extra.tag ?? null,
      extra.costMicros === undefined ? null : money(extra.costMicros),
    ]
      .filter((part): part is string => part !== null)
      .join(" · "),
    detailTone: run.status === "failed" ? "red" : "sub",
    value: extra.value ?? null,
    valueTone: "ink",
    bar: extra.bar ?? null,
    open: { screen: "run", target: run.id },
  });
}

export function noneRow(title = "这段时间没有"): DeveloperRow {
  return row({ title, titleTone: "sub" });
}

const WHO = [
  { key: "all", label: "全部", keep: () => true },
  { key: "mine", label: "回你的", keep: isChat },
  { key: "own", label: "自己跑的", keep: (run: DeveloperRunFact) => !isChat(run) },
  { key: "halted", label: "你叫停的", keep: isHalted },
] as const;

const ORDER = [
  { key: "newest", label: "最新" },
  { key: "slowest", label: "最慢" },
  { key: "costliest", label: "最贵" },
] as const;

type Order = (typeof ORDER)[number]["key"];

const ANSWERS: Readonly<Record<string, string>> = {
  accepted: "你采纳了",
  chose: "你选了一个",
  rejected: "你拒绝了",
  dismissed: "你关掉了",
};

function answered(context: ScreenContext, run: DeveloperRunFact): string | null {
  const offers = context.facts.usage.proposals.filter((offer) => offer.runId === run.id);
  const last = offers.at(-1);
  return last
    ? last.outcome === null
      ? "给了选项，你还没理"
      : (ANSWERS[last.outcome] ?? null)
    : null;
}

interface Chosen {
  readonly title: string;
  readonly runs: readonly DeveloperRunFact[];
}

function byIds(context: ScreenContext, title: string, ids: ReadonlySet<string | null>): Chosen {
  return { title, runs: runsIn(context).filter((run) => ids.has(run.id)) };
}

function picked(context: ScreenContext, target: string): Chosen | null {
  const split = target.indexOf(":");
  if (split < 0) return null;
  const kind = target.slice(0, split);
  const key = target.slice(split + 1);
  switch (kind) {
    case "slow": {
      const part = SLOW_PARTS.find((entry) => entry.key === (key as SlowPart));
      if (!part) return null;
      const compacted = compactedBeforeSpeaking(context);
      return {
        title: part.title,
        runs: runsIn(context)
          .filter((run) => isSlow(context, run) && slowPart(run, compacted) === part.key)
          .sort((left, right) => (firstTextMs(right) ?? 0) - (firstTextMs(left) ?? 0)),
      };
    }
    case "tool":
      return byIds(
        context,
        `${context.toolName(key)}没办成`,
        new Set(
          context.facts.tools
            .filter((call) => toolKind(call.tool) === key && call.outcome !== "succeeded")
            .map((call) => call.runId),
        ),
      );
    case "woke":
      return byIds(
        context,
        `${wakeName(key)}，它开了口`,
        new Set(
          mainWakes(context)
            .filter((wake) => wake.kind === key && SPOKEN.has(wake.outcome ?? ""))
            .map((wake) => wake.runId),
        ),
      );
    case "only":
      if (key === "missed")
        return byIds(
          context,
          "它承认漏说的",
          new Set(context.facts.usage.missed.map((entry) => entry.runId)),
        );
      if (key === "waited") return { title: "等别的活等太久的", runs: heldUpRuns(context) };
      return key === "cutoff"
        ? {
            title: "一步卡住被打断的",
            runs: runsIn(context).filter((run) => causeOf(run.failureCode).cutOff),
          }
        : null;
    default:
      return null;
  }
}

export function newestFirst(runs: readonly DeveloperRunFact[]): DeveloperRunFact[] {
  return [...runs].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

function spentBy(runs: readonly DeveloperRunFact[], costs: ReadonlyMap<string, number>): number {
  return runs.reduce((sum, run) => sum + (costs.get(run.id) ?? 0), 0);
}

function runsFinding(
  context: ScreenContext,
  who: string,
  runs: readonly DeveloperRunFact[],
  spent: string,
): Finding {
  const spoke = mainWakes(context).filter((wake) => SPOKEN.has(wake.outcome ?? "")).length;
  const mine = runs.filter(isChat).length;
  const count = runs.length;
  const said = {
    all: [`一共 ${count} 轮：回你 ${mine}，自己跑 ${count - mine}`, `花了 ${spent}`],
    mine: [`回了你 ${count} 轮，花了 ${spent}`, null],
    own: [`自己跑了 ${count} 轮，花了 ${spent}`, `开口 ${spoke} 次，其余没打扰你`],
    halted: [`你叫停或拒绝了 ${count} 轮`, null],
  }[who] ?? [`${count} 轮`, null];
  return {
    judgement: "unsure",
    title: count ? (said[0] as string) : `${thisRange(context)}没有`,
    detail: count ? (said[1] ?? null) : null,
    issues: [],
  };
}

function listed(
  context: ScreenContext,
  runs: readonly DeveloperRunFact[],
  order: Order | null,
  costs: ReadonlyMap<string, number>,
  compacted: ReadonlySet<string>,
): DeveloperRow[] {
  return runs.map((run) => {
    const cost = costs.get(run.id);
    const tag = answered(context, run) ?? (compacted.has(run.id) ? "中途压缩" : null);
    if (order === "slowest") return runRow(context, run, { value: seconds(firstTextMs(run)), tag });
    if (order === "costliest") return runRow(context, run, { value: money(cost ?? 0), tag });
    return runRow(context, run, { tag, costMicros: cost });
  });
}

export function runsScreen(context: ScreenContext): DeveloperBlock[] {
  const costs = confirmedCosts(context);
  const compacted = compactedRuns(context);
  const special = picked(context, context.target ?? "");
  if (special) {
    const rows = listed(context, special.runs.slice(0, PAGE), null, costs, compacted);
    return [
      { kind: "section", title: `${special.title} · ${special.runs.length} 轮` },
      { kind: "card", rows: rows.length ? rows : [noneRow()] },
    ];
  }
  const [whoKey, orderKey, shownText] = (context.target ?? "").split(TARGET_JOINER);
  const who = WHO.find((entry) => entry.key === whoKey) ?? WHO[0];
  const order = ORDER.find((entry) => entry.key === orderKey) ?? ORDER[0];
  const shown = Math.max(PAGE, Number(shownText) || 0);
  const all = newestFirst(runsIn(context));
  const own = all.filter(who.keep);
  const sorted =
    order.key === "slowest"
      ? own
          .filter((run) => firstTextMs(run) !== null)
          .sort((left, right) => (firstTextMs(right) ?? 0) - (firstTextMs(left) ?? 0))
      : order.key === "costliest"
        ? own
            .filter((run) => costs.has(run.id))
            .sort((left, right) => (costs.get(right.id) ?? 0) - (costs.get(left.id) ?? 0))
        : own;
  const target = (...parts: readonly string[]) => parts.join(TARGET_JOINER);
  const rest = sorted.length - shown;
  const rows = listed(context, sorted.slice(0, shown), order.key, costs, compacted);
  return [
    {
      kind: "picker",
      options: WHO.map((entry) => ({
        label: entry.label,
        selected: entry === who,
        open: { screen: "runs", target: target(entry.key, order.key) },
      })),
    },
    verdict(runsFinding(context, who.key, own, money(spentBy(own, costs)))),
    {
      kind: "picker",
      options: ORDER.map((entry) => ({
        label: entry.label,
        selected: entry === order,
        open: { screen: "runs", target: target(who.key, entry.key) },
      })),
    },
    {
      kind: "card",
      rows: [
        ...(rows.length ? rows : [noneRow()]),
        ...(rest > 0
          ? [
              row({
                title: `再看 ${Math.min(PAGE, rest)} 轮`,
                icon: "list",
                open: { screen: "runs", target: target(who.key, order.key, String(shown + PAGE)) },
              }),
            ]
          : []),
      ],
    },
  ];
}

export function latestRuns(context: ScreenContext, count: number): DeveloperRunFact[] {
  return newestFirst(
    context.facts.runs.filter((run) => within(run.createdAt, context.from, context.now + 1)),
  ).slice(0, count);
}
