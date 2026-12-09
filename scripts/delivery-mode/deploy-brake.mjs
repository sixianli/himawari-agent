import { appendFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const DEPLOY_JOB = "deploy/production";
export const DEPLOY_STEP = "让服务器自己出包、上线、读回验证（失败自动回滚）";
const ATTEMPTED = new Set(["success", "failure", "cancelled", "timed_out"]);
const PAGE_SIZE = 20;
const PAGES = 5;

async function getJson(api, token, route) {
  const response = await fetch(`${api}${route}`, {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!response.ok) throw new Error(`DEPLOY_BRAKE_UNAVAILABLE ${route} status=${response.status}`);
  return response.json();
}

export function attemptIn(jobs) {
  const job = (jobs ?? []).find((candidate) => candidate.name === DEPLOY_JOB);
  const step = (job?.steps ?? []).find((candidate) => candidate.name === DEPLOY_STEP);
  return step && ATTEMPTED.has(step.conclusion) ? step.conclusion : undefined;
}

export async function lastAttempt({ api, token, repository, workflow, currentRun }) {
  for (let page = 1; page <= PAGES; page += 1) {
    const query = new URLSearchParams({
      status: "completed",
      per_page: String(PAGE_SIZE),
      page: String(page),
    });
    const body = await getJson(
      api,
      token,
      `/repos/${repository}/actions/workflows/${workflow}/runs?${query}`,
    );
    const runs = body.workflow_runs ?? [];
    for (const run of runs) {
      if (String(run.id) === String(currentRun) || run.conclusion === "skipped") continue;
      const jobs = await getJson(api, token, `/repos/${repository}/actions/runs/${run.id}/jobs`);
      const conclusion = attemptIn(jobs.jobs);
      if (conclusion) return { id: String(run.id), url: run.html_url, conclusion };
    }
    if (runs.length < PAGE_SIZE) break;
  }
  return undefined;
}

export function decide(attempt) {
  if (!attempt || attempt.conclusion === "success")
    return {
      braked: false,
      line: `DEPLOY_BRAKE_OFF last=${attempt ? `${attempt.id} ${attempt.conclusion}` : "none"}`,
    };
  return {
    braked: true,
    line: `DEPLOY_BRAKE_ON last=${attempt.id} ${attempt.conclusion} ${attempt.url}: the last deploy attempt did not succeed, so this automatic deploy does not run; fix the cause and deploy once by hand (workflow_dispatch), and automatic deploys resume after that succeeds`,
  };
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY;
  const workflow = process.env.DEPLOY_WORKFLOW_FILE;
  if (!repository || !workflow)
    throw new Error(
      "DEPLOY_BRAKE_UNAVAILABLE GITHUB_REPOSITORY and DEPLOY_WORKFLOW_FILE are required",
    );
  const attempt = await lastAttempt({
    api: process.env.GITHUB_API_URL ?? "https://api.github.com",
    token: process.env.GITHUB_TOKEN,
    repository,
    workflow,
    currentRun: process.env.GITHUB_RUN_ID,
  });
  const decision = decide(attempt);
  console.log(decision.line);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `braked=${decision.braked}\n`);
  if (!decision.braked) return;
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `**自动上线已刹住，这次没有上线。**上一次上线（运行 ${attempt.id}，${attempt.conclusion}）没有成功。修好原因后手动上线一次，成功后自动上线恢复：${attempt.url}\n`,
    );
  console.log(
    `::error title=DEPLOY_BRAKED 自动上线已刹住，没有上线::上一次上线（运行 ${attempt.id}，${attempt.conclusion}）没有成功，这次合并的改动没有上生产。修好原因后手动上线一次（workflow_dispatch），成功后自动上线恢复：${attempt.url}`,
  );
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
