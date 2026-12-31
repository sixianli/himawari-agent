import { isDeepStrictEqual } from "node:util";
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

const CALLED_HERE = "./.github/workflows/";

function jobsOf(workflows, file, called = []) {
  return Object.entries(parse(workflows[file] ?? "")?.jobs ?? {}).flatMap(([id, job]) => {
    const callee = job.uses?.startsWith(CALLED_HERE) && job.uses.slice(CALLED_HERE.length);
    if (!callee || called.includes(callee) || !(callee in workflows)) return [{ id, job }];
    if (neverOnPullRequests(job)) return [];
    return jobsOf(workflows, callee, [...called, file]).map((inner) => ({
      id: `${id} / ${inner.id}`,
      job: inner.job,
    }));
  });
}

export function preMergeJobs(workflows) {
  return Object.entries(workflows).flatMap(([file, source]) => {
    const { on } = parse(source) ?? {};
    const triggers = typeof on === "string" ? { [on]: null } : (on ?? {});
    if (!("pull_request" in triggers) || labelledOnly(triggers.pull_request)) return [];
    return jobsOf(workflows, file)
      .filter(({ job }) => !neverOnPullRequests(job))
      .map(({ id, job }) => ({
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

const SLOWEST_BYTES_PER_SECOND = 100 * 1024;
const LONGEST_STALL_SECONDS = 60;
const CHANGED_ONLY_WITH_ANDYS_CONSENT = "eval-integrity.yml";

export function checkoutStallProblems(workflows) {
  const files = Object.keys(workflows).filter(
    (file) =>
      file !== CHANGED_ONLY_WITH_ANDYS_CONSENT &&
      Object.values(parse(workflows[file]).jobs ?? {}).some(({ steps = [] }) =>
        steps.some(({ uses }) => uses?.startsWith("actions/checkout@")),
      ),
  );
  return files.filter((file) => {
    const { env = {} } = parse(workflows[file]);
    const seconds = Number(env.GIT_HTTP_LOW_SPEED_TIME);
    return !(
      Number(env.GIT_HTTP_LOW_SPEED_LIMIT) >= SLOWEST_BYTES_PER_SECOND &&
      seconds > 0 &&
      seconds <= LONGEST_STALL_SECONDS
    );
  });
}

export function validateCheckoutStalls(workflows) {
  const files = checkoutStallProblems(workflows);
  if (files.length > 0)
    throw new Error(
      `CHECKOUT_CAN_STALL 下载代码卡住时没人断开，会一直等到作业时限（事故 I-261225-utz5）：${files.join("、")}。在工作流顶层的 env 里写 GIT_HTTP_LOW_SPEED_LIMIT: ${SLOWEST_BYTES_PER_SECOND} 和 GIT_HTTP_LOW_SPEED_TIME: ${LONGEST_STALL_SECONDS}，git 会断开，actions/checkout 自己重试`,
    );
}

const EVERY_MERGE_WAITS_FOR = [
  "merge-queue.yml",
  "ci.yml",
  "deploy-rehearsal.yml",
  "release-package.yml",
  "deploy-production.yml",
  "testflight.yml",
  "apple.yml",
];
const LONGEST_CHECKOUT_MINUTES = 5;
const RETRIED_CHECKOUT = "checkout";
const ONLY_AFTER_A_FAILED_CHECKOUT = `\${{ steps.${RETRIED_CHECKOUT}.outcome == 'failure' }}`;

const isCheckout = ({ uses }) => Boolean(uses?.startsWith("actions/checkout@"));
const isShort = (step) =>
  step["timeout-minutes"] > 0 && step["timeout-minutes"] <= LONGEST_CHECKOUT_MINUTES;

export function isRetriedCheckout(steps, index) {
  const [first, second] = [steps[index], steps[index + 1]];
  return (
    isCheckout(first) &&
    first.id === RETRIED_CHECKOUT &&
    first["continue-on-error"] === true &&
    isShort(first) &&
    second?.uses === first.uses &&
    second.if === ONLY_AFTER_A_FAILED_CHECKOUT &&
    second["continue-on-error"] === undefined &&
    isShort(second) &&
    isDeepStrictEqual(second.with, first.with)
  );
}

export const checkoutRetryProblems = (workflows) =>
  EVERY_MERGE_WAITS_FOR.flatMap((file) =>
    Object.entries(parse(workflows[file]).jobs).flatMap(([id, { steps = [] }]) =>
      steps.some(
        (step, index) =>
          isCheckout(step) &&
          !isRetriedCheckout(steps, index) &&
          !(index > 0 && isRetriedCheckout(steps, index - 1)),
      )
        ? [`${file} 的 ${id}`]
        : [],
    ),
  );

export function validateCheckoutRetries(workflows) {
  const jobs = checkoutRetryProblems(workflows);
  if (jobs.length > 0)
    throw new Error(
      `CHECKOUT_NOT_RETRIED 合并、上线、出包都要等这些作业，下载代码卡住就一直等到作业时限（事故 I-261225-utz5）：${jobs.join("、")}。照 ci.yml 里的写法：第一次 id 叫 ${RETRIED_CHECKOUT}、限 3 分钟、失败不算红；紧跟着同样参数的第二次，只在第一次失败时跑，再失败就红`,
    );
}
