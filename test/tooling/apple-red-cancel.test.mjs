import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyDecision, decide } from "../../scripts/ci/apple-red-cancel.mjs";

const SHA = "a".repeat(40);
function fake({ state = "open", head = SHA, runs = [], ciRuns = [] } = {}) {
  const calls = [];
  const api = async (method, endpoint) => {
    calls.push(`${method} ${endpoint}`);
    if (endpoint.includes("/pulls/")) return { state, head: { sha: head, ref: "br" } };
    if (endpoint.includes("/workflows/apple.yml/runs")) return { workflow_runs: runs };
    if (endpoint.includes("/workflows/ci.yml/runs")) return { workflow_runs: ciRuns };
    return {};
  };
  return { api, calls };
}
const run = (extra) => ({
  id: 7,
  head_sha: SHA,
  head_branch: "br",
  run_number: 1,
  run_attempt: 1,
  status: "queued",
  conclusion: null,
  ...extra,
});
const input = (api, result) => ({ repo: "o/r", pull: 5, sha: SHA, result, api });

describe("Linux 检查红了就取消同一提交的 Mac 运行，绿了且被取消就重跑", () => {
  it("红：排队或在跑的 apple 运行被取消", async () => {
    for (const status of ["queued", "in_progress"]) {
      const { api, calls } = fake({ runs: [run({ status })] });
      const decision = await decide(input(api, "failure"));
      expect(decision).toEqual({ action: "cancel", run: 7 });
      expect(await applyDecision({ repo: "o/r", decision, api })).toBe(
        "APPLE_CANCELLED_ON_RED run=7",
      );
      expect(calls.at(-1)).toBe("POST repos/o/r/actions/runs/7/cancel");
    }
  });

  it("红：已经跑完的运行不动，不是当前最新提交的不动", async () => {
    const done = fake({ runs: [run({ status: "completed", conclusion: "success" })] });
    expect((await decide(input(done.api, "failure"))).action).toBe("none");
    const stale = fake({ head: "b".repeat(40), runs: [run()] });
    expect(await decide(input(stale.api, "failure"))).toEqual({
      action: "none",
      why: "not-the-current-head",
    });
    const closed = fake({ state: "closed", runs: [run()] });
    expect((await decide(input(closed.api, "failure"))).action).toBe("none");
  });

  it("绿：被取消的运行重跑；其余状态不动", async () => {
    const cancelled = fake({ runs: [run({ status: "completed", conclusion: "cancelled" })] });
    const decision = await decide(input(cancelled.api, "success"));
    expect(decision).toEqual({ action: "rerun", run: 7 });
    expect(await applyDecision({ repo: "o/r", decision, api: cancelled.api })).toBe(
      "APPLE_RERUN_ON_GREEN run=7",
    );
    expect(cancelled.calls.at(-1)).toBe("POST repos/o/r/actions/runs/7/rerun");
    for (const extra of [
      { status: "queued" },
      { status: "completed", conclusion: "success" },
      { status: "completed", conclusion: "failure" },
      { status: "completed", conclusion: "skipped" },
    ]) {
      const other = fake({ runs: [run(extra)] });
      expect((await decide(input(other.api, "success"))).action).toBe("none");
    }
  });

  it("取最新一次运行；被取消的作业本身（result=cancelled）和找不到运行都不动", async () => {
    const both = fake({
      runs: [
        run({ id: 1, run_number: 1, status: "completed", conclusion: "cancelled" }),
        run({ id: 2, run_number: 2, status: "completed", conclusion: "success" }),
      ],
    });
    expect((await decide(input(both.api, "success"))).action).toBe("none");
    expect((await decide(input(both.api, "cancelled"))).action).toBe("none");
    const empty = fake();
    expect(await decide(input(empty.api, "failure"))).toEqual({
      action: "none",
      why: "no-apple-run",
    });
  });
});

describe("只按这一提交最新的一次 CI 的结果动 Mac 运行（事故 I-261205-2tn3）", () => {
  const ci = (extra) => ({ id: 100, head_sha: SHA, run_number: 1, run_attempt: 1, ...extra });
  it("草稿那一轮 CI 红了，不能取消标成准备合并后新起的 Mac 运行", async () => {
    const { api } = fake({
      runs: [run({ id: 9, run_number: 2, status: "queued" })],
      ciRuns: [ci({ id: 100, run_number: 1 }), ci({ id: 101, run_number: 2 })],
    });
    expect(await decide({ ...input(api, "failure"), ciRun: 100 })).toEqual({
      action: "none",
      why: "stale-ci-run",
    });
  });

  it("最新一轮 CI 自己红了照样取消；没带 CI 运行编号时行为不变", async () => {
    const { api } = fake({
      runs: [run({ id: 9, run_number: 2, status: "queued" })],
      ciRuns: [ci({ id: 100, run_number: 1 }), ci({ id: 101, run_number: 2 })],
    });
    expect(await decide({ ...input(api, "failure"), ciRun: 101 })).toEqual({
      action: "cancel",
      run: 9,
    });
    expect(await decide(input(api, "failure"))).toEqual({ action: "cancel", run: 9 });
  });

  it("绿的判断同样只看最新一轮 CI", async () => {
    const { api } = fake({
      runs: [run({ id: 9, run_number: 2, status: "completed", conclusion: "cancelled" })],
      ciRuns: [ci({ id: 100, run_number: 1 }), ci({ id: 101, run_number: 2 })],
    });
    expect((await decide({ ...input(api, "success"), ciRun: 100 })).why).toBe("stale-ci-run");
    expect(await decide({ ...input(api, "success"), ciRun: 101 })).toEqual({
      action: "rerun",
      run: 9,
    });
  });

  it("工作流把触发它的那一轮 CI 的编号交给脚本", () => {
    expect(readFileSync(".github/workflows/apple-red-cancel.yml", "utf8")).toContain(
      "CI_RUN_ID: $" + "{{ github.event.workflow_run.id }}",
    );
  });
});

describe("取消 Mac 运行的工作流不执行 PR 的代码", () => {
  const source = readFileSync(".github/workflows/apple-red-cancel.yml", "utf8");
  it("只在 CI 跑完后触发，且只取默认分支上的那一个脚本", () => {
    expect(source).toMatch(/workflow_run:\s+workflows: \[CI\]\s+types: \[completed\]/u);
    expect(source).not.toMatch(/pull_request(_target)?:/u);
    expect(source).not.toMatch(/^\s+ref:/mu);
    expect(source).not.toMatch(/npm (ci|install|run)|npx /u);
    expect(source).toContain("workflow_run.event == 'pull_request'");
  });

  it("CI 被取消时不开机器：脚本对取消的结果什么都不做，12-21 有约 20 个这样的空作业排在浏览器修复前面", async () => {
    expect(source).toContain(
      `contains(fromJSON('["success","failure"]'), github.event.workflow_run.conclusion)`,
    );
    const nothing = await decide({ repo: "o/r", pull: 1, sha: "a", result: "cancelled" });
    expect(nothing).toEqual({ action: "none", why: "result=cancelled" });
  });
});
