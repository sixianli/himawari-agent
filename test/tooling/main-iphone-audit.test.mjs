import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEMO_SCENES } from "../../scripts/ci/apple-audit-scenes.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { gitIn } from "../../scripts/ci/main-iphone.mjs";
import {
  auditComment,
  auditOwners,
  auditSummary,
  newInAudit,
  planAudit,
  withoutAudit,
} from "../../scripts/ci/main-iphone-audit.mjs";
import { emptyState } from "../../scripts/ci/main-iphone-state.mjs";

const made = [];
afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const SCENES = ["04-chat", "next-9-timer", "next-14-her-developer", "next-21-browser-slider"];
const scenesSource = (names) =>
  `enum DemoScene {\n  static let names: [String] = [\n${names.map((name) => `    "${name}",\n`).join("")}  ]\n}\n`;

function repository() {
  const directory = mkdtempSync(path.join(tmpdir(), "main-iphone-audit-"));
  made.push(directory);
  const run = (...args) =>
    execFileSync("git", args, { cwd: directory, encoding: "utf8", stdio: "pipe" }).trim();
  run("init", "--quiet", "-b", "main");
  run("config", "user.name", "t");
  run("config", "user.email", "t@example.com");
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    writeFileSync(path.join(directory, file), text);
  };
  const commit = (file, text, subject = text) => {
    write(file, text);
    run("add", "-A");
    run("commit", "--quiet", "-m", subject);
    return run("rev-parse", "HEAD");
  };
  const merge = (pull, file, text) => {
    run("checkout", "--quiet", "-b", `pr-${pull}`);
    commit(file, text);
    run("checkout", "--quiet", "main");
    run(
      "merge",
      "--quiet",
      "--no-ff",
      "-m",
      `Merge pull request #${pull} from o/pr-${pull}`,
      `pr-${pull}`,
    );
    return run("rev-parse", "HEAD");
  };
  return { directory, run, commit, merge, git: gitIn(directory) };
}

const audited = (over) => ({
  sha: "a".repeat(40),
  startedAt: "2026-12-24T17:45:00Z",
  at: "2026-12-24T20:00:00Z",
  red: [],
  unrun: [],
  scenes: [],
  unfinished: [],
  ...over,
});

describe("每晚要不要审、审几份", () => {
  const isInput = (file) => file.startsWith("clients/apple/App/");

  it("上次测全以后没改 App 就不审；改了、上次没测全、或者昨晚的还没测完，都从头审最新的 main", () => {
    const { directory, commit, git } = repository();
    commit(DEMO_SCENES, scenesSource(SCENES));
    const base = commit("clients/apple/App/Page.swift", "0");
    const docs = commit("docs/a.md", "1");
    const plan = (state, head, only) =>
      planAudit({
        state: { ...emptyState(), ...state },
        head,
        git,
        root: directory,
        only,
        isInput,
      });
    const all = ["0/1"];
    expect(plan({}, docs)).toEqual(all);
    expect(plan({ audits: [audited({ sha: base })] }, docs)).toEqual([]);
    expect(plan({ audits: [audited({ sha: base, unrun: ["audit:0/7"] })] }, docs)).toEqual(all);
    expect(plan({ audits: [audited({ sha: base })], audit: { id: "1" } }, docs)).toEqual(all);
    const app = commit("clients/apple/App/Page.swift", "1");
    expect(plan({ audits: [audited({ sha: base })] }, app)).toEqual(all);
  });
});

describe("审计红了找谁：只说上次测全以后新出现的，只找改了那一页的 PR", () => {
  const reach = new Map([
    ["04-chat", new Set(["clients/apple/App/ChatView.swift"])],
    ["next-9-timer", new Set(["clients/apple/App/TimerView.swift"])],
  ]);
  const merges = [
    { pull: 7, files: ["clients/apple/App/ChatView.swift"] },
    { pull: 9, files: ["clients/apple/App/TimerView.swift"] },
    { pull: 11, files: ["clients/apple/App/Unrelated.swift"] },
    { pull: 12, files: ["packages/server.ts"] },
    { pull: null, files: ["clients/apple/App/ChatView.swift"] },
  ];

  it("昨晚已经报过的不再报；中间那晚没测全，它报过的也不重复报", () => {
    const whole = audited({ sha: "b".repeat(40), scenes: ["next-14-her-developer"] });
    const partial = audited({ sha: "c".repeat(40), scenes: ["next-9-timer"], unrun: ["scroll"] });
    const outcome = audited({
      red: ["audit:0/7", "scroll"],
      scenes: ["next-14-her-developer", "next-9-timer", "04-chat"],
    });
    const older = audited({ sha: "d".repeat(40), scenes: ["04-chat"], red: ["scroll"] });
    expect(newInAudit({ outcome, audits: [older, whole, partial] })).toEqual({
      base: whole.sha,
      scenes: ["04-chat"],
      scroll: true,
    });
    expect(newInAudit({ outcome, audits: [] }).base).toBe(null);
  });

  it("只有页面有问题：只找改到那一页的，没碰的不打扰；测速也红了，改了客户端的都说一声", () => {
    const owners = (fresh) => [...auditOwners({ fresh, merges, reach })];
    expect(owners({ scenes: ["04-chat"], scroll: false })).toEqual([[7, ["04-chat"]]]);
    expect(owners({ scenes: ["next-9-timer"], scroll: true })).toEqual([
      [7, []],
      [9, ["next-9-timer"]],
      [11, []],
    ]);
    expect(owners({ scenes: ["next-77-unknown"], scroll: false })).toHaveLength(3);
    expect(owners({ scenes: [], scroll: false })).toEqual([]);
  });

  it("留言写明是哪几页、不许调高登记表；总结写明没有结果的份", () => {
    const round = { id: "42", head: "e".repeat(40) };
    const fresh = { base: "b".repeat(40), scenes: ["04-chat"], scroll: false };
    const text = auditComment({ round, fresh, scenes: ["04-chat"], runUrl: "https://e.test/1" });
    expect(text).toContain("`04-chat`");
    expect(text).toContain("不调高登记表的数");
    expect(text).not.toContain("滚动测速");
    const summary = auditSummary({
      outcome: audited({ red: ["audit:4/7"], scenes: ["04-chat"], unrun: ["audit:0/7"] }),
      fresh,
      owners: new Map([[7, ["04-chat"]]]),
      minutes: 130,
    });
    expect(summary).toContain("没过");
    expect(summary).toContain("没有结果的：`audit:0/7`");
    expect(summary).toContain("#7");
  });

  it("收尾只拿掉自己那一轮，整套测试的进度不动", () => {
    const state = {
      ...emptyState(),
      current: { id: "1" },
      audit: { id: "42" },
      settledRuns: ["5"],
    };
    const end = (id) =>
      withoutAudit({ round: { id }, outcome: audited(), at: "2026-12-25T00:00:00Z", run: "6" })(
        state,
      );
    expect(end("42")).toMatchObject({
      current: { id: "1" },
      audit: null,
      audits: [{ sha: "a".repeat(40) }],
      settledRuns: ["5", "6"],
    });
    expect(end("41")).toMatchObject({ audit: { id: "42" }, audits: [] });
  });
});

describe("收尾程序从头跑一遍", () => {
  it("[I-261209-l9v2] 分支上演练：读进度、算出新问题归谁、写回进度；红了退出码是 1", () => {
    const { directory, run, commit, merge } = repository();
    commit(DEMO_SCENES, scenesSource(SCENES));
    const base = commit("clients/apple/App/Page.swift", "0");
    merge(7, "clients/apple/App/Page.swift", "1");
    const head = merge(12, "packages/server.ts", "1");
    const remote = mkdtempSync(path.join(tmpdir(), "main-iphone-audit-remote-"));
    made.push(remote);
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    run("remote", "add", "origin", remote);
    const task = (id, kind, unit, results) => ({
      id,
      kind,
      units: unit ? [unit] : [],
      state: kind === "conclude" ? "running" : "done",
      run: kind === "conclude" ? "900" : "1",
      failures: 0,
      results,
    });
    const passed = (unit) => [{ unit, state: "passed" }];
    const state = {
      ...emptyState(),
      audits: [audited({ sha: base })],
      audit: {
        id: "800",
        head,
        at: "2026-12-24T17:45:00Z",
        onlyReports: true,
        units: ["build", "audit:0/1", "scroll"],
        tasks: [
          task("audit-build", "build", "build", passed("build")),
          task("audit-1", "audit", "audit:0/1", [
            { unit: "audit:0/1", state: "failed", scenes: ["next-9-timer"], unfinished: [] },
          ]),
          task("scroll", "scroll", "scroll", passed("scroll")),
          task("conclude", "conclude", null, null),
        ],
      },
    };
    run("checkout", "--quiet", "--orphan", "rehearsal");
    commit("state.json", JSON.stringify(state));
    run("push", "--quiet", "origin", "rehearsal:main-iphone-rehearsal");
    run("checkout", "--quiet", "main");
    const summary = path.join(directory, "summary.md");
    const done = spawnSync(
      "node",
      [path.join(repositoryRoot, "scripts/ci/main-iphone-audit.mjs")],
      {
        cwd: directory,
        encoding: "utf8",
        env: {
          ...process.env,
          MAIN_IPHONE_STATE_BRANCH: "main-iphone-rehearsal",
          GITHUB_REPOSITORY: "o/r",
          GITHUB_REF: "refs/heads/rehearsal",
          GITHUB_RUN_ID: "900",
          GITHUB_SERVER_URL: "https://github.test",
          GITHUB_STEP_SUMMARY: summary,
        },
      },
    );
    expect(done.stderr).toBe("");
    expect(done.status).toBe(1);
    expect(done.stdout).toContain("MAIN_IPHONE_REHEARSED comment #7");
    expect(done.stdout).not.toContain("comment #12");
    expect(done.stdout).toContain("MAIN_IPHONE_AUDIT red=1 unrun=0");
    expect(readFileSync(summary, "utf8")).toContain("`next-9-timer`");
    const saved = JSON.parse(
      execFileSync("git", ["show", "main-iphone-rehearsal:state.json"], {
        cwd: remote,
        encoding: "utf8",
      }),
    );
    expect(saved).toMatchObject({
      audit: null,
      audits: [{ sha: base }, { sha: head, scenes: ["next-9-timer"] }],
      settledRuns: ["900"],
    });
  });
});
