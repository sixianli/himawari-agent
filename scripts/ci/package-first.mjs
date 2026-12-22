import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { decide, TESTFLIGHT_WORKFLOW } from "./capacity-retry.mjs";
import { getJson, getPages } from "./main-green.mjs";

export const WAIT_LIMIT_MS = 30 * 60_000;
const LOOK_EVERY_MS = 20_000;
const needsMac = ({ labels = [] }) => labels.some((label) => label.startsWith("macos"));

export async function packagesWaitingForMac({
  repo,
  readJson = getJson,
  pages = getPages,
  retryDecision = decide,
}) {
  const { workflow_runs: runs } = await readJson(
    `repos/${repo}/actions/workflows/${TESTFLIGHT_WORKFLOW}/runs?branch=main&per_page=10`,
  );
  const waits = async (run) => {
    if (run.status === "completed") {
      const { action } = await retryDecision({ repo, workflow: TESTFLIGHT_WORKFLOW, run });
      return action !== "none";
    }
    const jobs = await pages(
      `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
      (page) => page.jobs,
    );
    return !jobs
      .filter(needsMac)
      .some(({ status }) => ["in_progress", "completed"].includes(status));
  };
  const waiting = [];
  for (const run of runs) if (await waits(run)) waiting.push(run.id);
  return waiting;
}

export async function letPackagesGoFirst({
  look,
  say,
  now = Date.now,
  sleep = pause,
  limit = WAIT_LIMIT_MS,
}) {
  const started = now();
  const waited = () => Math.round((now() - started) / 1000);
  while (true) {
    const seen = await look().then(
      (waiting) => (waiting.length > 0 ? `runs=${waiting.join(",")}` : null),
      (error) => `unreadable: ${error.message}`,
    );
    if (seen === null) {
      say(`PACKAGE_FIRST clear waited_seconds=${waited()}`);
      return "clear";
    }
    if (now() - started >= limit) {
      say(`PACKAGE_FIRST gave-up waited_seconds=${waited()} ${seen}`);
      return "gave-up";
    }
    say(`PACKAGE_FIRST waiting ${seen}`);
    await sleep(LOOK_EVERY_MS);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  await letPackagesGoFirst({
    look: () => packagesWaitingForMac({ repo: process.env.GITHUB_REPOSITORY }),
    say: (line) => process.stdout.write(`${line}\n`),
  });
