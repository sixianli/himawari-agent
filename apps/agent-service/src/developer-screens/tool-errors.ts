import type { DeveloperToolFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { runsIn, type ScreenContext } from "./context.js";
import { row, stamp } from "./format.js";
import { noneRow } from "./runs.js";
import { section } from "./say.js";

const NO_CODE = "none";
const NO_CODE_TITLE = "没记错误码";
const SHOWN = 60;

const KINDS = [
  { outcome: "failed", name: "执行出错", meaning: "工具动手了，没成功" },
  { outcome: "not_dispatched", name: "被拦下", meaning: "没动手就被拒绝" },
  { outcome: "unresolved", name: "结果不明", meaning: "发出去了，不知道办没办成" },
] as const;

type Kind = (typeof KINDS)[number];

function groupedBy(
  calls: readonly DeveloperToolFact[],
  key: (call: DeveloperToolFact) => string,
): [string, DeveloperToolFact[]][] {
  const groups = new Map<string, DeveloperToolFact[]>();
  for (const call of calls) groups.set(key(call), [...(groups.get(key(call)) ?? []), call]);
  return [...groups.entries()].sort(
    ([leftKey, left], [rightKey, right]) =>
      right.length - left.length || leftKey.localeCompare(rightKey, "en"),
  );
}

function missedCalls(context: ScreenContext): DeveloperToolFact[] {
  const ids = new Set(runsIn(context).map((run) => run.id));
  return context.facts.tools.filter((call) => ids.has(call.runId) && call.outcome !== "succeeded");
}

function reasonTarget(call: DeveloperToolFact): string {
  return `${call.outcome}|${call.errorCode ?? NO_CODE}`;
}

function wantedReason(
  target: string | null,
): { readonly kind: Kind; readonly code: string | null } | null {
  const [outcome, code] = (target ?? "").split("|");
  const kind = KINDS.find((entry) => entry.outcome === outcome);
  return kind && code ? { kind, code: code === NO_CODE ? null : code } : null;
}

function allWithReason(context: ScreenContext): DeveloperToolFact[] {
  const wanted = wantedReason(context.target);
  if (!wanted) return [];
  return missedCalls(context)
    .filter((call) => call.outcome === wanted.kind.outcome && call.errorCode === wanted.code)
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
}

export function toolErrorCalls(context: ScreenContext): DeveloperToolFact[] {
  return allWithReason(context).slice(0, SHOWN);
}

export function toolErrorTitle(context: ScreenContext): string | null {
  const wanted = wantedReason(context.target);
  return wanted ? `${wanted.kind.name}的原因` : null;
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

function reasonRow(
  context: ScreenContext,
  target: string,
  own: readonly DeveloperToolFact[],
): DeveloperRow {
  const latest = Math.max(...own.map((call) => Date.parse(call.occurredAt)));
  const tools = [...new Set(own.map((call) => context.toolName(call.tool)))];
  return row({
    title: own[0]?.errorCode ?? NO_CODE_TITLE,
    detail: `${tools.join("、")} · 最近 ${stamp(latest, context.timeZone)}`,
    value: `${own.length} 次`,
    open: { screen: "toolerror", target },
  });
}

export function toolErrorSections(context: ScreenContext): DeveloperBlock[] {
  const missed = missedCalls(context);
  const total = runsIn(context).reduce((sum, run) => sum + run.toolCalls, 0);
  const tools = groupedBy(missed, (call) => call.tool);
  const most = tools[0]?.[1].length ?? 1;
  return [
    ...section(
      `工具没办成 ${missed.length} 次，共 ${total} 次`,
      tools.map(([tool, own]) => toolRow(context, tool, own, most)),
    ),
    ...KINDS.flatMap(({ outcome, name }) =>
      section(
        `${name}的原因`,
        groupedBy(
          missed.filter((call) => call.outcome === outcome),
          reasonTarget,
        ).map(([target, own]) => reasonRow(context, target, own)),
      ),
    ),
  ];
}

export function toolErrorScreen(context: ScreenContext): DeveloperBlock[] {
  const wanted = wantedReason(context.target);
  if (!wanted) return [{ kind: "card", rows: [noneRow()] }];
  const calls = toolErrorCalls(context);
  return [
    {
      kind: "headline",
      items: [
        {
          value: `${allWithReason(context).length} 次`,
          valueTone: "ink",
          label: wanted.code ?? NO_CODE_TITLE,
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
            const step = found?.step ?? null;
            return row({
              title: `${stamp(Date.parse(call.occurredAt), context.timeZone, true)} · ${context.toolName(call.tool)}`,
              detail: found?.line ?? "报错原文只留 30 天，已经删了或没记下",
              open:
                step === null
                  ? { screen: "run", target: call.runId }
                  : { screen: "step", target: `${call.runId}|${step}` },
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
