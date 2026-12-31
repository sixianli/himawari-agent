import type { DeveloperRunFact } from "@himawari-agent/application/developer-metrics";
import {
  type ModelRequestPart,
  type ModelToolLoading,
  TOOL_USAGE_WINDOW_DAYS,
} from "@himawari-agent/application/model-usage";
import type {
  DEVELOPER_CONTEXT_MARKS,
  DEVELOPER_SWATCHES,
  DeveloperBlock,
  DeveloperRow,
} from "@himawari-agent/gateway-contracts";
import { causeOf } from "./causes.js";
import { firstTextMs, isChat, isHalted, runVersion, type ScreenContext } from "./context.js";
import { runEndingBlocks } from "./endings.js";
import { dollars, row, seconds, stamp } from "./format.js";
import { isToolDefinition, partScales } from "./part-sizes.js";
import { commitOfRelease } from "./release-history.js";
import { activeAt, type RunView, type Span, waitInside } from "./run-spans.js";
import { type Finding, verdict } from "./say.js";
import { failureWords } from "./tool-errors.js";

export interface ContextLimits {
  readonly compaction: number;
  readonly aheadCompaction: number;
  readonly clearing: number;
}

export interface RunScreenInput {
  readonly view: RunView;
  readonly fact: DeveloperRunFact | null;
  readonly question: string | null;
  readonly answer: string | null;
  readonly texts: ReadonlyMap<string, string>;
  readonly limits: (provider: string, model: string) => ContextLimits;
}

export const TARGET_SEPARATOR = "|";
const TARGET_LIMIT = 200;
const WAIT_GAP_SHARE = 0.04;
const MIN_BAR_SHARE = 0.008;
const CONTEXT_ITEMS = 600;
const CONTEXT_CHILDREN = 200;
const PLACEHOLDER_TOOL = "__pi_deferred_placeholder__";
const SEARCH_TOOL = "tool_search";
const RESULT_KEY = "result";
const RESULT_TITLE = "报错原文";
const TEXT_JOINER = "\n\n———\n\n";

type Swatch = (typeof DEVELOPER_SWATCHES)[number];
type Mark = (typeof DEVELOPER_CONTEXT_MARKS)[number];

export const SECTIONS: Readonly<
  Record<ModelRequestPart["section"], { readonly name: string; readonly swatch: Swatch }>
> = {
  tools: { name: "工具定义", swatch: "tools" },
  system: { name: "系统提示", swatch: "system" },
  summary: { name: "压缩摘要", swatch: "summary" },
  history: { name: "以前的对话", swatch: "history" },
  material: { name: "这一轮附上的资料", swatch: "materials" },
  message: { name: "这一轮说的话", swatch: "message" },
  steps: { name: "这一轮里前几步", swatch: "steps" },
};

export const MATERIALS: Readonly<Record<string, string>> = {
  time: "时间",
  "memory-snapshot": "记忆清单",
  "memory-changes": "记忆变化",
  "skill-changes": "技能的变化",
  soul: "Soul",
  "speak-first-reminder": "提醒先说一句再动手",
  memory: "找到的记忆",
  "owner-rules": "你定的规则",
  "owner-profile": "用户概况",
  "runtime-environment": "运行环境说明",
  "conversation-recall": "以前对话里找到的",
  "background-jobs": "后台还在办的",
  material: "资料",
};

export const HISTORY: Readonly<Record<string, string>> = {
  owner: "你说的话",
  assistant: "Himawari 回的话",
  tool_call: "Himawari 调的工具",
  tool_result: "工具的结果",
  material: "以前各轮附的资料",
  tool: "加载进来的工具",
};

const RESULTS: Readonly<Record<string, string>> = {
  completed: "完成",
  failed: "失败了",
  cancelled: "你按了停止",
};

const SWATCH: Readonly<Record<Span["kind"], Swatch>> = {
  model: "model",
  tool: "tool",
  queue: "wait",
  prep: "prep",
  wait: "wait",
};

export function runTarget(...parts: readonly (string | number)[]): string | null {
  const target = parts.join(TARGET_SEPARATOR);
  return target.length <= TARGET_LIMIT ? target : null;
}

export function targetParts(target: string | null): string[] {
  return (target ?? "").split(TARGET_SEPARATOR);
}

export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)} 秒` : `${(ms / 60_000).toFixed(1)} 分钟`;
}

export function tokens(count: number): string {
  return count >= 10_000
    ? `${(count / 1e4).toFixed(1).replace(/\.0$/u, "")} 万`
    : count.toLocaleString("en-US");
}

function share(count: number, of: number): string {
  const value = of > 0 ? (100 * count) / of : 0;
  if (count === 0) return "0%";
  return `${value >= 10 ? Math.round(value) : value >= 0.1 ? value.toFixed(1) : "<0.1"}%`;
}

export function usd(micros: number | null): string {
  return micros === null ? "没确认" : `$${(micros / 1e6).toFixed(4)}`;
}

function spanMs(span: Span, view: RunView): number {
  return Math.max(0, span.end - span.start - waitInside(span, view.waits));
}

function spanWait(span: Span): number {
  return span.waits.reduce((sum, wait) => sum + wait[1] - wait[0], 0);
}

function hitShare(span: Span): number | null {
  const input = span.call?.inputTokens;
  const read = span.call?.cacheReadTokens;
  return input && read !== null && read !== undefined ? read / input : null;
}

function notFound(): DeveloperBlock[] {
  return [{ kind: "card", rows: [row({ title: "找不到这一轮的记录", titleTone: "sub" })] }];
}

function compressor(view: RunView) {
  const active = Math.max(1, activeAt(view, view.end));
  const gap = Math.max(1, active * WAIT_GAP_SHARE);
  const total = active + gap * view.waits.length;
  const x = (at: number) => {
    let out = at - view.created;
    for (const [start, stop] of view.waits) {
      if (at <= start) break;
      const inside = Math.min(at, stop) - start;
      out += (gap * inside) / (stop - start) - inside;
    }
    return Math.min(1, Math.max(0, out / total));
  };
  return { x, active, total, gap };
}

function ticks(active: number, total: number): { at: number; label: string }[] {
  const raw = active / 3;
  const power = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  const step = [1, 2, 5, 10].map((factor) => factor * power).find((value) => value >= raw) ?? raw;
  const out: { at: number; label: string }[] = [];
  for (let t = 0; t <= active && out.length < 6; t += step)
    out.push({ at: Math.min(1, t / total), label: `${Number((t / 1000).toFixed(3))}s` });
  return out;
}

function waterfall(view: RunView): DeveloperBlock {
  const { x, active, total, gap } = compressor(view);
  const runId = view.detail.id;
  return {
    kind: "waterfall",
    ticks: ticks(active, total),
    rows: view.spans.map((span) => {
      const left = x(span.start);
      const width = Math.max(MIN_BAR_SHARE, x(span.end) - left);
      const hit = hitShare(span);
      const waited = spanWait(span);
      const target = runTarget(runId, span.index);
      return {
        name: span.name,
        sub: span.sub,
        depth: span.depth,
        bars: [
          {
            left,
            width: Math.min(width, 1 - left),
            swatch: span.failed ? ("fail" as const) : SWATCH[span.kind],
            hatched: span.kind === "wait",
          },
          ...(span.kind === "wait"
            ? []
            : span.waits.map((wait) => ({
                left: x(wait[0]),
                width: Math.min(gap / total, 1 - x(wait[0])),
                swatch: "wait" as const,
                hatched: true,
              }))),
        ],
        marks: span.firstChunk === null ? [] : [x(span.firstChunk)],
        label:
          span.kind === "wait"
            ? `等你 ${duration(span.end - span.start)}`
            : waited > 0
              ? `${duration(spanMs(span, view))} · 等你 ${duration(waited)}`
              : [
                  duration(spanMs(span, view)),
                  ...(span.call?.inputTokens ? [`${tokens(span.call.inputTokens)} token`] : []),
                  ...(hit === null ? [] : [`命中 ${Math.round(hit * 100)}%`]),
                ].join(" · "),
        open: target === null ? null : { screen: "step" as const, target },
      };
    }),
    legend: [],
  };
}

interface ContextItem {
  readonly name: string;
  readonly detail?: string;
  readonly key: string;
  readonly parts: readonly ModelRequestPart[];
  readonly children: readonly ContextItem[];
}

const LEGACY_TURN_CONTEXT = "turn-context";

function weightOf(parts: readonly ModelRequestPart[]): number {
  return parts.reduce((sum, part) => sum + part.weight, 0);
}

function largestFirst(items: ContextItem[]): ContextItem[] {
  return items.sort((left, right) => weightOf(right.parts) - weightOf(left.parts));
}

function historyMaterials(parts: readonly ModelRequestPart[]): ContextItem[] {
  if (parts.every((part) => part.name === LEGACY_TURN_CONTEXT)) return [];
  const names = [...new Set(parts.map((part) => part.name))];
  return largestFirst(
    names.map((name) => ({
      name: MATERIALS[name] ?? name,
      key: `h.material.${name}`,
      parts: parts.filter((part) => part.name === name),
      children: [],
    })),
  );
}

export function partName(part: ModelRequestPart): string {
  const section = part.section;
  if (section === "history") return HISTORY[part.kind] ?? part.kind;
  return section === "material"
    ? (MATERIALS[part.kind] ?? part.name)
    : section === "message"
      ? part.kind === "outside"
        ? "外面来的事"
        : "你这一轮说的话"
      : section === "summary"
        ? "压缩摘要"
        : section === "steps"
          ? part.kind === "tool_call"
            ? `调用 ${part.name}`
            : part.kind === "tool_result"
              ? `${part.name} 的结果`
              : part.kind === "tool"
                ? `加载进来的工具 ${part.name}`
                : "模型写的话"
          : section === "system" && part.name === "preface"
            ? "开头"
            : part.name;
}

function itemsOf(section: ModelRequestPart["section"], parts: readonly ModelRequestPart[]) {
  const indexed = parts.map((part, index) => ({ part, index }));
  if (section === "history") {
    const kinds = [...new Set(parts.map((part) => part.kind))];
    return largestFirst(
      kinds.map((kind) => {
        const own = parts.filter((part) => part.kind === kind);
        return {
          name: HISTORY[kind] ?? kind,
          key: `h.${kind}`,
          parts: own,
          children:
            kind === "material"
              ? historyMaterials(own)
              : kind === "tool"
                ? largestFirst(
                    own.map((part) => ({
                      name: part.name,
                      key: `p.${part.digest}`,
                      parts: [part],
                      children: [],
                    })),
                  )
                : [],
        };
      }),
    );
  }
  return indexed.map(({ part }): ContextItem => {
    const name = partName(part);
    return { name, key: `p.${part.digest}`, parts: [part], children: [] };
  });
}

interface ToolGroup {
  readonly count: string;
  readonly facts: readonly { readonly key: string; readonly value: string }[];
  readonly detail: string | null;
  readonly items: readonly ContextItem[];
  readonly deferred: ModelToolLoading["deferred"];
}

function usedNote(name: string, toolRuns: Readonly<Record<string, number>>): string {
  return `${TOOL_USAGE_WINDOW_DAYS} 天里 ${toolRuns[name] ?? 0} 轮用过`;
}

function toolGroup(
  parts: readonly ModelRequestPart[],
  loading: ModelToolLoading | null,
  toolRuns: Readonly<Record<string, number>>,
): ToolGroup {
  const opening = new Set(loading?.opening);
  const merged = (name: string) => loading !== null && !opening.has(name);
  const real = parts.filter((part) => part.name !== PLACEHOLDER_TOOL);
  const added = real.filter((part) => merged(part.name));
  const items = parts.map((part): ContextItem => {
    if (part.name === PLACEHOLDER_TOOL)
      return {
        name: "给追加工具留的占位",
        detail: "模型看不到",
        key: `p.${part.digest}`,
        parts: [part],
        children: [],
      };
    const detail =
      part.name === SEARCH_TOOL
        ? "找工具，永远常驻"
        : merged(part.name)
          ? `这一代加载 · ${usedNote(part.name, toolRuns)}`
          : usedNote(part.name, toolRuns);
    return { name: part.name, detail, key: `p.${part.digest}`, parts: [part], children: [] };
  });
  if (loading === null)
    return { count: `${real.length} 个`, facts: [], detail: null, items, deferred: [] };
  const sent = new Set(real.map((part) => part.name));
  const deferred = loading.deferred
    .filter(({ name }) => !sent.has(name))
    .sort((left, right) => right.weight - left.weight);
  return {
    count: [
      `常驻 ${real.length - added.length} 个`,
      ...(added.length ? [`这一代加载 ${added.length} 个`] : []),
    ].join(" + "),
    facts: [
      { key: "加载方式", value: loading.appended ? "追加在末尾" : "并进列表" },
      { key: "这一代因加载重写过", value: `${loading.reloads} 次` },
    ],
    detail: loading.appended
      ? "搜到后追加在对话末尾，开头的工具列表不动（这个模型的接口能在对话中途加工具）。常驻名单在换新一代时按用量和这个模型的价格算。"
      : "搜到后从下一次调用起并进工具列表，这一代里只增不减（这个模型的接口不能在对话中途加工具）。常驻名单在换新一代时按用量和这个模型的价格算。",
    items,
    deferred,
  };
}

function deferredRow(deferred: ModelToolLoading["deferred"], scale: number, input: RunScreenInput) {
  const outside = { share: share(0, 1), width: 0, mark: null, open: null };
  const size = (weight: number) => tokens(Math.round(weight * scale));
  return {
    name: `可按需加载 ${deferred.length} 个`,
    detail: "不占上下文",
    tokens: size(deferred.reduce((sum, { weight }) => sum + weight, 0)),
    ...outside,
    items: deferred.slice(0, CONTEXT_CHILDREN).map(({ name, weight }) => ({
      name,
      detail: usedNote(name, input.view.detail.toolRuns),
      tokens: size(weight),
      ...outside,
    })),
  };
}

export function contextBlock(
  input: RunScreenInput,
  span: Span,
  timeZone: string,
): DeveloperBlock[] {
  const call = span.call;
  if (!call?.parts?.length) return [];
  const parts = call.parts;
  const scales = partScales(
    parts,
    call.inputTokens,
    input.view.detail.sizeSamples.filter(
      (sample) => sample.provider === call.provider && sample.model === call.model,
    ),
  );
  const size = (list: readonly ModelRequestPart[]) =>
    Math.round(
      list.reduce(
        (sum, part) =>
          sum + part.weight * (isToolDefinition(part) ? scales.definitions : scales.other),
        0,
      ),
    );
  const used = size(parts);
  const limits = input.limits(call.provider, call.model);
  const summarized = input.fact?.subthreadTitle
    ? { key: "到这个数，自动压缩成摘要", at: limits.compaction }
    : { key: "答完时到了这个数，在后台写摘要", at: limits.aheadCompaction };
  const limit = Math.max(summarized.at, 1);
  const hit = call.cacheReadTokens;
  const mark = (from: number, to: number): Mark | null =>
    hit === null ? null : to <= hit ? "hit" : from >= hit ? "full" : "partial";
  const contextRow = (
    item: ContextItem,
    itemTokens: number,
    parentTokens: number,
    itemMark: Mark | null,
  ) => {
    const target = item.children.length
      ? null
      : runTarget(input.view.detail.id, span.index, item.key);
    return {
      name: item.name,
      detail: item.detail ?? null,
      tokens: tokens(itemTokens),
      share: share(itemTokens, limit),
      width: parentTokens > 0 ? Math.min(1, itemTokens / parentTokens) : 0,
      mark: itemMark,
      open: target === null ? null : { screen: "text" as const, target },
    };
  };
  const sections = [...new Set(parts.map((part) => part.section))];
  let before = 0;
  const groups = sections.map((section) => {
    const own = parts.filter((part) => part.section === section);
    const tokensOf = size(own);
    const from = before;
    before += tokensOf;
    const partMark = mark(from, before);
    let inner = from;
    const tools =
      section === "tools" ? toolGroup(own, call.toolLoading, input.view.detail.toolRuns) : null;
    const items = tools?.items ?? itemsOf(section, own);
    const shown = items.slice(0, CONTEXT_ITEMS);
    return {
      swatch: SECTIONS[section].swatch,
      name: SECTIONS[section].name,
      count: tools ? tools.count : section === "system" ? `${own.length} 节` : null,
      facts: [...(tools?.facts ?? [])],
      detail: tools?.detail ?? null,
      tokens: tokens(tokensOf),
      share: share(tokensOf, limit),
      width: Math.min(1, tokensOf / limit),
      mark: partMark,
      items: [
        ...shown.map((item) => {
          const itemTokens = size(item.parts);
          const itemFrom = inner;
          inner += itemTokens;
          const itemMark = partMark === "partial" ? mark(itemFrom, inner) : null;
          let childFrom = itemFrom;
          return {
            ...contextRow(item, itemTokens, tokensOf, itemMark),
            items: item.children.slice(0, CONTEXT_CHILDREN).map((child) => {
              const childTokens = size(child.parts);
              const from = childFrom;
              childFrom += childTokens;
              return contextRow(
                child,
                childTokens,
                itemTokens,
                itemMark === "partial" ? mark(from, childFrom) : null,
              );
            }),
          };
        }),
        ...(tools?.deferred.length ? [deferredRow(tools.deferred, scales.definitions, input)] : []),
      ],
    };
  });
  const free = Math.max(0, limit - used);
  const summary = parts.filter((part) => part.section === "summary").at(-1);
  const compacted = summary
    ? input.view.detail.summariesFirstSeen.find((entry) => entry.digest === summary.digest)
    : undefined;
  return [
    {
      kind: "context",
      used: `${Math.round((100 * used) / limit)}%`,
      total: `已用 · ${tokens(used)} / ${tokens(limit)}`,
      parts: groups,
      free: { tokens: tokens(free), share: share(free, limit) },
      lines: [
        { key: "超过这个数，先清掉较早的工具结果", value: tokens(limits.clearing) },
        { key: summarized.key, value: tokens(summarized.at) },
        {
          key: "这个对话上次压缩",
          value: compacted
            ? stamp(Date.parse(compacted.at), timeZone)
            : summary
              ? "时间没记下"
              : "还没压缩过",
        },
      ],
    },
  ];
}

function resultLabel(input: RunScreenInput): { label: string; body: string } {
  const status = input.fact?.status ?? "";
  if (input.view.active) return { label: "结果 · 还在跑", body: input.answer ?? "—" };
  if (status === "failed")
    return { label: "结果 · 失败了", body: causeOf(input.fact?.failureCode ?? null).name };
  return {
    label: `结果 · ${RESULTS[status] ?? status}`,
    body: input.answer ?? "—",
  };
}

function split(input: RunScreenInput) {
  const top = input.view.spans.filter((span) => span.depth === 0);
  const of = (kind: Span["kind"]) =>
    top
      .filter((span) => span.kind === kind)
      .reduce((sum, span) => sum + spanMs(span, input.view), 0);
  return [
    { swatch: "model" as const, name: "模型", mostly: "等模型", ms: of("model") },
    { swatch: "tool" as const, name: "工具", mostly: "用工具", ms: of("tool") },
    {
      swatch: "prep" as const,
      name: "准备",
      mostly: input.view.detail.startedAt === null ? "排队和准备" : "准备",
      ms: of("prep"),
    },
    ...(input.view.detail.waitedFor
      ? [{ swatch: "wait" as const, name: "排队", mostly: "排队", ms: of("queue") }]
      : []),
  ];
}

const SENT = "sent";
const MOST = 0.5;

function costOf(input: RunScreenInput): number {
  return input.view.detail.calls.reduce((sum, call) => sum + (call.costMicros ?? 0), 0);
}

function mostly(input: RunScreenInput): string | null {
  const active = Math.max(1, activeAt(input.view, input.view.end));
  const compacting = input.view.spans
    .filter((span) => span.call?.purpose === "compaction")
    .reduce((sum, span) => sum + spanMs(span, input.view), 0);
  const parts = split(input).map(({ swatch, mostly: name, ms }) => ({
    name,
    ms: swatch === "model" ? ms - compacting : ms,
  }));
  const most = [...parts, { name: "压缩以前的对话", ms: compacting }].sort(
    (left, right) => right.ms - left.ms,
  )[0];
  return most && most.ms / active > MOST ? `一多半在${most.name}` : null;
}

function runFinding(context: ScreenContext, input: RunScreenInput): Omit<Finding, "issues"> {
  const { fact, view } = input;
  const active = seconds(Math.max(0, activeAt(view, view.end)));
  const detail = costOf(input) < 10_000 ? "花了不到 $0.01" : `花了 ${dollars(costOf(input))}`;
  const where = mostly(input);
  const facts = [...(where ? [where] : []), detail].join("，");
  if (view.active) return { judgement: "unsure", title: `还在跑，已经 ${active}`, detail };
  if (fact?.status === "failed")
    return {
      judgement: "bad",
      title: `失败了：${causeOf(fact.failureCode).name}`,
      detail: facts,
    };
  if (fact && isHalted(fact))
    return {
      judgement: "unsure",
      title: fact.denied > 0 ? "你拒绝了它要做的事" : "你叫停了",
      detail: facts,
    };
  const used = fact?.toolCalls ? `，用了 ${fact.toolCalls} 次工具` : "";
  if (!fact || !isChat(fact))
    return { judgement: "good", title: `${active}办完${used}`, detail: facts };
  const first = firstTextMs(fact);
  if (first === null) return { judgement: "unsure", title: `没有开口${used}`, detail: facts };
  const slow = first > context.judgement.fastAnswerSeconds * 1000;
  return {
    judgement: slow ? "bad" : "good",
    title: `${seconds(first)}开口${used}`,
    detail: slow ? `目标 ${context.judgement.fastAnswerSeconds} 秒。${facts}` : facts,
  };
}

function sentSpans(view: RunView): Span[] {
  return view.spans.filter((span) => span.call?.parts?.length);
}

function sentBlocks(context: ScreenContext, input: RunScreenInput): DeveloperBlock[] {
  const spans = sentSpans(input.view);
  const asked = Number(targetParts(context.target)[2] ?? Number.NaN);
  const chosen = spans.find((span) => span.index === asked) ?? spans[0];
  if (!chosen) return [{ kind: "card", rows: [row({ title: GONE, titleTone: "sub" })] }];
  const most = Math.max(1, ...spans.map((span) => span.call?.inputTokens ?? 0));
  return [
    ...(spans.length > 1
      ? [
          { kind: "section" as const, title: `问了模型 ${spans.length} 次，点一次看那一次` },
          {
            kind: "card" as const,
            rows: spans.map((span) => {
              const size = span.call?.inputTokens ?? null;
              const target = runTarget(input.view.detail.id, SENT, span.index);
              return row({
                title: span.name,
                titleTone: span === chosen ? "ink" : "sub",
                value: size === null ? "没记下" : tokens(size),
                bar: { share: (size ?? 0) / most, swatch: span === chosen ? "first" : "third" },
                open: target === null ? null : { screen: "run", target },
              });
            }),
          },
        ]
      : []),
    { kind: "section", title: `${chosen.name}，按发送顺序` },
    ...contextBlock(input, chosen, context.timeZone),
  ];
}

export function sentTarget(runId: string): string | null {
  return runTarget(runId, SENT);
}

export function runTitleOf(context: ScreenContext): string | null {
  const fact = context.run?.fact;
  return fact ? (isChat(fact) ? "回你的一轮" : "自己跑的一轮") : null;
}

export function runScreen(context: ScreenContext): DeveloperBlock[] {
  const input = context.run;
  if (!input) return notFound();
  const sent = targetParts(context.target)[1] === SENT;
  const runId = input.view.detail.id;
  const chat = input.fact === null || isChat(input.fact);
  return [
    ...runEndingBlocks(context, input.fact),
    {
      kind: "text",
      label: `${chat ? "你说的" : "它自己在处理的"} · ${stamp(input.view.created, context.timeZone)}`,
      body: input.question ?? "—",
      style: "answer",
      mark: null,
    },
    verdict(runFinding(context, input)),
    {
      kind: "picker",
      options: [
        { label: "过程", selected: !sent, open: { screen: "run", target: runId } },
        {
          label: "发给模型的内容",
          selected: sent,
          open: { screen: "run", target: sentTarget(runId) },
        },
      ],
    },
    ...(sent ? sentBlocks(context, input) : processBlocks(context, input)),
  ];
}

function processBlocks(context: ScreenContext, input: RunScreenInput): DeveloperBlock[] {
  const runView = input.view;
  const active = Math.max(0, activeAt(runView, runView.end));
  const waited = runView.waits.reduce((sum, wait) => sum + wait[1] - wait[0], 0);
  const parts = split(input);
  const denominator = Math.max(
    active,
    parts.reduce((sum, part) => sum + part.ms, 0),
    1,
  );
  const cost = costOf(input);
  const models = runView.spans.filter((span) => span.kind === "model");
  const result = resultLabel(input);
  const firstText = input.fact?.firstTextAt ? Date.parse(input.fact.firstTextAt) : null;
  const startedAt = input.fact?.createdAt;
  const release = startedAt
    ? context.facts.releases.filter((entry) => entry.startedAt <= startedAt).at(-1)
    : undefined;
  const commit = release ? commitOfRelease(context.history, release.release) : null;
  const usage = runView.detail.calls.filter((call) => call.inputTokens !== null);
  const inputAll = usage.reduce((sum, call) => sum + (call.inputTokens ?? 0), 0);
  const hitAll = usage.reduce((sum, call) => sum + (call.cacheReadTokens ?? 0), 0);
  return [
    { kind: "text", label: result.label, body: result.body, style: "answer", mark: null },
    {
      kind: "stack",
      head: { left: `用时 ${duration(active)}`, right: `花费 ${usd(cost)}` },
      bars: [
        {
          label: null,
          total: null,
          spoken: `用时 ${duration(active)}：${parts.map((part) => `${part.name} ${duration(part.ms)}`).join("，")}`,
          scale: 1,
          segments: parts.map((part) => ({ swatch: part.swatch, share: part.ms / denominator })),
        },
      ],
      legend: parts.map((part) => ({
        swatch: part.swatch,
        label: `${part.name} ${duration(part.ms)}`,
      })),
      caption: waited > 0 ? `另外等你批准 ${duration(waited)}，不算进用时` : null,
    },
    {
      kind: "pairs",
      pairs: [
        {
          key: "开始",
          value: stamp(runView.created, context.timeZone, true),
          valueTone: "ink",
        },
        {
          key: "模型调用",
          value: [
            `${models.length} 次`,
            ...(firstText === null
              ? []
              : [`第 ${duration(activeAt(runView, firstText))} 开始出回答`]),
          ].join(" · "),
          valueTone: "ink",
        },
        {
          key: "版本",
          value: input.fact ? runVersion(context, input.fact) : "版本没记下",
          valueTone: "ink",
        },
      ],
    },
    ...(commit?.pr
      ? [
          {
            kind: "text" as const,
            label: null,
            body: `#${commit.pr} ${commit.title}`,
            style: "body" as const,
            mark: null,
          },
        ]
      : []),
    { kind: "section", title: "瀑布图 · 点任一行看详情" },
    waterfall(runView),
    ...(inputAll > 0
      ? [
          { kind: "section" as const, title: "这一轮的钱花在哪" },
          {
            kind: "pairs" as const,
            pairs: [
              {
                key: "输入一共",
                value: `${inputAll.toLocaleString("en-US")} token`,
                valueTone: "ink" as const,
              },
              {
                key: "其中缓存命中",
                value: `${Math.round((100 * hitAll) / inputAll)}%`,
                valueTone: "ink" as const,
              },
              {
                key: "白算（全价重算）",
                value: `${(inputAll - hitAll).toLocaleString("en-US")} token`,
                valueTone: "ink" as const,
              },
            ],
          },
        ]
      : []),
  ];
}

function spanOf(context: ScreenContext): Span | null {
  const index = Number(targetParts(context.target)[1]);
  return Number.isSafeInteger(index) ? (context.run?.view.spans[index] ?? null) : null;
}

export function stepTitle(context: ScreenContext): string | null {
  const span = spanOf(context);
  return span?.tool ? context.toolName(span.tool.tool) : (span?.name ?? null);
}

function textOf(input: RunScreenInput, parts: readonly ModelRequestPart[]): string | null {
  const texts = parts.map((part) => input.texts.get(part.digest));
  return texts.every((text) => text !== undefined) && texts.length ? texts.join(TEXT_JOINER) : null;
}

const GONE = "原文只留 30 天，这一段已经删了，或这一轮还没记下。";

function mono(title: string, body: string | null): DeveloperBlock[] {
  return [
    { kind: "section", title },
    { kind: "text", label: null, body: body ?? GONE, style: "mono", mark: null },
  ];
}

function missedBlocks(context: ScreenContext, input: RunScreenInput, span: Span): DeveloperBlock[] {
  if (!span.tool || !span.failed) return [];
  const { title, meaning } = failureWords(context, span.tool);
  const target = span.result ? runTarget(input.view.detail.id, span.index, RESULT_KEY) : null;
  return [
    {
      kind: "card",
      rows: [
        row({
          title: context.toolAction(
            span.tool.tool,
            span.input ? textOf(input, [span.input]) : null,
          ),
          detail: stamp(Date.parse(span.tool.occurredAt), context.timeZone, true),
        }),
        row({
          title: span.tool.outcome === "unresolved" ? title : `没成：${title}`,
          detail: meaning,
        }),
      ],
    },
    {
      kind: "card",
      rows: [
        row({
          title: RESULT_TITLE,
          detail: target === null ? GONE : null,
          open: target === null ? null : { screen: "text", target },
        }),
      ],
    },
    {
      kind: "text",
      label: null,
      body: "原文是写给模型看的，只留 30 天。",
      style: "body",
      mark: null,
    },
  ];
}

export function stepScreen(context: ScreenContext): DeveloperBlock[] {
  const input = context.run;
  const span = spanOf(context);
  if (!input || !span) return notFound();
  const runView = input.view;
  const pairs: { key: string; value: string; valueTone: "ink" | "red" | "sub" }[] = [
    {
      key: "类型",
      value:
        span.kind === "model"
          ? "模型调用"
          : span.kind === "tool"
            ? "工具调用"
            : span.kind === "wait"
              ? "等你批准"
              : span.kind === "queue"
                ? "排队"
                : "准备",
      valueTone: "ink",
    },
    { key: "开始于", value: `第 ${duration(activeAt(runView, span.start))}`, valueTone: "ink" },
    {
      key: "用时",
      value: duration(span.kind === "wait" ? span.end - span.start : spanMs(span, runView)),
      valueTone: "ink",
    },
    ...(span.kind === "queue" && span.sub
      ? [{ key: "原因", value: span.sub, valueTone: "ink" as const }]
      : []),
  ];
  const call = span.call;
  if (call) {
    pairs.push(
      ...(span.firstChunk === null
        ? []
        : [
            {
              key: "出第一个字",
              value: duration(span.firstChunk - span.start),
              valueTone: "ink" as const,
            },
          ]),
      { key: "模型", value: call.model, valueTone: "ink" },
      ...(call.inputTokens === null
        ? []
        : [
            {
              key: "输入 token",
              value: call.inputTokens.toLocaleString("en-US"),
              valueTone: "ink" as const,
            },
            ...(call.cacheReadTokens === null
              ? []
              : [
                  {
                    key: "其中缓存命中",
                    value: `${call.cacheReadTokens.toLocaleString("en-US")}（${call.inputTokens ? Math.round((100 * call.cacheReadTokens) / call.inputTokens) : 0}%）`,
                    valueTone: "ink" as const,
                  },
                ]),
            {
              key: "输出 token",
              value: (call.outputTokens ?? 0).toLocaleString("en-US"),
              valueTone: "ink" as const,
            },
          ]),
      { key: "花费", value: usd(call.costMicros), valueTone: "ink" },
    );
    if (span.failed) pairs.push({ key: "结果", value: "出错", valueTone: "red" });
  }
  if (span.tool && !span.failed) pairs.push({ key: "结果", value: "成功", valueTone: "ink" });
  if (span.kind !== "wait" && spanWait(span) > 0)
    pairs.push({ key: "另外等你批准", value: duration(spanWait(span)), valueTone: "ink" });
  const blocks: DeveloperBlock[] = [
    ...missedBlocks(context, input, span),
    { kind: "pairs", pairs },
  ];
  if (span.kind === "model") {
    blocks.push(
      ...(call?.parts?.length
        ? [
            { kind: "section" as const, title: "上下文占用 · 按发送顺序" },
            ...contextBlock(input, span, context.timeZone),
          ]
        : []),
      ...mono(
        "模型回的",
        span.output?.kind === "answer"
          ? input.answer
          : span.output
            ? textOf(input, span.output.parts)
            : span.failed
              ? "这一次调用出错，没有回。"
              : null,
      ),
    );
  } else if (span.kind === "tool") {
    blocks.push(
      ...mono("输入", span.input ? textOf(input, [span.input]) : null),
      ...(span.failed ? [] : mono("输出", span.result ? textOf(input, [span.result]) : null)),
    );
  } else if (span.children.length) {
    blocks.push(
      { kind: "section", title: "里面的步骤" },
      {
        kind: "card",
        rows: span.children.flatMap((index): DeveloperRow[] => {
          const inner = runView.spans[index];
          if (!inner) return [];
          const target = runTarget(runView.detail.id, inner.index);
          return [
            row({
              title: inner.name,
              detail: inner.sub,
              value: duration(spanMs(inner, runView)),
              valueTone: "ink",
              open: target === null ? null : { screen: "step", target },
            }),
          ];
        }),
      },
    );
  }
  return blocks;
}

function itemOf(context: ScreenContext): ContextItem | null {
  const span = spanOf(context);
  const key = targetParts(context.target)[2];
  const parts = span?.call?.parts;
  if (!parts || !key) return null;
  const sections = [...new Set(parts.map((part) => part.section))];
  for (const section of sections) {
    const found = itemsOf(
      section,
      parts.filter((part) => part.section === section),
    )
      .flatMap((item) => [item, ...item.children])
      .find((item) => item.key === key);
    if (found) return found;
  }
  return null;
}

function resultOf(context: ScreenContext): ModelRequestPart | null {
  return targetParts(context.target)[2] === RESULT_KEY ? (spanOf(context)?.result ?? null) : null;
}

export function textTitle(context: ScreenContext): string | null {
  return resultOf(context) ? RESULT_TITLE : (itemOf(context)?.name ?? null);
}

export function textScreen(context: ScreenContext): DeveloperBlock[] {
  const input = context.run;
  const result = resultOf(context);
  const parts = result ? [result] : itemOf(context)?.parts;
  if (!input || !parts) return notFound();
  return [
    {
      kind: "text",
      label: null,
      body: textOf(input, parts) ?? GONE,
      style: "mono",
      mark: null,
    },
  ];
}

export function digestsFor(
  screen: string,
  target: string | null,
  runView: RunView,
): readonly string[] {
  const parts = targetParts(target);
  const span = runView.spans[Number(parts[1])];
  if (!span) return [];
  if (screen === "step") {
    if (span.output?.kind === "parts") return span.output.parts.map((part) => part.digest);
    return [span.input, span.failed ? null : span.result].flatMap((part) =>
      part ? [part.digest] : [],
    );
  }
  if (screen === "text") {
    const key = parts[2];
    if (key === RESULT_KEY) return span.result ? [span.result.digest] : [];
    const own = span.call?.parts ?? [];
    if (key?.startsWith("h.")) {
      const [kind, name] = key.slice(2).split(".");
      return own
        .filter(
          (part) =>
            part.section === "history" &&
            part.kind === kind &&
            (name === undefined || part.name === name),
        )
        .map((part) => part.digest);
    }
    if (key?.startsWith("p.")) return [key.slice(2)];
  }
  return [];
}
