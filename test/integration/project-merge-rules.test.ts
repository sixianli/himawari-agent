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
  const projectId = async () => {
    const { projects } = (await bench.ask("projects.list.read", {})) as {
      projects: { projectId: string }[];
    };
    return String(projects[0]?.projectId);
  };
  const lineOf = async (title: string) => {
    const page = (await bench.ask("projects.page.read", { projectId: await projectId() })) as {
      lines: { title: string; threadId: string; state: string }[];
    };
    return page.lines.find((line) => line.title === title);
  };
  const waiting = (count: number) => () =>
    work.pulls().filter(({ merge }) => merge === "asked").length === count;
  const mergeInApp = async (title: string, changed: object = {}) => {
    const id = await projectId();
    const threadId = String((await lineOf(title))?.threadId);
    const { pull } = (await bench.ask("projects.line.read", { projectId: id, threadId })) as {
      pull: { number: number; mergeCommit: string };
    };
    const { number, mergeCommit: headCommit } = pull;
    await bench.tell("projects.merge", { projectId: id, threadId, number, headCommit, ...changed });
  };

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
      lines: [
        alsoDo("登录", { covers: [1] }),
        alsoDo("退出", { after: ["登录"] }),
        alsoDo("改密码", { after: ["登录"] }),
      ],
    });
    expect(started).toMatchObject({
      lines: [{ title: "登录" }, { title: "退出", waits: true }, { title: "改密码", waits: true }],
    });
    await bench.manage({ action: "auto_merge", project: PROJECT, on: false });
    await bench.manage({ action: "drop", project: PROJECT, line: "改密码" });
    await expect(
      bench.manage({ action: "drop", project: PROJECT, line: "登录" }),
    ).rejects.toMatchObject({ code: "WAITED_ON", lines: ["退出"] });
    await bench.until(waiting(2));
    expect(bench.query("SELECT 1 FROM project_planned_lines")).toHaveLength(0);
    expect((await lineOf("退出"))?.state).toBe("waiting_merge");
    expect(await lineOf("改密码")).toBeUndefined();
    await mergeInApp("退出");
    await work.stays(work.merged);
    await mergeInApp("登录");
    await bench.until(() => work.merged().length === 2);
    expect(await work.onMain("logout.txt")).toBe("登录");
    expect(work.told("和主分支冲突了")).toHaveLength(0);
  });

  it("主分支自己坏了：单开一条线先修，别的等它；修好了接着合，不重复开", async () => {
    await github.add(REPOSITORY);
    let broken = false;
    github.checks = async (commit) => {
      const onMain = broken && (await work.mainHistory()).includes(commit);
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
    broken = true;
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
    let broken = false;
    github.checks = async (commit) => [
      {
        name: "test",
        conclusion: broken && (await work.mainHistory()).includes(commit) ? "failure" : "success",
      },
    ];
    bench.answer = (asked) =>
      ranTool(asked)
        ? { text: "做好了" }
        : work.make(asked, "改一点", `date +%N > ${work.branchOf(asked).split("/")[1]}.txt`);
    await bench.open({ repository: REPOSITORY });
    broken = true;
    await autoMerge();
    await bench.until(async () => (await bench.coordinatorMessages()).includes("主分支还没修好"));
    expect(await bench.coordinatorMessages()).toContain("连着合了 2 次修复");
    await work.stays(() => bench.query("SELECT thread_id FROM project_lines"));
    expect(bench.query("SELECT 1 FROM project_lines WHERE repairs_main = 1")).toHaveLength(2);
    expect(work.merged()).toHaveLength(2);
    expect((await lineOf("做记账网页"))?.state).toBe("merging");
  });

  it("反向：改了检查配置但没参与的看过没放松，照样自动合，不问", async () => {
    await github.add(REPOSITORY);
    bench.answer = (asked) =>
      ranTool(asked)
        ? { text: "做好了" }
        : work.make(
            asked,
            "加检查",
            "mkdir -p .github/workflows && echo a > .github/workflows/a.yml",
          );
    await bench.open({ repository: REPOSITORY });
    await autoMerge();
    await bench.until(() => work.merged().length === 1);
    expect(await bench.coordinatorMessages()).not.toContain("改了 .github 里的检查");
  });

  it("开着自动合也先问：放松了检查的、合了会对外发布的；在聊天里和在 App 里都能点合并", async () => {
    await github.add(REPOSITORY);
    bench.check = checker({
      look: "ls",
      judge: (_seen, requirement) =>
        requirement.includes("对外发布") && requirement.includes("合并这个 PR")
          ? { outcome: "unmet", reason: "推送主分支会把网站发到 ledger.example" }
          : requirement.includes("没有放松仓库的检查")
            ? { outcome: "unmet", reason: "把测试那一步改成允许失败" }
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
    await bench.until(async () =>
      (await bench.coordinatorMessages()).includes("改了 .github 里的检查"),
    );
    expect(await bench.coordinatorMessages()).toContain("推送主分支会把网站发到 ledger.example");
    expect(await bench.coordinatorMessages()).toContain("把测试那一步改成允许失败");
    expect(await bench.coordinatorMessages()).toContain(
      "他在项目页点“合并”，或者在聊天里明确说合并以后",
    );
    expect(await bench.coordinatorMessages()).not.toContain("还差");
    await work.stays(work.merged);
    await expect(
      bench.asCoordinator(PROJECT, { action: "merge", line: "换检查", said: "同意" }),
    ).rejects.toMatchObject({ code: "NEEDS_OWNER_WORDS" });
    await work.stays(work.merged);
    await bench.manage({ action: "merge", project: PROJECT, line: "换检查" });
    await bench.until(() => work.merged().length === 1);
    await expect(mergeInApp("做记账网页", { headCommit: "0".repeat(40) })).rejects.toThrow(
      "NOT_ACCEPTED",
    );
    await mergeInApp("做记账网页");
    await bench.until(() => work.merged().length === 2);
    expect(bench.approvals).toHaveLength(0);
    expect(work.mergedDeeds()).toMatchObject([
      { title: "换检查", state: "done", basis: "approved" },
      { title: "记一笔", state: "done", basis: "approved" },
    ]);
  });

  it("用户关掉自动合以后每个都等他点；GitHub 不让合就把原话交给用户；仓库有合并队列就照它排", async () => {
    const repository = await github.add(REPOSITORY);
    bench.answer = (asked) => {
      if (ranTool(asked)) return { text: "做好了" };
      return heard(asked).includes("第二件能用")
        ? work.make(asked, "第二件", "echo b > b.txt")
        : work.make(asked, "第一件", "echo a > a.txt");
    };
    await bench.open({ repository: REPOSITORY, also: [alsoDo("第二件")] });
    await bench.manage({ action: "auto_merge", project: PROJECT, on: false });
    await bench.until(waiting(2));
    await work.stays(work.merged);
    repository.refuseMerge = "At least 1 approving review is required";
    await mergeInApp("做记账网页");
    await bench.until(async () =>
      (await bench.coordinatorMessages()).includes("At least 1 approving review is required"),
    );
    await bench.until(waiting(2));
    repository.refuseMerge = null;
    repository.mergeQueue = true;
    await mergeInApp("第二件");
    const { number } = await bench.until(() => {
      const queued = repository.pulls.find((pull) => pull.queued);
      return queued;
    });
    expect(github.requests.filter((request) => request.endsWith("/merge"))).toHaveLength(1);
    await github.mergeQueued(REPOSITORY, number);
    await bench.until(() => work.merged().length === 1);
    expect(await work.onMain("b.txt")).toBe("b");
    const id = await projectId();
    await bench.tell("projects.auto_merge.set", { projectId: id, on: true });
    expect(await bench.ask("projects.page.read", { projectId: id })).toMatchObject({
      github: { autoMerge: true },
    });
    expect(await bench.ask("projects.github.read", { projectId: id })).toMatchObject({
      repository: REPOSITORY,
      merged: [{ number, title: "第二件", version: 1 }],
    });
    await mergeInApp("做记账网页");
    const byHand = await bench.until(() =>
      repository.pulls.find((pull) => pull.queued && pull.number !== number),
    );
    await github.mergeByHand(REPOSITORY, byHand.number);
    await bench.until(() => work.merged().length === 2);
    expect(work.mergedDeeds()).toMatchObject([{ title: "第二件", state: "done" }]);
  });
});
