import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  HOLD_POLL_MS,
  HOLD_ROUNDS,
  holdMacQueue,
  notResumed,
  recoverYielded,
  resumeYielded,
  yieldMacQueue,
} from "../../scripts/ci/testflight-priority.mjs";

function fakeGitHub({ runs, jobs, pulls = {}, siblings = {} }) {
  const calls = [];
  const api = async (method, endpoint) => {
    calls.push(`${method} ${endpoint}`);
    if (method === "POST") return {};
    const listed = endpoint.match(/workflows\/([^/]+)\/runs\?status=(\w+)/u);
    if (listed)
      return {
        workflow_runs: runs.filter(
          (run) => run.path.endsWith(listed[1]) && run.status === listed[2],
        ),
      };
    const sibling = endpoint.match(/workflows\/([^/]+)\/runs\?event=/u);
    if (sibling) return { workflow_runs: siblings[sibling[1]] ?? [] };
    const jobList = endpoint.match(/runs\/(\d+)\/jobs/u);
    if (jobList) return { jobs: jobs[jobList[1]] ?? [] };
    const pull = endpoint.match(/pulls\/(\d+)$/u);
    if (pull) return pulls[pull[1]];
    const run = endpoint.match(/actions\/runs\/(\d+)$/u);
    if (run) return runs.find((entry) => String(entry.id) === run[1]);
    throw new Error(`unexpected ${endpoint}`);
  };
  return { api, calls };
}

const mac = (status) => ({ name: "apple/iphone", labels: ["macos-26"], status });
const linux = (status) => ({ name: "apple/changes", labels: ["ubuntu-24.04"], status });

describe("出包先拿 Mac：排队中、还没开跑的苹果检查让到出包后面", () => {
  it("只取消 PR 和定时触发的、Mac 作业都还在排队的运行；Mac 已经在跑的、没有 Mac 作业的、有人手动触发的不动", async () => {
    const runs = [
      {
        id: 1,
        path: ".github/workflows/apple.yml",
        status: "in_progress",
        event: "pull_request",
        head_branch: "a",
      },
      {
        id: 2,
        path: ".github/workflows/apple.yml",
        status: "in_progress",
        event: "pull_request",
        head_branch: "b",
      },
      {
        id: 3,
        path: ".github/workflows/apple.yml",
        status: "queued",
        event: "schedule",
        head_branch: "main",
      },
      {
        id: 4,
        path: ".github/workflows/apple-screens.yml",
        status: "queued",
        event: "workflow_dispatch",
        head_branch: "c",
      },
      {
        id: 5,
        path: ".github/workflows/apple.yml",
        status: "in_progress",
        event: "schedule",
        head_branch: "main",
      },
      {
        id: 6,
        path: ".github/workflows/apple-screens.yml",
        status: "queued",
        event: "pull_request",
        head_branch: "d",
      },
    ];
    const jobs = {
      1: [linux("completed"), mac("queued")],
      2: [linux("completed"), mac("in_progress")],
      3: [linux("queued")],
      4: [mac("queued")],
      5: [mac("in_progress"), { ...mac("queued"), name: "apple/iphone-accessibility 0/3" }],
      6: [mac("queued")],
    };
    const { api, calls } = fakeGitHub({ runs, jobs });
    const { yielded, lines } = await yieldMacQueue({ repo: "o/r", api });
    expect(yielded).toEqual(["1", "6"]);
    expect(calls.filter((call) => call.startsWith("POST"))).toEqual([
      "POST repos/o/r/actions/runs/1/cancel",
      "POST repos/o/r/actions/runs/6/cancel",
    ]);
    expect(lines[0]).toBe(
      "TESTFLIGHT_YIELDED run=1 workflow=apple.yml event=pull_request branch=a",
    );
  });

  it("重新排上：还被取消着、仍是这个 PR 最新一次的才重跑；已被新推送取代、PR 头变了、已经重跑过的跳过", async () => {
    const base = {
      path: ".github/workflows/apple.yml",
      status: "completed",
      conclusion: "cancelled",
      event: "pull_request",
    };
    const runs = [
      {
        ...base,
        id: 11,
        run_number: 11,
        head_branch: "a",
        head_sha: "a1",
        pull_requests: [{ number: 1 }],
      },
      {
        ...base,
        id: 12,
        run_number: 12,
        head_branch: "b",
        head_sha: "b1",
        pull_requests: [{ number: 2 }],
      },
      {
        ...base,
        id: 13,
        run_number: 13,
        head_branch: "c",
        head_sha: "c1",
        pull_requests: [{ number: 3 }],
      },
      { ...base, id: 14, status: "queued", conclusion: null, run_number: 14, head_branch: "d" },
      { ...base, id: 15, run_number: 15, event: "schedule", head_branch: "main" },
    ];
    const pulls = {
      1: { state: "open", draft: false, head: { sha: "a1" } },
      2: { state: "open", draft: false, head: { sha: "b2" } },
      3: { state: "open", draft: false, head: { sha: "c1" } },
    };
    const siblings = { "apple.yml": [{ id: 99, run_number: 99 }] };
    const api = fakeGitHub({ runs, jobs: {}, pulls }).api;
    const withNewer = async (method, endpoint) =>
      endpoint.includes("branch=c")
        ? { workflow_runs: siblings["apple.yml"] }
        : api(method, endpoint);
    const posted = [];
    const lines = await resumeYielded({
      repo: "o/r",
      ids: ["11", "12", "13", "14", "15"],
      api: async (method, endpoint) => {
        if (method === "POST") posted.push(endpoint);
        return withNewer(method, endpoint);
      },
      sleep: async () => {},
    });
    expect(posted).toEqual([
      "repos/o/r/actions/runs/11/rerun-failed-jobs",
      "repos/o/r/actions/runs/15/rerun-failed-jobs",
    ]);
    expect(lines).toEqual([
      "TESTFLIGHT_RESUMED run=11",
      "TESTFLIGHT_RESUME_SKIP run=12 not-the-current-head",
      "TESTFLIGHT_RESUME_SKIP run=13 superseded-by=99",
      "TESTFLIGHT_RESUME_SKIP run=14 state=queued/null",
      "TESTFLIGHT_RESUMED run=15",
    ]);
  });

  it("出包开跑前一直让：期间被自动重跑的、新推送来的检查再取消；开跑后每个只重排一次", async () => {
    const apple = (id, branch) => ({
      id,
      path: ".github/workflows/apple.yml",
      status: "queued",
      conclusion: null,
      event: "pull_request",
      head_branch: branch,
      head_sha: `${branch}1`,
      run_number: id,
      pull_requests: [{ number: id }],
    });
    const runs = [apple(1, "a")];
    const jobs = {
      1: [linux("completed"), mac("queued")],
      900: [{ name: "testflight/upload", status: "queued" }],
    };
    const pulls = {
      1: { state: "open", draft: false, head: { sha: "a1" } },
      2: { state: "open", draft: false, head: { sha: "b1" } },
    };
    const { api } = fakeGitHub({ runs, jobs, pulls });
    const posted = [];
    let round = 0;
    const live = async (method, endpoint) => {
      if (method === "POST") {
        posted.push(endpoint);
        const id = Number(endpoint.match(/runs\/(\d+)/u)[1]);
        const target = runs.find((entry) => entry.id === id);
        if (endpoint.endsWith("/cancel"))
          Object.assign(target, { status: "completed", conclusion: "cancelled" });
        return {};
      }
      return api(method, endpoint);
    };
    const printed = [];
    await holdMacQueue({
      repo: "o/r",
      run: 900,
      api: live,
      print: (line) => printed.push(line),
      sleep: async (ms) => {
        if (ms !== HOLD_POLL_MS) return;
        round += 1;
        if (round === 1) {
          Object.assign(runs[0], { status: "queued", conclusion: null });
          runs.push(apple(2, "b"));
          jobs[2] = [mac("queued")];
        }
        if (round === 2) jobs[900] = [{ name: "testflight/upload", status: "in_progress" }];
      },
    });
    expect(posted).toEqual([
      "repos/o/r/actions/runs/1/cancel",
      "repos/o/r/actions/runs/1/cancel",
      "repos/o/r/actions/runs/2/cancel",
      "repos/o/r/actions/runs/1/rerun-failed-jobs",
      "repos/o/r/actions/runs/2/rerun-failed-jobs",
    ]);
    expect(printed).toContain("TESTFLIGHT_HOLD_DONE yielded=2");
  });

  it("出包一直没开跑也有尽头：让位作业的时限盖得住全部轮次，到点照样重排", async () => {
    const workflow = parse(readFileSync(".github/workflows/testflight.yml", "utf8"));
    expect(workflow.jobs["hold-mac"]["timeout-minutes"] * 60_000).toBeGreaterThan(
      HOLD_POLL_MS * HOLD_ROUNDS + 10 * 60_000,
    );
    const { api } = fakeGitHub({ runs: [], jobs: { 900: [] } });
    let sleeps = 0;
    const printed = [];
    await holdMacQueue({
      repo: "o/r",
      run: 900,
      api,
      rounds: 3,
      print: (line) => printed.push(line),
      sleep: async () => {
        sleeps += 1;
      },
    });
    expect(sleeps).toBe(3);
    expect(printed).toEqual(["TESTFLIGHT_HOLD_DONE yielded=0"]);
  });

  it("让位作业中途被取消时，按它的日志补排让过、还没重排过的", async () => {
    const log = [
      "TESTFLIGHT_YIELDED run=1 workflow=apple.yml event=pull_request branch=a",
      "TESTFLIGHT_YIELDED run=2 workflow=apple.yml event=pull_request branch=b",
      "TESTFLIGHT_YIELDED run=1 workflow=apple.yml event=pull_request branch=a",
      "TESTFLIGHT_RESUMED run=2",
      "TESTFLIGHT_YIELDED run=3 workflow=apple.yml event=pull_request branch=c",
      "TESTFLIGHT_RESUME_SKIP run=3 superseded-by=9",
    ].join("\n");
    expect(notResumed(log)).toEqual(["1"]);
    const runs = [
      {
        id: 1,
        path: ".github/workflows/apple.yml",
        status: "completed",
        conclusion: "cancelled",
        event: "schedule",
        head_branch: "main",
        run_number: 1,
      },
    ];
    const { api, calls } = fakeGitHub({
      runs,
      jobs: { 900: [{ id: 55, name: "testflight/hold-mac" }] },
    });
    const lines = await recoverYielded({
      repo: "o/r",
      run: 900,
      api,
      text: (endpoint) => {
        expect(endpoint).toBe("repos/o/r/actions/jobs/55/logs");
        return log;
      },
      sleep: async () => {},
    });
    expect(lines).toEqual(["TESTFLIGHT_RESUMED run=1"]);
    expect(calls.filter((call) => call.startsWith("POST"))).toEqual([
      "POST repos/o/r/actions/runs/1/rerun-failed-jobs",
    ]);
  });
});
