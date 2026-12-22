import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  decide,
  ghApi,
  jobsOf,
  LOOK_BACK_MS,
  SUITE_PLAN_JOB,
  SUITE_WORKFLOW,
  tookTheTurn,
} from "./capacity-retry.mjs";
import { gh } from "./main-green.mjs";

const NEXT_JOB = "main-iphone/next";
const handsOver = (jobs) =>
  jobs.some(
    ({ name, status }) => name === NEXT_JOB && ["in_progress", "completed"].includes(status),
  );
const steppedAside = (jobs) =>
  jobs.some(({ name, conclusion }) => name === SUITE_PLAN_JOB && conclusion === "skipped");

export async function unfinishedRound({ repo, runNumber, api = ghApi, now = Date.now() }) {
  const { workflow_runs: runs = [] } = await api(
    "GET",
    `repos/${repo}/actions/workflows/${SUITE_WORKFLOW}/runs?branch=main&per_page=100`,
  );
  const earlier = runs
    .filter((run) => run.run_number < runNumber)
    .sort((a, b) => b.run_number - a.run_number);
  for (const run of earlier.filter(({ status }) => status !== "completed")) {
    const jobs = await jobsOf({ repo, runId: run.id, api });
    if (!steppedAside(jobs) && !handsOver(jobs)) return { run: run.id, why: run.status };
  }
  for (const run of earlier.filter(({ status }) => status === "completed")) {
    if (now - Date.parse(run.created_at) > LOOK_BACK_MS) return null;
    if (!tookTheTurn(await jobsOf({ repo, runId: run.id, api }))) continue;
    const { action } = await decide({ repo, workflow: SUITE_WORKFLOW, run, api });
    return action === "none" ? null : { run: run.id, why: "waiting-for-macs" };
  }
  return null;
}

export async function startNext({ repo, tested, api = ghApi, dispatch }) {
  const { sha } = await api("GET", `repos/${repo}/commits/main`);
  if (sha === tested) return `MAIN_IPHONE_NEXT none, main is still ${sha.slice(0, 9)}`;
  await dispatch();
  return `MAIN_IPHONE_NEXT started for ${sha.slice(0, 9)}, this round tested ${tested.slice(0, 9)}`;
}

async function main(command) {
  const repo = process.env.GITHUB_REPOSITORY;
  const say = (line) => process.stdout.write(`${line}\n`);
  if (command === "start") {
    const unfinished = await unfinishedRound({
      repo,
      runNumber: Number(process.env.GITHUB_RUN_NUMBER),
    });
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `go=${unfinished === null}\n`);
    say(
      unfinished === null
        ? "MAIN_IPHONE_START go"
        : `MAIN_IPHONE_START aside, run=${unfinished.run} is unfinished (${unfinished.why}) and tests the newest main when it ends`,
    );
    return;
  }
  if (command === "next") {
    say(
      await startNext({
        repo,
        tested: process.env.GITHUB_SHA,
        dispatch: () =>
          gh([
            "api",
            "-X",
            "POST",
            `repos/${repo}/actions/workflows/${SUITE_WORKFLOW}/dispatches`,
            "-f",
            "ref=main",
          ]),
      }),
    );
    return;
  }
  process.stderr.write("usage: main-iphone-turns.mjs start | next\n");
  process.exitCode = 64;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.argv[2]);
