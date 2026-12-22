import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { isCapacityCancel } from "../check-incident-runs.mjs";
import { jobMatches } from "./main-green.mjs";

export const TESTFLIGHT_WORKFLOW = "testflight.yml";
export const SUITE_WORKFLOW = "main-iphone.yml";
export const WATCHED_WORKFLOWS = ["apple.yml", SUITE_WORKFLOW, TESTFLIGHT_WORKFLOW];
export const MAX_ATTEMPTS = 13;
const RETRYABLE_CONCLUSIONS = new Set(["cancelled", "failure"]);
export const LOOK_BACK_MS = 24 * 3600 * 1000;

function ghApi(method, endpoint) {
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

async function unsuccessfulJobs({ repo, runId, api }) {
  const { jobs = [] } = await api(
    "GET",
    `repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`,
  );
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

export async function decide({ repo, workflow, run, api = ghApi }) {
  if (run.status !== "completed" || !RETRYABLE_CONCLUSIONS.has(run.conclusion))
    return { action: "none", why: `run=${run.status}/${run.conclusion}` };
  if (run.run_attempt >= MAX_ATTEMPTS) return { action: "none", why: "attempts-exhausted" };
  const retriedEvents = ["pull_request", "push", "schedule"];
  if (workflow === TESTFLIGHT_WORKFLOW) retriedEvents.push("workflow_dispatch");
  if (!retriedEvents.includes(run.event)) return { action: "none", why: `event=${run.event}` };
  const retry = await retryFor({ repo, workflow, run, api });
  if (!retry) return { action: "none", why: "not-a-capacity-cancel" };
  const { workflow_runs: siblings = [] } = await api(
    "GET",
    `repos/${repo}/actions/workflows/${workflow}/runs?event=${run.event}&branch=${encodeURIComponent(run.head_branch)}&per_page=30`,
  );
  const newer = siblings.find((other) => other.run_number > run.run_number);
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
