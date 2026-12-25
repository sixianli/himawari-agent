import type { OwnerSkillSource, SkillTrialState } from "@himawari-agent/application";
import type { DeveloperJobFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { causeOf } from "./causes.js";
import { heldUpRuns, runsIn, type ScreenContext, waitedForOthersMs, within } from "./context.js";
import { row, seconds, stamp } from "./format.js";
import { ACTIVE_RUN_STATUSES } from "./run-spans.js";
import { money } from "./runs.js";
import { type Finding, type Issue, section, thisRange, verdict } from "./say.js";

function halted(job: DeveloperJobFact): string | null {
  if (job.status === "failed") return "没做成";
  if (job.status !== "open") return null;
  if (job.waitingApproval) return "停住了：等你同意";
  if (job.overBudget) return "停住了：花到了上限";
  if (job.lastRunStatus === "failed") return "停住了：上一轮失败了";
  return job.stuck ? "停住了：没有进展" : null;
}

function working(job: DeveloperJobFact): boolean {
  return job.status === "open" && halted(job) === null;
}

function jobsBefore(context: ScreenContext): DeveloperJobFact[] {
  return context.facts.usage.jobs
    .filter((job) => Date.parse(job.createdAt) < context.to)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

function jobsShown(context: ScreenContext): DeveloperJobFact[] {
  return jobsBefore(context).filter(
    (job) => Date.parse(job.createdAt) >= context.from || job.status === "open",
  );
}

export function jobsCount(context: ScreenContext): number {
  return jobsShown(context).length;
}

function cutOffRuns(context: ScreenContext): number {
  return runsIn(context).filter((run) => causeOf(run.failureCode).cutOff).length;
}

export function jobIssues(context: ScreenContext): Issue[] {
  const stopped = jobsShown(context).filter((job) => halted(job) !== null);
  const cut = cutOffRuns(context);
  const [longest, ...others] = heldUpRuns(context);
  return [
    ...(stopped.length
      ? [
          {
            level: "bad" as const,
            title: "停在半路",
            value: `${stopped.length} 件`,
            detail: halted(stopped[0] as DeveloperJobFact),
            open: { screen: "jobs", target: null } as const,
          },
        ]
      : []),
    ...(cut
      ? [
          {
            level: "bad" as const,
            title: "一步卡住被打断",
            value: `${cut} 轮`,
            detail: null,
            open: { screen: "runs", target: "only:cutoff" } as const,
          },
        ]
      : []),
    ...(longest
      ? [
          {
            level: "bad" as const,
            title: "你的话等别的活等太久",
            value: `${others.length + 1} 句`,
            detail: `最久等了 ${seconds(waitedForOthersMs(longest))}，上限 ${context.judgement.waitedForOthersSeconds} 秒`,
            open: { screen: "runs", target: "only:waited" } as const,
          },
        ]
      : []),
  ];
}

export function jobsFinding(context: ScreenContext): Finding {
  const issues = jobIssues(context);
  const jobs = jobsShown(context);
  const active = jobs.filter(working).length;
  const last = context.facts.usage.lastJobAt;
  const worst = issues[0];
  if (worst)
    return {
      judgement: "bad",
      title:
        worst.open.screen === "jobs"
          ? `${jobs.length} 件里 ${worst.value}停在半路`
          : `${worst.title}：${worst.value}`,
      detail: worst.detail,
      issues,
    };
  if (jobs.length)
    return {
      judgement: "good",
      title: active ? `${jobs.length} 件，${active} 件正在做` : `${jobs.length} 件都结束了`,
      detail: "没有停在半路、卡住被打断的，你的话也没有等太久",
      issues,
    };
  if (last === null)
    return { judgement: "unsure", title: "还看不出来：还没有过后台的活", detail: null, issues };
  return {
    judgement: "good",
    title: `${thisRange(context)}没有，这是正常的`,
    detail: `没有一步卡住被打断，你的话也没有等太久。上一次是 ${stamp(Date.parse(last), context.timeZone)}`,
    issues,
  };
}

function jobRow(context: ScreenContext, job: DeveloperJobFact, longest: number): DeveloperRow {
  const stop = halted(job);
  const ended = job.status === "stopped" ? "停掉了" : job.status === "open" ? "正在做" : "做完";
  const active = job.lastRunStatus !== null && ACTIVE_RUN_STATUSES.has(job.lastRunStatus);
  return row({
    title: job.title ?? context.briefs.get(job.briefRef) ?? "没有标题的活",
    value: job.workedMs > 0 && !active ? seconds(job.workedMs) : null,
    detail: [
      stamp(Date.parse(job.createdAt), context.timeZone),
      stop ?? ended,
      ...(job.cutOffRuns ? [`${job.cutOffRuns} 次卡住被打断`] : []),
      money(job.costMicros),
    ].join(" · "),
    detailTone: stop ? "red" : "sub",
    bar:
      longest > 0
        ? { share: Math.min(1, job.workedMs / longest), swatch: stop ? "fail" : "first" }
        : null,
    open: job.lastRunId === null ? null : { screen: "run", target: job.lastRunId },
  });
}

const TRIAL_STATES: Readonly<Record<SkillTrialState, string>> = {
  running: "正在试",
  better: "更好，留下",
  not_better: "没有更好",
  not_needed: "不带也做得到",
  not_read: "该用时没想起",
  undecided: "没试出结果",
  stopped: "中途停了",
};

const TRIAL_SOURCES: Readonly<Record<OwnerSkillSource, string>> = {
  self_proposed: "自己沉淀的",
  owner_asked: "你要的",
  imported: "装来的",
};

function trialRows(context: ScreenContext): DeveloperRow[] {
  return context.facts.usage.skillTrials
    .filter(({ createdAt }) => within(createdAt, context.from, context.to))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map((trial) =>
      row({
        title: trial.name,
        value: TRIAL_STATES[trial.state],
        detail: [
          stamp(Date.parse(trial.createdAt), context.timeZone),
          TRIAL_SOURCES[trial.source],
          money(trial.spentMicros),
        ].join(" · "),
        open: trial.source === "imported" ? null : { screen: "run", target: trial.runId },
      }),
    );
}

export function jobsScreen(context: ScreenContext): DeveloperBlock[] {
  const jobs = jobsShown(context);
  const older = jobsBefore(context).filter((job) => !jobs.includes(job));
  const longest = Math.max(0, ...[...jobs, ...older].map((job) => job.workedMs));
  const cut = jobIssues(context).filter((issue) => issue.open.screen === "runs");
  return [
    verdict(jobsFinding(context)),
    ...section(
      thisRange(context),
      jobs.map((job) => jobRow(context, job, longest)),
    ),
    ...section(
      "更早的",
      older.map((job) => jobRow(context, job, longest)),
    ),
    ...section("试技能", trialRows(context)),
    ...section(
      "卡住或等太久的",
      cut.map((issue) =>
        row({ title: issue.title, value: issue.value, valueTone: "red", open: issue.open }),
      ),
    ),
  ];
}
