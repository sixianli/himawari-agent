import { describe, expect, it } from "vitest";
import { decide } from "../../scripts/ci/capacity-retry.mjs";
import {
  letPackagesGoFirst,
  packagesWaitingForMac,
  WAIT_LIMIT_MS,
} from "../../scripts/ci/package-first.mjs";

const choosing = { name: "testflight/changes", labels: ["ubuntu-24.04-arm"], status: "completed" };
const upload = (status) => ({ name: "testflight/upload", labels: ["macos-26"], status });

describe("有没有出包在等 Mac", () => {
  const noMac = "The job was not acquired by Runner of type hosted even after multiple attempts";
  const waiting = (runs, message = "被人取消") => {
    const listed = runs.map(({ jobs: _, ...run }) => ({
      event: "workflow_dispatch",
      head_branch: "main",
      run_attempt: 1,
      ...run,
    }));
    const jobsOf = (endpoint) => runs.find(({ id }) => endpoint.includes(`/runs/${id}/`)).jobs;
    const api = async (_method, endpoint) => {
      if (endpoint.includes("/annotations")) return [{ message }];
      return endpoint.includes("/jobs?") ? { jobs: jobsOf(endpoint) } : { workflow_runs: listed };
    };
    return packagesWaitingForMac({
      repo: "o/r",
      readJson: async (endpoint) => {
        expect(endpoint).toContain("/workflows/testflight.yml/runs?branch=main");
        return { workflow_runs: listed };
      },
      pages: async (endpoint, pick) => pick({ jobs: jobsOf(endpoint) }),
      retryDecision: (asked) => decide({ ...asked, api }),
    });
  };

  it.each([
    ["上传那一步还在排队", { status: "queued", jobs: [choosing, upload("queued")] }, true],
    ["刚触发，还在选出哪个提交", { status: "in_progress", jobs: [choosing] }, true],
    ["已经拿到 Mac", { status: "in_progress", jobs: [choosing, upload("in_progress")] }, false],
    [
      "Mac 已经还了，在等苹果处理",
      { status: "in_progress", jobs: [choosing, upload("completed")] },
      false,
    ],
    [
      "早就出完了",
      { status: "completed", conclusion: "success", jobs: [choosing, upload("completed")] },
      false,
    ],
  ])("%s", async (_name, run, expected) => {
    expect(await waiting([{ id: 7, run_number: 513, ...run }])).toEqual(expected ? [7] : []);
  });

  const cancelled = {
    id: 7,
    run_number: 513,
    status: "completed",
    conclusion: "failure",
    jobs: [
      { ...choosing, id: 1, conclusion: "success" },
      { ...upload("completed"), id: 2, conclusion: "cancelled" },
    ],
  };

  it("因缺机器被取消、还没重排上的那一两分钟也算在等（513 在 23:28:29 被取消，20 秒后循环拿走了那台 Mac）", async () => {
    expect(await waiting([cancelled], noMac)).toEqual([7]);
  });

  it("被人取消的、重排次数用完的、后面又出过包的，都不会再重排，不让", async () => {
    expect(await waiting([cancelled])).toEqual([]);
    expect(await waiting([{ ...cancelled, run_attempt: 13 }], noMac)).toEqual([]);
    const later = {
      id: 8,
      run_number: 514,
      status: "completed",
      conclusion: "success",
      jobs: [],
    };
    expect(await waiting([later, cancelled], noMac)).toEqual([]);
  });
});

describe("让出包先拿 Mac", () => {
  const letGo = async (looks) => {
    let clock = 0;
    const lines = [];
    const outcome = await letPackagesGoFirst({
      look: async () => {
        const next = looks.length > 1 ? looks.shift() : looks[0];
        if (next instanceof Error) throw next;
        return next;
      },
      say: (line) => lines.push(line),
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    return { outcome, lines, waited: clock };
  };

  it("没有出包在等，马上往下走", async () => {
    expect(await letGo([[]])).toMatchObject({ outcome: "clear", waited: 0 });
  });

  it("出包拿到 Mac 就接着走", async () => {
    const { outcome, lines, waited } = await letGo([[7], [7], []]);
    expect(outcome).toBe("clear");
    expect(waited).toBeGreaterThan(0);
    expect(lines[0]).toBe("PACKAGE_FIRST waiting runs=7");
  });

  it("出包一直拿不到，也不会永远让下去", async () => {
    const { outcome, waited } = await letGo([[7]]);
    expect(outcome).toBe("gave-up");
    expect(waited).toBeGreaterThanOrEqual(WAIT_LIMIT_MS);
    expect(waited).toBeLessThan(WAIT_LIMIT_MS + 60_000);
  });

  it("GitHub 一时读不到就再看一次，不让这一轮测试变红", async () => {
    const { outcome, lines } = await letGo([new Error("HTTP 502"), []]);
    expect(outcome).toBe("clear");
    expect(lines[0]).toContain("unreadable: HTTP 502");
  });
});
