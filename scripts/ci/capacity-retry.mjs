import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { isCapacityCancel } from "../check-incident-runs.mjs";
import { isNightly } from "./main-green.mjs";

export const SUITE_WORKFLOW = "main-iphone.yml";
export const MAC_RELEASE_WORKFLOW = "mac-release.yml";
export const TESTFLIGHT_WORKFLOW = "testflight.yml";
export const WATCHED_WORKFLOWS = [
  "apple.yml",
  "apple-screens.yml",
  MAC_RELEASE_WORKFLOW,
  "send-bench.yml",
  TESTFLIGHT_WORKFLOW,
  "voice-front-phone.yml",
];
export const MAX_ATTEMPTS = 13;
const RETRYABLE_CONCLUSIONS = new Set(["cancelled", "failure"]);
const LOOK_BACK_MS = 24 * 3600 * 1000;

export function ghApi(method, endpoint) {
  const out = execFileSync("gh", ["api", "-X", method, endpoint], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.trim() ? JSON.parse(out) : {};
}

export async function jobsOf({ repo, runId, api = ghApi, attempts = "latest" }) {
  const { jobs = [] } = await api(
    "GET",
    `repos/${repo}/actions/runs/${runId}/jobs?filter=${attempts}&per_page=100`,
  );
  return jobs;
}

const TURN_JOBS = { [MAC_RELEASE_WORKFLOW]: "mac-release/publish" };
async function tookTheTurn({ repo, runId, api, turnJob }) {
  const jobs = await jobsOf({ repo, runId, api, attempts: "all" });
  return jobs.some(({ name, conclusion }) => name === turnJob && conclusion !== "skipped");
}

const notSuccessful = (jobs) =>
  jobs.filter(({ conclusion }) => conclusion && !["success", "skipped"].includes(conclusion));

async function lostItsMachine({ repo, job, api }) {
  if (job.conclusion !== "cancelled") return false;
  const annotations = await api("GET", `repos/${repo}/check-runs/${job.id}/annotations`);
  return isCapacityCancel([
    {
      conclusion: job.conclusion,
      annotations: annotations.map(({ message }) => ({ message: message ?? "" })),
    },
  ]);
}

export async function jobsWithoutMachine({ repo, runId, api = ghApi }) {
  const lost = [];
  for (const job of notSuccessful(await jobsOf({ repo, runId, api })))
    if (await lostItsMachine({ repo, job, api })) lost.push(job);
  return lost;
}

async function onlyMachinesWereMissing({ repo, runId, api }) {
  const jobs = notSuccessful(await jobsOf({ repo, runId, api }));
  if (jobs.length === 0 || jobs.some(({ conclusion }) => conclusion !== "cancelled")) return false;
  for (const job of jobs) if (!(await lostItsMachine({ repo, job, api }))) return false;
  return true;
}

export function readOnce({ repo, api = ghApi }) {
  const runs = new Map();
  let pulls;
  const listPulls = async () => {
    const open = new Map();
    for (let page = 1; ; page += 1) {
      const listed = await api("GET", `repos/${repo}/pulls?state=open&per_page=100&page=${page}`);
      for (const pull of listed) open.set(pull.number, pull);
      if (listed.length < 100) return open;
    }
  };
  return {
    async runsOf(workflow) {
      if (!runs.has(workflow)) {
        const { workflow_runs: listed = [] } = await api(
          "GET",
          `repos/${repo}/actions/workflows/${workflow}/runs?per_page=100`,
        );
        runs.set(workflow, listed);
      }
      return runs.get(workflow);
    },
    openPulls() {
      pulls ??= listPulls();
      return pulls;
    },
  };
}

async function laterRuns({ workflow, run, seen }) {
  return (await seen.runsOf(workflow)).filter(
    (other) => other.head_branch === run.head_branch && other.run_number > run.run_number,
  );
}

async function supersededBy({ repo, workflow, run, api, seen }) {
  const later = await laterRuns({ workflow, run, seen });
  const turnJob = TURN_JOBS[workflow];
  if (!turnJob)
    return later.find((other) => other.event === run.event && isNightly(other) === isNightly(run));
  for (const other of later)
    if (await tookTheTurn({ repo, runId: other.id, api, turnJob })) return other;
  return undefined;
}

async function pullRequestMovedOn({ run, seen }) {
  if (run.event !== "pull_request") return null;
  const number = run.pull_requests?.[0]?.number;
  if (!number) return "no-pull-request";
  const live = (await seen.openPulls()).get(number);
  if (!live) return "pull-request-closed";
  if (live.draft) return "pull-request-draft";
  return live.head.sha === run.head_sha ? null : "not-the-current-head";
}

async function branchMoved({ repo, run, api }) {
  if (run.head_branch === "main") return false;
  const refs = await api(
    "GET",
    `repos/${repo}/git/matching-refs/heads/${encodeURIComponent(run.head_branch)}`,
  );
  const now = refs.find(({ ref }) => ref === `refs/heads/${run.head_branch}`);
  return now?.object.sha !== run.head_sha;
}

export async function decide({ repo, workflow, run, api = ghApi, seen = readOnce({ repo, api }) }) {
  const none = (why) => ({ action: "none", why });
  if (run.status !== "completed" || !RETRYABLE_CONCLUSIONS.has(run.conclusion))
    return none(`run=${run.status}/${run.conclusion}`);
  if (run.run_attempt >= MAX_ATTEMPTS) return none("attempts-exhausted");
  const turnJob = TURN_JOBS[workflow];
  const newer = turnJob ? undefined : await supersededBy({ repo, workflow, run, api, seen });
  if (newer) return none(`superseded-by=${newer.id}`);
  const moved = await pullRequestMovedOn({ run, seen });
  if (moved) return none(moved);
  if (!(await onlyMachinesWereMissing({ repo, runId: run.id, api })))
    return none("not-a-capacity-cancel");
  if (turnJob) {
    if (!(await tookTheTurn({ repo, runId: run.id, api, turnJob })))
      return none("not-the-turn-job");
    const next = await supersededBy({ repo, workflow, run, api, seen });
    if (next) return none(`superseded-by=${next.id}`);
  }
  if (run.event !== "pull_request" && (await branchMoved({ repo, run, api })))
    return none("branch-moved");
  return { action: "rerun", run: run.id, attempt: run.run_attempt };
}

export async function applyDecision({ repo, run, decision, api = ghApi }) {
  if (decision.action !== "none") {
    await api("POST", `repos/${repo}/actions/runs/${decision.run}/rerun-failed-jobs`);
    return `CAPACITY_RETRY run=${decision.run} attempt=${decision.attempt}->${decision.attempt + 1}`;
  }
  return `CAPACITY_RETRY_SKIP run=${run.id} ${decision.why}`;
}

export async function scan({ repo, now = Date.now(), api = ghApi } = {}) {
  const lines = [];
  const seen = readOnce({ repo, api });
  for (const workflow of WATCHED_WORKFLOWS) {
    for (const run of await seen.runsOf(workflow)) {
      if (!RETRYABLE_CONCLUSIONS.has(run.conclusion)) continue;
      if (now - Date.parse(run.created_at) > LOOK_BACK_MS) continue;
      try {
        const decision = await decide({ repo, workflow, run, api, seen });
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
  let requests = 0;
  try {
    const lines = await scan({
      repo: process.env.GITHUB_REPOSITORY,
      api: (method, endpoint) => {
        requests += 1;
        return ghApi(method, endpoint);
      },
    });
    process.stdout.write([...lines, "CAPACITY_RETRY_SCANNED", ""].join("\n"));
  } finally {
    const { used, limit, reset } = ghApi("GET", "rate_limit").resources.core;
    process.stdout.write(
      `GITHUB_REQUESTS this-scan=${requests} hour=${used}/${limit} resets=${new Date(reset * 1000).toISOString()}\n`,
    );
  }
}
