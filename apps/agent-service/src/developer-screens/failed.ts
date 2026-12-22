import type {
  DeveloperRunFact,
  DeveloperToolFact,
} from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock } from "@himawari-agent/gateway-contracts";
import { causeOf, NO_CODE } from "./causes.js";
import {
  earlierContext,
  isHalted,
  runsAcross,
  runsIn,
  runVersion,
  type ScreenContext,
  within,
} from "./context.js";
import { row } from "./format.js";
import { newestFirst, noneRow, runRow } from "./runs.js";
import {
  columns,
  earlierRange,
  type Finding,
  type Slot,
  section,
  slots,
  thisRange,
  verdict,
} from "./say.js";

const NAMED_ROUNDS = 6;

function failedIn(context: ScreenContext): DeveloperRunFact[] {
  return newestFirst(runsIn(context).filter((run) => run.status === "failed"));
}

function byCause(failed: readonly DeveloperRunFact[]) {
  const groups = new Map<string, DeveloperRunFact[]>();
  for (const run of failed) {
    const { key } = causeOf(run.failureCode);
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  return [...groups.values()]
    .map((runs) => ({ cause: causeOf(runs[0]?.failureCode ?? null), runs }))
    .sort((left, right) => right.runs.length - left.runs.length);
}

export function failedCount(context: ScreenContext): number {
  return failedIn(context).length;
}

export function failedFinding(context: ScreenContext): Finding {
  const total = runsIn(context).length;
  const failed = failedIn(context);
  const before = earlierContext(context);
  const earlier = before ? `${earlierRange(context)}失败过 ${failedIn(before).length} 轮` : null;
  if (failed.length) {
    const most = byCause(failed)[0];
    const reason = most ? `最多的是“${most.cause.name}”，${most.runs.length} 轮` : null;
    return {
      judgement: "bad",
      title: `${total} 轮里失败了 ${failed.length} 轮`,
      detail: [reason, earlier].filter((part) => part !== null).join("。") || null,
      issues: [
        {
          level: "bad",
          title: "有轮次失败",
          value: `${failed.length} 轮`,
          detail: reason,
          open: { screen: "failed", target: null },
        },
      ],
    };
  }
  return total
    ? {
        judgement: "good",
        title: `${thisRange(context)}没有一轮失败`,
        detail: [`一共 ${total} 轮`, earlier].filter((part) => part !== null).join("。"),
        issues: [],
      }
    : {
        judgement: "unsure",
        title: `还看不出来：${thisRange(context)}一轮都没有`,
        detail: earlier,
        issues: [],
      };
}

function toolFailures(context: ScreenContext): DeveloperToolFact[] {
  const ids = new Set(runsIn(context).map((run) => run.id));
  return context.facts.tools.filter((call) => ids.has(call.runId) && call.outcome !== "succeeded");
}

export function failedScreen(context: ScreenContext): DeveloperBlock[] {
  const failed = failedIn(context);
  const across = runsAcross(context).filter((run) => run.status === "failed");
  const on = (slot: Slot) => across.filter((run) => within(run.createdAt, slot.start, slot.end));
  const list = slots(context);
  const day = list.find((slot) => slot.key === context.target);
  const calls = runsIn(context).reduce((sum, run) => sum + run.toolCalls, 0);
  const missed = toolFailures(context);
  const tools = [...new Set(missed.map((call) => call.tool))]
    .map((tool) => ({ tool, own: missed.filter((call) => call.tool === tool) }))
    .sort(
      (left, right) =>
        right.own.length - left.own.length || left.tool.localeCompare(right.tool, "en"),
    );
  const mostTools = tools[0]?.own.length ?? 1;
  const causes = byCause(failed);
  const mostRuns = causes[0]?.runs.length ?? 1;
  const halted = runsIn(context).filter(isHalted).length;
  return [
    verdict(failedFinding(context)),
    columns({
      title: day ? `${day.spoken}失败 ${on(day).length} 轮` : "失败了几轮",
      hint: day ? "再点一下取消" : "点一根柱子看是哪几轮",
      format: "count",
      slots: list,
      selected: day?.key ?? null,
      segments: (slot) => [{ swatch: "fail", value: on(slot).length }],
      spoken: (slot) => `失败 ${on(slot).length} 轮`,
      open: (slot) => ({ screen: "failed", target: slot.key === day?.key ? null : slot.key }),
    }),
    ...(day
      ? section(
          `${day.spoken}失败的`,
          on(day).length
            ? newestFirst(on(day)).map((run) =>
                runRow(context, run, { tag: causeOf(run.failureCode).name }),
              )
            : [noneRow("这天没有失败")],
        )
      : [
          ...section(
            "按原因",
            causes.map(({ cause, runs }) =>
              row({
                title: cause.name,
                detail: cause.where,
                value: `${runs.length} 轮`,
                bar: { share: runs.length / mostRuns, swatch: "fail" },
                open: { screen: "cause", target: cause.key },
              }),
            ),
          ),
          ...section(
            "最近失败的",
            failed.slice(0, NAMED_ROUNDS).map((run) => runRow(context, run)),
          ),
        ]),
    ...section(
      `工具没办成 ${missed.length} 次，共 ${calls} 次`,
      tools.map(({ tool, own }) =>
        row({
          title: context.toolName(tool),
          value: `${own.length} 次`,
          detail:
            own.length > 1 && new Set(own.map((call) => call.runId)).size === 1
              ? "都在同一轮里"
              : null,
          bar: { share: own.length / mostTools, swatch: "first" },
          open: { screen: "runs", target: `tool:${tool}` },
        }),
      ),
    ),
    ...(halted
      ? [
          {
            kind: "card" as const,
            rows: [
              row({
                title: "你叫停或拒绝",
                value: `${halted} 轮`,
                open: { screen: "runs", target: "halted|newest" },
              }),
            ],
          },
        ]
      : []),
  ];
}

export function causeScreen(context: ScreenContext): DeveloperBlock[] {
  const key = context.target ?? NO_CODE;
  const runs = failedIn(context).filter((run) => causeOf(run.failureCode).key === key);
  const cause = causeOf(key === NO_CODE ? null : key);
  return [
    {
      kind: "pairs",
      pairs: [
        { key: "错误", value: cause.name, valueTone: "ink" },
        { key: "出在", value: cause.where, valueTone: "ink" },
        { key: "次数", value: String(runs.length), valueTone: "ink" },
        {
          key: "涉及版本",
          value: [...new Set(runs.map((run) => runVersion(context, run)))].join("、") || "—",
          valueTone: "ink",
        },
      ],
    },
    { kind: "section", title: "这几轮" },
    {
      kind: "card",
      rows: runs.length ? runs.map((run) => runRow(context, run)) : [noneRow()],
    },
  ];
}
