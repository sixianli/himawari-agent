import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { comparisonBase } from "../../scripts/adr-approval.mjs";
import { changedEntries, pullBase } from "../../scripts/check-core-change-tests.mjs";
import { changedFiles } from "../../scripts/check-incident-runs.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
const workflowsDir = path.join(repositoryRoot, ".github/workflows");

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  }).trim();
}

function commitFile(cwd, name) {
  writeFileSync(path.join(cwd, name), name);
  git(cwd, "add", name);
  git(cwd, "commit", "-q", "-m", name);
}

function pullRequestMergeCheckout() {
  const origin = mkdtempSync(path.join(tmpdir(), "pr-base-origin-"));
  git(origin, "init", "-q", "-b", "main");
  commitFile(origin, "start.txt");
  const staleBase = git(origin, "rev-parse", "HEAD");
  git(origin, "checkout", "-q", "-b", "pr");
  commitFile(origin, "pr-own.txt");
  git(origin, "checkout", "-q", "main");
  commitFile(origin, "other-pr-merged-to-main.txt");
  git(origin, "checkout", "-q", "--detach", "main");
  git(origin, "merge", "-q", "--no-ff", "--no-edit", "pr");
  const mergeCommit = git(origin, "rev-parse", "HEAD");
  git(origin, "update-ref", "refs/pull/1/merge", mergeCommit);
  const checkout = mkdtempSync(path.join(tmpdir(), "pr-base-checkout-"));
  git(checkout, "init", "-q");
  git(checkout, "fetch", "-q", "--depth=1", `file://${origin}`, "refs/pull/1/merge");
  git(checkout, "checkout", "-q", "--detach", "FETCH_HEAD");
  return { origin, checkout, staleBase, mergeCommit };
}

describe("PR 上算“这个 PR 改了什么”的比较起点", () => {
  it("工作流都不拿事件里的 pull_request.base.sha 当比较起点：它停在 PR 上次更新时，main 之后合进来的别的 PR 会被算成这个 PR 的改动", () => {
    const users = readdirSync(workflowsDir)
      .filter((name) => /\.ya?ml$/u.test(name))
      .filter((name) =>
        readFileSync(path.join(workflowsDir, name), "utf8").includes(
          "github.event.pull_request.base.sha",
        ),
      );
    expect(users).toEqual([]);
  });

  it("苹果检查在只取一层历史的合并提交上取到合并那一刻的 main，比出来只有 PR 自己改的文件", () => {
    const workflow = parse(readFileSync(path.join(workflowsDir, "apple.yml"), "utf8"));
    const step = workflow.jobs.changes.steps.find((s) => s.id === "pr-base");
    const { origin, checkout, staleBase } = pullRequestMergeCheckout();
    const output = path.join(checkout, "github-output");
    writeFileSync(output, "");
    execFileSync("bash", ["-e", "-o", "pipefail", "-c", step.run], {
      cwd: checkout,
      env: { ...process.env, GITHUB_OUTPUT: output },
    });
    const base = readFileSync(output, "utf8").match(/^sha=([0-9a-f]{40})$/mu)?.[1];
    expect(base).toBe(git(origin, "rev-parse", "main"));
    const changedFrom = (from) => git(origin, "diff", "--name-only", from, "refs/pull/1/merge");
    expect(changedFrom(base)).toBe("pr-own.txt");
    expect(changedFrom(staleBase).split("\n").sort()).toEqual([
      "other-pr-merged-to-main.txt",
      "pr-own.txt",
    ]);
  });

  it("全历史检出的工作流用 HEAD^1，也是合并那一刻的 main", () => {
    const { origin, mergeCommit } = pullRequestMergeCheckout();
    git(origin, "checkout", "-q", "--detach", mergeCommit);
    expect(git(origin, "rev-parse", "HEAD^1")).toBe(git(origin, "rev-parse", "main"));
    for (const name of ["deploy-rehearsal.yml", "docs-drift.yml"]) {
      expect(readFileSync(path.join(workflowsDir, name), "utf8")).toContain(
        '"$(git rev-parse HEAD^1)"',
      );
    }
  });

  it("脚本里读事件 base.sha 的地方，除了自己核对父提交的 context.mjs，都要经过 pullRequestBase", () => {
    const checksTheParentsItself = ["scripts/ci/context.mjs"];
    const readers = git(repositoryRoot, "grep", "-lE", "base\\??\\.sha", "--", "scripts/*.mjs")
      .split("\n")
      .filter(
        (file) =>
          !readFileSync(path.join(repositoryRoot, file), "utf8").includes("pullRequestBase("),
      );
    expect(readers).toEqual(checksTheParentsItself);
  });

  const pullRequestEvent = (origin, staleBase) => {
    const event = path.join(mkdtempSync(path.join(tmpdir(), "pr-base-event-")), "event.json");
    const pull = { base: { sha: staleBase }, head: { sha: git(origin, "rev-parse", "pr") } };
    writeFileSync(event, JSON.stringify({ pull_request: pull }));
    return event;
  };

  it("核心改动测试检查在合并提交上只看这个 PR 自己改的文件，main 后来合进的别的 PR 不算", () => {
    const { origin, staleBase, mergeCommit } = pullRequestMergeCheckout();
    git(origin, "checkout", "-q", "--detach", mergeCommit);
    const { base } = pullBase(origin, pullRequestEvent(origin, staleBase));
    expect(changedEntries(origin, base).map((entry) => entry.file)).toEqual(["pr-own.txt"]);
  });

  it("ADR 同意检查在合并提交上只看这个 PR 新加的文件，main 后来合进的别的 PR 不算", () => {
    const { origin, staleBase, mergeCommit } = pullRequestMergeCheckout();
    git(origin, "checkout", "-q", "--detach", mergeCommit);
    const { base } = comparisonBase(origin, pullRequestEvent(origin, staleBase));
    expect(git(origin, "diff", "--name-only", `${base}...HEAD`)).toBe("pr-own.txt");
  });

  it("失败运行认领和安全依据：PR 自己又合过一次 main、事件里的 base 还停在更早时，那次合进来的文件也不算", () => {
    const { origin, staleBase } = pullRequestMergeCheckout();
    git(origin, "checkout", "-q", "pr");
    git(origin, "merge", "-q", "--no-edit", "main");
    git(origin, "checkout", "-q", "main");
    commitFile(origin, "later-on-main.txt");
    git(origin, "merge", "-q", "--no-ff", "--no-edit", "pr");
    expect(changedFiles(origin, pullRequestEvent(origin, staleBase))).toEqual(["pr-own.txt"]);
  });

  it("检出的是 PR 自己的头时，从它和 main 的分叉点比起", () => {
    const { origin, staleBase } = pullRequestMergeCheckout();
    const event = pullRequestEvent(origin, git(origin, "rev-parse", "main"));
    git(origin, "checkout", "-q", "pr");
    expect(pullBase(origin, event)).toEqual({ base: staleBase });
    expect(comparisonBase(origin, event)).toEqual({ base: staleBase });
  });
});
