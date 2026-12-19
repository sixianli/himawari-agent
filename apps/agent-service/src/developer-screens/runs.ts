import type { DeveloperRunFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import {
  FIRST_TEXT_TARGET_MS,
  firstTextMs,
  isChat,
  isHalted,
  runsIn,
  type ScreenContext,
} from "./context.js";
import { runFlags, runTitle } from "./failed.js";
import { row, seconds, stamp } from "./format.js";

const SHOWN = 60;

export function isSlow(run: DeveloperRunFact): boolean {
  const ms = firstTextMs(run);
  return isChat(run) && ms !== null && ms > FIRST_TEXT_TARGET_MS;
}

const FILTERS: readonly {
  readonly key: string;
  readonly label: string;
  readonly keep: (run: DeveloperRunFact) => boolean;
}[] = [
  { key: "all", label: "全部", keep: () => true },
  { key: "failed", label: "失败", keep: (run) => run.status === "failed" },
  { key: "slow", label: "慢", keep: isSlow },
  { key: "halted", label: "叫停", keep: isHalted },
  { key: "tool", label: "工具执行出错", keep: (run) => run.toolFailures > 0 },
];

const ONLY: readonly {
  readonly key: string;
  readonly title: string;
  readonly runs: (context: ScreenContext) => ReadonlySet<string>;
}[] = [
  {
    key: "denied",
    title: "你拒绝了批准的轮次",
    runs: (context) =>
      new Set(
        context.facts.usage.approvals
          .filter((approval) => approval.status === "denied")
          .map((approval) => approval.runId),
      ),
  },
  {
    key: "undone",
    title: "做完又撤回的轮次",
    runs: (context) => new Set(context.facts.usage.undoneActions.map((action) => action.runId)),
  },
  {
    key: "proposed",
    title: "发了提案的轮次",
    runs: (context) => new Set(context.facts.usage.proposals.map((proposal) => proposal.runId)),
  },
  {
    key: "subtasks",
    title: "拆了子任务的轮次",
    runs: (context) => new Set(context.facts.usage.subthreads.map((entry) => entry.runId)),
  },
  {
    key: "subtaskfailed",
    title: "子任务失败或卡住的轮次",
    runs: (context) =>
      new Set(
        context.facts.usage.subthreads
          .filter((entry) => entry.failed || entry.stuck)
          .map((entry) => entry.runId),
      ),
  },
  {
    key: "subtaskstopped",
    title: "子任务被你停掉的轮次",
    runs: (context) =>
      new Set(
        context.facts.usage.subthreads
          .filter((entry) => entry.status === "stopped")
          .map((entry) => entry.runId),
      ),
  },
];

export function listRow(context: ScreenContext, run: DeveloperRunFact): DeveloperRow {
  const first = firstTextMs(run);
  const flags = runFlags(run);
  return row({
    title: runTitle(context, run),
    detail: [
      stamp(Date.parse(run.createdAt), context.timeZone),
      isChat(run) ? "对话" : "收件箱",
      ...(first !== null ? [`首字 ${seconds(first)}`] : []),
      ...(run.toolCalls ? [`工具 ${run.toolCalls} 次`] : []),
    ].join(" · "),
    detailTone: isSlow(run) ? "red" : "sub",
    value: flags.length ? flags.join("、") : null,
    valueTone: run.status === "failed" ? "red" : "sub",
    open: { screen: "run", target: run.id },
  });
}

export function noneRow(): DeveloperRow {
  return row({ title: "这段时间没有", titleTone: "sub" });
}

export function runsScreen(context: ScreenContext): DeveloperBlock[] {
  const all = runsIn(context).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const only = ONLY.find((filter) => filter.key === context.target);
  if (only) {
    const ids = only.runs(context);
    const list = all.filter((run) => ids.has(run.id));
    return [
      { kind: "section", title: `${only.title} · ${list.length}` },
      {
        kind: "card",
        rows: list.length ? list.slice(0, SHOWN).map((run) => listRow(context, run)) : [noneRow()],
      },
    ];
  }
  const chosen = FILTERS.find((filter) => filter.key === context.target) ?? FILTERS[0];
  const list = chosen ? all.filter(chosen.keep) : all;
  return [
    {
      kind: "picker",
      options: FILTERS.map((filter) => ({
        label: `${filter.label} ${all.filter(filter.keep).length}`,
        selected: filter === chosen,
        open: { screen: "runs", target: filter.key },
      })),
    },
    {
      kind: "card",
      rows: list.length ? list.slice(0, SHOWN).map((run) => listRow(context, run)) : [noneRow()],
    },
  ];
}
