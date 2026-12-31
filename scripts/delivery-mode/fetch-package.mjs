import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { githubReader } from "../github-reader.mjs";
import { CANDIDATE_PREFIX } from "./tested-commit.mjs";

export const REHEARSAL_WORKFLOW = "deploy-rehearsal.yml";
export const PACKAGE_WORKFLOW = "release-package.yml";
export const PACKAGE_ARTIFACT = "release-package";
export const PACKAGE_FILE = "release-package.tar";
export const REHEARSAL_PACKAGE_JOB = "deploy-rehearsal/package";
const RUNS_LOOKED_AT = 100;
const HOUR_MS = 3_600_000;
const BEFORE_COMMIT_MS = 24 * HOUR_MS;
const AFTER_COMMIT_MS = 24 * HOUR_MS;

export const packageRunTitle = (commit) => `release-package ${commit}`;

const passed = (run) => run.status === "completed" && run.conclusion === "success";
const madeBy = (run, { repository, workflow }) =>
  run.path === `.github/workflows/${workflow}` && run.repository?.full_name === repository;
const holds = (run, tree) =>
  run.head_commit?.id === run.head_sha && run.head_commit?.tree_id === tree;
const onCandidate = (run) => Boolean(run.head_branch?.startsWith(CANDIDATE_PREFIX));

export async function packageOf(read, { repository, run }) {
  const { artifacts = [] } = await read(
    `/repos/${repository}/actions/runs/${run.id}/artifacts?name=${PACKAGE_ARTIFACT}&per_page=${RUNS_LOOKED_AT}`,
  );
  return artifacts.find(({ name, expired }) => name === PACKAGE_ARTIFACT && !expired);
}

async function runsWithContent(read, { repository, workflow, tree, committedAt }) {
  const from = new Date(committedAt - BEFORE_COMMIT_MS).toISOString();
  const until = new Date(committedAt + AFTER_COMMIT_MS).toISOString();
  const query = new URLSearchParams({
    event: "workflow_dispatch",
    created: `${from}..${until}`,
    per_page: String(RUNS_LOOKED_AT),
  });
  const { workflow_runs: runs = [] } = await read(
    `/repos/${repository}/actions/workflows/${workflow}/runs?${query}`,
  );
  return runs.filter((run) => madeBy(run, { repository, workflow }) && holds(run, tree));
}

async function runsMadeOnRequest(read, { repository, commit }) {
  const query = new URLSearchParams({
    event: "workflow_dispatch",
    branch: "main",
    per_page: String(RUNS_LOOKED_AT),
  });
  const { workflow_runs: runs = [] } = await read(
    `/repos/${repository}/actions/workflows/${PACKAGE_WORKFLOW}/runs?${query}`,
  );
  return runs.filter(
    (run) =>
      madeBy(run, { repository, workflow: PACKAGE_WORKFLOW }) &&
      run.display_title === packageRunTitle(commit),
  );
}

export async function findPackage(read, { repository, commit, tree, committedAt, anyBranch }) {
  const candidates = async (workflow) => {
    const runs = await runsWithContent(read, { repository, workflow, tree, committedAt });
    return runs.filter((run) => passed(run) && (anyBranch || onCandidate(run)));
  };
  const places = [
    { rehearsed: true, runs: () => candidates(REHEARSAL_WORKFLOW) },
    { rehearsed: false, runs: () => candidates(PACKAGE_WORKFLOW) },
    {
      rehearsed: false,
      runs: async () => (await runsMadeOnRequest(read, { repository, commit })).filter(passed),
    },
  ];
  for (const { rehearsed, runs } of places)
    for (const run of await runs())
      if (await packageOf(read, { repository, run })) return { run, rehearsed };
  return undefined;
}

export async function waitForOwnPackage(read, { repository, run, pause, log }) {
  for (;;) {
    if (await packageOf(read, { repository, run })) return;
    const { jobs = [] } = await read(
      `/repos/${repository}/actions/runs/${run.id}/jobs?per_page=${RUNS_LOOKED_AT}`,
    );
    const job = jobs.find(({ name }) => name === REHEARSAL_PACKAGE_JOB);
    if (job?.status === "completed" && job.conclusion !== "success")
      throw new Error(`RELEASE_PACKAGE_NOT_BUILT ${job.conclusion}: ${job.html_url}`);
    if (job?.status === "completed") {
      if (await packageOf(read, { repository, run })) return;
      throw new Error(`RELEASE_PACKAGE_NOT_UPLOADED: ${job.html_url}`);
    }
    log(`RELEASE_PACKAGE_WAITING ${job?.status ?? "not started"}`);
    await pause();
  }
}

export async function makePackage(read, dispatch, { repository, commit, pause, log }) {
  const known = new Set(
    (await runsMadeOnRequest(read, { repository, commit })).map(({ id }) => id),
  );
  await dispatch(commit);
  log(
    `RELEASE_PACKAGE_REQUESTED ${commit}: no package holds this content yet, so GitHub makes one`,
  );
  for (;;) {
    await pause();
    const run = (await runsMadeOnRequest(read, { repository, commit })).find(
      ({ id }) => !known.has(id),
    );
    if (!run || run.status !== "completed") {
      log(`RELEASE_PACKAGE_WAITING ${run?.html_url ?? "not started"}`);
      continue;
    }
    if (!passed(run))
      throw new Error(`RELEASE_PACKAGE_NOT_BUILT ${run.conclusion}: ${run.html_url}`);
    return run;
  }
}

function manifestOf(file) {
  return JSON.parse(
    execFileSync("tar", ["-xOf", file, "--occurrence=1", "package.json"], { encoding: "utf8" }),
  );
}

function download({ repository, run, directory, workflow, sourceDigest, tree }) {
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, PACKAGE_FILE);
  if (existsSync(file)) throw new Error(`RELEASE_PACKAGE_TARGET_EXISTS ${file}`);
  const gh = (...args) => execFileSync("gh", args, { stdio: ["ignore", "inherit", "inherit"] });
  gh("run", "download", String(run.id), "-R", repository, "-n", PACKAGE_ARTIFACT, "-D", directory);
  gh(
    ...["attestation", "verify", file, "--repo", repository],
    ...["--signer-workflow", `${repository}/${workflow}`],
    ...["--source-digest", sourceDigest, "--deny-self-hosted-runners"],
  );
  const manifest = manifestOf(file);
  if (manifest.tree !== tree)
    throw new Error(`RELEASE_PACKAGE_OTHER_CONTENT package=${manifest.tree} wanted=${tree}`);
  const sha256 = execFileSync("sha256sum", [file], { encoding: "utf8" }).split(" ")[0];
  return { commit: manifest.commit, tree, sha256, run: run.id };
}

function readCommit(commit) {
  const [sha, tree, seconds] = execFileSync("git", ["log", "-1", "--format=%H %T %ct", commit], {
    encoding: "utf8",
  })
    .trim()
    .split(" ");
  return { commit: sha, tree, committedAt: Number(seconds) * 1000 };
}

async function main() {
  const [use, reference, directory] = process.argv.slice(2);
  if (!["deploy", "rehearsal-old", "rehearsal-new"].includes(use) || !reference || !directory)
    throw new Error(
      "usage: fetch-package.mjs <deploy|rehearsal-old|rehearsal-new> <commit> <directory>",
    );
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("RELEASE_PACKAGE_UNAVAILABLE GITHUB_REPOSITORY is required");
  const api = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const token = process.env.GITHUB_TOKEN;
  const read = githubReader({
    api,
    tokens: [token, process.env.GITHUB_SPARE_TOKEN],
    code: "RELEASE_PACKAGE",
  });
  const log = (line) => process.stdout.write(`${line}\n`);
  const seconds = Number(process.env.RELEASE_PACKAGE_POLL_SECONDS ?? 10);
  const pause = () => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  const wanted = readCommit(reference);
  const fetched = (run, workflow, sourceDigest) =>
    log(
      `RELEASE_PACKAGE_FETCHED ${JSON.stringify(download({ repository, run, directory, workflow, sourceDigest, tree: wanted.tree }))}`,
    );
  if (use === "rehearsal-new") {
    const run = { id: Number(process.env.GITHUB_RUN_ID) };
    await waitForOwnPackage(read, { repository, run, pause, log });
    return fetched(run, `.github/workflows/${REHEARSAL_WORKFLOW}`, process.env.GITHUB_SHA);
  }
  const found = await findPackage(read, {
    repository,
    ...wanted,
    anyBranch: use === "rehearsal-old",
  });
  const dispatch = async (commit) => {
    const response = await fetch(
      `${api}/repos/${repository}/actions/workflows/${PACKAGE_WORKFLOW}/dispatches`,
      {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ref: "main", inputs: { commit } }),
      },
    );
    if (!response.ok)
      throw new Error(
        `RELEASE_PACKAGE_REQUEST_REFUSED status=${response.status} ${(await response.text()).slice(0, 300)}`,
      );
  };
  const run =
    found?.run ??
    (await makePackage(read, dispatch, { repository, commit: wanted.commit, pause, log }));
  fetched(run, run.path, run.head_sha);
  log(
    found?.rehearsed
      ? `RELEASE_PACKAGE_REHEARSED ${wanted.commit} run=${run.id}: the upgrade and the rollback passed with exactly this package`
      : `RELEASE_PACKAGE_NOT_REHEARSED ${wanted.commit} run=${run.id}: ${found ? "the merge queue saw no change a deploy depends on" : "it was made just now"}`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
