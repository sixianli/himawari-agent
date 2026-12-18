#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const MERGE_REASON = /^Merge-reason:[ \t]*\S/mu;
const NO_COMMIT = /^0+$/u;

export function parsePushUpdates(text) {
  return String(text)
    .split("\n")
    .map((line) => line.trim().split(/\s+/u))
    .filter((fields) => fields.length === 4)
    .map(([localRef, localSha, remoteRef, remoteSha]) => ({
      localRef,
      localSha,
      remoteRef,
      remoteSha,
    }));
}

export function needlessMainMerges({
  updates,
  main = "refs/remotes/origin/main",
  cwd = process.cwd(),
}) {
  const git = (...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
  const found = [];
  for (const { localSha, remoteRef, remoteSha } of updates) {
    if (NO_COMMIT.test(localSha) || remoteRef === "refs/heads/main") continue;
    const range = NO_COMMIT.test(remoteSha)
      ? [localSha, "--not", main]
      : [`${remoteSha}..${localSha}`];
    const listed = git("rev-list", "--merges", "--parents", ...range);
    if (listed.status !== 0) continue;
    for (const line of listed.stdout.split("\n").filter(Boolean)) {
      const [commit, first, ...others] = line.split(" ");
      if (others.length !== 1) continue;
      if (git("merge-base", "--is-ancestor", others[0], main).status !== 0) continue;
      if (MERGE_REASON.test(git("log", "-1", "--format=%B", commit).stdout)) continue;
      const merged = git("merge-tree", "--write-tree", first, others[0]);
      if (merged.status !== 0) continue;
      const tree = git("rev-parse", `${commit}^{tree}`).stdout.trim();
      if (merged.stdout.split("\n")[0].trim() !== tree) continue;
      found.push({ commit, first });
    }
  }
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const found = needlessMainMerges({ updates: parsePushUpdates(readFileSync(0, "utf8")) });
  for (const { commit, first } of found)
    process.stderr.write(
      `PUSH_NEEDLESS_MAIN_MERGE ${commit} 把 main 合进了分支，但这次合并没有冲突。合并队列的候选会自己合上最新 main（ADR 0353），GitHub 的“落后于 main”提醒不用理；这种合并只会让 PR 上的检查整套重跑、占 Mac。合并提交还没推上去，撤掉它：git reset --hard ${first}，再推。确实需要（例如要让 PR 上的检查用上 main 刚修好的东西），用 git commit --amend 在合并提交说明里加一行 Merge-reason: <原因>\n`,
    );
  process.exitCode = found.length > 0 ? 1 : 0;
}
