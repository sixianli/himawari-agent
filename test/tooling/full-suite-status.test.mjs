import { describe, expect, it } from "vitest";
import {
  fullSuiteStatus,
  NOTES_LIMIT,
  notesWithStatus,
  readableStatus,
  statusLine,
  suiteState,
} from "../../scripts/ci/full-suite-status.mjs";

const done = (name, conclusion) => ({ name, status: "completed", conclusion });
const scope = done("apple/changes", "success");
const scheduled = { event: "schedule", status: "completed" };

describe("整套 iPhone 测试在某个提交上的结果", () => {
  it.each([
    ["过了", scheduled, [scope, done("apple/iphone", "success")], "passed"],
    ["红了", scheduled, [scope, done("apple/iphone", "failure")], "failed"],
    ["超时", scheduled, [scope, done("apple/iphone", "timed_out")], "failed"],
    [
      "审计红了不算整套测试红",
      scheduled,
      [scope, done("apple/iphone", "success"), done("apple/iphone-accessibility 0/5", "failure")],
      "passed",
    ],
    [
      "还在跑",
      { event: "schedule", status: "in_progress" },
      [scope, { name: "apple/iphone", status: "in_progress", conclusion: null }],
      "running",
    ],
    [
      "作业还没建出来",
      { event: "schedule", status: "queued" },
      [{ name: "apple/changes", status: "queued", conclusion: null }],
      "running",
    ],
    ["上次全绿以后没有要测的改动", scheduled, [scope, done("apple/iphone", "skipped")], "passed"],
    [
      "判断范围那一步自己红了，跳过不能算过",
      scheduled,
      [done("apple/changes", "failure"), done("apple/iphone", "skipped")],
      "missing",
    ],
    [
      "手动只跑审计，跳过不能算过",
      { event: "workflow_dispatch", status: "completed" },
      [scope, done("apple/iphone", "skipped")],
      "missing",
    ],
    ["被取消", scheduled, [scope, done("apple/iphone", "cancelled")], "missing"],
  ])("%s", (_label, run, jobs, state) => {
    expect(suiteState(run, jobs)).toBe(state);
  });

  const api = (runs, jobsByRun) => ({
    repo: "o/r",
    sha: "a".repeat(40),
    readJson: async (endpoint) => {
      expect(endpoint).toContain(`head_sha=${"a".repeat(40)}`);
      return { workflow_runs: runs };
    },
    readPages: async (endpoint, pick) =>
      pick({ jobs: jobsByRun[endpoint.match(/runs\/(\d+)/u)[1]] }),
  });
  const run = (id, created_at, extra = {}) => ({
    id,
    created_at,
    status: "completed",
    event: "schedule",
    html_url: `https://example.test/${id}`,
    ...extra,
  });

  it("取最新一次有结论的运行，被取消的往前找，PR 上的运行不算", async () => {
    const status = await fullSuiteStatus(
      api(
        [
          run(1, "2026-12-20T00:00:00Z"),
          run(2, "2026-12-21T00:00:00Z"),
          run(3, "2026-12-22T00:00:00Z", { event: "pull_request" }),
        ],
        {
          1: [scope, done("apple/iphone", "failure")],
          2: [scope, done("apple/iphone", "cancelled")],
          3: [scope, done("apple/iphone", "success")],
        },
      ),
    );
    expect(status).toEqual({ state: "failed", url: "https://example.test/1" });
  });

  it("这个提交一次都没跑过就写没跑过，不写成已通过", async () => {
    const status = await fullSuiteStatus(api([], {}));
    expect(status).toEqual({ state: "missing" });
    expect(statusLine(status)).toBe("整套 iPhone 测试：这个版本还没跑过");
  });

  it("GitHub 接口出错时写没读到，不拦出包也不写成已通过", async () => {
    const status = await readableStatus({
      repo: "o/r",
      sha: "a".repeat(40),
      readJson: async () => {
        throw new Error("HTTP 502");
      },
    });
    expect(statusLine(status)).toBe("整套 iPhone 测试：没读到结果");
  });

  it("结果写在测试内容第一行，超过苹果的字数上限时截后面的改动", () => {
    expect(notesWithStatus({ state: "passed" }, "build 9 新增和修改：\n• 甲")).toBe(
      "整套 iPhone 测试：已通过\n\nbuild 9 新增和修改：\n• 甲",
    );
    const long = notesWithStatus({ state: "failed", url: "https://x.test/1" }, "字".repeat(5000));
    expect(long.length).toBeLessThanOrEqual(NOTES_LIMIT);
    expect(long.startsWith("整套 iPhone 测试：有没过的，看 https://x.test/1\n")).toBe(true);
    expect(long.endsWith("…")).toBe(true);
  });
});
