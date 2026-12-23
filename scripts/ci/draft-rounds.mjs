import { parse } from "yaml";
import { githubExpression } from "./contracts.mjs";

const DRAFT_CONDITION = /github\.event\.pull_request\.draft/u;
export const DRAFT_GROUP = githubExpression(
  "github.event.pull_request.draft == true && 'draft' || 'ready'",
);

const RUNS_AFTER_CANCEL = /(?<![\w.])always\(\)/u;

const replacedByNewerPush = (workflows) =>
  Object.entries(workflows)
    .map(([name, source]) => [name, parse(source)])
    .filter(([, workflow]) => workflow?.on?.pull_request !== undefined)
    .filter(([, workflow]) => Boolean(workflow.concurrency?.["cancel-in-progress"]));

export function draftRoundProblems(workflows) {
  return replacedByNewerPush(workflows)
    .filter(([, workflow]) => DRAFT_CONDITION.test(JSON.stringify(workflow.jobs ?? {})))
    .filter(([, workflow]) => !String(workflow.concurrency.group).endsWith(DRAFT_GROUP))
    .map(
      ([name]) =>
        `${name} 草稿那一轮会跳过检查，却和准备合并那一轮在同一个并发组里：推送后马上标成准备合并时，后到的草稿运行会顶掉真正的检查。并发组末尾加上 -${DRAFT_GROUP}`,
    );
}

export function validateDraftRounds(workflows) {
  const problems = draftRoundProblems(workflows);
  if (problems.length > 0) throw new Error(`DRAFT_ROUND_CANCELS_READY\n${problems.join("\n")}`);
}

export function replacedRoundProblems(workflows) {
  return replacedByNewerPush(workflows).flatMap(([name, workflow]) =>
    Object.entries(workflow.jobs ?? {})
      .filter(([, job]) => RUNS_AFTER_CANCEL.test(String(job.if)))
      .map(
        ([id]) =>
          `${name} 的 ${id} 用了 always()：PR 推了新提交，旧那一轮被取消以后它照样排机器、跑完，新一轮要等它结束才开始。换成 !cancelled()，前面的作业失败或跳过时它照样会跑`,
      ),
  );
}

export function validateReplacedRounds(workflows) {
  const problems = replacedRoundProblems(workflows);
  if (problems.length > 0) throw new Error(`REPLACED_ROUND_KEEPS_RUNNING\n${problems.join("\n")}`);
}
