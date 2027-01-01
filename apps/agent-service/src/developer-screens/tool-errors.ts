import type { DeveloperToolFact } from "@himawari-agent/application/developer-metrics";
import { type ToolFailure, toolFailure } from "@himawari-agent/application/tool-failures";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { runsIn, type ScreenContext, toolKind } from "./context.js";
import { howRunEnded } from "./endings.js";
import { row, stamp } from "./format.js";
import { noneRow, runTitle } from "./runs.js";
import { section, verdict } from "./say.js";

const OF_TOOL = "tool:";
const SHOWN = 60;

const KINDS = [
  { outcome: "failed", name: "执行出错", runs: "出错的" },
  { outcome: "not_dispatched", name: "被拦下", runs: "被拦下的" },
  { outcome: "unresolved", name: "结果不明", runs: "结果不明的" },
] as const;

type Calls = readonly [DeveloperToolFact, ...DeveloperToolFact[]];

function groupedInOrder(
  calls: readonly DeveloperToolFact[],
  key: (call: DeveloperToolFact) => string,
): [string, Calls][] {
  const groups = new Map<string, Calls>();
  for (const call of calls) {
    const own = groups.get(key(call));
    groups.set(key(call), own ? [...own, call] : [call]);
  }
  return [...groups.entries()];
}

function groupedBy(
  calls: readonly DeveloperToolFact[],
  key: (call: DeveloperToolFact) => string,
): [string, Calls][] {
  return groupedInOrder(calls, key).sort(
    ([leftKey, left], [rightKey, right]) =>
      right.length - left.length || leftKey.localeCompare(rightKey, "en"),
  );
}

function missedCalls(context: ScreenContext): DeveloperToolFact[] {
  const ids = new Set(runsIn(context).map((run) => run.id));
  return context.facts.tools.filter((call) => ids.has(call.runId) && call.outcome !== "succeeded");
}

export function failureWords(
  context: ScreenContext,
  { tool, errorCode }: Pick<DeveloperToolFact, "tool" | "errorCode">,
): ToolFailure {
  return (
    toolFailure(errorCode) ?? {
      title: `${context.toolName(tool)}没成功`,
      meaning: "这是工具自己报的错，原文在每一步里。",
    }
  );
}

function reasonTarget({ outcome, errorCode, tool }: DeveloperToolFact): string {
  return `${outcome}|${toolFailure(errorCode) ? errorCode : `${OF_TOOL}${toolKind(tool)}`}`;
}

function wantedCalls(context: ScreenContext): DeveloperToolFact[] {
  return missedCalls(context)
    .filter((call) => reasonTarget(call) === context.target)
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
}

export function missedToolCalls(context: ScreenContext): DeveloperToolFact[] {
  return wantedCalls(context).slice(0, SHOWN);
}

function wantedWords(context: ScreenContext): ToolFailure | null {
  const reason = context.target?.split("|")[1];
  if (!reason) return null;
  return reason.startsWith(OF_TOOL)
    ? failureWords(context, { tool: reason.slice(OF_TOOL.length), errorCode: null })
    : toolFailure(reason);
}

export function toolErrorTitle(context: ScreenContext): string | null {
  return wantedWords(context)?.title ?? null;
}

export function toolErrorKey(call: Pick<DeveloperToolFact, "runId" | "toolCallId">): string {
  return `${call.runId}|${call.toolCallId}`;
}

function toolRow(
  context: ScreenContext,
  tool: string,
  own: readonly DeveloperToolFact[],
  most: number,
): DeveloperRow {
  const kinds = KINDS.map(({ outcome, name }) => ({
    name,
    count: own.filter((call) => call.outcome === outcome).length,
  })).filter(({ count }) => count > 0);
  return row({
    title: context.toolName(tool),
    value: `${own.length} 次`,
    detail: [
      ...kinds.map(({ name, count }) => `${name} ${count}`),
      ...(own.length > 1 && new Set(own.map((call) => call.runId)).size === 1
        ? ["都在同一轮里"]
        : []),
    ].join(" · "),
    bar: { share: own.length / most, swatch: "first" },
    open: { screen: "runs", target: `tool:${tool}` },
  });
}

function reasonRow(context: ScreenContext, target: string, own: Calls): DeveloperRow {
  const latest = Math.max(...own.map((call) => Date.parse(call.occurredAt)));
  const tools = [...new Set(own.map((call) => context.toolName(call.tool)))];
  return row({
    title: failureWords(context, own[0]).title,
    detail: `${tools.join("、")} · 最近 ${stamp(latest, context.timeZone)}`,
    value: `${own.length} 次`,
    open: { screen: "toolerror", target },
  });
}

export function toolErrorSections(context: ScreenContext): DeveloperBlock[] {
  const missed = missedCalls(context);
  const total = runsIn(context).reduce((sum, run) => sum + run.toolCalls, 0);
  const tools = groupedBy(missed, (call) => toolKind(call.tool));
  const most = tools[0]?.[1].length ?? 1;
  const reasons = KINDS.flatMap(({ outcome, name }) =>
    section(
      `${name}的原因`,
      groupedBy(
        missed.filter((call) => call.outcome === outcome),
        reasonTarget,
      ).map(([target, own]) => reasonRow(context, target, own)),
    ),
  );
  return [
    ...section(
      `工具没办成 ${missed.length} 次，共 ${total} 次`,
      tools.map(([tool, own]) => toolRow(context, tool, own, most)),
    ),
    ...reasons,
    ...(reasons.length ? [note("点开看要不要管。")] : []),
  ];
}

function note(body: string): DeveloperBlock {
  return { kind: "text", label: null, body, style: "body", mark: null };
}

function missedRuns(context: ScreenContext, calls: readonly DeveloperToolFact[]) {
  const runs = new Map(runsIn(context).map((run) => [run.id, run]));
  return groupedInOrder(calls, (call) => call.runId).flatMap(([id, own]) => {
    const run = runs.get(id);
    return run ? [{ run, own, ended: howRunEnded(context, run) }] : [];
  });
}

function whetherToCare(
  context: ScreenContext,
  calls: readonly DeveloperToolFact[],
  meaning: string,
): DeveloperBlock {
  const ended = missedRuns(context, calls).map((entry) => entry.ended.judgement);
  const bad = ended.filter((judgement) => judgement === "bad").length;
  const unsure = ended.filter((judgement) => judgement === "unsure").length;
  const kind = KINDS.find(({ outcome }) => outcome === calls[0]?.outcome) ?? KINDS[0];
  const those = `${kind.runs} ${ended.length} 轮`;
  if (bad)
    return verdict({
      judgement: "bad",
      title: `要看一眼：${ended.length} 轮里有 ${bad} 轮没办到底`,
      detail: meaning,
    });
  if (unsure)
    return verdict({
      judgement: "unsure",
      title:
        unsure === ended.length
          ? `说不准：${those}，看不出办没办成`
          : `说不准：${those}里，有 ${unsure} 轮看不出办没办成`,
      detail: meaning,
    });
  return verdict({ judgement: "good", title: `不用管：${those}最后都办成了`, detail: meaning });
}

function missedRow(context: ScreenContext, call: DeveloperToolFact): DeveloperRow {
  const found = context.missedSteps.get(toolErrorKey(call));
  const step = found?.step ?? null;
  return row({
    title: found?.action ?? context.toolName(call.tool),
    detail: stamp(Date.parse(call.occurredAt), context.timeZone),
    open:
      step === null
        ? { screen: "run", target: call.runId }
        : { screen: "step", target: `${call.runId}|${step}` },
  });
}

export function toolErrorScreen(context: ScreenContext): DeveloperBlock[] {
  const words = wantedWords(context);
  const all = wantedCalls(context);
  if (!words || !all.length) return [{ kind: "card", rows: [noneRow()] }];
  const shown = missedToolCalls(context);
  return [
    whetherToCare(context, all, words.meaning),
    ...missedRuns(context, shown).flatMap(({ run, own, ended }) =>
      section(runTitle(context, run), [
        row({
          title: "这一轮最后",
          detail: ended.detail,
          value: ended.title,
          valueTone: ended.judgement === "bad" ? "red" : "ink",
        }),
        ...own.map((call) => missedRow(context, call)),
      ]),
    ),
    ...(all.length > shown.length
      ? [note(`只列最近 ${shown.length} 次，一共 ${all.length} 次。`)]
      : []),
  ];
}
