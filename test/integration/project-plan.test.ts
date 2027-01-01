import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FakeGithub, fakeGithub } from "../support/fake-github.ts";
import { alsoDo, githubWork } from "../support/github-work.ts";
import {
  ALWAYS_ASKED,
  type AskedModel,
  checker,
  heard,
  type ProjectLineBench,
  projectLineBench,
  ranTool,
} from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const REPOSITORY = "andy/ledger";
const PROJECT = "记账网页";
const START = {
  action: "start",
  project: PROJECT,
  title: "记账网页",
  goal: "做一个记账网页",
  background: "给家里用",
  done_when: ["能记一笔", "能看每月合计"],
  avoid: "不要上线",
  repository: REPOSITORY,
};
const LOOK = { title: "查旧账格式", text: "旧账是什么格式", read_only: true };

describe("拆成几件、改计划、最后总验（真的 Pi 程序、真的 git）", { timeout: 120_000 }, () => {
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

  const as = (args: Record<string, unknown>) => bench.asCoordinator(PROJECT, args);
  const asking = (words: string) =>
    bench.asked.filter((asked) => !ranTool(asked) && heard(asked).includes(words));
  const makes = (hold: (asked: AskedModel) => boolean = () => false) => {
    bench.answer = (asked) => {
      if (heard(asked).includes("【只看不改】")) return { text: "旧账是逗号分隔的" };
      if (ranTool(asked)) return { text: "做好了" };
      if (hold(asked)) return { run: "sleep 600" };
      const name = /你只做这一件：把“(.+?)”加上/u.exec(heard(asked))?.[1] ?? "别的";
      return work.make(asked, name, `echo ${name} > ${name}.txt`);
    };
  };
  const board = async () =>
    (await as({ action: "view" })) as {
      status: string;
      order: { done_when: string[] };
      lines: { line: string; status: string; after?: string[]; covers?: number[] }[];
      final_check?: { state: string; lacking: { requirement: string }[] };
    };
  const autoMerge = () => bench.manage({ action: "auto_merge", project: PROJECT, on: true });

  it("一件等好几件，等的都到了程序自己开工；只看不改的查完附给等它的；都合好以后总验全过才放行“做完了”", async () => {
    makes();
    const done = { action: "say", kind: "done", text: "记账网页做完了" };
    await bench.manage({
      ...START,
      lines: [
        LOOK,
        alsoDo("地基", { covers: [1], after: ["查旧账格式"] }),
        alsoDo("合计", { covers: [2], after: ["地基"] }),
        alsoDo("首页", { after: ["地基", "合计"] }),
      ],
    });
    await autoMerge();
    await as({ action: "note", text: "金额一律用整数分" });
    await bench.until(() => work.merged().length === 3);
    expect(heard(asking("把“地基”加上")[0] as AskedModel)).toContain("旧账是逗号分隔的");
    const last = heard(asking("把“首页”加上")[0] as AskedModel);
    expect(last).toContain("金额一律用整数分");
    expect(last).not.toContain("旧账是逗号分隔的");
    await expect(
      bench.until(async () => {
        await as(done);
        return true;
      }),
    ).rejects.toMatchObject({ code: "NOT_DONE" });
    await bench.until(async () => (await board()).lines.every(({ status }) => status === "done"));
    expect((await board()).status).toBe("working");
    const seen: string[] = [];
    bench.check = checker({
      look: "ls 地基.txt 合计.txt 首页.txt",
      judge: (_look, requirement) => {
        seen.push(requirement);
        return requirement === "能看每月合计"
          ? { outcome: "unmet", reason: "两件合起来以后合计是空的" }
          : { outcome: "met", reason: "真的试过" };
      },
    });
    await bench.until(async () =>
      as({ action: "final_check" }).then(
        () => true,
        () => false,
      ),
    );
    await bench.until(async () => (await board()).final_check?.state === "not_passed");
    expect(seen).toEqual(["能记一笔", "能看每月合计", "首页能用"]);
    expect((await board()).status).toBe("unfinished");
    expect(await bench.coordinatorMessages()).toContain("最后总验还差 1 条");
    await expect(as(done)).rejects.toMatchObject({ code: "NOT_DONE" });
    bench.check = checker({ look: "ls" });
    await as({ action: "final_check" });
    await bench.until(async () => (await bench.coordinatorMessages()).includes("最后总验全过了"));
    await as(done);
    expect(await bench.mainMessages()).toContain("记账网页做完了");
    expect(await bench.coordinatorMessages()).toContain("已经合进主分支了");
    expect(await bench.coordinatorMessages()).not.toContain("里还没有这些改动");
    expect((await board()).status).toBe("done");
  });

  it("最后一件合好、主分支检查还没跑完时开不了总验，跑完由程序再叫一次；反向：没跑完不叫，不重复叫", async () => {
    let held = true;
    github.checks = async (commit) => {
      const main = await github.git(REPOSITORY, "rev-parse", "refs/heads/main");
      return [
        held && commit === main && work.pulls().every(({ state }) => state === "merged")
          ? { name: "test", status: "in_progress" }
          : { name: "test" },
      ];
    };
    makes();
    await bench.manage({
      ...START,
      lines: [alsoDo("地基", { covers: [1] }), alsoDo("首页", { covers: [2], after: ["地基"] })],
    });
    await autoMerge();
    await bench.until(() => work.merged().length === 2);
    await expect(as({ action: "final_check" })).rejects.toMatchObject({
      code: "NOT_DONE",
      lines: [expect.stringContaining("主分支的检查还在跑，跑完会再叫你")],
    });
    const calls = async () =>
      (await bench.coordinatorMessages()).split("现在就用 final_check 开始总验").length - 1;
    await work.stays(calls);
    expect(await calls()).toBe(0);
    held = false;
    await github.notify?.(REPOSITORY);
    await bench.until(async () => (await calls()) === 1);
    await github.notify?.(REPOSITORY);
    await as({ action: "final_check" });
    await bench.until(async () => (await bench.coordinatorMessages()).includes("最后总验全过了"));
    await github.notify?.(REPOSITORY);
    expect(await calls()).toBe(1);
  });

  const finalCheckCalls = async () =>
    (await bench.coordinatorMessages()).split("现在就用 final_check 开始总验").length - 1;
  const allInMain = async (each: number) => {
    makes();
    const numbers = (from: number) => Array.from({ length: each }, (_, index) => from + index);
    await bench.manage({
      ...START,
      done_when: numbers(1)
        .concat(numbers(each + 1))
        .map((number) => `第 ${number} 样能用`),
      lines: [
        alsoDo("前半", { covers: numbers(1) }),
        alsoDo("后半", { covers: numbers(each + 1) }),
      ],
    });
    await autoMerge();
    await bench.until(async () => (await finalCheckCalls()) === 1);
  };

  it("[I-270101-lg49] 开总验时一台电脑都腾不出内存：照样开得成，腾出来以后自己验完", async () => {
    await allInMain(7);
    bench.check = checker({ look: "ls 前半.txt 后半.txt" });
    bench.noRoom = true;
    await as({ action: "final_check" });
    await work.stays(async () => (await board()).final_check?.state);
    expect((await board()).final_check?.state).not.toBe("passed");
    bench.noRoom = false;
    await bench.until(async () => (await bench.coordinatorMessages()).includes("最后总验全过了"));
    expect(await finalCheckCalls()).toBe(1);
  });

  it("[I-270101-lg49] 总验没开成：程序过一会儿自己再叫统筹一次，中间服务重启也照样叫；反向：开成以后不再叫", async () => {
    await bench.close();
    bench = await projectLineBench({ github: github.app, finalCheckAgainMs: 4_000 });
    await allInMain(1);
    github.down = true;
    await expect(as({ action: "final_check" })).rejects.toThrow();
    github.down = false;
    expect(await finalCheckCalls()).toBe(1);
    await bench.restart("handover");
    await bench.until(async () => (await finalCheckCalls()) === 2);
    await as({ action: "final_check" });
    await bench.until(async () => (await bench.coordinatorMessages()).includes("最后总验全过了"));
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect(await finalCheckCalls()).toBe(2);
  });

  it("总验条数多就分给几个同时试同一版，凑齐一起报一次；验过一件以后，从上限里留出总验的钱，只有总验能用", async () => {
    makes();
    const numbers = (from: number) => Array.from({ length: 7 }, (_, index) => from + index);
    await bench.manage({
      ...START,
      done_when: [...numbers(1), ...numbers(8)].map((number) => `第 ${number} 样能用`),
      lines: [alsoDo("前半", { covers: numbers(1) }), alsoDo("后半", { covers: numbers(8) })],
    });
    await autoMerge();
    const kept = async () =>
      Number(
        ((await board()).order as { kept_for_final_check_dollars?: string })
          .kept_for_final_check_dollars ?? 0,
      );
    expect(await kept()).toBe(0);
    await bench.until(() => work.merged().length === 2);
    await bench.until(async () => (await board()).lines.every(({ status }) => status === "done"));
    expect(await kept()).toBeGreaterThan(0);
    const room = async (threadId: string) => (await bench.budgetOf(threadId))?.capMicros;
    const [maker] = bench.query<{ id: string }>(
      "SELECT thread_id AS id FROM project_lines WHERE checks_thread_id IS NULL",
    );
    const before = bench.checks.length;
    bench.check = checker({
      look: "ls 前半.txt 后半.txt",
      judge: (_look, requirement) =>
        requirement === "第 14 样能用"
          ? { outcome: "unmet", reason: "点了没反应" }
          : { outcome: "met", reason: "真的试过" },
    });
    await bench.until(async () =>
      as({ action: "final_check" }).then(
        () => true,
        () => false,
      ),
    );
    await bench.until(async () => (await board()).final_check?.state === "not_passed");
    const finals = bench.query<{ id: string; version: string; needed: number }>(
      `SELECT line.thread_id AS id, final.version AS version,
         (SELECT count(*) FROM acceptance_requirements WHERE check_id = final.id) AS needed
       FROM acceptance_checks final JOIN project_lines line ON final.id = 'acceptance:' || line.thread_id
       WHERE final.subject_id = line.project_id`,
    );
    expect(finals.map(({ needed }) => needed)).toEqual([8, 8]);
    expect(new Set(finals.map(({ version }) => version)).size).toBe(1);
    expect(bench.checks.length).toBeGreaterThan(before);
    expect((await board()).final_check?.lacking).toMatchObject([{ requirement: "第 14 样能用" }]);
    await bench.until(async () =>
      (await bench.coordinatorMessages()).includes("最后总验还差 1 条"),
    );
    expect((await bench.coordinatorMessages()).split("最后总验还差").length).toBe(2);
    expect(await room(finals[0]?.id as string)).toBeGreaterThan(
      (await room(maker?.id as string)) as number,
    );
  });

  it("全部停下：在做的停住、没开始的不开始；只接着做一件时别的继续停着；说接着做就全部接上", async () => {
    let hold = true;
    makes((asked) => hold && heard(asked).includes("把“合计”加上"));
    await bench.manage({
      ...START,
      lines: [
        alsoDo("合计", { covers: [2] }),
        alsoDo("记一笔", { covers: [1] }),
        alsoDo("首页", { after: ["记一笔"] }),
      ],
    });
    await bench.manage({ action: "auto_merge", project: PROJECT, on: false });
    await bench.until(() => asking("把“合计”加上").length > 0);
    const states = async () =>
      Object.fromEntries((await board()).lines.map(({ line, status }) => [line, status]));
    await bench.until(async () => (await states())["记一笔"] === "waiting_merge");
    expect(await as({ action: "stop" })).toMatchObject({
      stopped: ["合计"],
      not_starting: ["首页"],
    });
    hold = false;
    expect(await states()).toMatchObject({ 合计: "stopped", 首页: "stopped" });
    await bench.manage({ action: "merge", project: PROJECT, line: "记一笔" });
    await bench.until(() => work.merged().length === 1);
    await autoMerge();
    await work.stays(() => asking("把“首页”加上").length);
    expect(await as({ action: "resume", line: "首页" })).toMatchObject({
      resumed: [],
      will_start: ["首页"],
    });
    await bench.until(() => work.merged().length === 2);
    expect((await states())["合计"]).toBe("stopped");
    expect(await as({ action: "resume" })).toMatchObject({ resumed: ["合计"] });
    await bench.until(() => work.merged().length === 3);
    expect(work.told("上一次中途断了")).toHaveLength(1);
  });

  it("反向：清单没人做、互相等成一圈、会改到同一处没定先后、同一条已经有人在做，都不开工，说清是哪几件", async () => {
    makes(() => true);
    const refused = (lines: object[], code: string, told: string[]) =>
      expect(bench.manage({ ...START, lines })).rejects.toMatchObject({ code, lines: told });
    const add = alsoDo("记一笔", { covers: [1], touches: ["src/entry"] });
    await refused([add], "NOT_COVERED", ["能看每月合计"]);
    await refused(
      [{ ...add, after: ["合计"] }, alsoDo("合计", { covers: [2], after: ["记一笔"] })],
      "WAITS_IN_A_CIRCLE",
      ["记一笔", "合计"],
    );
    const total = alsoDo("合计", { covers: [2], touches: ["./src/entry/total.ts"] });
    await refused([add, total], "OVERLAPS", ["记一笔、合计：src/entry/total.ts"]);
    expect(bench.query("SELECT 1 FROM project_lines")).toHaveLength(0);
    await bench.manage({ ...START, lines: [add, { ...total, touches: ["src/entry-total"] }] });
    const again = alsoDo("再记一笔", { covers: [1] });
    await expect(as({ action: "add", lines: [again] })).rejects.toMatchObject({
      code: "ALREADY_DOING",
      lines: ["记一笔、再记一笔"],
    });
    await as({ action: "add", lines: [again], despite: "一个管手机，一个管电脑" });
    expect((await board()).lines.map(({ line }) => line)).toEqual(
      expect.arrayContaining(["记一笔", "合计", "再记一笔"]),
    );
  });

  it("分段做：只排眼前这一段，这一段从头试过了才排下一段；中间改一条，程序算出动到哪几件，合好的要补做，照新的验过才算做完", async () => {
    makes();
    const staged = {
      ...START,
      done_when: ["能记一笔", "能看每月合计", "能导出"],
      stages: [
        { title: "先能记账", covers: [1] },
        { title: "能看能导出", covers: [2, 3] },
      ],
    };
    const first = alsoDo("记一笔", { covers: [1] });
    await expect(bench.manage(staged)).rejects.toMatchObject({ code: "INPUT_INVALID" });
    await expect(
      bench.manage({
        ...staged,
        stages: [staged.stages[0], { title: "能看", covers: [2] }],
        lines: [first],
      }),
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    await expect(
      bench.manage({ ...staged, lines: [alsoDo("合计", { covers: [2] })] }),
    ).rejects.toMatchObject({ code: "NOT_COVERED", lines: ["能记一笔"] });
    await bench.manage({ ...staged, lines: [first] });
    await autoMerge();
    const stages = async () =>
      ((await board()).order as unknown as { stages: { state: string }[] }).stages.map(
        ({ state }) => state,
      );
    expect(await stages()).toEqual(["now", "later"]);
    const shown = async () => {
      const { projects } = (await bench.ask("projects.list.read", {})) as {
        projects: { projectId: string }[];
      };
      const { plan } = (await bench.ask("projects.page.read", {
        projectId: projects[0]?.projectId,
      })) as {
        plan: { finalCheck: boolean; stages: object[]; checklist: { met: boolean }[] };
      };
      return { ...plan, met: plan.checklist.map(({ met }) => met) };
    };
    expect(await shown()).toMatchObject({
      finalCheck: false,
      stages: [
        { title: "先能记账", state: "now" },
        { title: "能看能导出", state: "later" },
      ],
      checklist: [
        { text: "能记一笔", met: false, stage: 0 },
        { text: "能看每月合计", met: false, stage: 1 },
        { text: "能导出", met: false, stage: 1 },
      ],
    });
    const settled = async (count: number) => {
      await bench.until(() => work.merged().length === count);
      await bench.until(async () => (await board()).lines.every(({ status }) => status === "done"));
    };
    await bench.until(() => work.merged().length === 1);
    const seen: string[] = [];
    bench.check = checker({
      look: "ls",
      judge: (_look, requirement) => {
        seen.push(requirement);
        return { outcome: "met", reason: "真的试过" };
      },
    });
    const finalCheck = () =>
      bench.until(async () =>
        as({ action: "final_check" }).then(
          () => true,
          () => false,
        ),
      );
    await finalCheck();
    await bench.until(async () =>
      (await bench.coordinatorMessages()).includes("“先能记账”这一段做完了"),
    );
    expect(seen).toEqual(["能记一笔"]);
    expect(await bench.coordinatorMessages()).toContain("2. 能看每月合计\n3. 能导出");
    expect(await stages()).toEqual(["passed", "now"]);
    expect(await shown()).toMatchObject({ finalCheck: false, met: [true, false, false] });
    expect(await board()).toMatchObject({ status: "working" });
    expect((await board()).final_check).toBeUndefined();
    const done = { action: "say", kind: "done", text: "都做完了" };
    await expect(as(done)).rejects.toMatchObject({
      code: "NOT_DONE",
      lines: ["能看每月合计：还没有件去做", "能导出：还没有件去做"],
    });
    const change = { action: "revise", covers: [1], text: "能记一笔，还能写备注" };
    await expect(as({ ...change, said: "加个备注吧" })).rejects.toMatchObject({
      code: "NEEDS_OWNER_WORDS",
    });
    await as({ action: "add", lines: [alsoDo("合计", { covers: [2, 3] })] });
    await settled(2);
    const revised = await bench.manage({
      ...change,
      project: PROJECT,
      said: "记一笔的时候要能写备注",
    });
    expect(revised).toMatchObject({
      before: "能记一笔",
      now: "能记一笔，还能写备注",
      touches: [{ line: "记一笔", state: "merged" }],
    });
    expect((await board()).order.done_when[0]).toBe("1. 能记一笔，还能写备注");
    expect(await shown()).toMatchObject({ finalCheck: false, met: [false, true, true] });
    await bench.until(async () =>
      as({ action: "final_check" }).then(
        () => false,
        ({ code, lines }) =>
          code === "NOT_DONE" && lines.join() === "能记一笔，还能写备注：还没有件去做",
      ),
    );
    await as({ action: "add", lines: [alsoDo("备注", { covers: [1] })] });
    await settled(3);
    expect(heard(asking("把“备注”加上")[0] as AskedModel)).toContain("现在：能记一笔，还能写备注");
    await finalCheck();
    await bench.until(async () => (await bench.coordinatorMessages()).includes("最后总验全过了"));
    expect(new Set(seen)).toContain("能记一笔，还能写备注");
    expect(await stages()).toEqual(["passed", "passed"]);
    expect(await shown()).toMatchObject({ finalCheck: true, met: [true, true, true] });
    await as(done);
  });

  it("太大的就地拆小，等它的改成等这几件；反向：拆丢了清单不行，用户没说不要的去不掉，说了才少一条", async () => {
    makes(() => true);
    await bench.manage({
      ...START,
      lines: [alsoDo("合计", { covers: [2] }), alsoDo("记一笔", { covers: [1], after: ["合计"] })],
    });
    const split = (covers: number[]) => ({
      action: "add",
      instead_of: "合计",
      lines: [alsoDo("算合计", { covers }), alsoDo("画合计")],
    });
    await expect(as(split([1]))).rejects.toMatchObject({
      code: "NOT_COVERED",
      lines: ["能看每月合计"],
    });
    await as(split([2]));
    const after = await board();
    expect(after.lines.map(({ line }) => line)).not.toContain("合计");
    expect(after.lines.find(({ line }) => line === "记一笔")).toMatchObject({ status: "waiting" });
    expect(after.lines.find(({ line }) => line === "记一笔")?.after?.toSorted()).toEqual(
      ["画合计", "算合计"].toSorted(),
    );
    await expect(
      as({ action: "drop", line: "记一笔", said: "用不着记账了" }),
    ).rejects.toMatchObject({ code: "NEEDS_OWNER_WORDS" });
    await bench.manage({
      action: "drop",
      project: PROJECT,
      line: "记一笔",
      said: "先不用能记一笔了，只看合计",
    });
    const left = await board();
    expect(left.order.done_when).toEqual(["2. 能看每月合计"]);
    expect(left.lines.map(({ line }) => line)).not.toContain("记一笔");
  });

  it("用户已有的大仓库要先派只看不改的摸底，查完才放行拆开做；反向：小仓库、只有一件的不用摸底", async () => {
    const big = "andy/big";
    await github.add(
      big,
      Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`src/${index}.txt`, "旧代码"])),
    );
    makes(() => true);
    const halves = [alsoDo("前半", { covers: [1] }), alsoDo("后半", { covers: [2] })];
    const start = { ...START, repository: big };
    await expect(bench.manage({ ...start, lines: halves })).rejects.toMatchObject({
      code: "SURVEY_FIRST",
    });
    await bench.manage({ ...start, lines: [LOOK, { ...LOOK, title: "查测试怎么跑" }] });
    await bench.until(async () => (await board()).lines.every(({ status }) => status === "done"));
    await as({ action: "add", lines: halves });
    expect((await board()).lines.map(({ line }) => line)).toEqual(
      expect.arrayContaining(["前半", "后半"]),
    );
    await bench.manage({
      ...start,
      project: "另一个",
      lines: [alsoDo("整个", { covers: [1, 2] })],
    });
    await bench.manage({ ...START, project: "小的", lines: halves });
  });

  it("接手前就没过的检查不算到这几件头上、不挡合并；反向：主分支上修好以后又没过的，照样要修", async () => {
    let main = "";
    github.checks = (commit) => [
      { name: "test" },
      { name: "lint", conclusion: commit === main ? "success" : "failure" },
    ];
    makes();
    await bench.manage({
      ...START,
      lines: [alsoDo("地基", { covers: [1] }), alsoDo("首页", { covers: [2], after: ["地基"] })],
    });
    expect(heard((await bench.until(() => asking("把“地基”加上")[0])) as AskedModel)).toContain(
      "以前主分支上就没过：lint",
    );
    await bench.until(() => work.pulls().length === 1);
    await autoMerge();
    await bench.until(async () => {
      if (work.merged().length !== 1) return false;
      main = await github.git(REPOSITORY, "rev-parse", "refs/heads/main");
      return true;
    });
    expect(work.told("检查没过")).toEqual([]);
    await bench.until(() => work.told("上有检查没过").length > 0);
    expect(work.merged()).toHaveLength(1);
  });

  it("等着合的有三件以上，叠在一起只测一次、一起合；反向：叠着红了就拆开找，弄红的那件打回去修，别的照样合", async () => {
    const together = () =>
      (github.repository(REPOSITORY)?.pulls ?? []).filter(({ head }) =>
        head.startsWith("himawari-together-"),
      );
    const names = ["one", "two", "three", "four"];
    makes();
    await bench.manage({
      ...START,
      done_when: names.map((name) => `${name}能用`),
      lines: names.map((name, index) => alsoDo(name, { covers: [index + 1] })),
    });
    await bench.manage({ action: "auto_merge", project: PROJECT, on: false });
    await bench.until(
      () => work.pulls().filter(({ merge }) => merge === "asked").length === names.length,
    );
    const pulls = [...(github.repository(REPOSITORY)?.pulls ?? [])];
    const [first, last] = [pulls[0], pulls.at(-1)];
    let held = true;
    github.checks = async (commit) => {
      if (held && commit === first?.sha) return [{ name: "test", status: "in_progress" }];
      const files = await github.files(REPOSITORY, commit);
      const clash = [first, last].every((pull) => files.includes(`${pull?.title}.txt`));
      return [
        { name: "test", conclusion: clash && !files.includes("fix.txt") ? "failure" : "success" },
      ];
    };
    const plain = bench.answer;
    bench.answer = (asked, count) =>
      !ranTool(asked) && heard(asked).includes("上有检查没过")
        ? {
            run: `git fetch -q origin && git reset -q --hard origin/${work.branchOf(asked)} && echo 1 > fix.txt && ${work.push(asked)}`,
          }
        : plain(asked, count);
    await autoMerge();
    for (const { line } of work.pulls())
      await bench.manage({ action: "merge", project: PROJECT, line });
    await bench.until(
      () =>
        bench.query("SELECT 1 FROM project_pulls WHERE checks = 'passed'").length ===
        names.length - 1,
    );
    held = false;
    await bench.hear(REPOSITORY);
    await bench.until(() => work.merged().length === names.length);
    expect(together().map(({ merged_at }) => merged_at !== null)).toEqual([false, true]);
    expect(together().every(({ state }) => state === "closed")).toBe(true);
    expect(await github.git(REPOSITORY, "for-each-ref", "refs/heads/himawari-together-*")).toBe("");
    expect(await github.files(REPOSITORY, "refs/heads/main")).toEqual(
      expect.arrayContaining([...names.map((name) => `${name}.txt`), "fix.txt"]),
    );
    expect(work.told("上有检查没过")).toHaveLength(1);
  });

  it("地基后面有三件以上，先放一件走到合并，再放其余的；反向：只有两件的一起开工", async () => {
    makes(() => true);
    const after = ["地基"];
    const waits = async () =>
      Object.fromEntries((await board()).lines.map((line) => [line.line, line.after?.toSorted()]));
    await bench.manage({
      ...START,
      lines: [
        alsoDo("地基", { covers: [1] }),
        alsoDo("合计", { covers: [2], after }),
        alsoDo("首页", { after }),
        alsoDo("设置", { after }),
      ],
    });
    expect(await waits()).toMatchObject({
      合计: ["地基"],
      首页: ["合计", "地基"],
      设置: ["合计", "地基"],
    });
    await bench.manage({
      ...START,
      project: "小的",
      lines: [
        alsoDo("地基", { covers: [1] }),
        alsoDo("合计", { covers: [2], after }),
        alsoDo("首页", { after }),
      ],
    });
    const small = (await bench.asCoordinator("小的", { action: "view" })) as Awaited<
      ReturnType<typeof board>
    >;
    expect(small.lines.slice(1).map((line) => line.after)).toEqual([after, after]);
  });

  it("要发布的，总验过了还要在真的网址上照总清单再试；反向：没试过、没过、总验以前就想试，都不放行", async () => {
    makes();
    const done = { action: "say", kind: "done", text: "记账网页做完了" };
    const url = "https://ledger.example/";
    const live = { action: "final_check", url };
    await bench.manage({
      ...START,
      publish: true,
      lines: [alsoDo("地基", { covers: [1] }), alsoDo("合计", { covers: [2] })],
    });
    await autoMerge();
    await bench.until(() => work.merged().length === 2);
    await expect(
      bench.until(async () => {
        await as({ ...live, url: "http://ledger.example/" });
        return true;
      }),
    ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    await bench.until(async () => (await board()).lines.every(({ status }) => status === "done"));
    await expect(as(live)).rejects.toMatchObject({ code: "NOT_DONE" });
    await bench.until(async () =>
      as({ action: "final_check" }).then(
        () => true,
        () => false,
      ),
    );
    await bench.until(async () => (await bench.coordinatorMessages()).includes("最后总验全过了"));
    await expect(as(done)).rejects.toMatchObject({
      code: "NOT_DONE",
      lines: ["要发布的，还没有在真的网址上照总清单再试一遍"],
    });
    const seen: string[] = [];
    let open = false;
    const judge = checker({
      look: "true",
      judge: (_look, requirement) => {
        seen.push(requirement);
        return open || requirement !== "能记一笔"
          ? { outcome: "met", reason: "真的试过" }
          : { outcome: "unmet", reason: "网址上还是旧的一版" };
      },
    });
    let told = "";
    bench.check = (asked) => {
      told += heard(asked);
      return judge(asked);
    };
    await as(live);
    await bench.until(async () =>
      (await bench.coordinatorMessages()).includes("在真的网址上还差 1 条"),
    );
    expect(told).toContain(`已经发布在 ${url}`);
    expect([...new Set(seen)].toSorted()).toEqual(["能看每月合计", "能记一笔"].toSorted());
    for (const { text } of ALWAYS_ASKED) expect(told).toContain(text);
    expect(told).toContain("【用户的原话】由程序照抄，每句前面是说的时间，后说的算：");
    expect((await board()) as object).toMatchObject({
      status: "unfinished",
      live_check: { url, state: "not_passed" },
    });
    await expect(as(done)).rejects.toMatchObject({ code: "NOT_DONE" });
    open = true;
    await as(live);
    await bench.until(async () =>
      (await bench.coordinatorMessages()).includes("在真的网址上照总清单从头试了一遍"),
    );
    await as(done);
    expect((await board()).status).toBe("done");
  });

  it("已有仓库有别人在用：几件先合进项目自己的总分支，总验过了问一次才合进原来的主分支；反向：没点头、没合进去都不放行“做完了”", async () => {
    makes();
    const repository = REPOSITORY;
    const shared = github.repository(repository) as NonNullable<
      ReturnType<FakeGithub["repository"]>
    >;
    shared.people = ["andy", "friend"];
    const main = () => github.files(repository, "refs/heads/main");
    const done = { action: "say", kind: "done", text: "记账网页做完了" };
    await bench.manage({
      ...START,
      repository,
      lines: [alsoDo("地基", { covers: [1] }), alsoDo("合计", { covers: [2] })],
    });
    await bench.until(() => work.merged().length === 2);
    expect(await main()).toEqual(["README.md"]);
    expect(new Set(shared.pulls.map(({ base }) => base)).size).toBe(1);
    expect(shared.pulls[0]?.base).toMatch(/^himawari-project-/u);
    const checked = () =>
      bench.until(async () =>
        as({ action: "final_check" }).then(
          () => true,
          () => false,
        ),
      );
    await checked();
    await bench.until(async () =>
      (await bench.coordinatorMessages()).includes("要合进仓库原来的主分支"),
    );
    await expect(as(done)).rejects.toMatchObject({ code: "NOT_DONE" });
    await expect(as({ action: "merge", said: "同意" })).rejects.toMatchObject({
      code: "NEEDS_OWNER_WORDS",
    });
    expect(await main()).toEqual(["README.md"]);
    await bench.manage({ action: "merge", project: PROJECT });
    expect(await main()).toHaveLength(3);
    await as(done);
    expect((await board()).status).toBe("done");
  });

  it("只派了一件、先合进项目自己的总分支：交回时说清仓库原来的主分支里还没有，问总验也不说没事了；反向：点头合进去以后不再说", async () => {
    makes();
    const site = github.repository(REPOSITORY) as NonNullable<ReturnType<FakeGithub["repository"]>>;
    site.released = true;
    await bench.manage({ ...START, lines: [alsoDo("地基", { covers: [1, 2] })] });
    await bench.until(async () => (await bench.coordinatorMessages()).includes("已经合进主分支了"));
    expect(await bench.coordinatorMessages()).toContain("仓库原来的主分支 main 里还没有这些改动");
    expect(await github.files(REPOSITORY, "refs/heads/main")).toEqual(["README.md"]);
    let checked: unknown;
    await bench.until(async () =>
      as({ action: "final_check" }).then(
        (answer) => {
          checked = answer;
          return true;
        },
        () => false,
      ),
    );
    expect(checked).toMatchObject({
      passed: true,
      not_in_main: expect.stringContaining("没合进仓库原来的主分支"),
    });
    expect(site.pulls.at(-1)).toMatchObject({ base: "main", state: "open" });
    await bench.manage({ action: "merge", project: PROJECT });
    expect((await github.files(REPOSITORY, "refs/heads/main")).length).toBeGreaterThan(1);
    expect(await as({ action: "final_check" })).toEqual({ needed: false, passed: true });
  });

  it("已有仓库只有用户自己在用就直接用它的主分支；合了会上线的，先进项目自己的总分支", async () => {
    makes();
    const alone = await github.add("andy/alone");
    const site = await github.add("andy/site");
    site.released = true;
    const trunks = (repository: string) =>
      github.git(
        repository,
        "for-each-ref",
        "--format=%(refname)",
        "refs/heads/himawari-project-*",
      );
    for (const [project, repository] of [
      ["自己用的", alone.fullName],
      ["有网站的", site.fullName],
    ])
      await bench.manage({
        ...START,
        project,
        repository,
        lines: [alsoDo("地基", { covers: [1, 2] })],
      });
    expect(await trunks(alone.fullName)).toBe("");
    expect(await trunks(site.fullName)).toMatch(/^refs\/heads\/himawari-project-[0-9a-f]{8}$/u);
  });
});
