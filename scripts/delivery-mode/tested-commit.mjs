import { execFileSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const CANDIDATE_WORKFLOW = "ci.yml";
export const CANDIDATE_PREFIX = "mq/";
const RUNS_LOOKED_AT = 50;
const RETRY_WAITS_MS = [2000, 5000, 10_000];

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson({ api, token, route, waits }) {
  for (let attempt = 0; ; attempt += 1) {
    let problem;
    let passing = true;
    try {
      const response = await fetch(`${api}${route}`, {
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      });
      if (response.ok) return await response.json();
      problem = `status=${response.status}`;
      passing = response.status >= 500;
    } catch (error) {
      problem = error.cause?.code ?? error.message;
    }
    if (!passing || attempt >= waits.length)
      throw new Error(`DEPLOY_TESTED_UNAVAILABLE ${route} ${problem}`);
    process.stderr.write(`DEPLOY_TESTED_RETRY in ${waits[attempt]}ms ${problem}\n`);
    await pause(waits[attempt]);
  }
}

export const passedCandidate = (runs, { repository, tree }) =>
  runs.find(
    (run) =>
      run.event === "workflow_dispatch" &&
      run.status === "completed" &&
      run.conclusion === "success" &&
      run.path === `.github/workflows/${CANDIDATE_WORKFLOW}` &&
      run.repository?.full_name === repository &&
      Boolean(run.head_branch?.startsWith(CANDIDATE_PREFIX)) &&
      run.head_commit?.id === run.head_sha &&
      run.head_commit?.tree_id === tree,
  );

export function describeCommit(commit, candidate) {
  return candidate
    ? `DEPLOY_TESTED ${commit} candidate_run=${candidate.id}`
    : `DEPLOY_UNTESTED ${commit}: no merge queue candidate with exactly the same content passed the full CI`;
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("DEPLOY_TESTED_UNAVAILABLE GITHUB_REPOSITORY is required");
  const [commit, tree] = execFileSync("git", ["log", "-1", "--format=%H %T", "HEAD"], {
    encoding: "utf8",
  })
    .trim()
    .split(" ");
  const query = new URLSearchParams({
    event: "workflow_dispatch",
    status: "success",
    per_page: String(RUNS_LOOKED_AT),
  });
  const { workflow_runs: runs = [] } = await getJson({
    api: process.env.GITHUB_API_URL ?? "https://api.github.com",
    token: process.env.GITHUB_TOKEN,
    route: `/repos/${repository}/actions/workflows/${CANDIDATE_WORKFLOW}/runs?${query}`,
    waits: process.env.DEPLOY_TESTED_RETRY_MS?.split(" ").map(Number) ?? RETRY_WAITS_MS,
  });
  process.stdout.write(`${describeCommit(commit, passedCandidate(runs, { repository, tree }))}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
