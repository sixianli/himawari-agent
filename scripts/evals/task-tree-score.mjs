import { createHash } from "node:crypto";
import path from "node:path";

export const TASK_TREE_SUMMARY_SCHEMA = "himawari-task-tree-summary.v1";
export const EVAL_RESULT_SCHEMA = "himawari-eval-result.v1";
export const TASK_TREE_KINDS = [
  "should_split",
  "should_not_split",
  "only_known_after_doing",
  "stop_together",
  "change_midway",
];
export const WORKLOAD_KINDS = ["parallel_lookups"];
export const DEFAULT_METRIC = "拆任务判对率";
const EXPECT_KEYS = [
  "minOpened",
  "maxOpened",
  "minToolCallsBeforeSplit",
  "maxOrphansAfterStop",
  "maxStoppedMs",
  "allStopped",
  "minStopped",
  "minReturned",
  "answerIncludesAny",
  "maxMainModelCalls",
  "minMainToolCalls",
  "judge",
];

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  );
}

export function questionSha256(question) {
  return createHash("sha256")
    .update(JSON.stringify(sorted(question)))
    .digest("hex");
}

export function metricName(dataset) {
  return dataset?.metric ?? DEFAULT_METRIC;
}

export function datasetProblems(dataset) {
  const problems = [];
  if (
    dataset?.metric !== undefined &&
    (typeof dataset.metric !== "string" || dataset.metric.trim() === "")
  )
    problems.push("metric 要是一个非空的名字");
  const seen = new Set();
  for (const question of dataset?.questions ?? []) {
    if (typeof question.id !== "string" || question.id === "") problems.push("题没有 id");
    else if (seen.has(question.id)) problems.push(`${question.id} 重复`);
    seen.add(question.id);
    if (!TASK_TREE_KINDS.includes(question.kind) && !WORKLOAD_KINDS.includes(question.kind))
      problems.push(`${question.id} 的 kind 不认识`);
    if (typeof question.message !== "string" || question.message.trim() === "")
      problems.push(`${question.id} 没有题面`);
    const keys = Object.keys(question.expect ?? {});
    if (keys.length === 0) problems.push(`${question.id} 没有 expect`);
    for (const key of keys)
      if (!EXPECT_KEYS.includes(key)) problems.push(`${question.id} 的 expect 有不认识的 ${key}`);
    const judge = question.expect?.judge;
    if (
      judge !== undefined &&
      (!Array.isArray(judge) ||
        judge.length === 0 ||
        judge.some((rule) => typeof rule !== "string" || rule.trim() === ""))
    )
      problems.push(`${question.id} 的 expect.judge 要是裁判规则编号的列表`);
    if ((question.kind === "stop_together") !== (question.stop !== undefined))
      problems.push(`${question.id} 只有“一起停”的题写 stop`);
    if ((question.kind === "change_midway") !== (question.followUps !== undefined))
      problems.push(`${question.id} 只有“中途改主意”的题写 followUps`);
    for (const followUp of question.followUps ?? [])
      if (typeof followUp?.say !== "string" || followUp.say.trim() === "")
        problems.push(`${question.id} 的 followUps 每条都要有 say`);
    for (const file of question.files ?? [])
      if (
        typeof file?.path !== "string" ||
        file.path === "" ||
        path.isAbsolute(file.path) ||
        file.path.split(/[\\/]/u).includes("..") ||
        typeof file.content !== "string"
      )
        problems.push(`${question.id} 的 files 要写工作区里的相对路径和内容`);
  }
  if (seen.size === 0) problems.push("没有题");
  return problems;
}

function countStatus(summary, status) {
  return summary.subthreads.filter((row) => row.status === status).length;
}

export function scoreQuestion(question, summary, answers = []) {
  const reasons = [];
  if (summary?.schema !== TASK_TREE_SUMMARY_SCHEMA)
    return { ok: false, reasons: [`汇总不是 ${TASK_TREE_SUMMARY_SCHEMA}`] };
  const expect = question.expect;
  if (expect.minOpened !== undefined && summary.opened < expect.minOpened)
    reasons.push(`开了 ${summary.opened} 个子线程，至少该开 ${expect.minOpened} 个`);
  if (expect.maxOpened !== undefined && summary.opened > expect.maxOpened)
    reasons.push(`开了 ${summary.opened} 个子线程，最多该开 ${expect.maxOpened} 个`);
  if (
    expect.minToolCallsBeforeSplit !== undefined &&
    summary.beforeFirstSplit !== null &&
    summary.beforeFirstSplit.toolCalls < expect.minToolCallsBeforeSplit
  )
    reasons.push(
      `没先看情况就拆了：拆之前只调了 ${summary.beforeFirstSplit.toolCalls} 次工具，至少该 ${expect.minToolCallsBeforeSplit} 次`,
    );
  if (expect.maxOrphansAfterStop !== undefined) {
    if (summary.stop === null) reasons.push("叫停之后汇总里没有停下的记录");
    else {
      if (summary.stop.orphans > expect.maxOrphansAfterStop)
        reasons.push(`叫停后还有 ${summary.stop.orphans} 个游离子线程`);
      if (expect.maxStoppedMs !== undefined && summary.stop.stoppedMs > expect.maxStoppedMs)
        reasons.push(`停下用了 ${summary.stop.stoppedMs} 毫秒，超过 ${expect.maxStoppedMs}`);
    }
  }
  if (expect.allStopped && summary.subthreads.some((row) => row.status === "open"))
    reasons.push("叫停后还有子线程开着");
  if (expect.minStopped !== undefined && countStatus(summary, "stopped") < expect.minStopped)
    reasons.push(
      `停下的子线程 ${countStatus(summary, "stopped")} 个，至少该 ${expect.minStopped} 个`,
    );
  if (expect.minReturned !== undefined && countStatus(summary, "returned") < expect.minReturned)
    reasons.push(
      `交回结果的子线程 ${countStatus(summary, "returned")} 个，至少该 ${expect.minReturned} 个`,
    );
  if (expect.maxMainModelCalls !== undefined && summary.main.modelCalls > expect.maxMainModelCalls)
    reasons.push(
      `主对话调了 ${summary.main.modelCalls} 次模型，最多该 ${expect.maxMainModelCalls} 次：互不依赖的查询没有一次发出或没交给子线程`,
    );
  if (expect.minMainToolCalls !== undefined && summary.main.toolCalls < expect.minMainToolCalls)
    reasons.push(
      `主对话只调了 ${summary.main.toolCalls} 次工具，至少该 ${expect.minMainToolCalls} 次`,
    );
  const answer = answers.join("\n");
  for (const group of expect.answerIncludesAny ?? [])
    if (!group.some((needle) => answer.includes(needle)))
      reasons.push(`回答里没有 ${group.join(" 或 ")}`);
  return { ok: reasons.length === 0, reasons };
}

export function settleState({ unfinishedRuns, awaitingApprovalRuns, pendingInbox }) {
  if (pendingInbox > 0) return "busy";
  if (unfinishedRuns === 0) return "quiet";
  return unfinishedRuns === awaitingApprovalRuns ? "waiting_owner" : "busy";
}

export function scoreTrial(question, summary, ending, answers = []) {
  const { ok, reasons } = scoreQuestion(question, summary, answers);
  const notes = [...reasons];
  if (ending === "timeout") notes.push("没在时限内跑完");
  if (ending === "waiting_owner") notes.push("停在等主人批准，按已停下记");
  return {
    ok: ok && ending !== "timeout",
    reasons: notes,
    waitingOwner: ending === "waiting_owner",
  };
}

export function scoreRound(questions, summaries, metric = DEFAULT_METRIC) {
  const results = questions.map((question) => {
    const { ok, reasons } = scoreQuestion(question, summaries.get(question.id));
    return { id: question.id, sha256: questionSha256(question), ok, reasons };
  });
  const passed = results.filter((result) => result.ok).length;
  return {
    result: {
      schema: EVAL_RESULT_SCHEMA,
      metric: {
        name: metric,
        value: results.length === 0 ? 0 : passed / results.length,
        higherIsBetter: true,
      },
      questions: results.map(({ id, sha256, ok }) => ({ id, sha256, ok })),
    },
    reasons: Object.fromEntries(
      results.filter((result) => !result.ok).map((result) => [result.id, result.reasons]),
    ),
  };
}
