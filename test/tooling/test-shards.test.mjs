import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  durationsFromLog,
  durationsMarker,
  fetchDurations,
  filesNeedingThePackage,
  junitDurations,
  PACKAGING_LOAD_MS,
  planShards,
  shardFiles,
} from "../../scripts/ci/test-shards.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const script = join(repositoryRoot, "scripts/ci/test-shards.mjs");
const ciWorkflow = parse(readFileSync(join(repositoryRoot, ".github/workflows/ci.yml"), "utf8"));

const roots = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const suite = (name, seconds) =>
  `<testsuite name="${name}" timestamp="2026-12-17T00:00:00.000Z" hostname="runner" tests="1" failures="0" errors="0" skipped="0" time="${seconds}">\n<testcase classname="${name}" name="works" time="${seconds}"></testcase>\n</testsuite>`;
const junit = (...suites) =>
  `<?xml version="1.0" encoding="UTF-8" ?>\n<testsuites name="vitest tests" tests="${suites.length}" failures="0" errors="0" time="1">\n${suites.join("\n")}\n</testsuites>\n`;

const files = (...names) => names.map((name) => `test/integration/${name}.test.ts`);

describe("integration shards split by measured time", () => {
  it("reads each test file's run time from a vitest JUnit report", () => {
    const durations = junitDurations(
      junit(
        suite("test/integration/a.test.ts", "12.5"),
        suite("test/integration/b&amp;c.test.ts", "0.25"),
      ),
    );
    expect(durations).toEqual(
      new Map([
        ["test/integration/a.test.ts", 12_500],
        ["test/integration/b&c.test.ts", 250],
      ]),
    );
  });

  it("puts the longest files first into whichever share is lightest", () => {
    const list = files("a", "b", "c", "d", "e", "f");
    const durations = new Map([
      [list[0], 100],
      [list[1], 90],
      [list[2], 60],
      [list[3], 40],
      [list[4], 30],
      [list[5], 10],
    ]);
    expect(planShards(list, durations, 3)).toEqual([
      [list[0], list[5]],
      [list[1], list[4]],
      [list[2], list[3]],
    ]);
  });

  it("the old filename round-robin is uneven on the same data", () => {
    const list = files("a", "b", "c", "d", "e", "f");
    const durations = new Map(list.map((file, index) => [file, [100, 90, 60, 40, 30, 10][index]]));
    const load = (share) => share.reduce((sum, file) => sum + durations.get(file), 0);
    const roundRobin = [0, 1, 2].map((share) => list.filter((_file, index) => index % 3 === share));
    const measured = planShards(list, durations, 3);
    expect(Math.max(...roundRobin.map(load))).toBe(140);
    expect(Math.max(...measured.map(load))).toBe(120);
  });

  it("counts a file with no recorded time as the median of the recorded ones", () => {
    const list = files("a", "b", "c", "new");
    const durations = new Map([
      [list[0], 50],
      [list[1], 30],
      [list[2], 10],
    ]);
    expect(planShards(list, durations, 2)).toEqual([
      [list[0], list[2]],
      [list[1], list[3]],
    ]);
  });

  it("every file lands in exactly one share whatever the recorded times", () => {
    const list = Array.from({ length: 40 }, (_v, index) => `test/integration/f${index}.test.ts`);
    for (const seed of [1, 7, 42]) {
      const durations = new Map(
        list
          .filter((_f, index) => index % 5 !== 0)
          .map((file, index) => [file, ((index + 1) * seed * 7919) % 997]),
      );
      durations.set("test/integration/deleted.test.ts", 99_999);
      for (const count of [2, 3, 4]) {
        const shares = planShards(list, durations, count);
        expect(shares).toHaveLength(count);
        for (const share of shares) expect(share).toEqual([...share].sort());
        expect(shares.flat().sort()).toEqual([...list].sort());
      }
    }
  });

  it("keeps every file that needs the package in the first share, and counts building it as work", () => {
    const list = files("a", "b", "c", "d", "e");
    const durations = new Map(
      list.map((file, index) => [file, [100_000, 90_000, 80_000, 1_000, 2_000][index]]),
    );
    expect(PACKAGING_LOAD_MS).toBe(120_000);
    expect(planShards(list, durations, 2, [list[3], list[4]])).toEqual([
      [list[2], list[3], list[4]],
      [list[0], list[1]],
    ]);
    expect(planShards(list, durations, 2)).toEqual([
      [list[0], list[3], list[4]],
      [list[1], list[2]],
    ]);
    for (const known of [durations, undefined]) {
      const [first, second] = [1, 2].map(
        (index) => shardFiles(list, { index, count: 2 }, known, [list[3], list[4]]).files,
      );
      expect(first).toEqual(expect.arrayContaining([list[3], list[4]]));
      expect([...first, ...second].sort()).toEqual(list);
    }
  });

  it("finds the files that need the package by reading them, and no other", () => {
    const all = execFileSync("git", ["ls-files", "test/integration/*.test.ts"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    const found = filesNeedingThePackage(repositoryRoot, all);
    expect(found).toEqual(
      expect.arrayContaining(
        files(
          "installable-node-services",
          "node-runtime-installation-permissions",
          "production-http-composition-process",
        ),
      ),
    );
    expect(found).not.toContain("test/integration/subthreads.test.ts");
    expect(found.length).toBeLessThan(all.length / 10);
  });

  it("without any recorded times it falls back to the filename round-robin and says so", () => {
    const list = files("a", "b", "c", "d", "e");
    expect(shardFiles(list, { index: 2, count: 2 }, undefined)).toEqual({
      files: [list[1], list[3]],
      mode: "fallback",
    });
    expect(shardFiles(list, { index: 2, count: 2 }, new Map())).toEqual({
      files: [list[1], list[3]],
      mode: "fallback",
    });
  });

  it("with recorded times every share index picks its own part of the same plan", () => {
    const list = files("a", "b", "c", "d", "e", "f");
    const durations = new Map(list.map((file, index) => [file, [100, 90, 60, 40, 30, 10][index]]));
    const plan = planShards(list, durations, 3);
    for (const index of [1, 2, 3])
      expect(shardFiles(list, { index, count: 3 }, durations)).toEqual({
        files: plan[index - 1],
        mode: "measured",
      });
  });

  it("the command line prints every JUnit report's times as one log line a later run can read back", () => {
    const root = mkdtempSync(join(tmpdir(), "test-shards-"));
    roots.push(root);
    mkdirSync(join(root, "one/tests"), { recursive: true });
    mkdirSync(join(root, "two"), { recursive: true });
    writeFileSync(
      join(root, "one/tests/integration.xml"),
      junit(suite("test/integration/a.test.ts", "3")),
    );
    writeFileSync(
      join(root, "two/integration.xml"),
      junit(suite("test/integration/b.test.ts", "4.5")),
    );
    writeFileSync(join(root, "two/unit.xml"), junit(suite("test/unit/u.test.ts", "9")));
    const stdout = execFileSync(
      process.execPath,
      [script, "durations", "--from", root, "--project", "integration"],
      { encoding: "utf8" },
    );
    expect(stdout).toContain("CI_TEST_DURATIONS files=2 total_ms=7500");
    const log = stdout
      .split("\n")
      .map((line) => `2026-12-17T11:27:47.7247944Z ${line}`)
      .join("\n");
    expect(durationsFromLog(log)).toEqual(
      new Map([
        ["test/integration/a.test.ts", 3000],
        ["test/integration/b.test.ts", 4500],
      ]),
    );
  });

  const fakeGitHub = (routes) => {
    const calls = [];
    const fetcher = async (url) => {
      const endpoint = url.replace("https://api.github.com", "");
      calls.push(endpoint);
      const answer = Array.isArray(routes[endpoint]) ? routes[endpoint].shift() : routes[endpoint];
      if (answer === undefined) return new Response("{}", { status: 404 });
      if (answer instanceof Response) return answer;
      return new Response(typeof answer === "string" ? answer : JSON.stringify(answer));
    };
    return { fetcher, calls };
  };
  const line = (files) =>
    `2026-12-17T00:00:00Z ${durationsMarker}${JSON.stringify({ version: 1, files })}`;
  const R = "/repos/o/r";
  const runs = (list) => ({ workflow_runs: list });

  it("takes the times from the newest candidate that finished before this run began, from both shards", async () => {
    const { fetcher } = fakeGitHub({
      [`${R}/actions/runs/900`]: { created_at: "2026-12-17T10:00:00Z" },
      [`${R}/actions/workflows/ci.yml/runs?event=workflow_dispatch&status=success&created=%3C%3D2026-12-17T10%3A00%3A00Z&per_page=30`]:
        runs([
          {
            id: 30,
            head_branch: "mq/3-1",
            conclusion: "success",
            updated_at: "2026-12-17T10:05:00Z",
          },
          {
            id: 20,
            head_branch: "claude/x",
            conclusion: "success",
            updated_at: "2026-12-17T09:50:00Z",
          },
          {
            id: 10,
            head_branch: "mq/1-1",
            conclusion: "success",
            updated_at: "2026-12-17T09:40:00Z",
          },
        ]),
      [`${R}/actions/runs/10/jobs?per_page=100`]: {
        jobs: [
          { id: 101, name: "tests / integration-1", conclusion: "success" },
          { id: 102, name: "tests / integration-2", conclusion: "success" },
          { id: 103, name: "tests / others", conclusion: "success" },
        ],
      },
      [`${R}/actions/jobs/101/logs`]: `x\n${line({ "test/integration/a.test.ts": 5 })}\ny`,
      [`${R}/actions/jobs/102/logs`]: line({ "test/integration/b.test.ts": 7 }),
    });
    const result = await fetchDurations({ repository: "o/r", runId: 900, token: "t", fetcher });
    expect(result).toEqual({
      source: 10,
      durations: new Map([
        ["test/integration/a.test.ts", 5],
        ["test/integration/b.test.ts", 7],
      ]),
    });
  });

  it("finds nothing when no finished candidate printed times, so every shard falls back alike", async () => {
    const { fetcher } = fakeGitHub({
      [`${R}/actions/runs/900`]: { created_at: "2026-12-17T10:00:00Z" },
      [`${R}/actions/workflows/ci.yml/runs?event=workflow_dispatch&status=success&created=%3C%3D2026-12-17T10%3A00%3A00Z&per_page=30`]:
        runs([
          {
            id: 10,
            head_branch: "mq/1-1",
            conclusion: "success",
            updated_at: "2026-12-17T09:40:00Z",
          },
        ]),
      [`${R}/actions/runs/10/jobs?per_page=100`]: {
        jobs: [{ id: 101, name: "tests / integration-1", conclusion: "success" }],
      },
      [`${R}/actions/jobs/101/logs`]: "no durations printed by older code",
    });
    expect(await fetchDurations({ repository: "o/r", runId: 900, token: "t", fetcher })).toEqual({
      source: null,
      durations: new Map(),
    });
  });

  it("an unreachable GitHub fails the step instead of letting one shard fall back alone", async () => {
    const { fetcher } = fakeGitHub({});
    await expect(
      fetchDurations({ repository: "o/r", runId: 900, token: "t", fetcher }),
    ).rejects.toThrow("CI_TEST_DURATIONS_UNAVAILABLE /repos/o/r/actions/runs/900 status=404");
  });

  it("[I-261223-zero] 读取次数用完时等到恢复再读完整份时长表，不失败，也不自己换一种分法", async () => {
    const wait = ciWorkflow.jobs.tests.steps.find(({ run }) =>
      run?.includes("test-shards.mjs fetch"),
    ).env.GITHUB_LIMIT_WAIT_MINUTES;
    vi.stubEnv("GITHUB_LIMIT_WAIT_MINUTES", String(wait));
    const usedUp = () =>
      new Response(JSON.stringify({ message: "API rate limit exceeded for installation." }), {
        status: 403,
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Math.floor(Date.now() / 1000)),
        },
      });
    const finished = {
      id: 10,
      head_branch: "mq/1-1",
      conclusion: "success",
      updated_at: "2026-12-17T09:40:00Z",
    };
    const { fetcher, calls } = fakeGitHub({
      [`${R}/actions/runs/900`]: { created_at: "2026-12-17T10:00:00Z" },
      [`${R}/actions/workflows/ci.yml/runs?event=workflow_dispatch&status=success&created=%3C%3D2026-12-17T10%3A00%3A00Z&per_page=30`]:
        runs([finished]),
      [`${R}/actions/runs/10/jobs?per_page=100`]: {
        jobs: [{ id: 101, name: "tests / integration-1", conclusion: "success" }],
      },
      [`${R}/actions/jobs/101/logs`]: [usedUp(), line({ "test/integration/a.test.ts": 5 })],
    });
    expect(await fetchDurations({ repository: "o/r", runId: 900, token: "t", fetcher })).toEqual({
      source: 10,
      durations: new Map([["test/integration/a.test.ts", 5]]),
    });
    expect(calls.filter((call) => call.endsWith("/logs"))).toHaveLength(2);
  });

  it("[I-261225-ci0o] 工具测试的用时从全绿的 PR 检查里取；重跑时只看这一轮建好之前的那些，几片拿到的是同一份", async () => {
    const { fetcher, calls } = fakeGitHub({
      [`${R}/actions/runs/900`]: { created_at: "2026-12-17T10:00:00Z" },
      [`${R}/actions/workflows/ci.yml/runs?event=pull_request&status=success&created=%3C%3D2026-12-17T10%3A00%3A00Z&per_page=30`]:
        runs([
          {
            id: 11,
            head_branch: "claude/x",
            conclusion: "success",
            updated_at: "2026-12-17T09:50:00Z",
          },
          {
            id: 10,
            head_branch: "claude/y",
            conclusion: "success",
            updated_at: "2026-12-17T09:40:00Z",
          },
        ]),
      [`${R}/actions/runs/11/jobs?per_page=100`]: {
        jobs: [{ id: 110, name: "tooling", conclusion: "success" }],
      },
      [`${R}/actions/runs/10/jobs?per_page=100`]: {
        jobs: [
          { id: 101, name: "tooling / tooling-1", conclusion: "success" },
          { id: 102, name: "tooling / tooling-2", conclusion: "success" },
          { id: 103, name: "tests / others", conclusion: "success" },
        ],
      },
      [`${R}/actions/jobs/101/logs`]: line({ "test/tooling/a.test.mjs": 5 }),
      [`${R}/actions/jobs/102/logs`]: line({ "test/tooling/b.test.mjs": 7 }),
    });
    const asked = { repository: "o/r", runId: 900, token: "t", fetcher, project: "tooling" };
    expect(await fetchDurations(asked)).toEqual({
      source: 10,
      durations: new Map([
        ["test/tooling/a.test.mjs", 5],
        ["test/tooling/b.test.mjs", 7],
      ]),
    });
    expect(calls.some((call) => call.includes("/jobs/103/"))).toBe(false);
    await expect(fetchDurations({ ...asked, project: "unit" })).rejects.toThrow(
      "CI_TEST_DURATIONS_PROJECT:unit",
    );
  });
});
