import {
  ghApi,
  jobsOf,
  SUITE_WORKFLOW,
  TESTFLIGHT_WORKFLOW,
  WATCHED_WORKFLOWS,
} from "./capacity-retry.mjs";
import { isNightly } from "./main-green.mjs";
import { isMacRunner } from "./platforms.mjs";

const PAGE = 100;
const needsMac = ({ labels = [] }) => labels.some(isMacRunner);
const workflowOf = ({ path }) => path.split("@")[0].split("/").at(-1);

async function activeRuns({ repo, api }) {
  const runs = new Map();
  for (const status of ["queued", "in_progress"])
    for (let page = 1; ; page += 1) {
      const { workflow_runs: listed = [] } = await api(
        "GET",
        `repos/${repo}/actions/runs?status=${status}&per_page=${PAGE}&page=${page}`,
      );
      for (const run of listed) runs.set(run.id, run);
      if (listed.length < PAGE) break;
    }
  return [...runs.values()];
}

const stillWants = (workflow, jobs) => {
  const macs = jobs.filter(needsMac);
  if (workflow === TESTFLIGHT_WORKFLOW)
    return !macs.some(({ status }) => ["in_progress", "completed"].includes(status));
  const stillDeciding = macs.length === 0 && !jobs.every(({ status }) => status === "completed");
  return stillDeciding || macs.some(({ status }) => status === "queued");
};

export async function macQueue({ repo, onlyPackages, api = ghApi }) {
  const comesFirst = (run) =>
    workflowOf(run) === TESTFLIGHT_WORKFLOW ||
    (!onlyPackages && WATCHED_WORKFLOWS.includes(workflowOf(run)) && !isNightly(run));
  const runs = await activeRuns({ repo, api });
  const waiting = [];
  for (const run of runs.filter(comesFirst))
    if (stillWants(workflowOf(run), await jobsOf({ repo, runId: run.id, api })))
      waiting.push(run.id);
  return {
    waiting,
    queuedSuiteRuns: runs
      .filter((run) => workflowOf(run) === SUITE_WORKFLOW && run.status === "queued")
      .map(({ id }) => String(id)),
  };
}
