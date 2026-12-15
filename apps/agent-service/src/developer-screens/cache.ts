import type { DeveloperRunCall } from "@himawari-agent/application/developer-metrics";
import type { CacheMissCause, ModelRequestPart } from "@himawari-agent/application/model-usage";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import {
  avoidableMisses,
  CACHE_EXPIRED_GAP_MS,
  CACHE_WARM_GAP_MS,
  type CacheCall,
  cacheCalls,
  deployTicks,
  hitRate,
  isChat,
  localDays,
  missedMicros,
  runsIn,
  type ScreenContext,
  uncached,
} from "./context.js";
import { dollars, percent, row, stamp } from "./format.js";
import {
  contextBlock,
  partName,
  type RunScreenInput,
  runTarget,
  SECTIONS,
  targetParts,
  tokens,
} from "./run.js";
import { noneRow } from "./runs.js";

const EXCERPT_BEFORE = 120;
const EXCERPT_AFTER = 360;
const BIGGEST_RUNS = 3;

const MISS_CAUSES: Readonly<Record<CacheMissCause | "unknown", string>> = {
  model_changed: "和上一次不是同一个模型",
  system_changed: "系统提示变了",
  tools_changed: "工具定义变了",
  compacted: "刚压缩过",
  messages_changed: "以前的对话变了",
  settings_changed: "调用设置变了",
  expired_or_short: "内容没变，缓存却没留住",
  unknown: "没记下和上一次比哪里变了",
};

export interface MissCallSide {
  readonly runId: string;
  readonly call: DeveloperRunCall;
}

export interface Difference {
  readonly index: number;
  readonly previous: ModelRequestPart | null;
  readonly current: ModelRequestPart | null;
}

export interface MissCallInput {
  readonly current: MissCallSide;
  readonly previous: MissCallSide | null;
  readonly texts: ReadonlyMap<string, string>;
}

function gapText(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} 秒` : `${(ms / 60_000).toFixed(1)} 分钟`;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] ?? null)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export function missCallTarget(call: CacheCall): string | null {
  return call.previous
    ? runTarget(call.runId, call.invocationId, call.previous.runId, call.previous.invocationId)
    : runTarget(call.runId, call.invocationId);
}

export function missCallIds(target: string | null): {
  readonly current: readonly [string, string] | null;
  readonly previous: readonly [string, string] | null;
} {
  const [runId, invocationId, previousRunId, previousInvocationId] = targetParts(target);
  return {
    current: runId && invocationId ? [runId, invocationId] : null,
    previous: previousRunId && previousInvocationId ? [previousRunId, previousInvocationId] : null,
  };
}

export function firstDifference(
  previous: readonly ModelRequestPart[],
  current: readonly ModelRequestPart[],
): Difference | null {
  const length = Math.max(previous.length, current.length);
  for (let index = 0; index < length; index += 1) {
    const before = previous[index] ?? null;
    const now = current[index] ?? null;
    if (before === null) return null;
    if (now === null || before.digest !== now.digest)
      return { index, previous: before, current: now };
  }
  return null;
}

function buckets(context: ScreenContext) {
  const calls = cacheCalls(context);
  const zero = calls.filter((call) => call.cacheReadTokens === 0);
  const near = avoidableMisses(calls);
  const mid = zero.filter(
    (call) =>
      call.gapMs !== null && call.gapMs >= CACHE_WARM_GAP_MS && call.gapMs < CACHE_EXPIRED_GAP_MS,
  );
  const expired = zero.filter((call) => call.gapMs === null || call.gapMs >= CACHE_EXPIRED_GAP_MS);
  const partial = calls.filter((call) => call.cacheReadTokens > 0);
  return { calls, near, mid, expired, partial };
}

function money(calls: readonly CacheCall[]): number {
  return sum(calls.map((call) => missedMicros(call)));
}

function firstInputs(context: ScreenContext) {
  const runs = new Map(runsIn(context).map((run) => [run.id, run]));
  const first = new Map<string, { at: number; tokens: number }>();
  for (const call of context.facts.calls) {
    if (call.purpose !== "chat" || !runs.has(call.runId)) continue;
    const at = Date.parse(call.occurredAt);
    const seen = first.get(call.runId);
    if (!seen || at < seen.at) first.set(call.runId, { at, tokens: call.inputTokens });
  }
  return [...first.entries()].flatMap(([runId, entry]) => {
    const run = runs.get(runId);
    return run ? [{ run, tokens: entry.tokens }] : [];
  });
}

export function firstInputMedian(context: ScreenContext): number | null {
  return median(firstInputs(context).map((entry) => entry.tokens));
}

export function cacheScreen(context: ScreenContext): DeveloperBlock[] {
  const { calls, near, mid, expired, partial } = buckets(context);
  const hit = hitRate(calls);
  const floor = context.cacheAlert.floorPermille / 1000;
  const days = localDays(context.from, context.to, context.timeZone);
  const first = firstInputMedian(context);
  const moneyRow = (
    title: string,
    detail: string,
    list: readonly CacheCall[],
    red: boolean,
    open: DeveloperRow["open"],
  ) => row({ title, detail, value: dollars(money(list)), valueTone: red ? "red" : "ink", open });
  return [
    {
      kind: "headline",
      items: [
        {
          value: percent(hit),
          valueTone: hit !== null && hit < floor ? "red" : "ink",
          label: "命中率",
          sub: `目标 ≥ ${percent(floor)}`,
          subTone: "sub",
        },
        {
          value: `${near.length} 次`,
          valueTone: near.length ? "red" : "ink",
          label: "本该命中却没命中",
          sub: "目标 0",
          subTone: "sub",
        },
      ],
    },
    {
      kind: "timeline",
      title: null,
      header: null,
      from: context.from,
      to: context.to,
      points: days.map((day) => ({
        t: Math.min(Math.max((day.start + day.end) / 2, context.from), context.to),
        v: hitRate(calls.filter((call) => call.at >= day.start && call.at < day.end)),
      })),
      dots: true,
      minimum: 0,
      maximum: 1,
      target: floor,
      redBelow: floor,
      redAbove: null,
      format: "percent",
      deploys: deployTicks(context),
    },
    { kind: "section", title: "没命中的钱花在哪" },
    {
      kind: "card",
      rows: [
        moneyRow("5 分钟内又调却没命中", `${near.length} 次 · 不该发生`, near, near.length > 0, {
          screen: "miss",
          target: null,
        }),
        moneyRow("隔了 5 分钟到 1 小时", `${mid.length} 次`, mid, false, null),
        moneyRow("隔了 1 小时以上", `${expired.length} 次 · 自然过期`, expired, false, null),
        moneyRow("命中了的调用里新加的内容", "第一次发，本来就没法命中", partial, false, null),
      ],
    },
    {
      kind: "card",
      rows: [
        row({
          title: "发给模型的内容装了什么",
          value: first === null ? "—" : tokens(Math.round(first)),
          open: { screen: "context", target: null },
        }),
      ],
    },
  ];
}

function causeOfMiss(call: CacheCall): CacheMissCause | "unknown" {
  return (call.missCause as CacheMissCause | null) ?? "unknown";
}

export function missScreen(context: ScreenContext): DeveloperBlock[] {
  const near = avoidableMisses(cacheCalls(context)).sort((left, right) => right.at - left.at);
  const recomputed = sum(near.map((call) => uncached(call)));
  const days = localDays(context.from, context.to, context.timeZone);
  const perDay = days.map((day) => ({
    label: day.key.slice(5),
    value: near.filter((call) => call.at >= day.start && call.at < day.end).length,
  }));
  const causes = [...new Set(near.map(causeOfMiss))].map((cause) => {
    const list = near.filter((call) => causeOfMiss(call) === cause);
    return { cause, list };
  });
  causes.sort((left, right) => right.list.length - left.list.length);
  return [
    {
      kind: "headline",
      items: [
        {
          value: `${near.length} 次`,
          valueTone: near.length ? "red" : "ink",
          label: "5 分钟内又调却没命中",
          sub: `重算 ${tokens(recomputed)} token · ${dollars(money(near))}`,
          subTone: "sub",
        },
      ],
    },
    {
      kind: "bars",
      bars: perDay,
      maximum: Math.max(3, ...perDay.map((day) => day.value)),
      redFrom: 1,
      format: "count",
    },
    { kind: "section", title: "看得出的情况" },
    {
      kind: "card",
      rows: causes.length
        ? causes.map(({ cause, list }) =>
            row({
              title: MISS_CAUSES[cause],
              value: `${list.length} 次 · ${tokens(sum(list.map((call) => uncached(call))))}`,
            }),
          )
        : [noneRow()],
    },
    { kind: "section", title: `这 ${near.length} 次` },
    {
      kind: "card",
      rows: near.length
        ? near.map((call) => {
            const target = missCallTarget(call);
            return row({
              title: `${stamp(call.at, context.timeZone)} · 重算 ${tokens(uncached(call))}`,
              detail: `距上一次 ${gapText(call.gapMs ?? 0)} · ${MISS_CAUSES[causeOfMiss(call)]}`,
              open: target === null ? null : { screen: "misscall", target },
            });
          })
        : [noneRow()],
    },
  ];
}

function callPairs(
  context: ScreenContext,
  side: MissCallSide,
  options: { readonly gapMs: number | null; readonly modelRed: boolean; readonly current: boolean },
): DeveloperBlock {
  const call = side.call;
  const at = Date.parse(call.startedAt);
  const hit = call.cacheReadTokens;
  const time = stamp(at, context.timeZone, true);
  return {
    kind: "pairs",
    pairs: [
      {
        key: options.current ? "这一次" : "时间",
        value: options.gapMs === null ? time : `${time} · ${gapText(options.gapMs)}前`,
        valueTone: "ink",
      },
      { key: "模型", value: call.model, valueTone: options.modelRed ? "red" : "ink" },
      {
        key: "发了",
        value: call.inputTokens === null ? "—" : `${tokens(call.inputTokens)} token`,
        valueTone: "ink",
      },
      {
        key: "命中缓存",
        value: options.current
          ? (hit ?? 0).toLocaleString("en-US")
          : percent(call.inputTokens && hit !== null ? hit / call.inputTokens : null),
        valueTone: options.current && !hit ? "red" : "ink",
      },
    ],
  };
}

function segmentRows(
  current: readonly ModelRequestPart[],
  difference: Difference | null,
): DeveloperRow[] {
  const same = (title: string) => row({ title, value: "一样", valueTone: "sub" });
  const cut = difference?.index ?? current.length;
  const rows: DeveloperRow[] = [];
  const sections = [...new Set(current.slice(0, cut).map((part) => part.section))];
  for (const section of sections) {
    const own = current.filter((part) => part.section === section);
    const before = current.slice(0, cut).filter((part) => part.section === section).length;
    rows.push(
      same(
        before === own.length
          ? SECTIONS[section].name
          : `${SECTIONS[section].name}第 1–${before} 项`,
      ),
    );
  }
  if (difference?.current) {
    const part = difference.current;
    const position = current
      .slice(0, difference.index + 1)
      .filter((entry) => entry.section === part.section).length;
    rows.push(
      row({
        title: `${SECTIONS[part.section].name}第 ${position} 项 · ${partName(part)}`,
        value: "变了",
        valueTone: "red",
      }),
    );
    const after = current.length - difference.index - 1;
    if (after > 0)
      rows.push(row({ title: `之后的 ${after} 项`, value: "跟着重算", valueTone: "sub" }));
  } else if (difference) {
    rows.push(row({ title: "后面的内容比上一次少了", value: "变了", valueTone: "red" }));
  } else if (cut < current.length) {
    rows.push(
      row({ title: `后面新加的 ${current.length - cut} 项`, value: "第一次发", valueTone: "sub" }),
    );
  }
  return rows;
}

function excerpt(text: string, at: number): { body: string; start: number } {
  const characters = [...text];
  const from = Math.max(0, at - EXCERPT_BEFORE);
  const to = Math.min(characters.length, at + EXCERPT_AFTER);
  const lead = from > 0 ? "…" : "";
  return {
    body: `${lead}${characters.slice(from, to).join("")}${to < characters.length ? "…" : ""}`,
    start: at - from + [...lead].length,
  };
}

function changedText(before: string, after: string): DeveloperBlock[] {
  const left = [...before];
  const right = [...after];
  let at = 0;
  while (at < left.length && at < right.length && left[at] === right[at]) at += 1;
  let tail = 0;
  while (
    tail < left.length - at &&
    tail < right.length - at &&
    left[left.length - 1 - tail] === right[right.length - 1 - tail]
  )
    tail += 1;
  const shown = (text: string, characters: readonly string[], label: string): DeveloperBlock => {
    const cut = excerpt(text, at);
    const changed = Math.max(0, characters.length - tail - at);
    const visible = [...cut.body].length - cut.start;
    return {
      kind: "text",
      label,
      body: cut.body,
      style: "mono",
      mark: changed ? { start: cut.start, length: Math.min(changed, visible) } : null,
    };
  };
  return [shown(before, left, "上一次"), shown(after, right, "这一次")];
}

export function missCallScreen(
  context: ScreenContext,
  input: MissCallInput | null,
): DeveloperBlock[] {
  if (!input)
    return [{ kind: "card", rows: [row({ title: "找不到这次调用的记录", titleTone: "sub" })] }];
  const { current, previous } = input;
  const gapMs = previous
    ? Date.parse(current.call.startedAt) - Date.parse(previous.call.startedAt)
    : null;
  const modelChanged =
    previous !== null &&
    (previous.call.model !== current.call.model ||
      previous.call.provider !== current.call.provider);
  const difference =
    previous?.call.parts && current.call.parts
      ? firstDifference(previous.call.parts, current.call.parts)
      : null;
  const before = difference?.previous ? input.texts.get(difference.previous.digest) : undefined;
  const after = difference?.current ? input.texts.get(difference.current.digest) : undefined;
  const segments: DeveloperRow[] = !previous
    ? [row({ title: "这个对话里没有上一次调用", titleTone: "sub" })]
    : modelChanged
      ? [row({ title: "换了模型，缓存各算各的，全部重算", value: "变了", valueTone: "red" })]
      : current.call.parts && previous.call.parts
        ? segmentRows(current.call.parts, difference)
        : [row({ title: "这次调用没记下各段", titleTone: "sub" })];
  const blocks: DeveloperBlock[] = [
    callPairs(context, current, { gapMs: null, modelRed: false, current: true }),
    ...(previous
      ? [
          { kind: "section" as const, title: "上一次调用" },
          callPairs(context, previous, { gapMs, modelRed: modelChanged, current: false }),
        ]
      : []),
    { kind: "section", title: "从哪一段开始不一样" },
    { kind: "card", rows: segments },
    ...(!modelChanged && difference?.previous && difference.current
      ? [
          { kind: "section" as const, title: "变了什么" },
          ...(before !== undefined && after !== undefined
            ? changedText(before, after)
            : [
                {
                  kind: "card" as const,
                  rows: [
                    row({
                      title: "原文只留 30 天，这一段已经删了，或这次还没记下",
                      titleTone: "sub",
                    }),
                  ],
                },
              ]),
        ]
      : []),
    {
      kind: "card",
      rows: [
        row({
          title: "这一轮的瀑布图",
          open: { screen: "run", target: current.runId },
        }),
      ],
    },
  ];
  return blocks;
}

export function contextScreen(context: ScreenContext): DeveloperBlock[] {
  const entries = firstInputs(context);
  const values = entries.map((entry) => entry.tokens);
  const middle = median(values);
  const biggest = [...entries]
    .sort((left, right) => right.tokens - left.tokens)
    .slice(0, BIGGEST_RUNS);
  const days = localDays(context.from, context.to, context.timeZone);
  const daily = days.map((day) => ({
    t: Math.min(Math.max((day.start + day.end) / 2, context.from), context.to),
    v: median(
      entries
        .filter((entry) => {
          const at = Date.parse(entry.run.createdAt);
          return at >= day.start && at < day.end;
        })
        .map((entry) => entry.tokens),
    ),
  }));
  const input: RunScreenInput | null = context.run;
  const span = input?.view.spans.find((entry) => entry.chatNumber === 1) ?? null;
  const highest = Math.max(0, ...values);
  return [
    {
      kind: "headline",
      items: [
        {
          value: middle === null ? "—" : tokens(Math.round(middle)),
          valueTone: "ink",
          label: "每轮开头发给模型的 token",
          sub: values.length ? `最大一轮 ${tokens(highest)}` : null,
          subTone: "sub",
        },
      ],
    },
    {
      kind: "timeline",
      title: null,
      header: null,
      from: context.from,
      to: context.to,
      points: daily,
      dots: true,
      minimum: 0,
      maximum: Math.max(1, highest),
      target: null,
      redBelow: null,
      redAbove: null,
      format: "tokens",
      deploys: deployTicks(context),
    },
    ...(input && span
      ? [
          { kind: "section" as const, title: "最近一轮开头的上下文占用" },
          ...contextBlock(input, span, context.timeZone),
        ]
      : []),
    { kind: "section", title: "最大的几轮" },
    {
      kind: "card",
      rows: biggest.length
        ? biggest.map((entry) =>
            row({
              title: `${stamp(Date.parse(entry.run.createdAt), context.timeZone)} ${isChat(entry.run) ? "对话" : "收件箱"}`,
              value: tokens(entry.tokens),
              open: { screen: "run", target: entry.run.id },
            }),
          )
        : [noneRow()],
    },
  ];
}

export function latestRunId(context: ScreenContext): string | null {
  const entries = firstInputs(context).sort((left, right) =>
    right.run.createdAt.localeCompare(left.run.createdAt),
  );
  return entries[0]?.run.id ?? null;
}
