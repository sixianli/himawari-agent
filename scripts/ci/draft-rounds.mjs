import { parse } from "yaml";
import { githubExpression } from "./contracts.mjs";

const DRAFT_CONDITION = /github\.event\.pull_request\.draft/u;
export const DRAFT_GROUP = githubExpression(
  "github.event.pull_request.draft == true && 'draft' || 'ready'",
);

export function draftRoundProblems(workflows) {
  return Object.entries(workflows)
    .map(([name, source]) => [name, parse(source)])
    .filter(([, workflow]) => workflow?.on?.pull_request !== undefined && workflow.concurrency)
    .filter(([, workflow]) => DRAFT_CONDITION.test(JSON.stringify(workflow.jobs ?? {})))
    .filter(([, workflow]) => {
      const { group, "cancel-in-progress": cancels } =
        typeof workflow.concurrency === "string"
          ? { group: workflow.concurrency }
          : workflow.concurrency;
      return Boolean(cancels) && !String(group).endsWith(DRAFT_GROUP);
    })
    .map(
      ([name]) =>
        `${name} 草稿那一轮会跳过检查，却和准备合并那一轮在同一个并发组里：推送后马上标成准备合并时，后到的草稿运行会顶掉真正的检查。并发组末尾加上 -${DRAFT_GROUP}`,
    );
}

export function validateDraftRounds(workflows) {
  const problems = draftRoundProblems(workflows);
  if (problems.length > 0) throw new Error(`DRAFT_ROUND_CANCELS_READY\n${problems.join("\n")}`);
}
