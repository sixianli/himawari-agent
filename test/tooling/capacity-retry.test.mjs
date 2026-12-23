import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  applyDecision,
  decide,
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
  pulls = [{ number: 5, draft: false, head: { sha: SHA } }],
  runs = [],
  onlyWorkflow = "",
  branches = { br: SHA },
} = {}) {
  const calls = [];
  const api = async (method, endpoint) => {
    calls.push(`${method} ${endpoint}`);
    if (endpoint.includes("/jobs?")) return { jobs };
    if (endpoint.includes("/annotations"))
      return notes[endpoint.match(/check-runs\/(\d+)\//u)[1]] ?? [];
    if (endpoint.includes("/pulls?")) return pulls;
    if (endpoint.includes("/git/matching-refs/heads/")) {
      const prefix = decodeURIComponent(endpoint.split("/heads/")[1]);
      return Object.entries(branches)
        .filter(([name]) => name.startsWith(prefix))
        .map(([name, sha]) => ({ ref: `refs/heads/${name}`, object: { sha } }));
    }
    if (endpoint.includes("/workflows/") && (!onlyWorkflow || endpoint.includes(onlyWorkflow)))
      return { workflow_runs: [...siblings, ...runs] };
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
const later = (extra) =>
  run({ id: 8, run_number: 11, status: "in_progress", conclusion: null, ...extra });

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

  it("已经有更新的一轮、PR 关了、转草稿、或提交变了：不重跑", async () => {
    const check = async (setup, why) => {
      const { api } = fake(setup);
      expect(await decide({ repo: "o/r", workflow: "apple.yml", run: run(), api })).toEqual({
        action: "none",
        why,
      });
    };
    await check({ siblings: [later()] }, "superseded-by=8");
    await check({ pulls: [] }, "pull-request-closed");
    await check({ pulls: [{ number: 5, draft: true, head: { sha: SHA } }] }, "pull-request-draft");
    await check(
      { pulls: [{ number: 5, draft: false, head: { sha: "b".repeat(40) } }] },
      "not-the-current-head",
    );
  });

  it("别的分支、或同一条分支上另一种触发方式的新运行，不算更新的一轮", async () => {
    for (const sibling of [later({ head_branch: "br-2" }), later({ event: "workflow_dispatch" })])
      expect(
        await decide({
          repo: "o/r",
          workflow: "apple.yml",
          run: run(),
          api: fake({ siblings: [sibling] }).api,
        }),
      ).toMatchObject({ action: "rerun" });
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

  it("分支上手动开的截图没分到 Mac：分支没动就重跑，分支有了新提交或已经删掉就不重跑（12-23 运行 51249047847、51255322272 放回来拍的是旧提交，和 PR 抢 Mac）", async () => {
    const screens = run({ event: "workflow_dispatch", pull_requests: [] });
    const answer = (branches, extra = {}) =>
      decide({
        repo: "o/r",
        workflow: "apple-screens.yml",
        run: { ...screens, ...extra },
        api: fake({ branches }).api,
      });
    const moved = "b".repeat(40);
    expect(await answer({ br: SHA, "br-2": moved })).toMatchObject({ action: "rerun" });
    expect(await answer({ br: moved })).toEqual({ action: "none", why: "branch-moved" });
    expect(await answer({ "br-2": SHA })).toEqual({ action: "none", why: "branch-moved" });
    expect(await answer({ main: moved }, { head_branch: "main" })).toMatchObject({
      action: "rerun",
    });
  });

  it("准点触发的那晚没分到 Mac：后来手动跑的一次不算更新的一轮，照样补；下一晚的才算", async () => {
    const nightly = run({
      event: "workflow_dispatch",
      display_title: NIGHTLY_RUN_TITLE,
      head_branch: "main",
      pull_requests: [],
    });
    const next = (display_title) =>
      later({ event: "workflow_dispatch", display_title, head_branch: "main" });
    const answer = (sibling) =>
      decide({
        repo: "o/r",
        workflow: "apple.yml",
        run: nightly,
        api: fake({ siblings: [sibling] }).api,
      });
    expect(await answer(next("Apple"))).toMatchObject({ action: "rerun" });
    expect(await answer(next(NIGHTLY_RUN_TITLE))).toEqual({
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
    const withLaterRun = (jobs, laterJobs) => {
      const { api, calls } = fake({ jobs, siblings: [later({ head_branch: "main" })] });
      return {
        calls,
        api: async (method, endpoint) =>
          endpoint.includes("/runs/8/jobs?") ? { jobs: laterJobs } : api(method, endpoint),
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
        if (endpoint.includes("/workflows/")) return { workflow_runs: [run()] };
        throw new Error("boom");
      },
    });
    expect(broken[0]).toMatch(/^::warning::CAPACITY_RETRY_FAILED run=7 boom/u);
  });

  it("扫一遍只为还可能要重跑的运行去问 GitHub：108 个被取消的旧运行不多花一次（12-23 一遍要问 130 多次，把仓库每小时的次数用完，自动上线跟着失败，I-261223-tg08）", async () => {
    const lostJobs = Array.from({ length: 6 }, (_, index) => ({
      id: index + 1,
      name: `job ${index}`,
      conclusion: "cancelled",
    }));
    const notes = Object.fromEntries(
      lostJobs.map(({ id }) => [id, [{ message: "The run was canceled by @someone." }]]),
    );
    const stale = Array.from({ length: 27 }, (_, index) => [
      run({ id: 1000 + index, run_number: index, head_branch: "br" }),
      run({ id: 2000 + index, head_branch: `closed-${index}`, pull_requests: [{ number: 900 }] }),
      run({ id: 3000 + index, head_branch: `draft-${index}`, pull_requests: [{ number: 6 }] }),
      run({ id: 4000 + index, head_branch: `moved-${index}`, pull_requests: [{ number: 7 }] }),
    ]).flat();
    const current = run({ id: 7, run_number: 100, conclusion: "failure" });
    const setup = {
      jobs: lostJobs,
      notes,
      pulls: [
        { number: 5, draft: false, head: { sha: SHA } },
        { number: 6, draft: true, head: { sha: SHA } },
        { number: 7, draft: false, head: { sha: "b".repeat(40) } },
      ],
    };
    const requests = async (runs) => {
      const { api, calls } = fake({ ...setup, runs, onlyWorkflow: "/apple.yml/" });
      await scan({ repo: "o/r", api });
      return calls;
    };
    const listings = WATCHED_WORKFLOWS.length + 1;
    const superseding = run({ id: 8, run_number: 101, status: "in_progress", conclusion: null });
    expect(await requests([superseding, ...stale])).toHaveLength(listings);
    expect(await requests([current, ...stale])).toHaveLength(listings + 2);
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

  it("每个要用 Mac 的工作流都在看着的名单里，新加一个漏登记就红（I-261209-l9v2 第 4 次）；整套测试不用重跑，它把没分到机器的那份放回去", () => {
    const directory = path.join(repositoryRoot, ".github/workflows");
    const usesMac = (file) =>
      Object.values(parse(readFileSync(path.join(directory, file), "utf8")).jobs).some((job) =>
        [job["runs-on"]].flat().includes(macRunnerLabel),
      );
    expect([...WATCHED_WORKFLOWS, SUITE_WORKFLOW].sort()).toEqual(
      readdirSync(directory)
        .filter((file) => file.endsWith(".yml") && usesMac(file))
        .sort(),
    );
  });
});
