import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ghApi, outdated } from "./capacity-retry.mjs";

export const YIELDING_WORKFLOWS = ["apple.yml", "apple-screens.yml"];
export const YIELDING_EVENTS = new Set(["pull_request", "schedule"]);
export const UPLOAD_JOB = "testflight/upload";
export const HOLD_JOB = "testflight/hold-mac";
export const HOLD_POLL_MS = 3 * 60 * 1000;
export const HOLD_ROUNDS = 100;
const runsLookedAt = 100;
const notStarted = new Set(["queued", "waiting", "pending", "requested"]);

function ghText(endpoint) {
  return execFileSync("gh", ["api", endpoint], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

const isMac = (job) => (job.labels ?? []).some((label) => String(label).startsWith("macos"));
const workflowFile = (run) =>
  String(run.path ?? "")
    .split("/")
    .pop();

export async function waitingOnlyForMac({ repo, run, api = ghApi }) {
  const { jobs = [] } = await api(
    "GET",
    `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
  );
  const mac = jobs.filter(isMac);
  return (
    mac.some((job) => job.status === "queued") && !mac.some((job) => job.status === "in_progress")
  );
}

export async function yieldMacQueue({ repo, api = ghApi }) {
  const yielded = [];
  const lines = [];
  for (const workflow of YIELDING_WORKFLOWS)
    for (const status of ["queued", "in_progress"]) {
      const { workflow_runs: runs = [] } = await api(
        "GET",
        `repos/${repo}/actions/workflows/${workflow}/runs?status=${status}&per_page=${runsLookedAt}`,
      );
      for (const run of runs) {
        if (yielded.includes(String(run.id)) || !YIELDING_EVENTS.has(run.event)) continue;
        if (!(await waitingOnlyForMac({ repo, run, api }))) continue;
        await api("POST", `repos/${repo}/actions/runs/${run.id}/cancel`);
        yielded.push(String(run.id));
        lines.push(
          `TESTFLIGHT_YIELDED run=${run.id} workflow=${workflow} event=${run.event} branch=${run.head_branch}`,
        );
      }
    }
  return { yielded, lines };
}

export async function resumeYielded({ repo, ids, api = ghApi, sleep = defaultSleep }) {
  const lines = [];
  for (const id of ids) {
    let run = await api("GET", `repos/${repo}/actions/runs/${id}`);
    for (let waited = 0; run.status !== "completed" && waited < 12; waited += 1) {
      await sleep(5000);
      run = await api("GET", `repos/${repo}/actions/runs/${id}`);
    }
    if (run.status !== "completed" || run.conclusion !== "cancelled") {
      lines.push(`TESTFLIGHT_RESUME_SKIP run=${id} state=${run.status}/${run.conclusion}`);
      continue;
    }
    const stale = await outdated({ repo, workflow: workflowFile(run), run, api });
    if (stale) {
      lines.push(`TESTFLIGHT_RESUME_SKIP run=${id} ${stale}`);
      continue;
    }
    await api("POST", `repos/${repo}/actions/runs/${id}/rerun-failed-jobs`);
    lines.push(`TESTFLIGHT_RESUMED run=${id}`);
  }
  return lines;
}

export async function uploadWaiting({ repo, run, api = ghApi }) {
  const { jobs = [] } = await api(
    "GET",
    `repos/${repo}/actions/runs/${run}/jobs?filter=latest&per_page=100`,
  );
  const upload = jobs.find((job) => job.name === UPLOAD_JOB);
  return !upload || notStarted.has(upload.status);
}

export async function holdMacQueue({
  repo,
  run,
  api = ghApi,
  sleep = defaultSleep,
  print = console.log,
  rounds = HOLD_ROUNDS,
}) {
  const yielded = [];
  for (let round = 0; round < rounds && (await uploadWaiting({ repo, run, api })); round += 1) {
    const now = await yieldMacQueue({ repo, api });
    for (const line of now.lines) print(line);
    for (const id of now.yielded) if (!yielded.includes(id)) yielded.push(id);
    await sleep(HOLD_POLL_MS);
  }
  print(`TESTFLIGHT_HOLD_DONE yielded=${yielded.length}`);
  for (const line of await resumeYielded({ repo, ids: yielded, api, sleep })) print(line);
  return yielded;
}

export function notResumed(log) {
  const yielded = [...String(log).matchAll(/TESTFLIGHT_YIELDED run=(\d+)/gu)].map((m) => m[1]);
  const handled = new Set(
    [...String(log).matchAll(/TESTFLIGHT_RESUME(?:D|_SKIP) run=(\d+)/gu)].map((m) => m[1]),
  );
  return [...new Set(yielded)].filter((id) => !handled.has(id));
}

export async function recoverYielded({ repo, run, api = ghApi, text = ghText, sleep }) {
  const { jobs = [] } = await api("GET", `repos/${repo}/actions/runs/${run}/jobs?per_page=100`);
  const hold = jobs.find((job) => job.name === HOLD_JOB);
  if (!hold) return ["TESTFLIGHT_RECOVER_NOTHING no-hold-job"];
  const ids = notResumed(text(`repos/${repo}/actions/jobs/${hold.id}/logs`));
  if (ids.length === 0) return ["TESTFLIGHT_RECOVER_NOTHING all-resumed"];
  return resumeYielded({ repo, ids, api, ...(sleep ? { sleep } : {}) });
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [mode] = process.argv.slice(2);
  const repo = process.env.GITHUB_REPOSITORY;
  const run = process.env.GITHUB_RUN_ID;
  if (mode === "hold") {
    await holdMacQueue({ repo, run });
  } else if (mode === "recover") {
    for (const line of await recoverYielded({ repo, run })) console.log(line);
  } else {
    console.error("usage: testflight-priority.mjs hold | recover");
    process.exitCode = 2;
  }
}
