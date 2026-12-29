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

const PROJECT = "记账网页";
const REPOSITORY = "andy/ledger";
const CONTRACT = "contracts/entry.txt";
const START = {
  action: "start",
  project: PROJECT,
  title: "记账网页",
  goal: "做一个记账网页",
  background: "给家里用",
  done_when: ["格式定好", "能记一笔"],
  avoid: "不要上线",
  repository: REPOSITORY,
};

describe("几件共用的约定（真的 Pi 程序、真的 git）", { timeout: 120_000 }, () => {
  useSqliteContractExecution("direct");
  let bench: ProjectLineBench;
  let github: FakeGithub;
  const work = githubWork(() => ({ bench, github }), REPOSITORY);

  beforeEach(async () => {
    github = await fakeGithub();
    await github.add(REPOSITORY);
    bench = await projectLineBench({ github: github.app });
    github.notify = (repository) => bench.hear(repository);
  }, 60_000);
  afterEach(async () => {
    await bench.close();
    await github.close();
  }, 60_000);

  it("约定只有管它的那件能改；合进新的一版就告诉照着它做的件，没并上不收；反向：并上了照常收，别的件不打扰", async () => {
    const page = "echo 页 > page.txt";
    bench.answer = (asked) => {
      const said = lastSaid(asked);
      if (ranTool(asked)) return { text: "做好了" };
      if (said.includes("你改了共用的约定"))
        return { run: `rm ${CONTRACT} && ${work.push(asked)}` };
      if (said.includes("有了新的一版"))
        return work.told("有了新的一版").length === 1
          ? { text: "先不管" }
          : { run: `${work.mergeMain} && ${work.push(asked)}` };
      if (heard(asked).includes("把“格式”加上"))
        return work.make(asked, "格式", `mkdir contracts; echo 日期,金额 > ${CONTRACT}`);
      if (heard(asked).includes("把“记一笔”加上"))
        return work.make(asked, "记一笔", `mkdir contracts; echo 自己定 > ${CONTRACT}; ${page}`);
      return work.make(asked, "说明", "echo 说明 > help.txt");
    };
    await bench.manage({
      ...START,
      lines: [
        alsoDo("格式", { covers: [1], keeps: [CONTRACT] }),
        alsoDo("记一笔", { covers: [2], uses: [CONTRACT] }),
        alsoDo("说明"),
      ],
    });
    await bench.manage({ action: "auto_merge", project: PROJECT, on: false });
    const waiting = () => work.pulls().filter(({ merge }) => merge === "asked").length;
    await bench.until(() => waiting() === 3);
    expect(work.told("你改了共用的约定")).toHaveLength(1);
    expect(work.told("有了新的一版")).toHaveLength(0);
    await bench.manage({ action: "merge", project: PROJECT, line: "格式" });
    await bench.until(() => work.merged().length === 1 && work.told("有了新的一版").length === 2);
    await bench.until(() => waiting() === 2);
    await bench.manage({ action: "auto_merge", project: PROJECT, on: true });
    for (const line of ["记一笔", "说明"])
      await bench.manage({ action: "merge", project: PROJECT, line });
    await bench.until(() => work.merged().length === 3);
    expect(await work.onMain(CONTRACT)).toBe("日期,金额");
    expect(await work.onMain("page.txt")).toBe("页");
    expect(work.told("有了新的一版")).toHaveLength(2);
  });

  it("反向：同一份约定写两件来管，不开工，说清是哪两件", async () => {
    await expect(
      bench.manage({
        ...START,
        lines: [
          alsoDo("格式", { covers: [1], keeps: [CONTRACT] }),
          alsoDo("记一笔", { covers: [2], keeps: [`./${CONTRACT}`] }),
        ],
      }),
    ).rejects.toMatchObject({ code: "KEPT_TWICE", lines: [`格式、记一笔：./${CONTRACT}`] });
    expect(bench.query("SELECT 1 FROM project_lines")).toHaveLength(0);
  });
});
