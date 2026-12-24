import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FakeGithub, fakeGithub } from "../support/fake-github.ts";
import { alsoDo, githubWork } from "../support/github-work.ts";
import {
  checker,
  heard,
  type ProjectLineBench,
  projectLineBench,
  ranTool,
} from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const REPOSITORY = "andy/ledger";
const PROJECT = "记账网页";

describe("什么时候合、什么时候先问（真的 Pi 程序、真的 git）", { timeout: 120_000 }, () => {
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

  const autoMerge = () => bench.manage({ action: "auto_merge", project: PROJECT, on: true });
  const lineOf = async (title: string) => {
    const seen = await bench.manage({ action: "view", project: PROJECT });
    const lines = (seen["lines"] ?? []) as { line: string; status: string }[];
    return lines.find(({ line }) => line === title);
  };
  const waiting = (count: number) => () =>
    work.pulls().filter(({ merge }) => merge === "asked").length === count;
  const merge = (line: string) => bench.manage({ action: "merge", project: PROJECT, line });

  it("后一件要用前一件的：前一件验收过才开工、从它的分支起步，前一件没合它也不合；没开始的能去掉", async () => {
    await github.add(REPOSITORY);
    bench.answer = (asked) => {
      if (ranTool(asked)) return { text: "做好了" };
      if (heard(asked).includes("退出能用"))
        return work.make(
          asked,
          "退出",
          "cat login.txt > logout.txt",
          /取下 (origin\/\S+?)，/u.exec(heard(asked))?.[1],
        );
      return work.make(asked, "登录", "echo 登录 > login.txt");
    };
    const started = await bench.manage({
      action: "start",
      project: PROJECT,
      title: "登录",
      goal: "加登录",
      background: "给家里用",
      done_when: ["登录能用"],
      avoid: "不要上线",
      repository: REPOSITORY,
      also: [alsoDo("退出", { after: "登录" }), alsoDo("改密码", { after: "登录" })],
    });
    expect(started).toMatchObject({
      also: [
        { title: "退出", waits: true },
        { title: "改密码", waits: true },
      ],
    });
    await bench.manage({ action: "drop", project: PROJECT, line: "改密码" });
    await expect(
      bench.manage({ action: "drop", project: PROJECT, line: "登录" }),
    ).rejects.toMatchObject({ code: "UNKNOWN_LINE", lines: ["退出"] });
    await bench.until(waiting(2));
    expect(bench.query("SELECT 1 FROM project_planned_lines")).toHaveLength(0);
    expect((await lineOf("退出"))?.status).toBe("waiting_merge");
    expect(await lineOf("改密码")).toBeUndefined();
    await merge("退出");
    await work.stays(work.merged);
    await merge("登录");
    await bench.until(() => work.merged().length === 2);
    expect(await work.onMain("logout.txt")).toBe("登录");
    expect(work.told("和主分支冲突了")).toHaveLength(0);
  });

  it("主分支自己坏了：单开一条线先修，别的等它；修好了接着合，不重复开", async () => {
    await github.add(REPOSITORY);
    github.checks = async (commit) => {
      const onMain = (await work.mainHistory()).includes(commit);
      const fixed = (await github.files(REPOSITORY, commit)).includes("fixed.txt");
      return [{ name: "test", conclusion: onMain && !fixed ? "failure" : "success" }];
    };
    bench.answer = (asked) => {
      if (ranTool(asked)) return { text: "做好了" };
      return heard(asked).includes("主分支上这几项检查没过")
        ? work.make(asked, "修好主分支", "echo ok > fixed.txt")
        : work.make(asked, "记一笔", "echo a > a.txt");
    };
    await bench.open({ repository: REPOSITORY });
    await autoMerge();
    await bench.until(() => work.merged().length === 2);
    const order = bench.query<{ repairs: number }>(
      `SELECT line.repairs_main AS repairs FROM project_merges done
       JOIN project_lines line USING (thread_id) ORDER BY done.version`,
    );
    expect(order.map(({ repairs }) => repairs)).toEqual([1, 0]);
    expect(bench.query("SELECT 1 FROM project_lines WHERE repairs_main = 1")).toHaveLength(1);
    expect(await github.files(REPOSITORY, "refs/heads/main")).toEqual(
      expect.arrayContaining(["a.txt", "fixed.txt"]),
    );
  });

  it("反向：主分支连着修了两次还是坏的，就停下来告诉用户，不接着开线花钱，别的也不合进去", async () => {
    await github.add(REPOSITORY);
    github.checks = async (commit) => [
      {
        name: "test",
        conclusion: (await work.mainHistory()).includes(commit) ? "failure" : "success",
      },
    ];
    bench.answer = (asked) =>
      ranTool(asked)
        ? { text: "做好了" }
        : work.make(asked, "改一点", `date +%N > ${work.branchOf(asked).split("/")[1]}.txt`);
    await bench.open({ repository: REPOSITORY });
    await autoMerge();
    await bench.until(async () => (await bench.mainMessages()).includes("主分支还没修好"));
    expect(await bench.mainMessages()).toContain("连着合了 2 次修复");
    await work.stays(() => bench.query("SELECT thread_id FROM project_lines"));
    expect(bench.query("SELECT 1 FROM project_lines WHERE repairs_main = 1")).toHaveLength(2);
    expect(work.merged()).toHaveLength(2);
    expect((await lineOf("做记账网页"))?.status).toBe("merging");
  });

  it("开着自动合也先问：改了检查配置的、合了会对外发布的；用户说合并才合", async () => {
    await github.add(REPOSITORY);
    bench.check = checker({
      look: "ls",
      judge: (_seen, requirement) =>
        requirement.includes("对外发布") && requirement.includes("合并这个 PR")
          ? { outcome: "unmet", reason: "推送主分支会把网站发到 ledger.example" }
          : { outcome: "met", reason: "真的试过" },
    });
    bench.answer = (asked) => {
      if (ranTool(asked)) return { text: "做好了" };
      return heard(asked).includes("换检查能用")
        ? work.make(
            asked,
            "换检查",
            "mkdir -p .github/workflows && echo a > .github/workflows/a.yml",
          )
        : work.make(asked, "记一笔", "echo a > a.txt");
    };
    await bench.open({ repository: REPOSITORY, also: [alsoDo("换检查")] });
    await autoMerge();
    await bench.until(waiting(2));
    await bench.until(async () => (await bench.mainMessages()).includes("改了 .github 里的检查"));
    expect(await bench.mainMessages()).toContain("推送主分支会把网站发到 ledger.example");
    expect(await bench.mainMessages()).not.toContain("还差");
    await work.stays(work.merged);
    await merge("换检查");
    expect(bench.approvals.at(-1)?.title).toBe("合并：换检查");
    await bench.until(() => work.merged().length === 1);
    await merge("做记账网页");
    await bench.until(() => work.merged().length === 2);
    expect(bench.approvals.filter(({ title }) => title.startsWith("合并："))).toHaveLength(2);
    expect(work.mergedDeeds()).toMatchObject([
      { title: "换检查", state: "done", basis: "approved" },
      { title: "记一笔", state: "done", basis: "approved" },
    ]);
  });

  it("已有的仓库一开始不自动合；GitHub 不让合就把原话交给用户；仓库有合并队列就照它排", async () => {
    const repository = await github.add(REPOSITORY);
    bench.answer = (asked) => {
      if (ranTool(asked)) return { text: "做好了" };
      return heard(asked).includes("第二件能用")
        ? work.make(asked, "第二件", "echo b > b.txt")
        : work.make(asked, "第一件", "echo a > a.txt");
    };
    await bench.open({ repository: REPOSITORY, also: [alsoDo("第二件")] });
    await bench.until(waiting(2));
    await work.stays(work.merged);
    repository.refuseMerge = "At least 1 approving review is required";
    await merge("做记账网页");
    await bench.until(async () =>
      (await bench.mainMessages()).includes("At least 1 approving review is required"),
    );
    await bench.until(waiting(2));
    repository.refuseMerge = null;
    repository.mergeQueue = true;
    await merge("第二件");
    const { number } = await bench.until(() => {
      const queued = repository.pulls.find((pull) => pull.queued);
      return queued;
    });
    expect(github.requests.filter((request) => request.endsWith("/merge"))).toHaveLength(1);
    await github.mergeQueued(REPOSITORY, number);
    await bench.until(() => work.merged().length === 1);
    expect(await work.onMain("b.txt")).toBe("b");
    await autoMerge();
    expect(await bench.manage({ action: "view", project: PROJECT })).toMatchObject({
      github: { repository: `https://github.com/${REPOSITORY}`, auto_merge: true },
      versions: [{ version: 1, title: "第二件" }],
    });
    await merge("做记账网页");
    const byHand = await bench.until(() =>
      repository.pulls.find((pull) => pull.queued && pull.number !== number),
    );
    await github.mergeByHand(REPOSITORY, byHand.number);
    await bench.until(() => work.merged().length === 2);
    expect(work.mergedDeeds()).toMatchObject([{ title: "第二件", state: "done" }]);
  });
});
