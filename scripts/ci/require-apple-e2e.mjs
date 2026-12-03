import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { changedFiles, needsIphoneEndToEnd } from "./apple-scope.mjs";
import { getJson } from "./main-green.mjs";

export const APPLE_JOBS = ["apple/changes", "apple/iphone"];

export function latestRun(runs, name) {
  return (
    runs
      .filter((run) => run.name === name && run.app?.slug === "github-actions")
      .sort((a, b) => Number(b.id) - Number(a.id))[0] ?? null
  );
}

export function verdict(runs) {
  const changes = latestRun(runs, "apple/changes");
  const iphone = latestRun(runs, "apple/iphone");
  if (changes?.status === "completed" && changes.conclusion !== "success")
    return { done: true, ok: false, why: `apple/changes ${changes.conclusion}` };
  if (!changes || changes.status !== "completed" || !iphone || iphone.status !== "completed")
    return { done: false };
  if (iphone.conclusion === "success") return { done: true, ok: true, why: "apple/iphone success" };
  if (iphone.conclusion === "skipped")
    return { done: true, ok: true, why: "apple/changes 判定这次改动碰不到 App 和端到端测试的后端" };
  return { done: true, ok: false, why: `apple/iphone ${iphone.conclusion}` };
}

export async function waitForAppleEndToEnd({
  repo,
  sha,
  fetchRuns,
  wait = (ms) => sleep(ms),
  now = () => Date.now(),
  limitMs = 105 * 60 * 1000,
  stepMs = 60 * 1000,
  log = (line) => process.stdout.write(`${line}\n`),
}) {
  const start = now();
  while (true) {
    const result = verdict(await fetchRuns(repo, sha));
    if (result.done) return result;
    if (now() - start >= limitMs) return { done: true, ok: false, why: "timed out" };
    log(`APPLE_E2E_WAITING ${sha.slice(0, 9)} ${Math.round((now() - start) / 60000)} min`);
    await wait(stepMs);
  }
}

async function fetchRuns(repo, sha) {
  const runs = [];
  for (const name of APPLE_JOBS) {
    const page = await getJson(
      `repos/${repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=all&per_page=100`,
    );
    runs.push(...page.check_runs);
  }
  return runs;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const pr = event.pull_request;
  const files = changedFiles(pr.base.sha, pr.head.sha);
  if (!needsIphoneEndToEnd(files)) {
    process.stdout.write("APPLE_E2E_NOT_NEEDED 只改了文档，不用等 iPhone 端到端测试\n");
    process.exit(0);
  }
  const result = await waitForAppleEndToEnd({
    repo: process.env.GITHUB_REPOSITORY,
    sha: pr.head.sha,
    fetchRuns,
  });
  if (result.ok) {
    process.stdout.write(`APPLE_E2E_PASSED ${result.why}\n`);
  } else {
    process.stdout.write(
      `APPLE_E2E_REQUIRED 这个 PR 改了代码，Apple 工作流的 apple/iphone（含真服务器端到端测试）必须在这次提交上成功：${result.why}。修好或重跑 apple/iphone 变绿后，重跑这个 ci/required\n`,
    );
    process.exit(1);
  }
}
