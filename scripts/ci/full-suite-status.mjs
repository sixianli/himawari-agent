import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { getJson, getPages, jobMatches } from "./main-green.mjs";

export const FULL_SUITE = { workflow: "apple.yml", job: "apple/iphone", scope: "apple/changes" };
export const NOTES_LIMIT = 4000;

export function suiteState(run, jobs, { job, scope } = FULL_SUITE) {
  const matching = jobs.filter((each) => jobMatches(each.name, job));
  if (matching.length === 0) return run.status === "completed" ? "missing" : "running";
  if (matching.some((each) => each.status !== "completed")) return "running";
  if (matching.every((each) => each.conclusion === "success")) return "passed";
  if (matching.some((each) => ["failure", "timed_out"].includes(each.conclusion))) return "failed";
  const scoped = jobs.some((each) => each.name === scope && each.conclusion === "success");
  const nothingNew = scoped && matching.every((each) => each.conclusion === "skipped");
  return nothingNew && run.event === "schedule" ? "passed" : "missing";
}

export async function fullSuiteStatus({
  repo = process.env.GITHUB_REPOSITORY,
  sha,
  suite = FULL_SUITE,
  readJson = getJson,
  readPages = getPages,
}) {
  const { workflow_runs: runs = [] } = await readJson(
    `repos/${repo}/actions/workflows/${suite.workflow}/runs?branch=main&head_sha=${sha}&per_page=30`,
  );
  const newestFirst = runs
    .filter((run) => run.event !== "pull_request")
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const run of newestFirst) {
    const jobs = await readPages(
      `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
      (page) => page.jobs,
    );
    const state = suiteState(run, jobs, suite);
    if (state !== "missing") return { state, url: run.html_url };
  }
  return { state: "missing" };
}

const sentences = {
  passed: () => "整套 iPhone 测试：已通过",
  running: () => "整套 iPhone 测试：正在跑",
  failed: ({ url }) => `整套 iPhone 测试：有没过的，看 ${url}`,
  missing: () => "整套 iPhone 测试：这个版本还没跑过",
  unreadable: () => "整套 iPhone 测试：没读到结果",
};

export function statusLine(status) {
  return sentences[status.state](status);
}

export function notesWithStatus(status, notes) {
  const text = `${statusLine(status)}\n\n${notes}`;
  return text.length <= NOTES_LIMIT ? text : `${text.slice(0, NOTES_LIMIT - 2)}\n…`;
}

export async function readableStatus(options) {
  try {
    return await fullSuiteStatus(options);
  } catch (error) {
    process.stderr.write(`FULL_SUITE_STATUS_UNREADABLE ${error.message}\n`);
    return { state: "unreadable" };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [sha, notesFile] = process.argv.slice(2);
  if (!/^[0-9a-f]{40}$/u.test(sha ?? "") || !notesFile) {
    process.stderr.write("usage: full-suite-status.mjs <commit> <notes file>\n");
    process.exit(64);
  }
  const status = await readableStatus({ sha });
  writeFileSync(notesFile, notesWithStatus(status, readFileSync(notesFile, "utf8")));
  process.stdout.write(`FULL_SUITE_STATUS ${status.state} ${status.url ?? ""}\n`);
}
