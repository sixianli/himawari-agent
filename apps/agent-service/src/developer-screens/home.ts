import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { cacheFinding } from "./cache.js";
import { changesFinding } from "./changes.js";
import { fastTally, runsAcross, runsIn, type ScreenContext, spendIn, within } from "./context.js";
import { endingsFinding, endingsRows } from "./endings.js";
import { errandIssues, errandsDone } from "./errands.js";
import { recallFinding, recallScore } from "./evals.js";
import { failedCount, failedFinding } from "./failed.js";
import { DAY_MS, dollars, percent, row } from "./format.js";
import { healthFinding } from "./health.js";
import { jobIssues, jobsCount } from "./jobs.js";
import { compareShares } from "./judge.js";
import { moneyFinding } from "./money.js";
import { proactiveCounts, proactiveIssues } from "./proactive.js";
import { sentTarget, tokens } from "./run.js";
import { latestRuns, runRow } from "./runs.js";
import { earlierRange, type Issue, type Slot, section, slots, thisRange, verdict } from "./say.js";
import { speedFinding } from "./speed.js";

type Tile = Extract<DeveloperBlock, { kind: "tiles" }>["tiles"][number];

const LATEST_ROUNDS = 2;

function named(prefix: string, issues: readonly Issue[]): Issue[] {
  return issues.map((issue) => ({ ...issue, title: `${prefix}：${issue.title}` }));
}

function issuesOf(context: ScreenContext): Issue[] {
  const speed = speedFinding(context).issues;
  const all = [
    ...healthFinding(context).issues,
    ...failedFinding(context).issues,
    ...endingsFinding(context).issues,
    ...speed,
    ...cacheFinding(context).issues,
    ...moneyFinding(context).issues,
    ...recallFinding(context).issues,
    ...named("主动", proactiveIssues(context)),
    ...named("接应用办事", errandIssues(context)),
    ...named("后台的活", jobIssues(context)),
    ...(speed.length ? [] : changesFinding(context).issues),
  ];
  return [
    ...all.filter((issue) => issue.level === "bad"),
    ...all.filter((issue) => issue.level === "look"),
  ];
}

function issueRow(issue: Issue): DeveloperRow {
  return row({
    title: issue.title,
    value: issue.value || null,
    valueTone: issue.level === "bad" ? "red" : "ink",
    detail: issue.detail,
    open: issue.open,
  });
}

function speedTile(context: ScreenContext, list: readonly Slot[]): Tile {
  const runs = runsAcross(context);
  const target = context.judgement.fastSharePermille / 1000;
  const now = fastTally(context, runsIn(context));
  const then = fastTally(
    context,
    runs.filter((run) => Date.parse(run.createdAt) < context.from),
  );
  const share = (tally: { hits: number; total: number }) =>
    tally.total ? tally.hits / tally.total : null;
  const compared = {
    better: "变快了",
    worse: "变慢了",
    same: "看不出变化",
    unsure: "轮数还不够比",
  }[compareShares(then, now, context.judgement)];
  return {
    title: "快不快",
    value: percent(share(now)),
    valueTone: "ink",
    suffix: null,
    caption: then.total ? `${earlierRange(context)} ${percent(share(then))}，${compared}` : null,
    chart: {
      style: "line",
      values: list.map((slot) =>
        share(
          fastTally(
            context,
            runs.filter((run) => within(run.createdAt, slot.start, slot.end)),
          ),
        ),
      ),
      earlier: list.filter((slot) => slot.earlier).length,
      minimum: 0,
      maximum: 1,
      target,
      swatch: "first",
      spoken: `每天 ${context.judgement.fastAnswerSeconds} 秒内开口的占比`,
    },
    open: { screen: "ttft", target: null },
  };
}

function columnTile(
  list: readonly Slot[],
  value: (slot: Slot) => number,
  swatch: "first" | "fail",
  spoken: string,
): Tile["chart"] {
  const values = list.map(value);
  return {
    style: "columns",
    values,
    earlier: list.filter((slot) => slot.earlier).length,
    minimum: 0,
    maximum: Math.max(...values, 0) || 1,
    target: null,
    swatch,
    spoken,
  };
}

function moneyTile(context: ScreenContext, list: readonly Slot[]): Tile {
  const now = spendIn(context, context.from, context.to);
  const then = context.earlier
    ? spendIn(context, context.from - (context.to - context.from), context.from)
    : null;
  return {
    title: "花费",
    value: dollars(now),
    valueTone: "ink",
    suffix: null,
    caption:
      then === null
        ? null
        : `比${earlierRange(context)}${now >= then ? "多" : "少"} ${dollars(Math.abs(now - then))}`,
    chart: columnTile(
      list,
      (slot) => spendIn(context, slot.start, slot.end),
      "first",
      "每天花了多少",
    ),
    open: { screen: "money", target: null },
  };
}

function failedTile(context: ScreenContext, list: readonly Slot[]): Tile {
  const count = failedCount(context);
  const all = runsAcross(context).filter((run) => run.status === "failed");
  const before = context.earlier ? `${earlierRange(context)}失败过 ${all.length - count} 轮` : null;
  return {
    title: "出错",
    value: String(count),
    valueTone: count ? "red" : "ink",
    suffix: "轮",
    caption: before,
    chart: columnTile(
      list,
      (slot) => all.filter((run) => within(run.createdAt, slot.start, slot.end)).length,
      "fail",
      "每天失败几轮",
    ),
    open: { screen: "failed", target: null },
  };
}

function recallTile(context: ScreenContext): Tile {
  const score = recallScore(context);
  const same = score
    ? score.rounds.length - 1 - score.rounds.findLastIndex((right) => right !== score.rounds.at(-1))
    : 0;
  return {
    title: "记忆找得对不对",
    value: score ? String(score.right) : "—",
    valueTone: "ink",
    suffix: score ? `/ ${score.total}` : null,
    caption: score ? (same > 1 ? `最近 ${same} 次考试都一样` : "刚变过") : "还没有成绩",
    chart:
      score && score.rounds.length > 1
        ? {
            style: "line",
            values: score.rounds.slice(-400),
            earlier: 0,
            minimum: Math.min(Math.floor(score.total / 2), ...score.rounds),
            maximum: Math.max(1, score.total),
            target: null,
            swatch: "first",
            spoken: "每次考试答对几道",
          }
        : null,
    open: { screen: "recall", target: null },
  };
}

function latestRows(context: ScreenContext): DeveloperRow[] {
  const latest = latestRuns(context, LATEST_ROUNDS);
  const sent = latest
    .map((run) => ({
      run,
      size: Math.max(
        0,
        ...context.facts.calls
          .filter((call) => call.runId === run.id && call.purpose === "chat")
          .map((call) => call.inputTokens),
      ),
    }))
    .find(({ size }) => size > 0);
  const target = sent ? sentTarget(sent.run.id) : null;
  return [
    ...(sent && target
      ? [
          row({
            title: "发给模型的内容",
            icon: "document",
            value: tokens(sent.size),
            detail: "最近一轮的全文，单位是 token",
            open: { screen: "run", target },
          }),
        ]
      : []),
    ...latest.map((run) => runRow(context, run)),
    row({
      title: "全部轮次",
      icon: "list",
      value: String(runsIn(context).length),
      open: { screen: "runs", target: null },
    }),
    ...endingsRows(context),
  ];
}

function memoryRows(context: ScreenContext): DeveloperRow[] {
  const undone = context.facts.usage.undoneMemoryBatches.filter((batch) =>
    within(batch.undoneAt, context.from, context.to),
  );
  const last = undone.findLast((batch) => batch.runId !== null);
  return undone.length
    ? [
        row({
          title: "你撤回的记忆改动",
          value: `${undone.length} 批`,
          open: last?.runId ? { screen: "run", target: last.runId } : null,
        }),
      ]
    : [];
}

export function homeScreen(context: ScreenContext): DeveloperBlock[] {
  const issues = issuesOf(context);
  const list = slots(context);
  const { looked, spoke } = proactiveCounts(context);
  const jobs = jobsCount(context);
  const change = changesFinding(context);
  const health = healthFinding(context);
  return [
    verdict({
      judgement: issues.some((issue) => issue.level === "bad")
        ? "bad"
        : issues.length
          ? "unsure"
          : runsIn(context).length
            ? "good"
            : "unsure",
      title: issues.length
        ? `${issues.length} 件要看`
        : runsIn(context).length
          ? "都正常，没有要看的"
          : `还看不出来：${thisRange(context)}一轮都没有`,
      detail: issues.length ? thisRange(context) : null,
    }),
    ...(issues.length ? [{ kind: "card" as const, rows: issues.map(issueRow) }] : []),
    {
      kind: "tiles",
      tiles: [
        speedTile(context, list),
        moneyTile(context, list),
        failedTile(context, list),
        recallTile(context),
      ],
    },
    ...section("每一轮", latestRows(context)),
    ...section("替你做的事", [
      row({
        title: "主动",
        icon: "bolt",
        value: `开口 ${spoke} 次`,
        detail: `看了 ${looked} 件事`,
        open: { screen: "proactive", target: null },
      }),
      row({
        title: "接应用办事",
        icon: "done",
        value: `办成 ${errandsDone(context)} 件`,
        detail: `近 ${Math.round((context.to - context.actionsFrom) / DAY_MS)} 天`,
        open: { screen: "errands", target: null },
      }),
      row({
        title: "后台的活",
        icon: "list",
        value: jobs ? `${jobs} 件` : "没有",
        open: { screen: "jobs", target: null },
      }),
      ...memoryRows(context),
    ]),
    {
      kind: "card",
      rows: [
        row({
          title: "改动有没有让它变差",
          icon: "history",
          detail: change.title,
          detailTone: change.judgement === "bad" ? "red" : "sub",
          open: { screen: "changes", target: null },
        }),
        row({
          title: "App、服务器、模型服务",
          icon: "server",
          value: health.judgement === "good" ? "正常" : `${health.issues.length} 样有问题`,
          valueTone: health.judgement === "good" ? "ink" : "red",
          open: { screen: "machine", target: null },
        }),
      ],
    },
  ];
}
