import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { appPaths } from "../../clients/apple/scripts/testflight-notes.mjs";
import { appleInputFilter } from "./apple-scope.mjs";
import { roundFor } from "./full-suite-status.mjs";
import { getJson, getPages } from "./main-green.mjs";
import { gitIn } from "./main-iphone.mjs";
import { createStateStore } from "./main-iphone-state.mjs";

export const PACKAGE_WORKFLOW = "testflight.yml";
export const CHOOSING_JOB = "testflight/changes";
export const PACKAGE_TITLE = "testflight-commit";
const PACKAGE_MARK = /^TESTFLIGHT_COMMIT ([0-9a-f]{40})$/u;

export const packageMark = (commit) =>
  `::notice title=${PACKAGE_TITLE}::TESTFLIGHT_COMMIT ${commit}`;

export async function packagedCommit({ repo, run, pages = getPages }) {
  const jobs = await pages(
    `repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`,
    (page) => page.jobs,
  );
  const newestFirst = jobs
    .filter(({ name }) => name === CHOOSING_JOB)
    .sort((one, other) => other.id - one.id);
  for (const job of newestFirst) {
    const notes = await pages(
      `repos/${repo}/check-runs/${job.id}/annotations?per_page=100`,
      (page) => page,
    );
    const mark = notes
      .filter((note) => note.title === PACKAGE_TITLE)
      .map((note) => PACKAGE_MARK.exec(String(note.message ?? "").trim())?.[1])
      .find(Boolean);
    if (mark) return mark;
  }
  return run.head_sha;
}

const RECENT_MS = 24 * 3600 * 1000;

function beforeItBroke({ round, contains, parentOf }) {
  const culprits = round.red.map(({ culprit }) => culprit);
  if (culprits.length === 0 || culprits.some((sha) => !sha)) return null;
  const first = culprits.find((sha) => culprits.every((other) => contains(sha, other)));
  return first ? parentOf(first) : null;
}

function chooseCommit({
  daily,
  head,
  previous,
  rounds,
  now,
  sameRound,
  contains,
  changed,
  parentOf,
}) {
  if (!daily) return { commit: head, why: "asked-for-now" };
  if (sameRound(head)?.state === "green") return { commit: head, why: "main-is-green" };
  const decided = rounds.filter(
    (round) =>
      ["green", "red"].includes(round.state) &&
      now - Date.parse(round.at) <= RECENT_MS &&
      contains(round.sha, head),
  );
  const isNewer = (commit) =>
    !previous || (contains(previous, commit) && changed(previous, commit));
  const last = decided.at(-1);
  const sound = last?.state === "red" ? beforeItBroke({ round: last, contains, parentOf }) : null;
  if (sound)
    return isNewer(sound)
      ? { commit: sound, why: "before-the-merge-that-broke-it" }
      : { commit: previous, why: "nothing-new-before-the-merge-that-broke-it" };
  const green = decided.findLast((round) => round.state === "green" && isNewer(round.sha));
  return green
    ? { commit: green.sha, why: "newest-green" }
    : { commit: head, why: "no-newer-green-within-24h" };
}

export async function preparePackage({
  root,
  repo,
  head,
  daily,
  now,
  loadRounds,
  readJson = getJson,
  pages = getPages,
}) {
  const git = gitIn(root);
  const succeeds = (args) => git(args, { allowFail: true }).status === 0;
  const contains = (older, newer) => succeeds(["merge-base", "--is-ancestor", older, newer]);
  const changed = (from, to) =>
    git(["log", "--format=%H", `${from}..${to}`, "--", ...appPaths]) !== "";
  const { workflow_runs: runs } = await readJson(
    `repos/${repo}/actions/workflows/${PACKAGE_WORKFLOW}/runs?status=success&branch=main&per_page=1`,
  );
  const last = runs[0] ? await packagedCommit({ repo, run: runs[0], pages }) : "";
  const previous = last && succeeds(["cat-file", "-e", `${last}^{commit}`]) ? last : "";
  const rounds = loadRounds();
  const isInput = appleInputFilter({ root });
  const { commit, why } = chooseCommit({
    daily,
    head,
    previous,
    rounds,
    now,
    contains,
    changed,
    parentOf: (sha) => git(["rev-parse", `${sha}^1`]),
    sameRound: (sha) =>
      roundFor({
        sha,
        rounds,
        isInput,
        related: (one, other) => contains(one, other) || contains(other, one),
        changedBetween: (one, other) =>
          git(["diff", "--name-only", "--no-renames", one, other]).split("\n").filter(Boolean),
      }),
  });
  return { commit, why, previous, client: !previous || changed(previous, commit) };
}

function suiteRounds(root) {
  try {
    return createStateStore({ cwd: root }).load().state.rounds;
  } catch (error) {
    process.stderr.write(`PACKAGE_SUITE_STATE_UNREADABLE ${error.message}\n`);
    return [];
  }
}

async function main() {
  const root = process.cwd();
  const { commit, why, previous, client } = await preparePackage({
    root,
    repo: process.env.GITHUB_REPOSITORY,
    head: process.env.GITHUB_SHA,
    daily: process.env.DAILY === "true",
    now: Date.now(),
    loadRounds: () => suiteRounds(root),
  });
  const outputs = `commit=${commit}\nprevious=${previous}\nclient=${client}\n`;
  appendFileSync(process.env.GITHUB_OUTPUT, outputs);
  process.stdout.write(`${outputs}${packageMark(commit)}\nPACKAGE_COMMIT ${commit} ${why}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
