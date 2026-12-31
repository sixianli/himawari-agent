import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { githubExpression } from "../../scripts/ci/contracts.mjs";
import { isMacRunner } from "../../scripts/ci/platforms.mjs";
import { decide, headParents, main } from "../../scripts/ci/pr-rerun-merge.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
const workflowsDir = path.join(repositoryRoot, ".github/workflows");

const RUN_50388238093 = {
  prHead: "d361fa28b336446adbbba049c08f476f50718ef1",
  baseOfFirstAttempt: "efaa4f2b41603202591751e36d3ce39bed9801f6",
  mainWhenAttempt3Ran: "d8e65b0d0e1b27009d648652836468bcbd0ff411",
};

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

function commitFile(cwd, name, content = name) {
  writeFileSync(path.join(cwd, name), content);
  git(cwd, "add", name);
  git(cwd, "commit", "-q", "-m", name);
}

function makePullMerge(origin) {
  git(origin, "checkout", "-q", "--detach", "main");
  git(origin, "merge", "-q", "--no-ff", "-m", "merge", "pr");
  git(origin, "update-ref", "refs/pull/1/merge", "HEAD");
  git(origin, "update-ref", "refs/pull/1/head", "pr");
  git(origin, "checkout", "-q", "main");
  return git(origin, "rev-parse", "refs/pull/1/merge");
}

function pullRequestRun({ prChanges = "pr-own.txt" } = {}) {
  const origin = mkdtempSync(path.join(tmpdir(), "pr-rerun-origin-"));
  git(origin, "init", "-q", "-b", "main");
  commitFile(origin, "shared.txt", "start\n");
  git(origin, "checkout", "-q", "-b", "pr");
  if (prChanges === "shared.txt") commitFile(origin, "shared.txt", "from the pr\n");
  else commitFile(origin, prChanges);
  git(origin, "checkout", "-q", "main");
  const firstMerge = makePullMerge(origin);
  const runner = mkdtempSync(path.join(tmpdir(), "pr-rerun-runner-"));
  git(runner, "init", "-q");
  git(runner, "remote", "add", "origin", `file://${origin}`);
  git(runner, "fetch", "-q", "--depth=1", "origin", `+${firstMerge}:refs/remotes/pull/1/merge`);
  git(runner, "checkout", "-q", "--force", "refs/remotes/pull/1/merge");
  return { origin, runner, firstMerge };
}

function rerunEnv(attempt) {
  return {
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_RUN_ATTEMPT: String(attempt),
    GITHUB_BASE_REF: "main",
    PR_NUMBER: "1",
  };
}

const quiet = { wait: async () => {}, log: () => {} };

describe("[I-261219-0hdp] PR 检查重跑时测合在最新 main 上的代码", () => {
  const rerun = {
    event: "pull_request",
    attempt: "3",
    tested: [RUN_50388238093.baseOfFirstAttempt, RUN_50388238093.prHead],
    baseTip: RUN_50388238093.mainWhenAttempt3Ran,
    liveHead: RUN_50388238093.prHead,
  };

  it("PR 1465 的运行 50388238093 第 3 次：旧做法测 12-18 21:05Z 合在 efaa4f2b4 上的提交，新做法改合在当时的 main 上", () => {
    expect(decide(rerun)).toEqual({
      action: "merge",
      oldBase: RUN_50388238093.baseOfFirstAttempt,
      baseTip: RUN_50388238093.mainWhenAttempt3Ran,
      prHead: RUN_50388238093.prHead,
    });
  });

  it("第一次运行、main 没动时照常；PR 之后又推送过时报错", () => {
    expect(decide({ ...rerun, attempt: "1" }).action).toBe("keep");
    expect(decide({ ...rerun, event: "push" }).action).toBe("keep");
    expect(decide({ ...rerun, baseTip: RUN_50388238093.baseOfFirstAttempt }).action).toBe("keep");
    expect(decide({ ...rerun, liveHead: "e".repeat(40) }).action).toBe("superseded");
  });

  it("只取一层历史的检出在重跑时换成合在最新 main 上的提交，main 后来合进的修复和 PR 自己的改动都在", async () => {
    const { origin, runner, firstMerge } = pullRequestRun();
    commitFile(origin, "fix-merged-to-main-later.txt");
    const mainNow = git(origin, "rev-parse", "main");
    const prHead = git(origin, "rev-parse", "pr");
    expect(await main({ env: rerunEnv(1), cwd: runner, ...quiet })).toBe(0);
    expect(git(runner, "rev-parse", "HEAD")).toBe(firstMerge);
    expect(await main({ env: rerunEnv(2), cwd: runner, ...quiet })).toBe(0);
    expect(headParents(runner)).toEqual([mainNow, prHead]);
    expect(existsSync(path.join(runner, "fix-merged-to-main-later.txt"))).toBe(true);
    expect(existsSync(path.join(runner, "pr-own.txt"))).toBe(true);
    expect(git(runner, "diff", "--name-only", "HEAD^1", "HEAD")).toBe("pr-own.txt");
    expect(git(runner, "status", "--porcelain")).toBe("");
  });

  it("PR 和最新 main 冲突时报错，说清是哪个文件，不在旧 main 上重测", async () => {
    const { origin, runner, firstMerge } = pullRequestRun({ prChanges: "shared.txt" });
    commitFile(origin, "shared.txt", "changed on main later\n");
    const lines = [];
    expect(
      await main({
        env: rerunEnv(2),
        cwd: runner,
        wait: async () => {},
        log: (line) => lines.push(line),
      }),
    ).toBe(1);
    expect(lines.join("\n")).toMatch(/PR_RERUN_CONFLICT.*shared\.txt/u);
    expect(git(runner, "rev-parse", "HEAD")).toBe(firstMerge);
  });

  it("每个 PR 触发的工作流里，会在 PR 上跑的 Mac 作业没指定 ref 的检出（连同失败后再来的那次）后面紧跟这一步", () => {
    const checksOutTheMerge = (step) =>
      String(step.uses ?? "").startsWith("actions/checkout@") && !step.with?.ref;
    const missing = [];
    let macJobs = 0;
    for (const name of readdirSync(workflowsDir).filter((file) => /\.ya?ml$/u.test(file))) {
      const workflow = parse(readFileSync(path.join(workflowsDir, name), "utf8"));
      const on = workflow.on ?? workflow[true];
      const triggers =
        typeof on === "string" ? [on] : Array.isArray(on) ? on : Object.keys(on ?? {});
      if (!triggers.includes("pull_request")) continue;
      for (const [job, definition] of Object.entries(workflow.jobs ?? {})) {
        if (!isMacRunner(String(definition["runs-on"] ?? ""))) continue;
        const condition = String(definition.if ?? "");
        const onlyByHand =
          !condition.includes("||") &&
          condition.includes("github.event_name == 'workflow_dispatch'");
        if (onlyByHand || /github\.event_name != 'pull_request'(?! \|\|)/u.test(condition))
          continue;
        macJobs += 1;
        const steps = definition.steps ?? [];
        steps.forEach((step, index) => {
          if (!checksOutTheMerge(step)) return;
          const next = steps[index + 1] ?? {};
          if (checksOutTheMerge(next)) return;
          if (
            next.run !== "node scripts/ci/pr-rerun-merge.mjs" ||
            next.if !== undefined ||
            next.env?.PR_NUMBER !== githubExpression("github.event.pull_request.number")
          )
            missing.push(`${name} ${job}`);
        });
      }
    }
    expect(missing).toEqual([]);
    expect(macJobs).toBeGreaterThanOrEqual(2);
  });
});
