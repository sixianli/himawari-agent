import {
  RUN_ENDING_GAPS,
  type RunEndingGap,
  type RunEndingKind,
} from "@himawari-agent/application";
import type {
  DeveloperRunEnding,
  DeveloperRunFact,
} from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { causeOf } from "./causes.js";
import { isChat, isHalted, repeatedWithin, runsIn, type ScreenContext } from "./context.js";
import { row, stamp } from "./format.js";
import { ACTIVE_RUN_STATUSES } from "./run-spans.js";
import { newestFirst, noneRow, runTitle } from "./runs.js";
import { type Finding, section, thisRange, verdict } from "./say.js";

type Group = "gap" | "done" | "you" | "wait" | "cannot" | "unsure" | "none";

interface EndedRun {
  readonly run: DeveloperRunFact;
  readonly ending: DeveloperRunEnding;
  readonly group: Group;
}

const NUDGED = "on";

const GROUP_OF: Readonly<
  Record<Exclude<RunEndingKind, "chat" | RunEndingGap>, Exclude<Group, "gap" | "unsure">>
> = {
  done: "done",
  needs_owner: "you",
  waiting: "wait",
  cannot: "cannot",
  unchecked: "none",
};

const GAPS: Readonly<Record<RunEndingGap, string>> = {
  untried: "还有没试过的路就停了",
  unproven: "交之前没打开看过",
  could_start: "能先做的没做，先来问你",
  promised: "说了回头再做，却没挂上",
  only_said: "说做了，其实没做",
};

const GROUPS: Readonly<Record<Group, { readonly title: string; readonly detail: string | null }>> =
  {
    gap: { title: "没办到底", detail: "四种都不是就停了" },
    done: { title: "办成了", detail: null },
    you: { title: "差你一步", detail: "有卡或问题在等你" },
    wait: { title: "在等", detail: "挂着提醒或任务，会自己回来" },
    cannot: { title: "办不到", detail: "说清了为什么" },
    unsure: { title: "拿不准", detail: "核对的模型没把握，没有催" },
    none: { title: "没核对", detail: "那会儿没核对成，不算好也不算坏" },
  };

const WATCHED = { title: "会催的", detail: "打开以后，这几件会接着办" };

function isGap(ending: RunEndingKind): ending is RunEndingGap {
  return (RUN_ENDING_GAPS as readonly RunEndingKind[]).includes(ending);
}

function groupOf(ending: DeveloperRunEnding): Group | null {
  if (ending.kind === "chat") return null;
  if (!isGap(ending.kind)) return GROUP_OF[ending.kind];
  return ending.wentOn > 0 || ending.wouldGoOn ? "gap" : "unsure";
}

function wordsOf(context: ScreenContext, group: Group) {
  return group === "gap" && !context.endingsGoOn ? WATCHED : GROUPS[group];
}

function gapOf({ firstGap, kind }: DeveloperRunEnding): string | null {
  const gap = firstGap ?? (isGap(kind) ? kind : null);
  return gap === null ? null : GAPS[gap];
}

function endedRuns(context: ScreenContext): EndedRun[] {
  return newestFirst(runsIn(context)).flatMap((run) => {
    const group = run.ending ? groupOf(run.ending) : null;
    return run.ending && group ? [{ run, ending: run.ending, group }] : [];
  });
}

function times(count: number): string {
  return count === 1 ? "一次" : `${count} 次`;
}

function proofOf(context: ScreenContext, ending: DeveloperRunEnding, group: Group): string {
  const { stepsSucceeded: worked, stepsFailed, waiting, wentOn } = ending;
  const steps = worked + stepsFailed;
  switch (group) {
    case "done":
      if (steps === 0) return "步骤都在后台的活里";
      return stepsFailed ? `${steps} 步里成了 ${worked} 步` : `${steps} 步都成了`;
    case "wait":
      return `挂着 ${waiting} 件，会自己回来`;
    case "cannot":
      return steps ? `试过 ${steps} 步，回答里说清了为什么` : "回答里说清了为什么";
    case "gap":
      if (wentOn > 0) return `接着办过${times(wentOn)}，还是没成`;
      return context.endingsGoOn ? "那会儿还没开始催" : "打开以后会接着办";
    default:
      return GROUPS[group].detail as string;
  }
}

export function endingsFinding(context: ScreenContext): Finding {
  const ended = endedRuns(context);
  const count = (...groups: readonly Group[]) =>
    ended.filter(({ group }) => groups.includes(group)).length;
  const settled = count("done", "you", "wait", "cannot");
  if (!context.endingsGoOn)
    return {
      judgement: "unsure",
      title: "先记着看，还没开始催",
      detail: `不用催的攒了 ${settled} 件，满 ${context.judgement.endingsToReview} 件、逐条看过才打开`,
      issues: [],
    };
  const fell = ended.filter(({ group }) => group === "gap");
  const judged = settled + fell.length;
  if (fell.length) {
    const bad = repeatedWithin(
      context,
      fell.map(({ run }) => run.createdAt),
    );
    const latest = fell[0] ? gapOf(fell[0].ending) : null;
    const unchecked = count("none");
    return {
      judgement: bad ? "bad" : "unsure",
      title: `${fell.length} 件没办到底就停了`,
      detail: `${thisRange(context)} ${judged} 件${unchecked ? `，另有 ${unchecked} 件没核对` : ""}`,
      issues: [
        {
          level: bad ? "bad" : "look",
          title: "有没有办到底",
          value: `${fell.length} 件没有`,
          detail: latest === null ? null : `最近一件差在：${latest}`,
          open: { screen: "endings", target: null },
        },
      ],
    };
  }
  const { minimumRounds } = context.judgement;
  if (judged < minimumRounds)
    return {
      judgement: "unsure",
      title: judged
        ? `还看不出来：只有 ${judged} 件`
        : `还看不出来：${thisRange(context)}一件都没有`,
      detail: `满 ${minimumRounds} 件才判好坏`,
      issues: [],
    };
  const nudged = ended.filter(({ ending }) => ending.wentOn > 0);
  const finished = nudged.filter(({ group }) => group === "done").length;
  return {
    judgement: "good",
    title: "每件都有着落",
    detail: `${thisRange(context)} ${judged} 件${
      nudged.length ? `，接着办过 ${nudged.length} 件，办成 ${finished} 件` : ""
    }`,
    issues: [],
  };
}

export function endingsRows(context: ScreenContext): DeveloperRow[] {
  if (!context.facts.runs.some((run) => run.ending)) return [];
  const { judgement, issues } = endingsFinding(context);
  const settled = endedRuns(context).filter(
    ({ group }) => group !== "none" && group !== "unsure",
  ).length;
  return [
    row({
      title: "有没有办到底",
      icon: "done",
      value:
        issues[0]?.value ??
        (!context.endingsGoOn
          ? "先记着看"
          : judgement === "good"
            ? "都有着落"
            : settled
              ? `${settled} 件`
              : "还没有"),
      valueTone: judgement === "bad" ? "red" : "ink",
      open: { screen: "endings", target: null },
    }),
  ];
}

function groupRows(context: ScreenContext, ended: readonly EndedRun[]): DeveloperRow[] {
  const groups = (Object.keys(GROUPS) as Group[])
    .map((group) => ({ group, count: ended.filter((entry) => entry.group === group).length }))
    .filter(({ count }) => count > 0);
  const most = Math.max(1, ...groups.map(({ count }) => count));
  return groups.map(({ group, count }) => {
    const red = group === "gap" && context.endingsGoOn;
    return row({
      ...wordsOf(context, group),
      value: `${count} 件`,
      valueTone: red ? "red" : "ink",
      bar: {
        share: count / most,
        swatch: red
          ? "fail"
          : group === "done"
            ? "first"
            : group === "none" || group === "unsure"
              ? "third"
              : "second",
      },
      open: { screen: "endings", target: group },
    });
  });
}

function listed(context: ScreenContext, target: string): EndedRun[] {
  return endedRuns(context).filter(({ ending, group }) =>
    target === NUDGED ? ending.wentOn > 0 : group === target,
  );
}

function endedRow(context: ScreenContext, { run, ending, group }: EndedRun): DeveloperRow {
  const gap = gapOf(ending);
  return row({
    title: runTitle(context, run),
    icon: isChat(run) ? "chat" : "bolt",
    detail: [
      stamp(Date.parse(run.createdAt), context.timeZone),
      gap === null ? proofOf(context, ending, group) : `差在：${gap}`,
    ].join(" · "),
    open: { screen: "run", target: run.id },
  });
}

export function endingsTitle(context: ScreenContext): string | null {
  const { target } = context;
  if (target === NUDGED) return "接着办过的";
  return target !== null && Object.hasOwn(GROUPS, target)
    ? wordsOf(context, target as Group).title
    : null;
}

export function endingsScreen(context: ScreenContext): DeveloperBlock[] {
  if (context.target !== null) {
    const rows = listed(context, context.target).map((entry) => endedRow(context, entry));
    return [{ kind: "card", rows: rows.length ? rows : [noneRow()] }];
  }
  const ended = endedRuns(context);
  const nudged = ended.filter(({ ending }) => ending.wentOn > 0);
  const finished = nudged.filter(({ group }) => group === "done").length;
  const talks = runsIn(context).filter((run) => run.ending?.kind === "chat").length;
  return [
    verdict(endingsFinding(context)),
    ...section("怎么停下的", groupRows(context, ended)),
    ...(nudged.length
      ? section("停下前发现没办到底，接着办", [
          row({
            title: "接着办过",
            value: `${nudged.length} 件`,
            open: { screen: "endings", target: NUDGED },
          }),
          row({
            title: "后来办成了",
            value: `${finished} 件`,
            bar: { share: finished / nudged.length, swatch: "first" },
          }),
        ])
      : []),
    ...(talks
      ? [
          {
            kind: "text" as const,
            label: null,
            body: `只是聊天的 ${talks} 轮不算。`,
            style: "body" as const,
            mark: null,
          },
        ]
      : []),
  ];
}

export function howRunEnded(
  context: ScreenContext,
  run: DeveloperRunFact,
): Pick<Finding, "judgement" | "title" | "detail"> {
  if (ACTIVE_RUN_STATUSES.has(run.status))
    return { judgement: "unsure", title: "还在跑", detail: null };
  if (run.status === "failed")
    return { judgement: "bad", title: "失败了", detail: causeOf(run.failureCode).name };
  if (isHalted(run))
    return {
      judgement: "unsure",
      title: run.denied > 0 ? "你拒绝了" : "你叫停了",
      detail: null,
    };
  if (run.ending?.kind === "chat")
    return { judgement: "unsure", title: "只是聊天", detail: "没有要办成的事" };
  const group = run.ending ? groupOf(run.ending) : null;
  if (!run.ending || !group) return { judgement: "unsure", ...GROUPS.none };
  if (group === "done") return { judgement: "good", ...GROUPS.done };
  const missed = group === "cannot" || (group === "gap" && context.endingsGoOn);
  return {
    judgement: missed ? "bad" : "unsure",
    title: wordsOf(context, group).title,
    detail: (group === "gap" ? gapOf(run.ending) : null) ?? wordsOf(context, group).detail,
  };
}

export function runEndingBlocks(
  context: ScreenContext,
  run: DeveloperRunFact | null,
): DeveloperBlock[] {
  const ending = run?.ending;
  const group = ending ? groupOf(ending) : null;
  if (!ending || !group) return [];
  const gap = gapOf(ending);
  return [
    verdict({
      judgement:
        group === "none" || group === "unsure" || (group === "gap" && !context.endingsGoOn)
          ? "unsure"
          : group === "gap"
            ? "bad"
            : "good",
      title: wordsOf(context, group).title,
      detail: proofOf(context, ending, group),
    }),
    ...(gap === null
      ? []
      : section("停下前发现", [
          row({
            title: gap,
            detail: ending.wentOn > 0 ? `接着办了${times(ending.wentOn)}` : "没有接着办",
          }),
        ])),
  ];
}
