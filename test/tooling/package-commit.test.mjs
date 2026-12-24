import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  CHOOSING_JOB,
  PACKAGE_TITLE,
  packageMark,
  preparePackage,
} from "../../scripts/ci/package-commit.mjs";
import { refreshNotes } from "../../scripts/ci/refresh-package-notes.mjs";

const now = Date.parse("2026-12-23T20:30:00Z");
const hoursAgo = (hours) => new Date(now - hours * 3_600_000).toISOString();
let directory;
let commits;
let commit;
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "package-commit-"));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "--quiet", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  commit = (file, text) => {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    writeFileSync(path.join(directory, file), text);
    git("add", "-A");
    git("commit", "--quiet", "-m", text);
    return git("rev-parse", "HEAD");
  };
  commits = {
    yesterday: commit("clients/apple/App/Page.swift", "1"),
    serverOnly: commit("packages/a.ts", "1"),
    app: commit("clients/apple/App/Page.swift", "2"),
    broken: commit("clients/apple/App/Page.swift", "3"),
    head: commit("docs/a.md", "1"),
  };
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const round = (name, state, hours, culprits = [null]) => ({
  sha: commits[name],
  state,
  at: hoursAgo(hours),
  red:
    state === "red"
      ? culprits.map((culprit, index) => ({
          unit: `ui:HimawariUITests/PageTests/test${index}`,
          culprit: culprit && commits[culprit],
        }))
      : [],
});
const choose = async ({ rounds = [], packaged = "yesterday", daily = true, marked = true }) => {
  const result = await preparePackage({
    root: directory,
    repo: "o/r",
    head: commits.head,
    daily,
    now,
    loadRounds: () => rounds,
    readJson: async (endpoint) => {
      expect(endpoint).toContain("actions/workflows/testflight.yml/runs?status=success");
      return { workflow_runs: packaged ? [{ id: 5, head_sha: commits.broken }] : [] };
    },
    pages: async (endpoint) => {
      if (endpoint.includes("/jobs?")) return [7, 9, 8].map((id) => ({ id, name: CHOOSING_JOB }));
      const attempts = { 7: commits.serverOnly, 8: commits[packaged] };
      const chosen = attempts[/check-runs\/(\d+)\/annotations/u.exec(endpoint)[1]];
      return marked && chosen
        ? [{ title: PACKAGE_TITLE, message: packageMark(chosen).split("::").at(-1) }]
        : [];
    },
  });
  const name = Object.keys(commits).find((each) => commits[each] === result.commit);
  return { ...result, commit: name };
};

describe("这次出哪个提交（ADR 0373 决定 4）", () => {
  it("每天的包：最新的 main 没全绿时，取 24 小时内最近一次全绿的，不带上弄坏的那次", async () => {
    const rounds = [round("app", "green", 5), round("broken", "red", 2)];
    expect(await choose({ rounds })).toEqual({
      commit: "app",
      why: "newest-green",
      previous: commits.yesterday,
      client: true,
    });
  });

  it("最近一轮红了、每条都查出是哪次合并弄坏的，就取弄坏它之前的那个版本，比旧的全绿新", async () => {
    const rounds = [round("app", "green", 20), round("head", "red", 2, ["broken"])];
    expect(await choose({ rounds })).toMatchObject({
      commit: "app",
      why: "before-the-merge-that-broke-it",
      client: true,
    });
    const older = [round("serverOnly", "green", 20), round("head", "red", 2, ["broken", "broken"])];
    expect(await choose({ rounds: older })).toMatchObject({ commit: "app" });
    const two = [round("head", "red", 2, ["broken", "app"])];
    expect(await choose({ rounds: two })).toMatchObject({ commit: "yesterday", client: false });
  });

  it("上一个包之后没有好的新改动：这次不出，不把弄坏的那次带上", async () => {
    const rounds = [round("head", "red", 2, ["broken"])];
    expect(await choose({ rounds, packaged: "app" })).toMatchObject({
      commit: "app",
      why: "nothing-new-before-the-merge-that-broke-it",
      client: false,
    });
  });

  it("红了但有一条查不出是哪次：取 24 小时内最近的全绿，没有才出最新的 main", async () => {
    const red = round("head", "red", 2, ["broken", null]);
    expect(await choose({ rounds: [round("app", "green", 5), red] })).toMatchObject({
      commit: "app",
      why: "newest-green",
    });
    expect(await choose({ rounds: [red] })).toMatchObject({ commit: "head" });
  });

  it.each([
    ["界面测试", "clients/apple/App/UITests/PageTests.swift", false],
    ["单元测试", "clients/apple/Tests/HimawariCoreTests/PageTests.swift", false],
    ["检查脚本", "clients/apple/scripts/check-changelog-fragments.mjs", false],
    ["端到端测试的后端", "test/ios-e2e/backend.ts", false],
    ["App 的代码", "clients/apple/Sources/HimawariChat/Page.swift", true],
    ["名字是中文的 App 文件", "clients/apple/Sources/HimawariChat/Resources/向日葵.json", true],
    ["App 的工程文件", "clients/apple/App/Himawari.xcodeproj/project.pbxproj", true],
    ["App 用的外部代码的版本", "clients/apple/Package.resolved", true],
  ])("上一个包之后只改了%s：每日包出不出跟着它进不进安装包", async (_name, file, client) => {
    commit("clients/apple/App/Himawari.xcodeproj/project.pbxproj", "1");
    commits.packaged = commit("clients/apple/Package.swift", "let package = Package()");
    commits.head = commit(file, "2");
    expect(await choose({ packaged: "packaged" })).toMatchObject({ client });
  });

  it("最新的 main 和全绿的那次只差文档，就出最新的", async () => {
    expect(await choose({ rounds: [round("broken", "green", 30)] })).toMatchObject({
      commit: "head",
      why: "main-is-green",
    });
  });

  it("24 小时内没有全绿的，出最新的 main", async () => {
    expect(await choose({ rounds: [round("app", "green", 25)] })).toMatchObject({
      commit: "head",
      why: "no-newer-green-within-24h",
      client: true,
    });
    expect(await choose({ rounds: [] })).toMatchObject({ commit: "head" });
  });

  it("全绿的那次比上一个包还旧，或者和上一个包比没改 App，就出最新的，不让手机上的 App 往回退", async () => {
    const rounds = [round("app", "green", 5)];
    expect(await choose({ rounds, packaged: "broken" })).toMatchObject({
      commit: "head",
      client: false,
    });
    expect(await choose({ rounds: [round("serverOnly", "green", 5)] })).toMatchObject({
      commit: "head",
      client: true,
    });
  });

  it("Andy 随时要的包总是最新的 main", async () => {
    const rounds = [round("app", "green", 5), round("broken", "red", 2)];
    expect(await choose({ rounds, daily: false })).toMatchObject({
      commit: "head",
      why: "asked-for-now",
    });
  });

  it("上一个包是哪个提交，看那次出包最后一次重跑记下的；以前没记的按触发时的提交算；没出过就照出", async () => {
    expect((await choose({})).previous).toBe(commits.yesterday);
    expect((await choose({ marked: false })).previous).toBe(commits.broken);
    expect(await choose({ packaged: null })).toMatchObject({ previous: "", client: true });
  });
});

describe("整套测试跑完后更新测试内容第一行", () => {
  const notes = "整套 iPhone 测试：正在跑\n\nbuild 9 新增和修改：\n• 甲";
  const refresh = async (state, written = notes) => {
    const texts = { 9: written };
    const lines = await refreshNotes({
      runs: [{ run_number: 9 }],
      commitOf: async () => "a".repeat(40),
      statusOf: async (sha) => {
        expect(sha).toBe("a".repeat(40));
        return state;
      },
      rewrite: async (version, change) => {
        const next = change(texts[version]);
        const changed = next !== texts[version];
        texts[version] = next;
        return Number(changed);
      },
    });
    return { text: texts[9], lines };
  };

  it("正在跑改成已通过或哪几条没过，下面的改动原样留着", async () => {
    const passed = await refresh({ state: "passed" });
    expect(passed.text).toBe(notes.replace("正在跑", "已通过"));
    expect(passed.lines).toEqual(["PACKAGE_NOTES_UPDATED build=9 commit=aaaaaaaaa passed"]);
    const failed = await refresh({ state: "failed", red: ["scroll"], url: "https://x.test/1" });
    expect(failed.text.split("\n")[0]).toBe(
      "整套 iPhone 测试：有 1 条没过，滚动测速，看 https://x.test/1",
    );
  });

  it("没读到、没跑过时不动已经写好的；没有这一行的旧包也不动", async () => {
    expect((await refresh({ state: "unreadable" })).text).toBe(notes);
    expect((await refresh({ state: "missing" })).text).toBe(notes);
    const old = "build 8 新增和修改：\n• 乙";
    expect(await refresh({ state: "passed" }, old)).toEqual({
      text: old,
      lines: ["PACKAGE_NOTES_CURRENT build=9 commit=aaaaaaaaa passed"],
    });
  });

  it("每轮收尾之后都跑，这一轮是红的也跑；只在 main 上", () => {
    const { jobs } = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/main-iphone.yml"), "utf8"),
    );
    expect(jobs.notes.needs).toContain("record");
    expect(jobs.notes.if).toContain("always()");
    expect(jobs.notes.if).toContain("github.ref == 'refs/heads/main'");
    expect(jobs.notes.steps.at(-1).run).toBe("node scripts/ci/refresh-package-notes.mjs");
  });
});
