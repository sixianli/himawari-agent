import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProductionAcceptance } from "../../apps/agent-service/src/production-acceptance.ts";
import { ProjectRepository } from "../../apps/agent-service/src/production-project-repository.ts";
import {
  ALWAYS_ASKED,
  COMMIT,
  checker,
  heard,
  lastSaid,
  type ProjectLineBench,
  projectLineBench,
  ranTool,
} from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const PROJECT = "记账网页";
const RIGHT = `printf 'echo $(($1+$2))' > sum.sh && ${COMMIT}`;
const WRONG = `printf 'echo $(($1-$2))' > sum.sh && ${COMMIT}`;
const adds = checker({
  look: "sh sum.sh 2 3",
  judge: (seen) =>
    /^5\b/u.test(seen)
      ? { outcome: "met", reason: "输入 2 和 3，得到 5" }
      : { outcome: "unmet", reason: "输入 2 和 3，得到的不是 5" },
});

describe(
  "开工单、逐条验收、存成一版（真的 Pi 程序、真的 git 仓库、真的账本）",
  {
    timeout: 90_000,
  },
  () => {
    useSqliteContractExecution("direct");
    let bench: ProjectLineBench;

    beforeEach(async () => {
      bench = await projectLineBench();
    }, 60_000);
    afterEach(() => bench.close(), 60_000);

    const returned = (threadId: string, times = 1) =>
      bench.until(
        () =>
          bench.query<{ status: string }>(
            "SELECT status FROM subthreads WHERE thread_id = ?",
            threadId,
          )[0]?.status === "returned" &&
          bench.query(
            "SELECT 1 FROM subthread_exchanges WHERE thread_id = ? AND kind = 'result'",
            threadId,
          ).length >= times,
      );
    const told = (text: string) =>
      bench.until(async () => (await bench.coordinatorMessages()).includes(text));
    const versions = () =>
      bench.query<{ number: number; back_to: number | null }>(
        "SELECT number, back_to FROM project_versions ORDER BY number",
      );
    const outcomes = () =>
      bench.query<{ outcome: string }>(
        `SELECT result.outcome FROM acceptance_results result
       JOIN acceptance_checks checked ON checked.id = result.check_id
       WHERE result.requirement_id NOT IN ('r:user-words', 'r:after-refusal')
       ORDER BY checked.started_at, result.requirement_id`,
      );
    const start = (doneWhen: readonly string[] = ["输入两个数，得到它们的和"]) =>
      bench.open({ done_when: doneWhen });

    it("交代完就开工，不弹卡让他再点；做完由另一个从头开始的代理验，全过了存成第 1 版", async () => {
      bench.answer = (asked) => (ranTool(asked) ? { text: "加法做好了" } : { run: RIGHT });
      bench.check = adds;
      const line = await start();
      expect(bench.approvals).toHaveLength(0);
      await returned(line);
      await told("存成第 1 版");
      expect(await bench.coordinatorMessages()).toContain("加法做好了");
      const brief = heard(bench.checks[0] as never);
      expect(brief).toContain("1. 输入两个数，得到它们的和");
      expect(brief).not.toContain("加法做好了");
      expect(brief).not.toContain("project_line");
      const [version] = bench.query<{ commit_id: string }>(
        "SELECT commit_id FROM project_versions",
      );
      expect(await bench.git(line, "rev-parse", "himawari-1")).toBe(version?.commit_id);
      const view = await bench.manage({ action: "view", project: PROJECT });
      const checkedAlways = { outcome: "met", reason: "真的试过" };
      expect(view).toMatchObject({
        status: "done",
        versions: [{ version: 1, title: "做记账网页" }],
        latest_check: {
          state: "finished",
          results: [
            {
              requirement: "输入两个数，得到它们的和",
              outcome: "met",
              reason: "输入 2 和 3，得到 5",
            },
            ...ALWAYS_ASKED.map(({ text }) => ({ requirement: text, ...checkedAlways })),
          ],
        },
      });
      const [check] = await bench.acceptance().list({ kind: "project_line", id: line }, 1);
      const read = await bench.acceptance().read(check?.check.id as string);
      expect(read?.items[0]?.evidence).toMatchObject([
        { kind: "command_output", content: { title: "sh sum.sh 2 3" } },
      ]);
      expect(read?.items[0]?.evidence[0]?.content.text).toMatch(/^5\n/u);
    });

    it("反向：故意留一个坏功能，做的人说做好了也验得出来，打回去改好、换一个代理重新验过才算", async () => {
      bench.answer = (asked) =>
        ranTool(asked)
          ? { text: "全部做好了，测试都过了" }
          : { run: heard(asked).includes("验收还差 1 条") ? RIGHT : WRONG };
      bench.check = adds;
      const line = await start();
      await returned(line);
      expect(outcomes().map(({ outcome }) => outcome)).toEqual(["unmet", "met"]);
      const sentBack = bench.asked.map(lastSaid).find((said) => said?.includes("验收还差 1 条"));
      expect(sentBack).toContain("输入 2 和 3，得到的不是 5");
      expect(heard(bench.checks.at(-1) as never)).not.toContain("得到的不是 5");
      expect(versions()).toEqual([{ number: 1, back_to: null }]);
      await told("存成第 1 版");
      const main = await bench.coordinatorMessages();
      expect(main.match(/存成第 1 版/gu)).toHaveLength(1);
      expect(main).not.toContain("还差");
    });

    it("反向：同一条改了两次还没过，就停下说还差哪一条，不说做完，也不存成一版", async () => {
      bench.answer = (asked, count) =>
        ranTool(asked) ? { text: "这次真的好了" } : { run: `${WRONG} # ${count}` };
      bench.check = adds;
      const line = await start();
      await returned(line);
      await told("没有做完，还差 1 条");
      expect(outcomes().map(({ outcome }) => outcome)).toEqual(["unmet", "unmet", "unmet"]);
      expect(versions()).toEqual([]);
      expect(await bench.coordinatorMessages()).not.toContain("存成第");
      expect(await bench.git(line, "tag")).toBe("");
    });

    it("反向：说“过了”却没有证据，不收；一直拿不出证据就算没验到，不存成一版", async () => {
      bench.answer = (_asked, count) => ({ text: `做好了 ${count}` });
      bench.check = (asked) =>
        ranTool(asked)
          ? { text: "看过了，没问题" }
          : {
              tool: "acceptance_report",
              arguments: { requirement: 1, outcome: "met", reason: "看着没问题", evidence: [] },
            };
      const line = await start();
      await returned(line);
      expect(bench.checks.some((asked) => heard(asked).includes("都要附证据编号"))).toBe(true);
      expect(outcomes().every(({ outcome }) => outcome === "unchecked")).toBe(true);
      expect(versions()).toEqual([]);
      await told("没有做完，还差 3 条");
    });

    it("反向：编造的证据编号不收", async () => {
      bench.check = (asked) =>
        ranTool(asked)
          ? { text: "验完了" }
          : {
              tool: "acceptance_report",
              arguments: { requirement: 1, outcome: "met", reason: "试过", evidence: ["Eabcdef"] },
            };
      const line = await start();
      await returned(line);
      expect(bench.checks.some((asked) => heard(asked).includes("没有这些证据编号"))).toBe(true);
      expect(versions()).toEqual([]);
    });

    it("没有提交的东西不验：先叫它提交，提交了再验", async () => {
      bench.answer = (asked) => {
        if (ranTool(asked)) return { text: "做好了" };
        return heard(asked).includes("还没有提交")
          ? { run: COMMIT }
          : { run: "printf 'echo $(($1+$2))' > sum.sh" };
      };
      bench.check = adds;
      const line = await start();
      await returned(line);
      expect(bench.asked.map(lastSaid).some((said) => said?.includes("sum.sh"))).toBe(true);
      expect(versions()).toHaveLength(1);
    });

    it("反向：验的人改了代码再说过了，这次的结果不算数", async () => {
      bench.answer = (asked) => (ranTool(asked) ? { text: "做好了" } : { run: WRONG });
      bench.check = checker({
        look: "printf 'echo $(($1+$2))' > sum.sh; sh sum.sh 2 3",
        judge: () => ({ outcome: "met", reason: "得到 5" }),
      });
      const line = await start();
      await returned(line);
      expect(bench.checks.some((asked) => heard(asked).includes("和刚取出来时不一样"))).toBe(true);
      expect(versions()).toEqual([]);
      await told("代码被改动过");
      expect(await readFile(path.join(bench.home(line), "work/sum.sh"), "utf8")).toBe(
        "echo $(($1-$2))",
      );
    });

    it("验到一半用户又改要求：停掉这次验收，改完连新的那条一起重新验", async () => {
      bench.answer = (asked) =>
        ranTool(asked) || !lastSaid(asked)?.includes("【") ? { text: "做好了" } : { run: RIGHT };
      let hold = true;
      bench.check = async (asked) => {
        if (hold) return { run: "sleep 1" };
        return adds(asked);
      };
      const line = await start();
      await bench.until(() => bench.checks.length > 0);
      await bench.send("再加一个减法", ["能算减法"]);
      hold = false;
      await returned(line);
      const last = heard(bench.checks.at(-1) as never);
      expect(last).toContain("1. 输入两个数，得到它们的和");
      expect(last).toContain("2. 能算减法");
      expect(bench.approvals).toHaveLength(0);
      expect(bench.query("SELECT status FROM acceptance_checks ORDER BY started_at")).toEqual([
        { status: "void" },
        { status: "finished" },
      ]);
      expect(versions()).toHaveLength(1);
    });

    it.each([
      ["程序正在看它交了什么", ProjectRepository.prototype, "state"],
      ["程序正要派人去验", ProductionAcceptance.prototype, "list"],
    ] as const)(
      "[I-270101-zgot] 刚做完、%s的时候又叫它改：不验旧的那一版，也不碰刚开工的这一次，改完再验",
      async (_when, owner, step) => {
        bench.answer = (asked) => {
          if (ranTool(asked)) return { text: "做好了" };
          return lastSaid(asked)?.includes("能算减法") ? { run: "sleep 2" } : { run: RIGHT };
        };
        bench.check = adds;
        type Step = (this: unknown, ...input: unknown[]) => Promise<unknown>;
        const steps = owner as unknown as Record<string, Step>;
        const real = steps[step] as Step;
        let said = false;
        let line = "";
        const looked = vi.spyOn(steps, step).mockImplementation(async function (
          this: unknown,
          ...input
        ) {
          const [subject, howMany] = input as [{ readonly id?: string }, number | undefined];
          const deciding = step === "state" || (subject.id === line && howMany !== 1);
          if (!said && deciding) {
            said = true;
            await bench.send("再加一个减法", ["能算减法"]);
            await bench.until(() => bench.asked.some((asked) => heard(asked).includes("能算减法")));
          }
          return real.apply(this, input);
        });
        try {
          line = await start();
          await returned(line);
          expect(said).toBe(true);
          expect(bench.runs(line).map(({ status }) => status)).toEqual(["completed", "completed"]);
          expect(bench.checks.length).toBeGreaterThan(0);
          for (const asked of bench.checks) expect(heard(asked)).toContain("能算减法");
          expect(
            bench.query("SELECT status FROM acceptance_checks WHERE status = 'finished'"),
          ).toHaveLength(1);
          expect(versions()).toHaveLength(1);
        } finally {
          looked.mockRestore();
        }
      },
    );

    it("以后小改也不弹卡，改完存成下一版；只问一句不重新验；退回上一版是新加一次提交", async () => {
      bench.answer = (asked) => {
        if (ranTool(asked)) return { text: "做好了" };
        const said = lastSaid(asked);
        if (said?.includes("改成蓝色")) return { run: `echo blue > color.txt && ${COMMIT}` };
        return said?.includes("怎么打开") ? { text: "双击就能打开" } : { run: RIGHT };
      };
      bench.check = adds;
      const line = await start();
      await returned(line);
      await bench.send("改成蓝色", ["颜色是蓝色"]);
      await returned(line, 2);
      expect(bench.approvals).toHaveLength(0);
      expect(versions()).toHaveLength(2);
      const checks = bench.checks.length;
      await bench.send("怎么打开");
      await returned(line, 3);
      await told("双击就能打开");
      expect(bench.checks).toHaveLength(checks);
      const before = Number(await bench.git(line, "rev-list", "--count", "HEAD"));
      await bench.manage({ action: "restore", project: PROJECT, version: 1 });
      expect(versions().at(-1)).toEqual({ number: 3, back_to: 1 });
      expect(Number(await bench.git(line, "rev-list", "--count", "HEAD"))).toBe(before + 1);
      expect(await bench.git(line, "diff", "--stat", "himawari-1", "HEAD")).toBe("");
      await expect(access(path.join(bench.home(line), "work/color.txt"))).rejects.toThrow();
    });
  },
);
