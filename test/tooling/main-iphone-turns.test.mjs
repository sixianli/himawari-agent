import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { decide, LOOK_BACK_MS, SUITE_WORKFLOW, scan } from "../../scripts/ci/capacity-retry.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { startNext, unfinishedRound } from "../../scripts/ci/main-iphone-turns.mjs";

const NOW = Date.parse("2026-12-22T16:00:00Z");
const NOT_ACQUIRED =
  "The job was not acquired by Runner of type hosted even after multiple attempts";

const job = (name, conclusion, status = conclusion ? "completed" : "in_progress") => ({
  name: `main-iphone/${name}`,
  status,
  conclusion,
});
const started = [job("start", "success"), job("plan", "success"), job("build", "success")];
const aside = [job("start", "success"), job("plan", "skipped")];
const done = [...started, job("part 1", "success"), job("verdict", "success")];
const lostHalf = [...started, job("part 2", "success"), job("part 1", "cancelled")];

const round = (number, jobs, extra = {}) => ({
  id: 1000 + number,
  run_number: number,
  run_attempt: 1,
  status: "completed",
  conclusion: "success",
  event: "push",
  head_branch: "main",
  head_sha: String(number).padStart(40, "0"),
  created_at: new Date(NOW - 3600_000).toISOString(),
  ...extra,
  jobs: jobs.map((each, index) => ({ id: number * 100 + index, ...each })),
});
const running = (number, jobs) => round(number, jobs, { status: "in_progress", conclusion: null });
const cancelled = (number, jobs, extra) =>
  round(number, jobs, { conclusion: "cancelled", ...extra });

function github(runs, { message = NOT_ACQUIRED, main = "f".repeat(40) } = {}) {
  const posts = [];
  const api = async (method, endpoint) => {
    if (method === "POST") {
      posts.push(endpoint);
      return {};
    }
    if (endpoint.endsWith("/commits/main")) return { sha: main };
    if (endpoint.includes("/annotations")) return [{ message }];
    const own = /\/runs\/(\d+)\/jobs/u.exec(endpoint);
    if (own) {
      const run = runs.find(({ id }) => id === Number(own[1]));
      const justRerun = posts.some((post) => post.includes(`/runs/${run.id}/`));
      return { jobs: justRerun && endpoint.includes("filter=latest") ? [] : run.jobs };
    }
    if (!endpoint.includes(`/workflows/${SUITE_WORKFLOW}/`)) return { workflow_runs: [] };
    const event = /event=(\w+)/u.exec(endpoint)?.[1];
    const status = /status=(\w+)/u.exec(endpoint)?.[1];
    return {
      workflow_runs: runs.filter(
        (run) => (!event || run.event === event) && (!status || run.status === status),
      ),
    };
  };
  return { api, posts };
}
const blockedBy = async (runs, runNumber) =>
  (await unfinishedRound({ repo: "o/r", runNumber, now: NOW, ...github(runs) }))?.run ?? null;
const retryOf = (runs, run) =>
  decide({ repo: "o/r", workflow: SUITE_WORKFLOW, run, ...github(runs) });

describe("合并后整套 iPhone 测试一次只有一轮，开了头就跑完", () => {
  it("2026-12-22 运行 51077881936：第 1 份没分到 Mac，期间又合并了几次；补跑它没跑到的那份，后来的都让开", async () => {
    const lost = cancelled(3, lostHalf);
    const merges = [round(4, aside), round(5, aside, { event: "workflow_dispatch" })];
    expect(await retryOf([lost, ...merges], lost)).toEqual({
      action: "rerun",
      run: 1003,
      attempt: 1,
    });
    expect(await blockedBy([lost, ...merges], 6)).toBe(1003);
    const { api, posts } = github([lost, ...merges]);
    await scan({ repo: "o/r", now: NOW, api });
    expect(posts).toEqual(["repos/o/r/actions/runs/1003/rerun-failed-jobs"]);
  });

  it("2026-12-23 扫描 51223000234：刚放回去的那轮还读不到新一次的作业，也算开过，更早的一轮不跟着放回来占 Mac", async () => {
    const newest = cancelled(5, lostHalf, { run_attempt: 7 });
    const older = cancelled(3, lostHalf);
    const { api, posts } = github([newest, older]);
    const lines = await scan({ repo: "o/r", now: NOW, api });
    expect(posts).toEqual(["repos/o/r/actions/runs/1005/rerun-failed-jobs"]);
    expect(lines).toEqual([
      "CAPACITY_RETRY run=1005 attempt=7->8",
      "CAPACITY_RETRY_SKIP run=1003 superseded-by=1005",
    ]);
  });

  it("后来的那轮刚开始、还没决定让不让时，不算顶掉前面的", async () => {
    const lost = cancelled(3, lostHalf);
    const deciding = running(4, [job("start", null)]);
    expect((await retryOf([lost, deciding], lost)).action).toBe("rerun");
    expect(await blockedBy([lost, deciding], 4)).toBe(1003);
  });

  it("后来的那轮真的开始测了，前面没跑完的就不再补", async () => {
    const lost = cancelled(3, lostHalf);
    const testing = running(4, started);
    expect(await retryOf([lost, testing], lost)).toEqual({
      action: "none",
      why: "superseded-by=1004",
    });
    expect(await blockedBy([lost, testing], 5)).toBe(1004);
  });

  it("前面一轮在跑就让开；它已经在交接、已经有结论、或者自己也是让开的，就开新的一轮", async () => {
    expect(await blockedBy([running(3, started)], 4)).toBe(1003);
    expect(await blockedBy([running(3, [...done, job("next", null)])], 4)).toBe(null);
    expect(await blockedBy([round(3, done)], 4)).toBe(null);
    expect(await blockedBy([round(3, done), running(4, aside)], 5)).toBe(null);
    expect(await blockedBy([], 1)).toBe(null);
  });

  it("几次合并同时到，只有最早的那次开始", async () => {
    const together = [4, 5, 6].map((number) => running(number, [job("start", null)]));
    expect(await blockedBy(together, 4)).toBe(null);
    expect(await blockedBy(together, 5)).not.toBe(null);
    expect(await blockedBy(together, 6)).not.toBe(null);
  });

  it("不会再有人补的那轮不挡后面的：人取消的、补满次数的、超过一天的", async () => {
    const lost = cancelled(3, lostHalf);
    const byHand = github([lost], { message: "The run was canceled by @someone." });
    expect(await unfinishedRound({ repo: "o/r", runNumber: 4, now: NOW, ...byHand })).toBe(null);
    expect(await blockedBy([cancelled(3, lostHalf, { run_attempt: 13 })], 4)).toBe(null);
    const old = { created_at: new Date(NOW - LOOK_BACK_MS - 1).toISOString() };
    expect(await blockedBy([cancelled(3, lostHalf, old)], 4)).toBe(null);
  });

  it("一轮跑完，期间又有合并就接着测最新的；没有就停", async () => {
    const next = async (tested) => {
      let dispatched = 0;
      const dispatch = async () => {
        dispatched += 1;
      };
      const said = await startNext({ repo: "o/r", tested, dispatch, ...github([]) });
      return { said, dispatched };
    };
    expect(await next("f".repeat(40))).toMatchObject({ dispatched: 0 });
    const moved = await next("a".repeat(40));
    expect(moved.dispatched).toBe(1);
    expect(moved.said).toBe("MAIN_IPHONE_NEXT started for fffffffff, this round tested aaaaaaaaa");
  });

  it("工作流照这个办法接起来：main 上不靠 GitHub 的排队顶替，有作业没分到机器就不交接", () => {
    const { concurrency, jobs } = parseDocument(
      readFileSync(path.join(repositoryRoot, ".github/workflows", SUITE_WORKFLOW), "utf8"),
      { uniqueKeys: true },
    ).toJS();
    expect(concurrency.group).toContain("format('-{0}', github.run_id)");
    expect(jobs.start["runs-on"]).toBe("ubuntu-24.04-arm");
    expect(JSON.stringify(jobs.start.steps)).toContain("main-iphone-turns.mjs start");
    expect(jobs.plan).toMatchObject({
      needs: "start",
      if: `\${{ !cancelled() && needs.start.outputs.go != 'false' }}`,
    });
    const others = Object.keys(jobs).filter((id) => id !== "next");
    expect([...jobs.next.needs].sort()).toEqual(others.sort());
    expect(jobs.next.permissions.actions).toBe("write");
    for (const condition of [
      "always()",
      "needs.start.outputs.go != 'false'",
      "needs.verdict.outputs.waiting != 'true'",
      "!contains(needs.*.result, 'cancelled')",
    ])
      expect(jobs.next.if).toContain(condition);
    expect(jobs.verdict.outputs.waiting).toBe(`\${{ steps.settle.outputs.waiting }}`);
  });
});
