import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const READ_ATTEMPTS = 4;
const FIRST_WAIT_MS = 1000;

export function jobMatches(name, prefix) {
  return name === prefix || name.startsWith(`${prefix} `);
}

export function isGreen(jobs, prefixes) {
  return prefixes.every((prefix) => {
    const matching = jobs.filter((job) => jobMatches(job.name, prefix));
    return matching.length > 0 && matching.every((job) => job.conclusion === "success");
  });
}

export function greenBase(runs, jobsByRun, prefixes, currentRunId) {
  const earlier = runs
    .filter((run) => String(run.id) !== String(currentRunId))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const run of earlier) {
    if (isGreen(jobsByRun.get(run.id) ?? [], prefixes)) return run.head_sha;
  }
  return null;
}

export async function findGreenBase({
  repo,
  workflow,
  prefixes,
  runId,
  getJson,
  getPages,
  event,
  counts = () => true,
}) {
  const { workflow_runs: listed } = await getJson(
    `repos/${repo}/actions/workflows/${workflow}/runs?branch=main&${event ? `event=${event}&` : ""}status=completed&per_page=40`,
  );
  const runs = listed.filter(counts);
  const jobsByRun = new Map();
  for (const run of runs) {
    jobsByRun.set(
      run.id,
      await getPages(
        `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
        (page) => page.jobs,
      ),
    );
    if (String(run.id) !== String(runId) && isGreen(jobsByRun.get(run.id), prefixes)) break;
  }
  return greenBase(runs, jobsByRun, prefixes, runId);
}

const ran = (conclusion) => !["skipped", "cancelled"].includes(conclusion);

export const NIGHTLY_RUN_TITLE = "每晚准点触发";
export const isNightly = (run) =>
  run.event === "schedule" ||
  (run.event === "workflow_dispatch" && run.display_title === NIGHTLY_RUN_TITLE);

export async function findLastRanBase({
  repo,
  workflow,
  job,
  runId,
  getJson,
  getPages,
  accept = ran,
}) {
  const { workflow_runs: runs } = await getJson(
    `repos/${repo}/actions/workflows/${workflow}/runs?branch=main&status=completed&per_page=100`,
  );
  const earlier = runs
    .filter((run) => String(run.id) !== String(runId) && isNightly(run))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const run of earlier) {
    const jobs = await getPages(
      `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
      (page) => page.jobs,
    );
    if (jobs.some((item) => item.name === job && accept(item.conclusion))) return run.head_sha;
  }
  return null;
}

export async function gh(args) {
  const { stdout } = await execFileAsync("gh", args, { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

const refused = (error) => /\(HTTP 4\d\d\)/u.test(String(error.message));

export async function readAgain(operation, { wait = sleep } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (refused(error) || attempt >= READ_ATTEMPTS) throw error;
      await wait(FIRST_WAIT_MS * 2 ** (attempt - 1));
    }
  }
}

export async function getJson(endpoint) {
  return JSON.parse(await readAgain(() => gh(["api", "-X", "GET", endpoint])));
}

export async function getPages(endpoint, pick) {
  const out = await readAgain(() => gh(["api", "-X", "GET", "--paginate", "--slurp", endpoint]));
  return JSON.parse(out).flatMap(pick);
}

export async function markFromAnyAttempt({ repo, runId, job, read, pages = getPages }) {
  const attempts = await pages(
    `repos/${repo}/actions/runs/${runId}/jobs?filter=all&per_page=100`,
    (page) => page.jobs,
  );
  const newestFirst = attempts
    .filter(({ name }) => name === job)
    .sort((one, other) => other.id - one.id);
  for (const { id } of newestFirst) {
    const mark = read(
      await pages(`repos/${repo}/check-runs/${id}/annotations?per_page=100`, (page) => page),
    );
    if (mark) return mark;
  }
  return null;
}
