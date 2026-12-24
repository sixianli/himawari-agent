import { parse } from "yaml";
import { LIMIT_WAIT_VARIABLE } from "../github-reader.mjs";

const PULL_REQUEST_CHECKS = "PR 或候选上的作业";
const labelledOnly = (trigger) =>
  Array.isArray(trigger?.types) && trigger.types.every((type) => type === "labeled");

function conjuncts(condition) {
  const text = String(condition ?? "")
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/u, "$1");
  const parts = [];
  let depth = 0;
  let part = "";
  for (let index = 0; index < text.length; index += 1) {
    if (depth === 0 && text.startsWith("||", index)) return [];
    if (depth === 0 && text.startsWith("&&", index)) {
      parts.push(part.trim());
      part = "";
      index += 1;
      continue;
    }
    if (text[index] === "(") depth += 1;
    if (text[index] === ")") depth -= 1;
    part += text[index];
  }
  return [...parts, part.trim()];
}

export const limitWaitMinutes = (job) =>
  Math.max(
    0,
    ...[job, ...(job.steps ?? [])].map(({ env }) => Number(env?.[LIMIT_WAIT_VARIABLE] ?? 0)),
  );

export function neverOnPullRequests(job) {
  return conjuncts(job.if).some((part) => {
    const [, operator, event] = /^github\.event_name\s*(==|!=)\s*'([a-z_]+)'$/u.exec(part) ?? [];
    return operator === "==" ? event !== "pull_request" : event === "pull_request";
  });
}

export function preMergeJobs(workflows) {
  return Object.entries(workflows).flatMap(([file, source]) => {
    const { on, jobs } = parse(source) ?? {};
    const triggers = typeof on === "string" ? { [on]: null } : (on ?? {});
    if (!("pull_request" in triggers) || labelledOnly(triggers.pull_request)) return [];
    return Object.entries(jobs ?? {})
      .filter(([, job]) => !neverOnPullRequests(job))
      .map(([id, job]) => ({
        file,
        id,
        minutes: job["timeout-minutes"],
        waits: limitWaitMinutes(job),
        machine: String(job["runs-on"]).startsWith("macos") ? "mac" : "linux",
      }));
  });
}

export function jobBudgetProblems(workflows, { linux, mac, longer = [] }) {
  const jobs = preMergeJobs(workflows);
  const limits = { linux, mac };
  const problems = [];
  for (const { file, id, minutes, waits, machine } of jobs) {
    const exception = longer.find((entry) => entry.workflow === file && entry.job === id);
    const limit = (exception?.minutes ?? limits[machine]) + waits;
    if (Number.isInteger(minutes) && minutes > 0 && minutes <= limit) continue;
    problems.push(
      `${file} 的 ${id} ${minutes === undefined ? "没写 timeout-minutes" : `最多能跑 ${minutes} 分钟`}，${PULL_REQUEST_CHECKS}最多 ${limit} 分钟（${machine === "mac" ? "Mac" : "Linux"}${waits > 0 ? `，其中 ${waits} 分钟是等 GitHub 恢复读取次数` : ""}）`,
    );
  }
  for (const { workflow, job, minutes } of longer) {
    const found = jobs.find((entry) => entry.file === workflow && entry.id === job);
    if (!found) problems.push(`登记的例外 ${workflow} 的 ${job} 已经不在 PR 上跑，把这一条删掉`);
    else if (minutes <= limits[found.machine])
      problems.push(`登记的例外 ${workflow} 的 ${job} 没有超过上限，把这一条删掉`);
  }
  return problems;
}

export function validateJobBudgets(workflows, budgets) {
  const problems = jobBudgetProblems(workflows, budgets);
  if (problems.length > 0)
    throw new Error(
      `PRE_MERGE_JOB_OVER_BUDGET 合并前每个作业的时间有上限，超了就拆开并行，或者挪到合并后的测试里，不要把上限调大（ADR 0373 决定 6）\n${problems.join("\n")}`,
    );
}
