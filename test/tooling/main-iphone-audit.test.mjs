import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEMO_SCENES,
  NIGHTLY_SHARD_AUDIT_MINUTES,
  packScenes,
} from "../../scripts/ci/apple-audit-scenes.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { gitIn } from "../../scripts/ci/main-iphone.mjs";
import {
  auditComment,
  auditOwners,
  auditSummary,
  closeAudit,
  newInAudit,
  ownersSince,
  planAudit,
} from "../../scripts/ci/main-iphone-audit.mjs";
import { emptyState, stateFile } from "../../scripts/ci/main-iphone-state.mjs";

const made = [];
afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const SCENES = ["04-chat", "next-9-timer", "next-14-her-developer", "next-21-browser-slider"];
const scenesSource = (names) =>
  `enum DemoScene: String {\n${names.map((name) => `  case scene = "${name}"\n`).join("")}}\n`;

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

const auditedRound = (over) => ({
  sha: "a".repeat(40),
  startedAt: "2026-12-24T17:45:00Z",
  at: "2026-12-24T20:00:00Z",
  red: [],
  unrun: [],
  scenes: [],
  unfinished: [],
  ...over,
});

const ago = (days, over = {}) => ({
  sha: "a".repeat(40),
  at: new Date(Date.parse("2026-12-31T17:45:00Z") - days * 24 * 3600 * 1000).toISOString(),
  over: false,
  ...over,
});

describe("[I-261209-l9v2] 每晚审哪些、先审哪些", () => {
  const isInput = (file) => file.startsWith("clients/apple/App/");
  const planFor =
    ({ directory, git }, head) =>
    (audited, only) =>
      planAudit({
        state: { ...emptyState(), audited },
        head,
        git,
        root: directory,
        only,
        isInput,
      });

  it("从没审过的最先，再按上一次审的时间从早到晚；滚动测速也排在同一条队里", () => {
    const repo = repository();
    repo.commit(DEMO_SCENES, scenesSource(SCENES));
    const sha = repo.commit("clients/apple/App/Page.swift", "0");
    const plan = planFor(repo, repo.commit("clients/apple/App/Page.swift", "1"));
    expect(plan({})).toEqual([SCENES, "scroll"]);
    expect(plan({}, "next-9")).toEqual([["next-9-timer"], "scroll"]);
    const seconds = 2000;
    const [first, second, third, fourth] = SCENES;
    expect(
      plan({
        [first]: ago(1, { sha, seconds }),
        [second]: ago(3, { sha, seconds }),
        [fourth]: ago(2, { sha, seconds }),
        scroll: ago(2, { sha }),
      }),
    ).toEqual([[third, second], [fourth], "scroll", [first]]);
  });

  it("审过以后没再改 App 的页面不重审；全都没改就不开", () => {
    const repo = repository();
    repo.commit(DEMO_SCENES, scenesSource(SCENES));
    const old = repo.commit("clients/apple/App/Page.swift", "0");
    const sha = repo.commit("clients/apple/App/Page.swift", "1");
    const plan = planFor(repo, repo.commit("docs/a.md", "1"));
    const all = Object.fromEntries([...SCENES, "scroll"].map((name) => [name, ago(1, { sha })]));
    expect(plan(all)).toEqual([]);
    expect(plan({ ...all, "04-chat": ago(5, { sha: old }) })).toEqual([["04-chat"]]);
  });

  it("一份装多少页按每页上次实测的秒数算，没量过的按慢机器算；每份都不超过计划的时长", () => {
    const scenes = Array.from({ length: 404 }, (_, index) => `page-${index}`);
    const known = packScenes(scenes, () => 45);
    const unknown = packScenes(scenes, () => undefined);
    expect(known.flat()).toEqual(scenes);
    expect([known.length, unknown.length]).toEqual([8, 14]);
    expect(Math.max(...known.map((shard) => shard.length * 45))).toBeLessThanOrEqual(
      NIGHTLY_SHARD_AUDIT_MINUTES * 60,
    );
    expect(packScenes(["slow"], () => 9999)).toEqual([["slow"]]);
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

  it("和每一页自己上一次审时比：上次就有的不再报，上次没有的报；加进来的新页面从它还不存在的那次算起", () => {
    const [older, newer] = ["b".repeat(40), "c".repeat(40)];
    const audited = {
      "next-14-her-developer": ago(3, { sha: older, over: true }),
      "04-chat": ago(3, { sha: older }),
      "next-9-timer": ago(1, { sha: newer }),
      scroll: ago(3, { sha: older }),
    };
    const outcome = auditedRound({
      red: ["audit:0/7", "scroll"],
      scenes: ["next-14-her-developer", "04-chat", "next-9-timer", "brand-new", "never-reached"],
    });
    const scenesAt = (sha) => [sha, "never-reached"];
    expect(newInAudit({ outcome, audited, scenesAt })).toEqual({
      scenes: [
        { scene: "04-chat", since: older },
        { scene: "next-9-timer", since: newer },
        { scene: "brand-new", since: newer },
      ],
      scroll: older,
    });
    expect(newInAudit({ outcome, audited: {}, scenesAt })).toEqual({ scenes: [], scroll: null });
  });

  it("各页比的起点不同：每页只找它自己那段时间里改到它的 PR", () => {
    const fresh = {
      scenes: [
        { scene: "04-chat", since: "older" },
        { scene: "next-9-timer", since: "newer" },
      ],
      scroll: "newer",
    };
    const between = { older: merges.slice(0, 2), newer: merges.slice(1, 3) };
    const owners = ownersSince({ fresh, mergesSince: (sha) => between[sha], reach });
    expect([...owners]).toEqual([
      [7, { scenes: ["04-chat"], scroll: false }],
      [9, { scenes: ["next-9-timer"], scroll: true }],
      [11, { scenes: [], scroll: true }],
    ]);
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

  it("留言写明是哪几页、不许调高登记表；总结写明没轮到的份、没审过的页面和最久的一次", () => {
    const outcome = auditedRound({
      id: "42",
      red: ["audit:4/7"],
      scenes: ["04-chat"],
      unrun: ["audit:0/7"],
      left: ["next-9-timer"],
      fresh: { scenes: [{ scene: "04-chat", since: "b".repeat(40) }], scroll: null },
      waiting: 12,
      oldest: "2026-12-20T17:45:00Z",
    });
    const text = auditComment({
      outcome,
      scenes: ["04-chat"],
      scroll: false,
      runUrl: "https://e.test/1",
    });
    expect(text).toContain("`04-chat`");
    expect(text).toContain("不调高登记表的数");
    expect(text).not.toContain("滚动测速");
    const summary = auditSummary({ outcome, owners: new Map([[7, {}]]) });
    for (const part of [
      "没过",
      "135 分钟",
      "下一轮最先审：`audit:0/7`",
      "时间到了没审的页面：`next-9-timer`",
      "还从来没审过的页面：12 个",
      "2026-12-20T17:45:00Z",
      "#7",
    ])
      expect(summary).toContain(part);
  });

  it("换轮或收尾时，只有真审完的页面记下时间；没审完、没领到的照旧，删掉的页面不留", () => {
    const head = "e".repeat(40);
    const at = "2026-12-30T17:45:00Z";
    const before = { "04-chat": ago(9), "next-9-timer": ago(9), gone: ago(9), scroll: ago(9) };
    const state = {
      ...emptyState(),
      current: { id: "1" },
      audited: before,
      audit: {
        id: "42",
        head,
        at,
        units: ["build", "audit:0/2", "audit:1/2", "scroll"],
        tasks: [
          { results: [{ unit: "build", state: "passed", seconds: 30 }] },
          {
            results: [
              {
                unit: "audit:0/2",
                state: "failed",
                scenes: ["04-chat"],
                unfinished: ["next-21-browser-slider"],
                left: [],
                seconds: { "04-chat": 41 },
              },
            ],
          },
          { results: null },
          { results: null },
        ],
      },
    };
    const closed = closeAudit({
      state,
      at: "2026-12-31T17:45:00Z",
      scenesAt: () => SCENES,
    });
    expect(closed).toMatchObject({
      current: { id: "1" },
      audit: null,
      audits: [{ id: "42", told: false, unrun: ["audit:1/2", "scroll"], waiting: 2 }],
    });
    expect(closed.audited).toEqual({
      "04-chat": { sha: head, at, seconds: 41, over: true },
      "next-9-timer": before["next-9-timer"],
      scroll: before.scroll,
    });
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
      audited: { "next-9-timer": ago(1, { sha: base }), scroll: ago(1, { sha: base }) },
      audit: {
        id: "800",
        head,
        at: "2026-12-24T17:45:00Z",
        onlyReports: true,
        units: ["build", "audit:0/1", "scroll"],
        tasks: [
          task("audit-build", "build", "build", passed("build")),
          task("audit-1", "audit", "audit:0/1", [
            {
              unit: "audit:0/1",
              state: "failed",
              scenes: ["next-9-timer"],
              unfinished: [],
              left: [],
              seconds: { "next-9-timer": 40 },
            },
          ]),
          task("scroll", "scroll", "scroll", passed("scroll")),
          task("conclude", "conclude", null, null),
        ],
      },
    };
    run("checkout", "--quiet", "--orphan", "rehearsal");
    commit(stateFile("claude/rehearsal"), JSON.stringify(state));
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
          MAIN_IPHONE_REHEARSAL: "claude/rehearsal",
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
      execFileSync("git", ["show", `main-iphone-rehearsal:${stateFile("claude/rehearsal")}`], {
        cwd: remote,
        encoding: "utf8",
      }),
    );
    expect(saved).toMatchObject({
      audit: null,
      audits: [{ sha: head, scenes: ["next-9-timer"], told: true }],
      audited: { "next-9-timer": { sha: head, over: true } },
      settledRuns: ["900"],
    });
  });
});
