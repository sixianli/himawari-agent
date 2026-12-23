import { execFileSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { githubReader } from "../github-reader.mjs";

export const CANDIDATE_WORKFLOW = "ci.yml";
export const CANDIDATE_PREFIX = "mq/";
const RUNS_LOOKED_AT = 50;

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
  const read = githubReader({
    api: process.env.GITHUB_API_URL ?? "https://api.github.com",
    tokens: [process.env.GITHUB_TOKEN, process.env.GITHUB_SPARE_TOKEN],
    code: "DEPLOY_TESTED",
    announce: true,
    networkWaits: process.env.DEPLOY_TESTED_RETRY_MS?.split(" ").map(Number),
  });
  const { workflow_runs: runs = [] } = await read(
    `/repos/${repository}/actions/workflows/${CANDIDATE_WORKFLOW}/runs?${query}`,
  );
  process.stdout.write(`${describeCommit(commit, passedCandidate(runs, { repository, tree }))}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
