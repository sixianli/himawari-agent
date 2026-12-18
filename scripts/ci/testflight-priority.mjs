import { pathToFileURL } from "node:url";
import { ghApi, outdated } from "./capacity-retry.mjs";

export const YIELDING_WORKFLOWS = ["apple.yml", "apple-screens.yml"];
const runsLookedAt = 100;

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
        if (yielded.includes(String(run.id))) continue;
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

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [mode, ids = ""] = process.argv.slice(2);
  const repo = process.env.GITHUB_REPOSITORY;
  if (mode === "yield") {
    const { yielded, lines } = await yieldMacQueue({ repo });
    for (const line of lines) console.log(line);
    console.log(`TESTFLIGHT_YIELD_DONE count=${yielded.length}`);
    if (process.env.GITHUB_OUTPUT) {
      const { appendFileSync } = await import("node:fs");
      appendFileSync(process.env.GITHUB_OUTPUT, `yielded=${yielded.join(",")}\n`);
    }
  } else if (mode === "resume") {
    const list = ids.split(",").filter(Boolean);
    for (const line of await resumeYielded({ repo, ids: list })) console.log(line);
  } else {
    console.error("usage: testflight-priority.mjs yield | resume <run ids, comma separated>");
    process.exitCode = 2;
  }
}
