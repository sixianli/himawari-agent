import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const NETWORK_WAITS_MS = [5000, 10000, 20000];
const UNREACHABLE =
  /unable to access '|Could not resolve host|Connection (timed out|reset)|early EOF/iu;
const BOT = {
  GIT_AUTHOR_NAME: "github-actions",
  GIT_AUTHOR_EMAIL: "github-actions@users.noreply.github.com",
  GIT_COMMITTER_NAME: "github-actions",
  GIT_COMMITTER_EMAIL: "github-actions@users.noreply.github.com",
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function run(cwd, args) {
  return spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...BOT } });
}

function git(cwd, args) {
  const result = run(cwd, args);
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

async function network(cwd, args, wait) {
  let result = run(cwd, args);
  for (const ms of NETWORK_WAITS_MS) {
    if (result.status === 0 || !UNREACHABLE.test(result.stderr)) break;
    await wait(ms);
    result = run(cwd, args);
  }
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

export function headParents(cwd) {
  return git(cwd, ["cat-file", "-p", "HEAD"])
    .split("\n")
    .filter((line) => line.startsWith("parent "))
    .map((line) => line.slice("parent ".length));
}

export function decide({ event, attempt, tested, baseTip, liveHead }) {
  if (event !== "pull_request" || Number(attempt) <= 1)
    return { action: "keep", why: "first-attempt" };
  const [oldBase, prHead] = tested;
  if (liveHead !== prHead) return { action: "superseded", prHead, liveHead };
  if (oldBase === baseTip) return { action: "keep", why: "base-current" };
  return { action: "merge", oldBase, baseTip, prHead };
}

async function remoteSha(cwd, ref, wait) {
  const line = await network(cwd, ["ls-remote", "origin", ref], wait);
  return line.split(/\s/u)[0];
}

export async function mergeOntoLatest({ cwd, oldBase, baseTip, prHead, wait = sleep }) {
  const shallow = git(cwd, ["rev-parse", "--is-shallow-repository"]) === "true";
  await network(
    cwd,
    [
      "-c",
      "protocol.version=2",
      "fetch",
      "--no-tags",
      ...(shallow ? ["--depth=1"] : []),
      "origin",
      baseTip,
      oldBase,
      prHead,
    ],
    wait,
  );
  const tested = git(cwd, ["rev-parse", "HEAD"]);
  const merged = run(cwd, [
    "merge-tree",
    "--write-tree",
    "--name-only",
    `--merge-base=${oldBase}`,
    baseTip,
    tested,
  ]);
  if (merged.status !== 0)
    return { conflict: merged.stdout.trim().split("\n").slice(1).filter(Boolean) };
  const tree = merged.stdout.trim().split("\n")[0];
  const commit = git(cwd, [
    "commit-tree",
    tree,
    "-p",
    baseTip,
    "-p",
    prHead,
    "-m",
    `Rerun: merge ${prHead} into ${baseTip}`,
  ]);
  git(cwd, ["checkout", "--quiet", "--force", "--detach", commit]);
  return { commit };
}

export async function main({
  env = process.env,
  cwd = process.cwd(),
  wait = sleep,
  log = console.log,
} = {}) {
  if (env.GITHUB_EVENT_NAME !== "pull_request" || Number(env.GITHUB_RUN_ATTEMPT) <= 1) {
    log("PR_RERUN_MERGE first attempt, testing the merge commit GitHub made for this run");
    return 0;
  }
  const decision = decide({
    event: env.GITHUB_EVENT_NAME,
    attempt: env.GITHUB_RUN_ATTEMPT,
    tested: headParents(cwd),
    baseTip: await remoteSha(cwd, `refs/heads/${env.GITHUB_BASE_REF}`, wait),
    liveHead: await remoteSha(cwd, `refs/pull/${env.PR_NUMBER}/head`, wait),
  });
  if (decision.action === "keep") {
    log(`PR_RERUN_MERGE keep (${decision.why})`);
    return 0;
  }
  if (decision.action === "superseded") {
    log(
      `::error::PR_RERUN_SUPERSEDED 这一轮测的是 ${decision.prHead}，PR 之后又推送了 ${decision.liveHead}；看最新推送的那一轮`,
    );
    return 1;
  }
  const result = await mergeOntoLatest({ cwd, ...decision, wait });
  if (result.conflict) {
    log(
      `::error::PR_RERUN_CONFLICT 重跑要合在最新 ${env.GITHUB_BASE_REF}（${decision.baseTip}）上测，PR 和它在这些文件上冲突：${result.conflict.join("、")}；先把 ${env.GITHUB_BASE_REF} 合进来、解完冲突再推`,
    );
    return 1;
  }
  log(
    `PR_RERUN_MERGE 第一次运行合在 ${decision.oldBase} 上，${env.GITHUB_BASE_REF} 现在是 ${decision.baseTip}；重跑改测合在最新 ${env.GITHUB_BASE_REF} 上的 ${result.commit}`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = await main();
