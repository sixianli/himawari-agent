import type { DeveloperRunFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import {
  deployTicks,
  FIRST_TEXT_TARGET_MS,
  FIRST_TEXT_TARGET_SHARE,
  firstTextMs,
  isChat,
  runsIn,
  type ScreenContext,
} from "./context.js";
import { runTitle } from "./failed.js";
import { percent, row, seconds, stamp } from "./format.js";

const SLOWEST = 5;
const SLOW_SHARE = 0.1;

const PARTS = [
  { key: "prep", swatch: "prep", name: "准备上下文", about: "读记忆、拼提示词" },
  {
    key: "tool",
    swatch: "tool",
    name: "先调工具",
    about: "回答前先查东西，用户在这段只看到“在想”",
  },
  { key: "model", swatch: "model", name: "模型出第一个字前", about: "模型排队和思考" },
] as const;

type PartKey = (typeof PARTS)[number]["key"];

export interface FirstTextSplit {
  readonly run: DeveloperRunFact;
  readonly ms: number;
  readonly parts: Readonly<Record<PartKey, number>> | null;
  readonly tool: { readonly name: string; readonly count: number } | null;
}

function oneDecimal(ms: number): string {
  return `${(ms / 1000).toFixed(1)} 秒`;
}

export function firstTextSplits(context: ScreenContext): FirstTextSplit[] {
  return runsIn(context)
    .filter(isChat)
    .flatMap((run) => {
      const ms = firstTextMs(run);
      if (ms === null || run.firstTextAt === null) return [];
      const firstText = Date.parse(run.firstTextAt);
      const created = Date.parse(run.createdAt);
      const starts = context.facts.invocations
        .filter((call) => call.runId === run.id)
        .map((call) => Date.parse(call.startedAt))
        .filter((at) => at <= firstText)
        .sort((left, right) => left - right);
      const first = starts[0];
      const answer = starts[starts.length - 1];
      const parts =
        first === undefined || answer === undefined
          ? null
          : {
              prep: Math.max(0, first - created),
              tool: Math.max(0, answer - Math.max(first, created)),
              model: Math.max(0, firstText - Math.max(answer, created)),
            };
      const before = context.facts.tools.filter(
        (tool) => tool.runId === run.id && Date.parse(tool.occurredAt) <= firstText,
      );
      const spent = new Map<string, { ms: number; count: number }>();
      for (const tool of before) {
        const seen = spent.get(tool.tool) ?? { ms: 0, count: 0 };
        spent.set(tool.tool, { ms: seen.ms + (tool.durationMs ?? 0), count: seen.count + 1 });
      }
      const longest = [...spent.entries()].sort((left, right) => right[1].ms - left[1].ms)[0];
      return [
        {
          run,
          ms,
          parts,
          tool: longest ? { name: longest[0], count: longest[1].count } : null,
        },
      ];
    });
}

const [PREP, TOOL, MODEL] = PARTS;
const LEAD_ORDER = [TOOL, MODEL, PREP] as const;

function biggest(parts: Readonly<Record<PartKey, number>>): PartKey {
  return LEAD_ORDER.reduce<PartKey>(
    (best, part) => (parts[part.key] > parts[best] ? part.key : best),
    TOOL.key,
  );
}

function label(context: ScreenContext, split: FirstTextSplit): string {
  if (!split.parts) return runTitle(context, split.run);
  const key = biggest(split.parts);
  const spent = oneDecimal(split.parts[key]);
  if (key === "tool")
    return [
      `先调工具 ${spent}`,
      ...(split.tool
        ? [`${split.tool.name}${split.tool.count > 1 ? ` ×${split.tool.count}` : ""}`]
        : []),
    ].join(" · ");
  return key === "model" ? `模型出第一个字前 ${spent}` : `准备上下文 ${spent}`;
}

function quantile(sorted: readonly number[], at: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(at * sorted.length) - 1)] ?? null;
}

function average(splits: readonly FirstTextSplit[], key: PartKey): number {
  const known = splits.filter((split) => split.parts !== null);
  return known.length
    ? known.reduce((sum, split) => sum + (split.parts?.[key] ?? 0), 0) / known.length
    : 0;
}

function runOpen(split: FirstTextSplit): DeveloperRow["open"] {
  return { screen: "run", target: split.run.id };
}

export function ttftScreen(context: ScreenContext): DeveloperBlock[] {
  const splits = firstTextSplits(context);
  const sorted = splits.map((split) => split.ms).sort((left, right) => left - right);
  const fast = sorted.length
    ? sorted.filter((ms) => ms <= FIRST_TEXT_TARGET_MS).length / sorted.length
    : null;
  const slowestFirst = [...splits].sort((left, right) => right.ms - left.ms);
  const slowestMs = slowestFirst[0]?.ms ?? 1;
  const known = slowestFirst.filter((split) => split.parts !== null);
  const slowCount = Math.max(1, Math.ceil(known.length * SLOW_SHARE));
  const slow = known.slice(0, slowCount);
  const totals = [known, slow].map((group) =>
    PARTS.reduce((sum, part) => sum + average(group, part.key), 0),
  );
  const widest = Math.max(...totals, 1);
  const p50 = quantile(sorted, 0.5);
  const p90 = quantile(sorted, 0.9);
  return [
    {
      kind: "headline",
      items: [
        {
          value: percent(fast),
          valueTone: fast !== null && fast < FIRST_TEXT_TARGET_SHARE ? "red" : "ink",
          label: "对话里 10 秒内出第一个字",
          sub: `目标 ≥ ${Math.round(FIRST_TEXT_TARGET_SHARE * 100)}% · ${sorted.length} 轮 · P50 ${seconds(p50)} · P90 ${seconds(p90)}`,
          subTone: "sub",
        },
      ],
    },
    {
      kind: "scatter",
      from: context.from,
      to: context.to,
      thresholdMs: FIRST_TEXT_TARGET_MS,
      deploys: deployTicks(context),
      legend: LEAD_ORDER.map((part) => ({ swatch: part.swatch, label: part.name })),
      points: splits.map((split) => ({
        t: Date.parse(split.run.createdAt),
        ms: split.ms,
        scale: Math.min(1, split.ms / slowestMs),
        lead: split.parts ? biggest(split.parts) : null,
        parts: split.parts
          ? PARTS.map((part) => ({
              swatch: part.swatch,
              share: split.ms > 0 ? Math.min(1, (split.parts?.[part.key] ?? 0) / split.ms) : 0,
            }))
          : [],
        row: row({
          title: label(context, split),
          detail: `${stamp(Date.parse(split.run.createdAt), context.timeZone)} · 对话`,
          value: oneDecimal(split.ms),
          valueTone: split.ms > FIRST_TEXT_TARGET_MS ? "red" : "ink",
          open: runOpen(split),
        }),
      })),
    },
    ...(known.length
      ? [
          { kind: "section" as const, title: "慢在哪" },
          {
            kind: "stack" as const,
            head: null,
            bars: [known, slow].map((group, index) => {
              const total = totals[index] ?? 0;
              const [label, whose] =
                index === 0 ? ["全部轮次", "全部轮次"] : ["最慢 10%", "最慢 10% 的轮次"];
              const parts = PARTS.map(
                (part) => `${part.name} ${oneDecimal(average(group, part.key))}`,
              ).join("，");
              return {
                label,
                total: `${(total / 1000).toFixed(1)}s`,
                spoken: `${whose}平均 ${oneDecimal(total)}出第一个字：${parts}`,
                scale: total / widest,
                segments: PARTS.map((part) => ({
                  swatch: part.swatch,
                  share: total > 0 ? average(group, part.key) / total : 0,
                })),
              };
            }),
            legend: [],
            caption: null,
          },
          {
            kind: "card" as const,
            rows: PARTS.map((part) =>
              row({
                title: part.name,
                detail: part.about,
                swatch: part.swatch,
                value: `${(average(known, part.key) / 1000).toFixed(1)}s`,
                compare: `→ ${(average(slow, part.key) / 1000).toFixed(1)}s`,
              }),
            ),
          },
        ]
      : []),
    ...(slowestFirst.length
      ? [
          { kind: "section" as const, title: "最慢的几轮" },
          {
            kind: "card" as const,
            rows: slowestFirst.slice(0, SLOWEST).map((split) =>
              row({
                title: runTitle(context, split.run),
                detail: stamp(Date.parse(split.run.createdAt), context.timeZone),
                value: seconds(split.ms),
                valueTone: split.ms > FIRST_TEXT_TARGET_MS ? "red" : "ink",
                open: runOpen(split),
              }),
            ),
          },
        ]
      : []),
  ];
}
