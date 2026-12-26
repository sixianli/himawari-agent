import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FakeGithub, fakeGithub } from "../support/fake-github.ts";
import { alsoDo, githubWork } from "../support/github-work.ts";
import {
  heard,
  lastSaid,
  type ProjectLineBench,
  projectLineBench,
  ranTool,
} from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const REPOSITORY = "andy/ledger";
const PROJECT = "记账网页";

describe("几条线同时做、解冲突、排队合并（真的 Pi 程序、真的 git）", { timeout: 120_000 }, () => {
  useSqliteContractExecution("direct");
  let bench: ProjectLineBench;
  let github: FakeGithub;
  const work = githubWork(() => ({ bench, github }), REPOSITORY);

  beforeEach(async () => {
    github = await fakeGithub();
    bench = await projectLineBench({ github: github.app });
    github.notify = (repository) => bench.hear(repository);
  }, 60_000);
  afterEach(async () => {
    await bench.close();
    await github.close();
  }, 60_000);

  it("反向：两个 PR 各自检查都过、合起来会坏的，拦在主分支外面，叫后一个修好再合；主分支每一次都是好的", async () => {
    const green = async (commit: string) => {
      const files = await github.files(REPOSITORY, commit);
      return !(files.includes("a.txt") && files.includes("b.txt")) || files.includes("fits.txt");
    };
    github.checks = async (commit) => [
      { name: "test", conclusion: (await green(commit)) ? "success" : "failure" },
    ];
    bench.answer = (asked) => {
      if (ranTool(asked)) return { text: "做好了" };
      if (lastSaid(asked).includes("检查没过"))
        return {
          run: `git fetch -q origin && git merge -q --ff-only origin/${work.branchOf(asked)} && echo ok > fits.txt && ${work.push(asked)}`,
        };
      return heard(asked).includes("深色模式能用")
        ? work.make(asked, "深色模式", "echo b > b.txt")
        : work.make(asked, "记一笔", "echo a > a.txt");
    };
    await bench.open({ repository: "ledger", also: [alsoDo("深色模式")] });
    expect(bench.approvals).toHaveLength(1);
    expect(bench.approvals[0]?.body).toContain("同时另做一件：深色模式");
    expect(bench.approvals[0]?.body).toContain("检查和验收全过就自动合进主分支");
    await bench.until(() => work.merged().length === 2);
    expect(work.told("检查没过")).toHaveLength(1);
    const history = await work.mainHistory();
    expect(history).toHaveLength(3);
    for (const commit of history) expect(await green(commit)).toBe(true);
    expect(await github.files(REPOSITORY, "refs/heads/main")).toEqual(
      expect.arrayContaining(["a.txt", "b.txt", "fits.txt"]),
    );
    await bench.until(async () => (await bench.mainMessages()).includes("是第 2 版"));
    expect(await bench.mainMessages()).toContain("是第 1 版");
    expect(
      bench.query("SELECT number, version FROM project_merges ORDER BY version"),
    ).toMatchObject([{ version: 1 }, { version: 2 }]);
    expect(bench.query("SELECT number FROM project_versions")).toHaveLength(2);
    expect(work.mergedDeeds()).toHaveLength(2);
    expect(work.mergedDeeds()).toEqual(
      expect.arrayContaining(
        ["记一笔", "深色模式"].map((title) => ({ title, state: "done", basis: "option" })),
      ),
    );
  });

  it("反向：两边要的正好相反，停下来问用户，不自己挑；用户定了才接着合", async () => {
    await github.add(REPOSITORY, { "home.txt": "老样子\n" });
    const other = { theirs: "首页先看全年", ours: "首页先看这个月" };
    bench.answer = (asked) => {
      if (ranTool(asked)) return { text: "交回" };
      const said = lastSaid(asked);
      if (said.includes("和主分支冲突了"))
        return {
          run: `${work.mergeMain} || ${work.leaveConflict}; ${work.tellConflict({ ...other, question: "首页先看哪个", choices: ["先看全年", "先看这个月"] })}`,
        };
      if (said.includes("先看这个月，点一下看全年"))
        return {
          run: `${work.mergeMain}; echo 先看这个月 > home.txt; ${work.push(asked)}; ${work.tellConflict({ ...other, together: "先看这个月，点一下看全年" })}`,
        };
      return heard(asked).includes("先看这个月能用")
        ? work.make(asked, "先看这个月", "echo 先看这个月 > home.txt")
        : work.make(asked, "先看全年", "echo 先看全年 > home.txt");
    };
    await bench.open({ repository: REPOSITORY, also: [alsoDo("先看这个月")] });
    expect(bench.approvals[0]?.body).toContain("每个 PR 等你点头才合并");
    await bench.manage({ action: "auto_merge", project: PROJECT, on: true });
    expect(bench.approvals.at(-1)?.title).toContain("打开自动合并");
    await bench.until(async () => (await bench.mainMessages()).includes("首页先看哪个"));
    expect(work.merged()).toHaveLength(1);
    const kept = await work.onMain("home.txt");
    const view = (await bench.manage({ action: "view", project: PROJECT })) as {
      status: string;
      lines: { line: string; status: string }[];
    };
    expect(view.status).toBe("asking");
    await work.stays(() => work.pulls());
    expect(await work.onMain("home.txt")).toBe(kept);
    await bench.manage({
      action: "change",
      project: PROJECT,
      line: view.lines.find(({ status }) => status === "asking")?.line,
      text: "先看这个月，点一下看全年",
    });
    await bench.until(() => work.merged().length === 2);
    expect(await work.onMain("home.txt")).toBe("先看这个月");
    expect(bench.checks.some((asked) => heard(asked).includes("以后来的为准"))).toBe(true);
  });

  it("两件事改到同一处、两边都能留：自己解开，两边的要求一起重新验收，线的页上写两边各要什么、怎么合的", async () => {
    await github.add(REPOSITORY, { "menu.txt": "首页\n" });
    const conflict = { theirs: "加导出", ours: "加图表", together: "导出和图表都在菜单里" };
    bench.answer = (asked) => {
      if (ranTool(asked)) return { text: "做好了" };
      if (lastSaid(asked).includes("和主分支冲突了"))
        return {
          run: `${work.mergeMain}; printf '导出\\n图表\\n' > menu.txt; ${work.push(asked)}; ${work.tellConflict(conflict)}`,
        };
      return heard(asked).includes("图表能用")
        ? work.make(asked, "图表", "echo 图表 > menu.txt")
        : work.make(asked, "导出", "echo 导出 > menu.txt");
    };
    await bench.open({ repository: REPOSITORY, also: [alsoDo("图表")] });
    await bench.manage({ action: "auto_merge", project: PROJECT, on: true });
    await bench.until(() => work.merged().length === 2);
    expect(await work.onMain("menu.txt")).toBe("导出\n图表");
    expect(work.told("和主分支冲突了")).toHaveLength(1);
    const again = heard(bench.checks.at(-1) as (typeof bench.checks)[number]);
    expect(again).toContain("图表能用");
    expect(again).toContain("能记一笔并看到合计");
    const { projects } = (await bench.ask("projects.list.read", {})) as {
      projects: { projectId: string }[];
    };
    const projectId = String(projects[0]?.projectId);
    const solved = work.told("和主分支冲突了")[0];
    const lines = await Promise.all(
      work
        .merged()
        .map(({ line }) => bench.ask("projects.line.read", { projectId, threadId: line })),
    );
    expect(solved).toBeDefined();
    expect(lines.filter(({ conflict: told }) => told !== null)).toMatchObject([
      { conflict: { ...conflict, question: null, choices: [] }, state: "done" },
    ]);
    const seen = await bench.manage({ action: "view", project: PROJECT });
    const told = (seen["lines"] as { pull_request: { conflict?: object } }[]).flatMap(
      ({ pull_request: pull }) => pull.conflict ?? [],
    );
    expect(told).toMatchObject([conflict]);
    const changesOf = (threadId: string) =>
      bench.ask("projects.line.changes.read", { projectId, threadId });
    const changed = await Promise.all(work.merged().map(({ line }) => changesOf(line)));
    for (const { files } of changed) expect(files).toMatchObject([{ path: "menu.txt" }]);
    await expect(changesOf("thread:somebody-else")).rejects.toThrow("payload.threadId");
  });
});
