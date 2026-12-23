import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { isCapacityCancel } from "../check-incident-runs.mjs";
import { isNightly, jobMatches } from "./main-green.mjs";

export const SUITE_WORKFLOW = "main-iphone.yml";
export const MAC_RELEASE_WORKFLOW = "mac-release.yml";
export const TESTFLIGHT_WORKFLOW = "testflight.yml";
export const WATCHED_WORKFLOWS = [
  "apple.yml",
  "apple-screens.yml",
  MAC_RELEASE_WORKFLOW,
  SUITE_WORKFLOW,
  "send-bench.yml",
  TESTFLIGHT_WORKFLOW,
];
export const MAX_ATTEMPTS = 13;
const RETRYABLE_CONCLUSIONS = new Set(["cancelled", "failure"]);
export const LOOK_BACK_MS = 24 * 3600 * 1000;

export function ghApi(method, endpoint) {
  const out = execFileSync("gh", ["api", "-X", method, endpoint], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.trim() ? JSON.parse(out) : {};
}

export const SUITE_MAC_JOBS = [
  "main-iphone/build",
  "main-iphone/part",
  "main-iphone/rerun",
  "main-iphone/locate",
];
const suiteOrder = (name) => SUITE_MAC_JOBS.findIndex((prefix) => jobMatches(name, prefix));

export async function jobsOf({ repo, runId, api = ghApi, attempts = "latest" }) {
  const { jobs = [] } = await api(
    "GET",
    `repos/${repo}/actions/runs/${runId}/jobs?filter=${attempts}&per_page=100`,
  );
  return jobs;
}

export const SUITE_PLAN_JOB = "main-iphone/plan";
const TURN_JOBS = {
  [SUITE_WORKFLOW]: SUITE_PLAN_JOB,
  [MAC_RELEASE_WORKFLOW]: "mac-release/publish",
};
export async function tookTheTurn({ repo, runId, api = ghApi, turnJob = SUITE_PLAN_JOB }) {
  const jobs = await jobsOf({ repo, runId, api, attempts: "all" });
  return jobs.some(({ name, conclusion }) => name === turnJob && conclusion !== "skipped");
}

async function unsuccessfulJobs({ repo, runId, api }) {
  const jobs = await jobsOf({ repo, runId, api });
  const detailed = [];
  for (const job of jobs.filter(({ conclusion }) => conclusion)) {
    if (["success", "skipped"].includes(job.conclusion)) continue;
    const annotations =
      job.conclusion === "cancelled"
        ? await api("GET", `repos/${repo}/check-runs/${job.id}/annotations`)
        : [];
    detailed.push({
      id: job.id,
      name: job.name,
      conclusion: job.conclusion,
      annotations: (Array.isArray(annotations) ? annotations : []).map((annotation) => ({
        message: annotation.message ?? "",
      })),
    });
  }
  return detailed;
}

export async function jobsWithoutMachine({ repo, runId, api = ghApi }) {
  const jobs = await unsuccessfulJobs({ repo, runId, api });
  return jobs.filter((job) => isCapacityCancel([job]));
}

export async function retryFor({ repo, workflow, run, api }) {
  const jobs = await unsuccessfulJobs({ repo, runId: run.id, api });
  if (isCapacityCancel(jobs)) return { action: "rerun" };
  if (workflow !== SUITE_WORKFLOW) return null;
  if (jobs.some((job) => suiteOrder(job.name) < 0)) return null;
  const [first] = jobs
    .filter((job) => isCapacityCancel([job]))
    .sort((a, b) => suiteOrder(a.name) - suiteOrder(b.name));
  return first ? { action: "rerun-job", job: first.id } : null;
}

async function supersededBy({ repo, workflow, run, api }) {
  const turnJob = TURN_JOBS[workflow];
  const sameEvent = turnJob ? "" : `event=${run.event}&`;
  const { workflow_runs: siblings = [] } = await api(
    "GET",
    `repos/${repo}/actions/workflows/${workflow}/runs?${sameEvent}branch=${encodeURIComponent(run.head_branch)}&per_page=30`,
  );
  const later = siblings.filter(
    (other) =>
      other.run_number > run.run_number && (turnJob || isNightly(other) === isNightly(run)),
  );
  for (const other of later) {
    if (!turnJob) return other;
    if (await tookTheTurn({ repo, runId: other.id, api, turnJob })) return other;
  }
  return null;
}

export async function decide({ repo, workflow, run, api = ghApi }) {
  if (run.status !== "completed" || !RETRYABLE_CONCLUSIONS.has(run.conclusion))
    return { action: "none", why: `run=${run.status}/${run.conclusion}` };
  if (run.run_attempt >= MAX_ATTEMPTS) return { action: "none", why: "attempts-exhausted" };
  const retry = await retryFor({ repo, workflow, run, api });
  if (!retry) return { action: "none", why: "not-a-capacity-cancel" };
  if (
    workflow === MAC_RELEASE_WORKFLOW &&
    !(await tookTheTurn({ repo, runId: run.id, api, turnJob: TURN_JOBS[workflow] }))
  )
    return { action: "none", why: "not-the-turn-job" };
  const newer = await supersededBy({ repo, workflow, run, api });
  if (newer) return { action: "none", why: `superseded-by=${newer.id}` };
  if (run.event === "pull_request") {
    const number = run.pull_requests?.[0]?.number;
    if (!number) return { action: "none", why: "no-pull-request" };
    const live = await api("GET", `repos/${repo}/pulls/${number}`);
    if (live.state !== "open") return { action: "none", why: "pull-request-closed" };
    if (live.draft) return { action: "none", why: "pull-request-draft" };
    if (live.head?.sha !== run.head_sha) return { action: "none", why: "not-the-current-head" };
  }
  return { ...retry, run: run.id, attempt: run.run_attempt };
}

export async function applyDecision({ repo, run, decision, api = ghApi }) {
  if (decision.action !== "none") {
    await api(
      "POST",
      decision.action === "rerun-job"
        ? `repos/${repo}/actions/jobs/${decision.job}/rerun`
        : `repos/${repo}/actions/runs/${decision.run}/rerun-failed-jobs`,
    );
    return `CAPACITY_RETRY run=${decision.run} attempt=${decision.attempt}->${decision.attempt + 1}`;
  }
  return `CAPACITY_RETRY_SKIP run=${run.id} ${decision.why}`;
}

export async function scan({ repo, now = Date.now(), api = ghApi } = {}) {
  const lines = [];
  for (const workflow of WATCHED_WORKFLOWS) {
    const { workflow_runs: runs = [] } = await api(
      "GET",
      `repos/${repo}/actions/workflows/${workflow}/runs?status=completed&per_page=50`,
    );
    for (const run of runs) {
      if (!RETRYABLE_CONCLUSIONS.has(run.conclusion)) continue;
      if (now - Date.parse(run.created_at) > LOOK_BACK_MS) continue;
      try {
        const decision = await decide({ repo, workflow, run, api });
        if (decision.action !== "none" || decision.why !== "not-a-capacity-cancel")
          lines.push(await applyDecision({ repo, run, decision, api }));
      } catch (error) {
        lines.push(
          `::warning::CAPACITY_RETRY_FAILED run=${run.id} ${String(error.message ?? error).split("\n")[0]}`,
        );
      }
    }
  }
  return lines;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const lines = await scan({ repo: process.env.GITHUB_REPOSITORY });
  process.stdout.write(`${lines.join("\n")}${lines.length ? "\n" : ""}CAPACITY_RETRY_SCANNED\n`);
}
