import { describe, expect, it } from "vitest";
import {
  fullSuiteStatus,
  NOTES_LIMIT,
  notesWithStatus,
  readableStatus,
  SUITE_WORKFLOW,
  statusLine,
} from "../../scripts/ci/full-suite-status.mjs";

const commits = ["a", "b", "c", "d"].map((letter) => letter.repeat(40));
const [first, second, third, fourth] = commits;
const url = (id) => `https://example.test/${id}`;
const round = (sha, state, red = []) => ({
  sha,
  state,
  run: url(state),
  red: red.map((unit) => ({ unit })),
});
const typing = "ui:HimawariUITests/ChatComposerTests/testTypingBringsUpTheSendButton";

const ask = (sha, { rounds = [], changed = {}, runs = [] } = {}) =>
  fullSuiteStatus({
    repo: "o/r",
    sha,
    load: () => ({ state: { rounds } }),
    git: ([command, ...args]) => {
      if (command === "merge-base")
        return { status: commits.indexOf(args[1]) <= commits.indexOf(args[2]) ? 0 : 1 };
      const [from, to] = args.slice(-2).map((each) => commits.indexOf(each));
      return commits
        .slice(Math.min(from, to) + 1, Math.max(from, to) + 1)
        .flatMap((each) => changed[each] ?? ["packages/domain/src/index.ts"])
        .join("\n");
    },
    readJson: async (endpoint) => {
      expect(endpoint).toBe(
        `repos/o/r/actions/workflows/${SUITE_WORKFLOW}/runs?branch=main&per_page=30`,
      );
      return { workflow_runs: runs };
    },
    isInput: () => true,
  });

describe("整套 iPhone 测试在某个提交上的结果", () => {
  it("这个提交自己那一轮过了就是已通过，红了写出是哪几条", async () => {
    expect(await ask(second, { rounds: [round(second, "green")] })).toMatchObject({
      state: "passed",
    });
    const red = await ask(second, { rounds: [round(second, "red", [typing, "scroll"])] });
    expect(statusLine(red)).toBe(
      "整套 iPhone 测试：有 2 条没过，`ChatComposerTests/testTypingBringsUpTheSendButton`、滚动测速，看 https://example.test/red",
    );
  });

  it("那一轮测的是前后别的提交，中间只差文档就算同一版；差了代码就不算", async () => {
    const rounds = [round(first, "green")];
    const docs = { [second]: ["docs/a.md"], [third]: ["docs/b.md", "README.md"] };
    expect((await ask(third, { rounds, changed: docs })).state).toBe("passed");
    expect((await ask(third, { rounds, changed: { [second]: ["docs/a.md"] } })).state).toBe(
      "missing",
    );
    const later = [round(third, "red", ["scroll"])];
    expect((await ask(second, { rounds: later, changed: docs })).state).toBe("failed");
    const app = { [second]: ["clients/apple/Sources/HimawariManage/Changes/a.md"] };
    expect((await ask(second, { rounds, changed: app })).state).toBe("missing");
  });

  it("同一版测过几轮时用最新的；没跑完、没有结论的那轮不算", async () => {
    const rounds = [round(second, "red", ["scroll"]), round(second, "green")];
    expect((await ask(second, { rounds })).state).toBe("passed");
    expect((await ask(second, { rounds: [...rounds, round(second, "undecided")] })).state).toBe(
      "passed",
    );
    expect((await ask(second, { rounds: [round(second, "undecided")] })).state).toBe("missing");
  });

  it("正在跑或在排队的那轮包含这个提交，就写正在跑；只包含更早的提交不算", async () => {
    const run = (sha, status) => ({ status, head_sha: sha, html_url: url(sha[0]) });
    expect(await ask(second, { runs: [run(fourth, "queued")] })).toEqual({
      state: "running",
      url: url("d"),
    });
    expect((await ask(third, { runs: [run(second, "in_progress")] })).state).toBe("missing");
    expect((await ask(second, { runs: [run(second, "completed")] })).state).toBe("missing");
  });

  it("一次都没跑过就写没跑过；读不到就写没读到，不拦出包也不写成已通过", async () => {
    expect(statusLine(await ask(first))).toBe("整套 iPhone 测试：这个版本还没跑过");
    const status = await readableStatus({
      sha: first,
      load: () => {
        throw new Error("MAIN_IPHONE_STATE_FETCH");
      },
    });
    expect(statusLine(status)).toBe("整套 iPhone 测试：没读到结果");
  });

  it("结果写在测试内容第一行，超过苹果的字数上限时截后面的改动", () => {
    expect(notesWithStatus({ state: "passed" }, "build 9 新增和修改：\n• 甲")).toBe(
      "整套 iPhone 测试：已通过\n\nbuild 9 新增和修改：\n• 甲",
    );
    const failed = { state: "failed", url: "https://x.test/1", red: ["scroll"] };
    const long = notesWithStatus(failed, "字".repeat(5000));
    expect(long.length).toBeLessThanOrEqual(NOTES_LIMIT);
    expect(long.startsWith("整套 iPhone 测试：有 1 条没过，滚动测速，看 https://x.test/1\n")).toBe(
      true,
    );
    expect(long.endsWith("…")).toBe(true);
  });
});
