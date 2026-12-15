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
  { key: "tool", label: "工具出错", keep: (run) => run.toolFailures > 0 },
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
