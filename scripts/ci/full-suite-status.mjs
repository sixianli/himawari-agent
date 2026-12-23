import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { appleInputFilter, touchesAppleClient } from "./apple-scope.mjs";
import { getJson } from "./main-green.mjs";
import { gitIn, isDocumentation } from "./main-iphone.mjs";
import { readableList } from "./main-iphone-settle.mjs";
import { createStateStore } from "./main-iphone-state.mjs";

export const SUITE_WORKFLOW = "main-iphone.yml";
export const NOTES_LIMIT = 4000;
const RESULTS = { green: "passed", red: "failed" };

export function sameToTheSuite(files, isInput) {
  return files.every((file) => isDocumentation(file)) && !touchesAppleClient(files, isInput);
}

export function roundFor({ sha, rounds, related, changedBetween, isInput }) {
  return [...rounds]
    .reverse()
    .find(
      (round) =>
        RESULTS[round.state] &&
        (round.sha === sha ||
          (related(round.sha, sha) && sameToTheSuite(changedBetween(round.sha, sha), isInput))),
    );
}

export async function fullSuiteStatus({
  repo = process.env.GITHUB_REPOSITORY,
  sha,
  root = process.cwd(),
  load = () => createStateStore({ cwd: root }).load(),
  git = gitIn(root),
  readJson = getJson,
  isInput = appleInputFilter({ root }),
}) {
  const before = (older, newer) =>
    git(["merge-base", "--is-ancestor", older, newer], { allowFail: true }).status === 0;
  const round = roundFor({
    sha,
    rounds: load().state.rounds,
    related: (one, other) => before(one, other) || before(other, one),
    changedBetween: (one, other) =>
      git(["diff", "--name-only", "--no-renames", one, other]).split("\n").filter(Boolean),
    isInput,
  });
  if (round)
    return { state: RESULTS[round.state], url: round.run, red: round.red.map(({ unit }) => unit) };
  const { workflow_runs: runs = [] } = await readJson(
    `repos/${repo}/actions/workflows/${SUITE_WORKFLOW}/runs?branch=main&per_page=30`,
  );
  const running = runs.find((run) => run.status !== "completed" && before(sha, run.head_sha));
  return running ? { state: "running", url: running.html_url } : { state: "missing" };
}

const sentences = {
  passed: () => "整套 iPhone 测试：已通过",
  running: () => "整套 iPhone 测试：正在跑",
  failed: ({ red, url }) =>
    `整套 iPhone 测试：有 ${red.length} 条没过，${readableList(red)}，看 ${url}`,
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

const PREFIX = "整套 iPhone 测试：";

export function withNewStatus(status, notes) {
  if (!notes.startsWith(PREFIX)) return notes;
  const rest = notes.slice(notes.includes("\n") ? notes.indexOf("\n") : notes.length);
  const text = `${statusLine(status)}${rest}`;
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
