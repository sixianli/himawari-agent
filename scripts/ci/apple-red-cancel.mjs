import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const LIVE = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);

function ghApi(method, endpoint) {
  const out = execFileSync("gh", ["api", "-X", method, endpoint], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.trim() ? JSON.parse(out) : {};
}

export async function decide({ repo, pull, sha, result, ciRun, api = ghApi }) {
  if (result !== "success" && result !== "failure")
    return { action: "none", why: `result=${result}` };
  const live = await api("GET", `repos/${repo}/pulls/${pull}`);
  if (live.state !== "open" || live.head?.sha !== sha)
    return { action: "none", why: "not-the-current-head" };
  if (ciRun !== undefined) {
    const { workflow_runs: ciRuns = [] } = await api(
      "GET",
      `repos/${repo}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${sha}&per_page=20`,
    );
    const latestCi = ciRuns
      .filter((run) => run.head_sha === sha)
      .sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt)[0];
    if (latestCi && String(latestCi.id) !== String(ciRun))
      return { action: "none", why: "stale-ci-run" };
  }
  if (ciRun !== undefined && result === "failure") {
    const { jobs = [] } = await api("GET", `repos/${repo}/actions/runs/${ciRun}/jobs?per_page=100`);
    if (jobs.some((job) => job.name === "tooling" && job.conclusion === "skipped"))
      return { action: "none", why: "draft-round" };
  }
  const { workflow_runs: runs = [] } = await api(
    "GET",
    `repos/${repo}/actions/workflows/apple.yml/runs?event=pull_request&head_sha=${sha}&per_page=20`,
  );
  const mine = runs
    .filter((run) => run.head_sha === sha && run.head_branch === live.head.ref)
    .sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt)[0];
  if (!mine) return { action: "none", why: "no-apple-run" };
  if (result === "failure" && LIVE.has(mine.status)) return { action: "cancel", run: mine.id };
  if (result === "success" && mine.status === "completed" && mine.conclusion === "cancelled")
    return { action: "rerun", run: mine.id };
  return { action: "none", why: `apple=${mine.status}/${mine.conclusion}` };
}

export async function applyDecision({ repo, decision, api = ghApi }) {
  if (decision.action === "cancel") {
    await api("POST", `repos/${repo}/actions/runs/${decision.run}/cancel`);
    return `APPLE_CANCELLED_ON_RED run=${decision.run}`;
  }
  if (decision.action === "rerun") {
    await api("POST", `repos/${repo}/actions/runs/${decision.run}/rerun`);
    return `APPLE_RERUN_ON_GREEN run=${decision.run}`;
  }
  return `APPLE_RED_CANCEL_NOTHING ${decision.why}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const repo = process.env.GITHUB_REPOSITORY;
  const pull = process.env.PULL_NUMBER;
  const sha = process.env.HEAD_SHA;
  const result = process.env.JOB_RESULT;
  const ciRun = process.env.CI_RUN_ID || undefined;
  try {
    if (!repo || !pull || !sha) {
      process.stdout.write("APPLE_RED_CANCEL_NOTHING not-a-pull-request\n");
    } else {
      const decision = await decide({ repo, pull, sha, result, ciRun });
      process.stdout.write(`${await applyDecision({ repo, decision })}\n`);
    }
  } catch (error) {
    process.stdout.write(
      `::warning::APPLE_RED_CANCEL_FAILED ${String(error.message ?? error).split("\n")[0]}；apple/iphone 保持原样，需要时在 Actions 页面手动重跑\n`,
    );
  }
}
