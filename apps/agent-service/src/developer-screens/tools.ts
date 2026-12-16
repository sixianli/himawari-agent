import type { DeveloperBlock } from "@himawari-agent/gateway-contracts";
import { isChat, isHalted, recordedSince, runsIn, type ScreenContext } from "./context.js";
import { row, seconds } from "./format.js";
import { listRow, noneRow } from "./runs.js";

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] ?? null)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function newestFirst<T extends { readonly createdAt: string }>(runs: readonly T[]): T[] {
  return [...runs].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export function toolsScreen(context: ScreenContext): DeveloperBlock[] {
  const runs = recordedSince(runsIn(context), context.facts.recordingStarts.toolCalls);
  const ids = new Set(runs.map((run) => run.id));
  const calls = context.facts.tools.filter((call) => ids.has(call.runId));
  const total = runs.reduce((sum, run) => sum + run.toolCalls, 0);
  const failures = runs.reduce((sum, run) => sum + run.toolFailures, 0);
  const byTool = new Map<string, { count: number; failed: number; durations: number[] }>();
  for (const call of calls) {
    const entry = byTool.get(call.tool) ?? { count: 0, failed: 0, durations: [] };
    entry.count += 1;
    if (call.outcome !== "succeeded") entry.failed += 1;
    if (call.durationMs !== null) entry.durations.push(call.durationMs);
    byTool.set(call.tool, entry);
  }
  const tools = [...byTool.entries()]
    .map(([name, entry]) => ({ name, ...entry, median: median(entry.durations) }))
    .sort(
      (left, right) =>
        right.failed - left.failed ||
        (right.median ?? 0) - (left.median ?? 0) ||
        left.name.localeCompare(right.name),
    );
  const failed = newestFirst(runs.filter((run) => run.toolFailures > 0));
  return [
    {
      kind: "headline",
      items: [
        {
          value: `${failures} 次`,
          valueTone: "ink",
          label: `工具调用出错 · 共 ${total} 次`,
          sub: null,
          subTone: "sub",
        },
      ],
    },
    { kind: "section", title: "按工具" },
    {
      kind: "card",
      rows: tools.length
        ? tools.map((tool) =>
            row({
              title: tool.name,
              detail: `${tool.count} 次 · 一般 ${seconds(tool.median)}`,
              value: tool.failed ? `出错 ${tool.failed}` : null,
              valueTone: "red",
            }),
          )
        : [noneRow()],
    },
    { kind: "section", title: "出错的轮次" },
    {
      kind: "card",
      rows: failed.length ? failed.map((run) => listRow(context, run)) : [noneRow()],
    },
  ];
}

export function qualityScreen(context: ScreenContext): DeveloperBlock[] {
  const chat = recordedSince(
    runsIn(context).filter(isChat),
    context.facts.recordingStarts.ownerStops,
  );
  const halted = newestFirst(chat.filter(isHalted));
  return [
    {
      kind: "headline",
      items: [
        {
          value: `${halted.length} / ${chat.length} 轮`,
          valueTone: "ink",
          label: "对话里你叫停或拒绝",
          sub: null,
          subTone: "sub",
        },
      ],
    },
    { kind: "section", title: "这几轮" },
    {
      kind: "card",
      rows: halted.length ? halted.map((run) => listRow(context, run)) : [noneRow()],
    },
  ];
}
