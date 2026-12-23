import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  applyDecision,
  decide,
  jobsWithoutMachine,
  MAX_ATTEMPTS,
  SUITE_WORKFLOW,
  scan,
  WATCHED_WORKFLOWS,
} from "../../scripts/ci/capacity-retry.mjs";
import { macRunnerLabel, repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { NIGHTLY_RUN_TITLE } from "../../scripts/ci/main-green.mjs";

const SHA = "a".repeat(40);
const NOT_ACQUIRED =
  "The job was not acquired by Runner of type hosted even after multiple attempts";

const lostEverywhere = [{ id: 1, name: "mac-release/publish", conclusion: "cancelled" }];

function fake({
  jobs = [{ id: 1, conclusion: "cancelled" }],
  notes = { 1: [{ message: NOT_ACQUIRED }] },
  siblings = [],
  pull = { state: "open", draft: false, head: { sha: SHA } },
  runs = [],
} = {}) {
  const calls = [];
  const api = async (method, endpoint) => {
    calls.push(`${method} ${endpoint}`);
    if (endpoint.includes("/jobs?")) return { jobs };
    if (endpoint.includes("/annotations"))
      return notes[endpoint.match(/check-runs\/(\d+)\//u)[1]] ?? [];
    if (endpoint.includes("/pulls/")) return pull;
    if (endpoint.includes("/workflows/") && endpoint.includes("status=completed"))
      return { workflow_runs: runs };
    if (endpoint.includes("/workflows/")) return { workflow_runs: siblings };
    return {};
  };
  return { api, calls };
}
const run = (extra) => ({
  id: 7,
  run_number: 10,
  run_attempt: 1,
  status: "completed",
  conclusion: "cancelled",
  event: "pull_request",
  head_sha: SHA,
  head_branch: "br",
  pull_requests: [{ number: 5 }],
  created_at: new Date().toISOString(),
  ...extra,
});

describe("Mac 作业因 GitHub 机器容量不够被取消时自动重跑", () => {
  it("2026-12-07 的情形：PR 上 apple/iphone 排了几十分钟没分到机器被取消，PR 还是同一个提交 → 重跑失败的作业", async () => {
    const { api, calls } = fake();
    const decision = await decide({ repo: "o/r", workflow: "apple.yml", run: run(), api });
    expect(decision).toEqual({ action: "rerun", run: 7, attempt: 1 });
    expect(await applyDecision({ repo: "o/r", run: run(), decision, api })).toBe(
      "CAPACITY_RETRY run=7 attempt=1->2",
    );
    expect(calls.at(-1)).toBe("POST repos/o/r/actions/runs/7/rerun-failed-jobs");
  });

  it("2026-12-08 的情形：整轮结论被记成 failure，但唯一没成功的作业是排队 15 分钟没分到机器被取消 → 照样重跑；真测试失败（作业是 failure）不重跑", async () => {
    const queued = fake();
    expect(
      await decide({
        repo: "o/r",
        workflow: "apple.yml",
        run: run({ conclusion: "failure" }),
        api: queued.api,
      }),
    ).toEqual({ action: "rerun", run: 7, attempt: 1 });
    const failed = fake({ jobs: [{ id: 1, conclusion: "failure" }], notes: {} });
    expect(
      await decide({
        repo: "o/r",
        workflow: "apple.yml",
        run: run({ conclusion: "failure" }),
        api: failed.api,
      }),
    ).toEqual({ action: "none", why: "not-a-capacity-cancel" });
    const lines = await scan({
      repo: "o/r",
      api: fake({ jobs: lostEverywhere, runs: [run({ conclusion: "failure" })] }).api,
    });
    expect(lines.filter((line) => line.startsWith("CAPACITY_RETRY run="))).toHaveLength(
      WATCHED_WORKFLOWS.length,
    );
  });

  it("被同一个 PR 的新推送顶掉、被人取消、被红了取消的，都不是容量问题，不重跑", async () => {
    for (const notes of [
      {
        1: [
          {
            message:
              "Canceling since a higher priority waiting request for apple-pull_request-5 exists",
          },
        ],
      },
      { 1: [{ message: "The run was canceled by @someone." }] },
      { 1: [] },
    ]) {
      const { api } = fake({ notes });
      expect(await decide({ repo: "o/r", workflow: "apple.yml", run: run(), api })).toEqual({
        action: "none",
        why: "not-a-capacity-cancel",
      });
    }
  });

  it("只要还有别的作业是真失败，就不重跑", async () => {
    const { api } = fake({
      jobs: [
        { id: 1, conclusion: "cancelled" },
        { id: 2, conclusion: "failure" },
      ],
    });
    expect((await decide({ repo: "o/r", workflow: "apple.yml", run: run(), api })).action).toBe(
      "none",
    );
  });

  it("合并后整套测试：一台 Mac 跑出红的、另一台没分到机器，只重排没分到的那台和它后面的，不重跑已经有结果的", async () => {
    const push = run({ event: "push", conclusion: "failure", head_branch: "main" });
    const jobs = [
      { id: 1, name: "main-iphone/rerun", conclusion: "cancelled" },
      { id: 2, name: "main-iphone/part 1", conclusion: "failure" },
      { id: 3, name: "main-iphone/part 2", conclusion: "cancelled" },
      { id: 4, name: "main-iphone/verdict", conclusion: "success" },
    ];
    const lost = [{ message: NOT_ACQUIRED }];
    const mixed = fake({ jobs, notes: { 1: lost, 3: lost } });
    const decision = await decide({
      repo: "o/r",
      workflow: SUITE_WORKFLOW,
      run: push,
      api: mixed.api,
    });
    expect(decision).toEqual({ action: "rerun-job", job: 3, run: 7, attempt: 1 });
    await applyDecision({ repo: "o/r", run: push, decision, api: mixed.api });
    expect(mixed.calls.at(-1)).toBe("POST repos/o/r/actions/jobs/3/rerun");
    expect(await jobsWithoutMachine({ repo: "o/r", runId: 7, api: mixed.api })).toMatchObject([
      { name: "main-iphone/rerun" },
      { name: "main-iphone/part 2" },
    ]);

    const onlyRed = fake({ jobs: jobs.filter((job) => job.id === 2 || job.id === 4) });
    expect(
      await decide({ repo: "o/r", workflow: SUITE_WORKFLOW, run: push, api: onlyRed.api }),
    ).toEqual({ action: "none", why: "not-a-capacity-cancel" });
    const brokenVerdict = fake({
      jobs: [...jobs.slice(0, 3), { id: 4, name: "main-iphone/verdict", conclusion: "failure" }],
      notes: { 1: lost, 3: lost },
    });
    expect(
      await decide({ repo: "o/r", workflow: SUITE_WORKFLOW, run: push, api: brokenVerdict.api }),
    ).toEqual({ action: "none", why: "not-a-capacity-cancel" });
  });

  it("已经有更新的一轮、PR 关了、转草稿、或提交变了：不重跑", async () => {
    const check = async (setup, why) => {
      const { api } = fake(setup);
      expect(await decide({ repo: "o/r", workflow: "apple.yml", run: run(), api })).toEqual({
        action: "none",
        why,
      });
    };
    await check({ siblings: [{ id: 8, run_number: 11 }] }, "superseded-by=8");
    await check({ pull: { state: "closed", head: { sha: SHA } } }, "pull-request-closed");
    await check({ pull: { state: "open", draft: true, head: { sha: SHA } } }, "pull-request-draft");
    await check(
      { pull: { state: "open", draft: false, head: { sha: "b".repeat(40) } } },
      "not-the-current-head",
    );
  });

  it("推送、定时、手动触发的运行没分到 Mac 都重跑；重跑有上限", async () => {
    const { api } = fake();
    for (const [workflow, event, why] of [
      ["testflight.yml", "push", "main 上的推送"],
      ["testflight.yml", "schedule", "每天定时出包没分到 Mac 时不重跑，那天就没有包"],
      [
        "testflight.yml",
        "workflow_dispatch",
        "每天出包由生产机定时器用手动触发的方式启动（I-261205-eiit，12-14 运行 493）",
      ],
      [
        "apple-screens.yml",
        "workflow_dispatch",
        "12-23 PR 1587 的截图 51190712615 没分到 Mac，只能靠人重跑",
      ],
      ["apple.yml", "workflow_dispatch", "手动跑的审计没分到 Mac"],
    ])
      expect(
        (
          await decide({
            repo: "o/r",
            workflow,
            run: run({ event, head_branch: "main", pull_requests: [] }),
            api,
          })
        ).action,
        why,
      ).toBe("rerun");
    expect(
      await decide({
        repo: "o/r",
        workflow: "apple.yml",
        run: run({ run_attempt: MAX_ATTEMPTS }),
        api,
      }),
    ).toEqual({ action: "none", why: "attempts-exhausted" });
  });

  it("准点触发的那晚没分到 Mac：后来手动跑的一次不算更新的一轮，照样补；下一晚的才算", async () => {
    const nightly = run({
      event: "workflow_dispatch",
      display_title: NIGHTLY_RUN_TITLE,
      head_branch: "main",
      pull_requests: [],
    });
    const later = (display_title) => ({
      id: 8,
      run_number: 11,
      event: "workflow_dispatch",
      display_title,
    });
    const answer = (sibling) =>
      decide({
        repo: "o/r",
        workflow: "apple.yml",
        run: nightly,
        api: fake({ siblings: [sibling] }).api,
      });
    expect(await answer(later("Apple"))).toMatchObject({ action: "rerun" });
    expect(await answer(later(NIGHTLY_RUN_TITLE))).toEqual({
      action: "none",
      why: "superseded-by=8",
    });
  });

  describe("每晚出的 Mac 安装包（12-23 运行 51190140476 没分到 Mac，那晚没有包，也没人重跑）", () => {
    const nightly = run({ event: "schedule", conclusion: "failure", head_branch: "main" });
    const lostPublish = [
      { id: 2, name: "mac-release/changes", conclusion: "success" },
      { id: 1, name: "mac-release/publish", conclusion: "cancelled" },
      { id: 3, name: "mac-release/check-notarization", conclusion: "skipped" },
    ];
    const withLaterRun = (jobs, later) => {
      const { api, calls } = fake({ jobs, siblings: [{ id: 8, run_number: 11 }] });
      return {
        calls,
        api: async (method, endpoint) =>
          endpoint.includes("/runs/8/jobs?") ? { jobs: later } : api(method, endpoint),
      };
    };

    it("后面每半小时查一次公证的那些运行不算更新的一轮，照样重跑", async () => {
      const { api } = withLaterRun(lostPublish, [
        { id: 9, name: "mac-release/publish", conclusion: "skipped" },
        { id: 10, name: "mac-release/check-notarization", conclusion: "success" },
      ]);
      expect(await decide({ repo: "o/r", workflow: "mac-release.yml", run: nightly, api })).toEqual(
        { action: "rerun", run: 7, attempt: 1 },
      );
    });

    it("反向：后面已经有一轮重新出包，就不补旧的", async () => {
      const { api } = withLaterRun(lostPublish, [
        { id: 9, name: "mac-release/publish", conclusion: null },
      ]);
      expect(await decide({ repo: "o/r", workflow: "mac-release.yml", run: nightly, api })).toEqual(
        { action: "none", why: "superseded-by=8" },
      );
    });

    it("反向：没分到 Mac 的是公证通过后的发布，下一个半小时会自己再来，不重跑，免得同一个包发两遍", async () => {
      const { api } = fake({
        jobs: [
          { id: 2, name: "mac-release/publish", conclusion: "skipped" },
          { id: 1, name: "mac-release/finish", conclusion: "cancelled" },
        ],
      });
      expect(await decide({ repo: "o/r", workflow: "mac-release.yml", run: nightly, api })).toEqual(
        { action: "none", why: "not-the-turn-job" },
      );
    });
  });

  it("定时扫描：只看最近 24 小时被取消的运行，重跑该重跑的，读不到的只告警不中断", async () => {
    const old = run({ id: 3, created_at: new Date(Date.now() - 30 * 3600 * 1000).toISOString() });
    const { api, calls } = fake({
      jobs: lostEverywhere,
      runs: [run(), old, run({ id: 9, conclusion: "success" })],
    });
    const lines = await scan({ repo: "o/r", api });
    expect(lines.filter((line) => line.startsWith("CAPACITY_RETRY run="))).toHaveLength(
      WATCHED_WORKFLOWS.length,
    );
    expect(calls.some((call) => call.includes("runs/3/"))).toBe(false);
    const broken = await scan({
      repo: "o/r",
      api: async (_method, endpoint) => {
        if (endpoint.includes("status=completed")) return { workflow_runs: [run()] };
        throw new Error("boom");
      },
    });
    expect(broken[0]).toMatch(/^::warning::CAPACITY_RETRY_FAILED run=7 boom/u);
  });

  it("工作流盯着的名字和脚本里每个工作流文件的名字一致，并且带 actions: write", () => {
    const workflow = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/capacity-retry.yml"), "utf8"),
    );
    const names = WATCHED_WORKFLOWS.map(
      (file) =>
        parse(readFileSync(path.join(repositoryRoot, ".github/workflows", file), "utf8")).name,
    );
    expect(workflow.on.workflow_run.workflows).toEqual(names);
    expect(workflow.permissions.actions).toBe("write");
  });

  it("每个要用 Mac 的工作流都在看着的名单里，新加一个漏登记就红（I-261209-l9v2 第 4 次）", () => {
    const directory = path.join(repositoryRoot, ".github/workflows");
    const usesMac = (file) =>
      Object.values(parse(readFileSync(path.join(directory, file), "utf8")).jobs).some((job) =>
        [job["runs-on"]].flat().includes(macRunnerLabel),
      );
    expect([...WATCHED_WORKFLOWS].sort()).toEqual(
      readdirSync(directory)
        .filter((file) => file.endsWith(".yml") && usesMac(file))
        .sort(),
    );
  });
});
