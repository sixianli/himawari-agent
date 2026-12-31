import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  COMMIT,
  checker,
  heard,
  type ProjectLineBench,
  projectLineBench,
  ranTool,
} from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const PROJECT = "记账网页";
const PLAN = {
  action: "plan",
  title: "能记一笔",
  goal: "做一个记账网页",
  background: "给家里用",
  done_when: ["能记一笔并看到合计"],
  avoid: "不要上线",
};

describe("每个项目一个统筹（真的 Pi 程序、真的任务树和账本）", { timeout: 60_000 }, () => {
  useSqliteContractExecution("direct");
  let bench: ProjectLineBench;

  beforeEach(async () => {
    bench = await projectLineBench();
  }, 60_000);
  afterEach(() => bench.close(), 60_000);

  const parentOf = (threadId: string) =>
    bench.query<{ parent: string }>(
      "SELECT parent_thread_id AS parent FROM subthreads WHERE thread_id = ?",
      threadId,
    )[0]?.parent;
  const mainOf = (coordinator: string) => parentOf(coordinator) as string;
  const pushes = () => bench.query("SELECT 1 FROM web_push_outbox");
  const mainRunsAfter = async (act: () => Promise<unknown>) => {
    const before = bench.mainRuns().length;
    await act();
    return bench.mainRuns().length - before;
  };
  const making = () => {
    bench.answer = (asked) =>
      ranTool(asked) ? { text: "记账做好了" } : { run: `echo hi > a.txt && ${COMMIT}` };
    bench.check = checker({ look: "ls" });
  };

  it("交代完就开工：原话照抄给统筹，不弹卡；做的那件挂在统筹下面，结果交回统筹，主对话不被叫醒", async () => {
    making();
    const said = "帮我做个记账网页，要能看到每月合计";
    const started = await bench.inMain(said, { action: "start", project: PROJECT });
    expect(started).toEqual({
      value: { started: true, project: PROJECT },
      closingWords: `“${PROJECT}”开始了，先做什么马上告诉你。`,
    });
    const coordinator = bench.coordinatorOf(PROJECT) as string;
    await bench.until(async () => (await bench.coordinatorMessages()).includes(said));
    const woken = await mainRunsAfter(async () => {
      const { subthread } = await bench.asCoordinator(PROJECT, PLAN);
      expect(parentOf(subthread as string)).toBe(coordinator);
      await bench.until(async () => (await bench.coordinatorMessages()).includes("记账做好了"));
    });
    expect(woken).toBe(0);
    expect(bench.approvals).toHaveLength(0);
    const brief = heard(bench.asked[0] as never);
    expect(brief.indexOf(said)).toBeGreaterThan(-1);
    expect(brief.indexOf(said)).toBeLessThan(brief.indexOf("给家里用"));
  });

  it("统筹的回答原样放回用户那句话下面；下一次主对话的模型看得见这段话和它答的是哪句", async () => {
    await bench.inMain("做个记账网页", { action: "start", project: PROJECT });
    const back = () =>
      bench.query<{ id: string; run: string }>(
        "SELECT id, run_id AS run FROM thread_messages WHERE id LIKE 'message:project:%'",
      );
    await bench.until(() => back().length === 1);
    const asker = bench.query<{ run: string }>(
      "SELECT run_id AS run FROM thread_messages WHERE role = 'owner' ORDER BY sequence LIMIT 1",
    )[0]?.run;
    expect(back()[0]?.run).toBe(asker);
    const next = await bench.talkToMain("现在怎么样了");
    await bench.until(
      () =>
        bench.query<{ status: string }>("SELECT status FROM runs WHERE id = ?", next)[0]?.status ===
        "completed",
    );
    const saw = JSON.stringify(bench.chatSaw.at(-1));
    expect(saw).toContain("现在怎么样了");
    expect(saw).toMatch(
      /<background_result>用户当时说：做个记账网页[^<]*告诉用户：[^<]*好<\/background_result>/u,
    );
    expect(pushes()).toHaveLength(0);
  });

  it("后来说的话回到同一个统筹，以前聊过的连问话一起带；同一句不带两遍", async () => {
    await bench.inMain("做个记账网页", { action: "start", project: PROJECT });
    const coordinator = bench.coordinatorOf(PROJECT);
    await bench.until(() => bench.mainRuns().every(({ status }) => status === "completed"));
    await bench.talkToMain("蓝色吧");
    const passed = await bench.inMain("就按这个来", {
      action: "tell",
      project: PROJECT,
      earlier: [{ said: "做个记账" }, { said: "蓝色吧", with_question: true }],
    });
    expect(passed).toMatchObject({ closingWords: `带给“${PROJECT}”了。` });
    expect(bench.coordinatorOf(PROJECT)).toBe(coordinator);
    await bench.until(async () => (await bench.coordinatorMessages()).includes("就按这个来"));
    const told = await bench.coordinatorMessages();
    expect(told).toMatch(/在答这句：.+：蓝色吧/u);
    expect(told.split("做个记账网页")).toHaveLength(2);
  });

  it("反向：没有的项目不收；用户没说话、又没写是什么主意的不开；抄的话他没说过不带", async () => {
    await expect(
      bench.inMain("改成蓝色", { action: "tell", project: "没有的" }),
    ).rejects.toMatchObject({ code: "UNKNOWN_PROJECT" });
    await expect(
      bench.inMain("做个网页", {
        action: "start",
        project: PROJECT,
        earlier: [{ said: "我没说过的话" }],
      }),
    ).rejects.toMatchObject({
      problems: [{ field: "earlier.said", problem: "not_allowed_value" }],
    });
    await expect(bench.inMain("做个网页", PLAN)).rejects.toMatchObject({
      problems: [{ field: "action", problem: "not_allowed_value" }],
    });
    expect(bench.query("SELECT 1 FROM projects")).toHaveLength(0);
  });

  it("Himawari 自己想到的项目：先出一张卡写明做什么；反向：用户没说话、又没写想法的不开，有项目了没有新话也不带", async () => {
    await bench.online();
    const own = () =>
      bench.query<{ id: string }>(
        `SELECT event.run_id AS id FROM inbox_events event JOIN runs run ON run.id = event.run_id
         WHERE event.source_ref LIKE 'result:%' AND run.status = 'completed'`,
      )[0]?.id;
    const run = (await bench.until(own)) as string;
    const start = { action: "start", project: "账单提醒" };
    await expect(bench.inRun(run, start)).rejects.toMatchObject({
      problems: [{ field: "idea", problem: "missing" }],
    });
    expect(bench.approvals).toHaveLength(0);
    await bench.inRun(run, { ...start, idea: "把每月账单汇总成一页，省得翻邮件" });
    expect(bench.approvals).toMatchObject([
      { project: "账单提醒", body: "把每月账单汇总成一页，省得翻邮件" },
    ]);
    await bench.until(async () =>
      (await bench.coordinatorMessages("账单提醒")).includes("把每月账单汇总成一页"),
    );
    await expect(bench.inRun(run, { action: "tell", project: "账单提醒" })).rejects.toMatchObject({
      code: "NOTHING_SAID",
    });
  });

  it("项目自己的对话里：主对话说的话、对他说的话都在，按先后排；反向：件交回来的、统筹自己看结果那几轮都不出现，别的对话不受影响", async () => {
    making();
    await bench.inMain("做个记账网页", { action: "start", project: PROJECT });
    const coordinator = bench.coordinatorOf(PROJECT) as string;
    await bench.asCoordinator(PROJECT, PLAN);
    await bench.until(async () => (await bench.coordinatorMessages()).includes("记账做好了"));
    await bench.asCoordinator(PROJECT, { action: "say", kind: "usable", text: "能记一笔了" });
    await bench.inMain("合计放最上面", { action: "tell", project: PROJECT });
    const answersIn = (threadId: string) =>
      bench.query(
        "SELECT 1 FROM thread_messages WHERE thread_id = ? AND role = 'agent' AND internal = 0",
        threadId,
      ).length;
    const shown = await bench.until(async () => {
      const seen = await bench.shownIn(coordinator);
      return seen.lines.length === 5 && answersIn(coordinator) > 2 ? seen : undefined;
    });
    expect(shown.lines).toEqual([
      "主对话 你：做个记账网页",
      "她：好",
      "主对话 她：能记一笔了",
      "主对话 你：合计放最上面",
      "她：好",
    ]);
    expect(shown.runs).toHaveLength(2);
    expect([...shown.sequences].sort((one, other) => one - other)).toEqual(shown.sequences);

    const paged: string[] = [];
    let after: number | null = 0;
    while (after !== null) {
      const page = await bench.shownIn(coordinator, after, 1);
      paged.push(...page.lines);
      after = page.next;
    }
    expect(paged).toEqual(shown.lines);

    const main = await bench.shownIn(mainOf(coordinator));
    expect(main.lines.filter((line) => line.startsWith("主对话"))).toEqual([]);
    expect(main.lines).toEqual(
      expect.arrayContaining(["你：做个记账网页", "她：能记一笔了", "你：合计放最上面"]),
    );
  });

  it("钱：定过的数以内不问；超过的，没有他的原话、数对不上、早于问话的“好”都不行；问了再答才行", async () => {
    await bench.inMain("做个记账网页", { action: "start", project: PROJECT });
    const over = { ...PLAN, budget: 30 };
    for (const said of [undefined, "他说可以花 30 美元", "做个记账网页"])
      await expect(
        bench.asCoordinator(PROJECT, { ...over, ...(said === undefined ? {} : { said }) }),
      ).rejects.toMatchObject({ code: "NEEDS_OWNER_WORDS" });
    await bench.inMain("好，都行", { action: "tell", project: PROJECT });
    const asked = await bench.asCoordinator(PROJECT, {
      action: "say",
      kind: "ask",
      text: "大约要花 30 美元，以后每个项目 30 美元以内不问你，行吗？",
      budget: 30,
      every_project: true,
    });
    expect(asked).toEqual({ said: true, stops_at_dollars_until_user_answers: "1.00" });
    expect(pushes()).toHaveLength(1);
    expect(await bench.mainMessages()).toContain("大约要花 30 美元");
    const everyProject = { action: "budget", budget: 30, every_project: true };
    await expect(
      bench.asCoordinator(PROJECT, { ...everyProject, said: "好，都行" }),
    ).rejects.toMatchObject({ code: "NEEDS_OWNER_WORDS" });
    await bench.inMain("可以", { action: "tell", project: PROJECT });
    await bench.asCoordinator(PROJECT, { ...everyProject, said: "可以" });
    await expect(bench.asCoordinator(PROJECT, over)).resolves.toMatchObject({
      started: true,
      budget_dollars: "30.00",
    });
    await bench.inMain("做个菜谱", { action: "start", project: "菜谱" });
    await expect(bench.asCoordinator("菜谱", over)).resolves.toMatchObject({ started: true });
  });

  it("[I-261231-7qoa] 用户一句话里连花费带别的一起答、带零头，也认得出他定的数；反向：他没说过的数不认", async () => {
    making();
    await bench.inMain("做个记账网页", { action: "start", project: PROJECT });
    const said =
      "花费：4.1 美元以内不用再问我，以后每个项目都这样。别的：docs/接口.md 里写的照做，没写到的你自己定。";
    await expect(bench.inMain(said, { action: "budget", budget: 5 })).rejects.toMatchObject({
      code: "NEEDS_OWNER_WORDS",
    });
    await expect(bench.inMain(said, { action: "budget", budget: 4.1 })).resolves.toEqual({
      value: { every_project_dollars: 4.1 },
    });
    await expect(bench.asCoordinator(PROJECT, PLAN)).resolves.toMatchObject({
      budget_dollars: "4.10",
    });
  });

  it("说“做完了”要程序核对过：没派过活、还在做的都放不出去；验过了才放，放的时候会响", async () => {
    making();
    await bench.inMain("做个记账网页", { action: "start", project: PROJECT });
    const done = { action: "say", kind: "done", text: "记账网页做完了，能记一笔看合计。" };
    await expect(bench.asCoordinator(PROJECT, done)).rejects.toMatchObject({ code: "NOT_DONE" });
    await bench.asCoordinator(PROJECT, PLAN);
    await expect(bench.asCoordinator(PROJECT, done)).rejects.toMatchObject({ code: "NOT_DONE" });
    expect(await bench.mainMessages()).not.toContain("做完了");
    await bench.until(async () => (await bench.coordinatorMessages()).includes("存成第 1 版"));
    await bench.asCoordinator(PROJECT, done);
    expect(await bench.mainMessages()).toContain("记账网页做完了");
    expect(pushes()).toHaveLength(1);
  });

  it("统筹能看代码、能叫停；附在最后的记录写着做到哪、花费定过没有；别的对话没有这份记录", async () => {
    bench.answer = (asked) =>
      ranTool(asked) ? { run: "sleep 1" } : { run: `echo hi > a.txt && ${COMMIT}` };
    await bench.inMain("做个记账网页", { action: "start", project: PROJECT });
    const coordinator = bench.coordinatorOf(PROJECT) as string;
    expect(await bench.board(coordinator)).toContain("还没定过，也没问过");
    const { subthread } = await bench.asCoordinator(PROJECT, PLAN);
    await bench.until(() => bench.asked.length > 1);
    expect(await bench.asCoordinator(PROJECT, { action: "code" })).toMatchObject({
      kind: "directory",
      entries: expect.arrayContaining([expect.objectContaining({ name: "a.txt" })]),
    });
    expect(await bench.asCoordinator(PROJECT, { action: "code", path: "a.txt" })).toMatchObject({
      text: "hi\n",
    });
    expect(await bench.asCoordinator(PROJECT, { action: "stop" })).toEqual({
      stopped: ["能记一笔"],
    });
    await bench.until(() => bench.runs(subthread as string)[0]?.status === "cancelled");
    expect(await bench.board(coordinator)).toContain("能记一笔");
    expect(await bench.board(mainOf(coordinator))).toBeUndefined();
    expect(await bench.takeOver(coordinator)).toContain("【从记录接着管】你在统筹“");
    for (const other of [mainOf(coordinator), subthread as string])
      expect(await bench.takeOver(other)).toBeUndefined();
    expect(await bench.board(subthread as string)).toBeUndefined();
  });
});

describe(
  "主对话和统筹各用自己那份工具，从用户一句话走到开工（真的 Pi 程序）",
  { timeout: 60_000 },
  () => {
    useSqliteContractExecution("direct");

    it("带完话主对话这一轮就结束，不再问一遍模型；统筹定计划、派活，它的话放回主对话", async () => {
      const bench = await projectLineBench({
        chat: [
          {
            tools: [
              {
                id: "start",
                name: "project_manage",
                arguments: { action: "start", project: PROJECT },
              },
            ],
          },
          { tools: [{ id: "plan", name: "project_manage", arguments: { ...PLAN } }] },
          { text: "先做能记一笔的那页，做完就能打开用。" },
        ],
      });
      try {
        bench.answer = () => ({ run: "sleep 1" });
        const run = await bench.talkToMain("帮我做个记账网页");
        await bench.until(async () => (await bench.mainMessages()).includes("先做能记一笔的那页"));
        expect(await bench.mainMessages()).toContain(`“${PROJECT}”开始了`);
        expect(bench.chatSaw).toHaveLength(3);
        const offered = bench.chatSaw.map((seen) =>
          (seen as { tools: { name: string; description: string }[] }).tools.map(
            ({ name }) => name,
          ),
        );
        expect(offered[1]).toEqual(["project_manage", "tool_result_get"]);
        expect(offered[0]).toContain("project_manage");
        expect(offered[0]?.length).toBeGreaterThan(2);
        expect(
          bench.query<{ status: string }>("SELECT status FROM runs WHERE id = ?", run)[0]?.status,
        ).toBe("completed");
        expect(await bench.cards()).toHaveLength(0);
      } finally {
        await bench.close();
      }
    });
  },
);
