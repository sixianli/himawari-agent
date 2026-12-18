import type { DeveloperToolFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { isChat, isHalted, recordedSince, runsIn, type ScreenContext } from "./context.js";
import { row, seconds, stamp } from "./format.js";
import { listRow, noneRow } from "./runs.js";

const NO_CODE = "none";
const SHOWN = 60;

const KINDS = [
  {
    outcome: "failed",
    name: "执行出错",
    meaning: "工具动手了，没成功",
    reasons: "执行出错的原因",
  },
  {
    outcome: "not_dispatched",
    name: "被拦下",
    meaning: "没动手就被拒绝",
    reasons: "被拦下的原因",
  },
  {
    outcome: "unresolved",
    name: "结果不明",
    meaning: "发出去了，不知道办没办成",
    reasons: "结果不明的原因",
  },
] as const;

const DEFINITIONS =
  "执行出错：工具真的去做了，结果失败，比如网页打不开、命令返回错误。\n被拦下：程序在工具动手前就拒绝了，比如参数不对、路径不在工作目录、你拒绝了，什么都没改变。\n发出去了但不知道成没成的，单独算“结果不明”，有才显示。";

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

export function toolCallsIn(context: ScreenContext): DeveloperToolFact[] {
  const runs = recordedSince(runsIn(context), context.facts.recordingStarts.toolCalls);
  const ids = new Set(runs.map((run) => run.id));
  return context.facts.tools.filter((call) => ids.has(call.runId));
}

export function toolOutcomes(context: ScreenContext): {
  readonly total: number;
  readonly failed: number;
  readonly blocked: number;
} {
  const calls = toolCallsIn(context);
  return {
    total: calls.length,
    failed: calls.filter((call) => call.outcome === "failed").length,
    blocked: calls.filter((call) => call.outcome === "not_dispatched").length,
  };
}

export function toolErrorTarget(call: Pick<DeveloperToolFact, "outcome" | "errorCode">): string {
  return `${call.outcome}|${call.errorCode ?? NO_CODE}`;
}

function errorCodeOf(target: string | null): {
  readonly kind: (typeof KINDS)[number];
  readonly code: string | null;
} | null {
  const [outcome, code] = (target ?? "").split("|");
  const kind = KINDS.find((entry) => entry.outcome === outcome);
  if (!kind || !code) return null;
  return { kind, code: code === NO_CODE ? null : code };
}

export function toolErrorCalls(context: ScreenContext): DeveloperToolFact[] {
  const wanted = errorCodeOf(context.target);
  if (!wanted) return [];
  return toolCallsIn(context)
    .filter((call) => call.outcome === wanted.kind.outcome && call.errorCode === wanted.code)
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
    .slice(0, SHOWN);
}

export function toolErrorTitle(context: ScreenContext): string | null {
  const wanted = errorCodeOf(context.target);
  return wanted ? (wanted.code ?? "没记错误码") : null;
}

export function toolErrorKey(call: Pick<DeveloperToolFact, "runId" | "toolCallId">): string {
  return `${call.runId}|${call.toolCallId}`;
}

function reasonRows(context: ScreenContext, calls: readonly DeveloperToolFact[]): DeveloperRow[] {
  const groups = new Map<string, DeveloperToolFact[]>();
  for (const call of calls) {
    const key = toolErrorTarget(call);
    groups.set(key, [...(groups.get(key) ?? []), call]);
  }
  return [...groups.entries()]
    .map(([target, group]) => ({
      target,
      group,
      latest: group.reduce((at, call) => (call.occurredAt > at ? call.occurredAt : at), ""),
    }))
    .sort(
      (left, right) =>
        right.group.length - left.group.length || right.latest.localeCompare(left.latest),
    )
    .map(({ target, group, latest }) =>
      row({
        title: group[0]?.errorCode ?? "没记错误码",
        detail: `${[...new Set(group.map((call) => call.tool))].join("、")} · 最近 ${stamp(Date.parse(latest), context.timeZone)}`,
        value: `${group.length} 次`,
        valueTone: "ink",
        open: { screen: "toolerror", target },
      }),
    );
}

export function toolsScreen(context: ScreenContext): DeveloperBlock[] {
  const calls = toolCallsIn(context);
  const count = (outcome: string) => calls.filter((call) => call.outcome === outcome).length;
  const byTool = new Map<string, { calls: DeveloperToolFact[]; durations: number[] }>();
  for (const call of calls) {
    const entry = byTool.get(call.tool) ?? { calls: [], durations: [] };
    entry.calls.push(call);
    if (call.durationMs !== null) entry.durations.push(call.durationMs);
    byTool.set(call.tool, entry);
  }
  const tools = [...byTool.entries()]
    .map(([name, entry]) => ({
      name,
      count: entry.calls.length,
      problems: KINDS.map((kind) => ({
        kind,
        n: entry.calls.filter((call) => call.outcome === kind.outcome).length,
      })).filter((problem) => problem.n > 0),
      median: median(entry.durations),
    }))
    .sort(
      (left, right) =>
        right.problems.reduce((sum, problem) => sum + problem.n, 0) -
          left.problems.reduce((sum, problem) => sum + problem.n, 0) ||
        (right.median ?? 0) - (left.median ?? 0) ||
        left.name.localeCompare(right.name),
    );
  const reasons = KINDS.flatMap((kind) => {
    const shown = calls.filter((call) => call.outcome === kind.outcome);
    if (!shown.length && kind.outcome === "unresolved") return [];
    return [
      { kind: "section" as const, title: kind.reasons },
      {
        kind: "card" as const,
        rows: shown.length ? reasonRows(context, shown) : [noneRow()],
      },
    ];
  });
  return [
    {
      kind: "headline",
      items: KINDS.slice(0, 2).map((kind) => ({
        value: `${count(kind.outcome)} 次`,
        valueTone: "ink" as const,
        label: kind.name,
        sub: kind.meaning,
        subTone: "sub" as const,
      })),
    },
    { kind: "section", title: `按工具 · 共 ${calls.length} 次` },
    {
      kind: "card",
      rows: tools.length
        ? tools.map((tool) =>
            row({
              title: tool.name,
              detail: `${tool.count} 次 · 一般 ${seconds(tool.median)}`,
              value: tool.problems.length
                ? tool.problems.map((problem) => `${problem.kind.name} ${problem.n}`).join(" · ")
                : null,
              valueTone: "sub",
            }),
          )
        : [noneRow()],
    },
    ...reasons,
    { kind: "text", label: null, body: DEFINITIONS, style: "body", mark: null },
  ];
}

export function toolErrorScreen(context: ScreenContext): DeveloperBlock[] {
  const wanted = errorCodeOf(context.target);
  if (!wanted) return [{ kind: "card", rows: [noneRow()] }];
  const calls = toolErrorCalls(context);
  const total = toolCallsIn(context).filter(
    (call) => call.outcome === wanted.kind.outcome && call.errorCode === wanted.code,
  ).length;
  return [
    {
      kind: "headline",
      items: [
        {
          value: `${total} 次`,
          valueTone: "ink",
          label: wanted.kind.name,
          sub: wanted.kind.meaning,
          subTone: "sub",
        },
      ],
    },
    { kind: "section", title: "每一次（点开看这一步）" },
    {
      kind: "card",
      rows: calls.length
        ? calls.map((call) => {
            const found = context.toolErrors.get(toolErrorKey(call));
            return row({
              title: `${stamp(Date.parse(call.occurredAt), context.timeZone, true)} · ${call.tool}`,
              detail: found?.line ?? "报错原文只留 30 天，已经删了或没记下",
              open:
                found?.step === undefined || found.step === null
                  ? { screen: "run", target: call.runId }
                  : { screen: "step", target: `${call.runId}|${found.step}` },
            });
          })
        : [noneRow()],
    },
    {
      kind: "text",
      label: null,
      body: "每一行下面是工具返回的报错原文第一行，从这一轮加密保存的过程记录里读出来。",
      style: "body",
      mark: null,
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
