import { execFileSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const CONFIRMATION_WORKFLOW = "main.yml";
const LOOK_BACK = 50;

async function getJson(api, token, route) {
  const response = await fetch(`${api}${route}`, {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!response.ok) throw new Error(`DEPLOY_BATCH_UNAVAILABLE ${route} status=${response.status}`);
  return response.json();
}

export function newestRunFor(runs, sha) {
  return runs
    .filter((run) => run.head_sha === sha)
    .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))[0];
}

export function chooseTarget(commits, runs) {
  for (const sha of commits) {
    const run = newestRunFor(runs, sha);
    if (run?.status === "completed" && run.conclusion === "success")
      return { deploy: true, commit: sha, line: `DEPLOY_BATCH_TARGET ${sha} run=${run.id}` };
  }
  return {
    deploy: false,
    line: `DEPLOY_BATCH_NOTHING: none of the last ${commits.length} main commits has a successful confirmation`,
  };
}

async function confirmationRuns({ api, token, repository }) {
  const query = new URLSearchParams({ branch: "main", event: "push", per_page: "100" });
  const body = await getJson(
    api,
    token,
    `/repos/${repository}/actions/workflows/${CONFIRMATION_WORKFLOW}/runs?${query}`,
  );
  return body.workflow_runs ?? [];
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("DEPLOY_BATCH_UNAVAILABLE GITHUB_REPOSITORY is required");
  const commits = execFileSync(
    "git",
    ["rev-list", "--first-parent", `--max-count=${LOOK_BACK}`, "HEAD"],
    {
      encoding: "utf8",
    },
  )
    .split("\n")
    .filter(Boolean);
  const runs = await confirmationRuns({
    api: process.env.GITHUB_API_URL ?? "https://api.github.com",
    token: process.env.GITHUB_TOKEN,
    repository,
  });
  const decision = chooseTarget(commits, runs);
  console.log(decision.line);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
