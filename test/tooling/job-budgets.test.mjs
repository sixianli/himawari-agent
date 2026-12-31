import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { githubExpression, repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  checkoutRetryProblems,
  checkoutStallProblems,
  jobBudgetProblems,
  neverOnPullRequests,
  preMergeJobs,
  validateCheckoutRetries,
  validateCheckoutStalls,
  validateJobBudgets,
} from "../../scripts/ci/job-budgets.mjs";

const directory = path.join(repositoryRoot, ".github/workflows");
const workflows = Object.fromEntries(
  readdirSync(directory)
    .filter((name) => /\.ya?ml$/u.test(name))
    .map((name) => [name, readFileSync(path.join(directory, name), "utf8")]),
);
const budgets = JSON.parse(
  readFileSync(path.join(repositoryRoot, "ci/speed-budgets.json"), "utf8"),
);
const limits = { linux: 12, mac: 30 };
const one = (job, on = "pull_request:") => ({
  "a.yml": `on:\n  ${on}\njobs:\n  slow:\n    runs-on: ubuntu-24.04\n${job}`,
});

describe("合并前每个作业都有时间上限 [ADR-0373]", () => {
  it("现有的工作流都在上限以内，例外写明决定的出处和实测", () => {
    expect(jobBudgetProblems(workflows, budgets.preMergeMinutes)).toEqual([]);
    expect(existsSync(path.join(repositoryRoot, budgets.decidedIn))).toBe(true);
    for (const { why } of budgets.preMergeMinutes.longer) expect(why).toMatch(/\d+ 分钟|\d 分钟/u);
    const ids = preMergeJobs(workflows).map(({ file, id }) => `${file}/${id}`);
    expect(ids).toEqual(
      expect.arrayContaining([
        "ci.yml/static",
        "ci.yml/tests",
        "ci.yml/required",
        "apple.yml/iphone",
        "deploy-rehearsal.yml/rehearse",
      ]),
    );
    expect(ids).not.toContain("apple.yml/scroll");
    expect(ids).not.toContain("send-bench.yml/send-bench");
  });

  it("把哪个作业改到上限以上都拦下，不只看汇总里的那几个", () => {
    for (const { file, id, waits } of preMergeJobs(workflows)) {
      const longer = budgets.preMergeMinutes.longer.find(
        (entry) => entry.workflow === file && entry.job === id,
      );
      const slow = parseDocument(workflows[file]);
      slow.setIn(["jobs", id, "timeout-minutes"], 61 + waits);
      expect(() =>
        validateJobBudgets({ ...workflows, [file]: slow.toString() }, budgets.preMergeMinutes),
      ).toThrow(
        `${file} 的 ${id} 最多能跑 ${61 + waits} 分钟，PR 或候选上的作业最多 ${waits + (longer?.minutes ?? (file === "apple.yml" && id === "iphone" ? 30 : 12))} 分钟`,
      );
    }
  });

  it("没写上限的也拦；刚好等于上限、只在定时或手动时跑、贴标签才跑的放行", () => {
    expect(jobBudgetProblems(one(""), limits)[0]).toContain("没写 timeout-minutes");
    expect(jobBudgetProblems(one("    timeout-minutes: 12\n"), limits)).toEqual([]);
    expect(jobBudgetProblems(one("    timeout-minutes: 13\n"), limits)).toHaveLength(1);
    expect(jobBudgetProblems(one("", "schedule: []"), limits)).toEqual([]);
    expect(jobBudgetProblems(one("", "pull_request: { types: [labeled] }"), limits)).toEqual([]);
    expect(
      jobBudgetProblems(
        one(`    if: ${githubExpression("github.event_name == 'schedule' && failure()")}\n`),
        limits,
      ),
    ).toEqual([]);
  });

  it("写明愿意等 GitHub 恢复读取次数的，等待的分钟数另算；没写的不能借这个理由放宽", () => {
    const waiting = (minutes) =>
      one(
        `    timeout-minutes: ${minutes}\n    steps:\n      - run: read\n        env: { GITHUB_LIMIT_WAIT_MINUTES: 61 }\n`,
      );
    expect(jobBudgetProblems(waiting(73), limits)).toEqual([]);
    expect(jobBudgetProblems(waiting(74), limits)).toEqual([
      "a.yml 的 slow 最多能跑 74 分钟，PR 或候选上的作业最多 73 分钟（Linux，其中 61 分钟是等 GitHub 恢复读取次数）",
    ]);
    expect(jobBudgetProblems(one("    timeout-minutes: 73\n"), limits)).toHaveLength(1);
  });

  it("条件里提到别的事件、但 PR 上也会跑的，照样算", () => {
    expect(
      neverOnPullRequests({
        if: githubExpression(
          "github.event_name != 'pull_request' || github.event.pull_request.draft != true",
        ),
      }),
    ).toBe(false);
    expect(
      neverOnPullRequests({
        if: githubExpression(
          "always() && (github.event_name != 'pull_request' || needs.a.outputs.run == '1')",
        ),
      }),
    ).toBe(false);
    expect(
      neverOnPullRequests({
        if: githubExpression("!cancelled() && github.event_name != 'pull_request'"),
      }),
    ).toBe(true);
    expect(neverOnPullRequests({})).toBe(false);
  });

  it("合并前要等的作业调用了公用的工作流，里面的作业照样有上限 [ADR-0436]", () => {
    const caller = {
      "a.yml":
        "on:\n  pull_request:\njobs:\n  package:\n    uses: ./.github/workflows/shared.yml\n",
    };
    const shared = (minutes) => ({
      ...caller,
      "shared.yml": `on:\n  workflow_call:\njobs:\n  build:\n    runs-on: ubuntu-24.04-arm\n    timeout-minutes: ${minutes}\n`,
    });
    expect(jobBudgetProblems(shared(12), limits)).toEqual([]);
    expect(jobBudgetProblems(shared(13), limits)).toEqual([
      expect.stringContaining("a.yml 的 package / build 最多能跑 13 分钟"),
    ]);
  });

  it("例外用不着了就要删掉", () => {
    const longer = [{ workflow: "a.yml", job: "slow", minutes: 30 }];
    expect(jobBudgetProblems(one("    timeout-minutes: 30\n"), { ...limits, longer })).toEqual([]);
    expect(
      jobBudgetProblems(one("    timeout-minutes: 30\n", "schedule: []"), { ...limits, longer }),
    ).toEqual(["登记的例外 a.yml 的 slow 已经不在 PR 上跑，把这一条删掉"]);
    expect(
      jobBudgetProblems(one("    timeout-minutes: 9\n"), {
        ...limits,
        longer: [{ workflow: "a.yml", job: "slow", minutes: 10 }],
      }),
    ).toEqual(["登记的例外 a.yml 的 slow 没有超过上限，把这一条删掉"]);
  });
});

describe("下载代码卡住时断开重试 [I-261225-utz5]", () => {
  const settings = parseDocument(workflows["ci.yml"]).toJS().env;

  it("每个要下载代码的工作流都写了，去掉或放宽任何一个都拦下", () => {
    expect(checkoutStallProblems(workflows)).toEqual([]);
    for (const file of ["ci.yml", "merge-queue.yml"])
      for (const [name, value] of [
        ["GIT_HTTP_LOW_SPEED_LIMIT", 1],
        ["GIT_HTTP_LOW_SPEED_TIME", 600],
      ]) {
        const loose = parseDocument(workflows[file]);
        loose.setIn(["env", name], value);
        const missing = parseDocument(workflows[file]);
        missing.deleteIn(["env", name]);
        for (const changed of [loose, missing])
          expect(() =>
            validateCheckoutStalls({ ...workflows, [file]: changed.toString() }),
          ).toThrow("CHECKOUT_CAN_STALL");
      }
  });

  it("合并、上线、出包都要等的作业，下载代码限几分钟，没下好就自动再来一次，再不行才红", () => {
    expect(checkoutRetryProblems(workflows)).toEqual([]);
    const at = ["jobs", "queue", "steps"];
    const first = parseDocument(workflows["merge-queue.yml"])
      .toJS()
      .jobs.queue.steps.findIndex(({ id }) => id === "checkout");
    for (const change of [
      (it) => it.deleteIn([...at, first + 1]),
      (it) => it.deleteIn([...at, first, "timeout-minutes"]),
      (it) => it.setIn([...at, first, "timeout-minutes"], 30),
      (it) => it.setIn([...at, first + 1, "timeout-minutes"], 30),
      (it) => it.setIn([...at, first + 1, "continue-on-error"], true),
      (it) => it.setIn([...at, first + 1, "with", "ref"], "somewhere-else"),
      (it) => it.setIn([...at, first + 1, "if"], githubExpression("false")),
    ]) {
      const changed = parseDocument(workflows["merge-queue.yml"]);
      change(changed);
      expect(() =>
        validateCheckoutRetries({ ...workflows, "merge-queue.yml": changed.toString() }),
      ).toThrow("CHECKOUT_NOT_RETRIED");
    }
  });

  it("服务器答了一半就不动时，git 按这个设置自己断开", async () => {
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-git-upload-pack-advertisement" });
      response.write("001e# service=git-upload-pack\n0000");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const git = spawn("git", ["ls-remote", `http://127.0.0.1:${server.address().port}/x`], {
      env: {
        PATH: process.env.PATH,
        NO_PROXY: "127.0.0.1",
        GIT_HTTP_LOW_SPEED_LIMIT: String(settings.GIT_HTTP_LOW_SPEED_LIMIT),
        GIT_HTTP_LOW_SPEED_TIME: "1",
      },
    });
    let said = "";
    git.stderr.on("data", (part) => {
      said += part;
    });
    const code = await new Promise((resolve) => git.on("close", resolve));
    server.closeAllConnections();
    server.close();
    expect(code).not.toBe(0);
    expect(said).toContain("Operation too slow");
  });
});
