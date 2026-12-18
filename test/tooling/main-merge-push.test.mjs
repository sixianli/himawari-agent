import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { needlessMainMerges, parsePushUpdates } from "../../scripts/check-main-merge-push.mjs";

const NONE = "0".repeat(40);

function repository() {
  const cwd = mkdtempSync(path.join(tmpdir(), "main-merge-push-"));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  const commit = (file, text, message = file) => {
    writeFileSync(path.join(cwd, file), text);
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  commit("shared.txt", "base\n");
  git("checkout", "-q", "-b", "feature");
  const pushed = commit("feature.txt", "feature\n");
  git("checkout", "-q", "main");
  commit("main.txt", "main moved\n");
  git("update-ref", "refs/remotes/origin/main", "main");
  git("checkout", "-q", "feature");
  const push = (remoteSha = pushed) => [
    {
      localRef: "refs/heads/feature",
      localSha: git("rev-parse", "HEAD"),
      remoteRef: "refs/heads/feature",
      remoteSha,
    },
  ];
  return { cwd, git, commit, push, pushed };
}

describe("把 main 合进 PR 分支、却没有冲突的推送被拦下（合并队列自己合最新 main）", () => {
  it("没冲突的 main 合并被认出来，并给出撤掉它要回到的提交", () => {
    const { cwd, git, push, pushed } = repository();
    git("merge", "-q", "--no-edit", "origin/main");
    const merge = git("rev-parse", "HEAD");
    expect(needlessMainMerges({ updates: push(), cwd })).toEqual([
      { commit: merge, first: pushed },
    ]);
    expect(needlessMainMerges({ updates: push(NONE), cwd })).toHaveLength(1);
  });

  it("有冲突、要手工解决的 main 合并放行", () => {
    const { cwd, git, commit, push } = repository();
    git("checkout", "-q", "main");
    commit("shared.txt", "main side\n");
    git("update-ref", "refs/remotes/origin/main", "main");
    git("checkout", "-q", "feature");
    commit("shared.txt", "feature side\n");
    expect(() => git("merge", "-q", "--no-edit", "origin/main")).toThrow();
    writeFileSync(path.join(cwd, "shared.txt"), "resolved\n");
    git("add", "-A");
    git("commit", "-q", "--no-edit");
    expect(needlessMainMerges({ updates: push(), cwd })).toEqual([]);
  });

  it("合并说明里写了 Merge-reason 的放行", () => {
    const { cwd, git, push } = repository();
    git(
      "merge",
      "-q",
      "--no-ff",
      "-m",
      "合进 main\n\nMerge-reason: 要用上 main 刚修好的偶发测试",
      "origin/main",
    );
    expect(needlessMainMerges({ updates: push(), cwd })).toEqual([]);
  });

  it("合的是同名远端分支（别处推上去的提交）不是 main，放行；推 main 本身不查", () => {
    const { cwd, git, commit, push, pushed } = repository();
    git("checkout", "-q", "-b", "elsewhere", pushed);
    commit("other.txt", "pushed from elsewhere\n");
    git("checkout", "-q", "feature");
    commit("mine.txt", "local\n");
    git("merge", "-q", "--no-edit", "elsewhere");
    expect(needlessMainMerges({ updates: push(), cwd })).toEqual([]);
    git("merge", "-q", "--no-edit", "origin/main");
    const updates = push().map((update) => ({ ...update, remoteRef: "refs/heads/main" }));
    expect(needlessMainMerges({ updates, cwd })).toEqual([]);
  });

  it("读得懂 git 交给 pre-push 钩子的每行四段输入", () => {
    expect(parsePushUpdates(`refs/heads/a ${"1".repeat(40)} refs/heads/a ${NONE}\n\n`)).toEqual([
      {
        localRef: "refs/heads/a",
        localSha: "1".repeat(40),
        remoteRef: "refs/heads/a",
        remoteSha: NONE,
      },
    ]);
  });
});
