import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  COMMIT,
  checker,
  heard,
  type ModelAnswer,
  type ProjectLineBench,
  projectLineBench,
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
const DIRECT = "【用户直接对你说】";

describe("点进某一件直接说话（真的 Pi 程序、真的任务树和账本）", { timeout: 90_000 }, () => {
  useSqliteContractExecution("direct");
  let bench: ProjectLineBench;

  beforeEach(async () => {
    bench = await projectLineBench();
    bench.check = checker({ look: "ls" });
  }, 60_000);
  afterEach(() => bench.close(), 60_000);

  const tellOwner = (text: string): ModelAnswer => ({
    tool: "project_tell",
    arguments: { to: "用户", kind: "ask", about: "标题", text },
  });
  const start = async () => {
    await bench.inMain("做个记账网页", { action: "start", project: PROJECT });
    const { subthread } = await bench.asCoordinator(PROJECT, PLAN);
    return { line: subthread as string, coordinator: bench.coordinatorOf(PROJECT) as string };
  };
  const statusOf = (runId: string) =>
    bench.query<{ status: string }>("SELECT status FROM runs WHERE id = ?", runId)[0]?.status;
  const mainOf = (coordinator: string) =>
    bench.query<{ parent: string }>(
      "SELECT parent_thread_id AS parent FROM subthreads WHERE thread_id = ?",
      coordinator,
    )[0]?.parent as string;

  it("正在做：做它的马上听到、用自己的话回他，抄给统筹，验收的也知道；那一件里只看得到他和对他说的话，项目对话和主对话里没有", async () => {
    let told = false;
    bench.answer = (asked) => {
      const words = heard(asked);
      if (!words.includes(DIRECT)) return { run: "sleep 0.3" };
      if (told) {
        if (!words.includes("a.txt")) return { run: `echo blue > a.txt && ${COMMIT}` };
        return { text: "交回：提交 abc" };
      }
      told = true;
      return tellOwner("标题会变成蓝色");
    };
    const { line, coordinator } = await start();
    await bench.until(() => bench.asked.length > 0);
    const run = await bench.talkIn(line, "标题改成蓝色");
    await bench.until(() => bench.checks.length > 0);

    expect(statusOf(run)).toBe("completed");
    const shown = await bench.shownIn(line);
    expect(shown.lines).toEqual(["你：标题改成蓝色", "她：标题会变成蓝色"]);
    expect(shown.runs).toEqual([]);
    expect(heard(bench.checks[0] as never)).toContain("用户后来直接对做的说：标题改成蓝色");
    await bench.until(async () =>
      (await bench.coordinatorMessages()).includes("【抄给你】用户点进“能记一笔”"),
    );
    for (const other of [
      await bench.shownIn(coordinator),
      await bench.shownIn(mainOf(coordinator)),
    ])
      expect(other.lines.join()).not.toMatch(/标题/u);
  });

  it("做它的忘了用工具回：交活那句放进来当回答，只放一次", async () => {
    bench.answer = (asked) =>
      !heard(asked).includes(DIRECT)
        ? { run: "sleep 0.3" }
        : heard(asked).includes("a.txt")
          ? { text: "标题是蓝色了" }
          : { run: `echo blue > a.txt && ${COMMIT}` };
    const { line } = await start();
    await bench.until(() => bench.asked.length > 0);
    await bench.talkIn(line, "标题改成蓝色");
    await bench.until(async () => (await bench.coordinatorMessages()).includes("存成第 1 版"));
    expect((await bench.shownIn(line)).lines).toEqual(["你：标题改成蓝色", "她：标题是蓝色了"]);
  });

  it("已经做好、没有人在做的：由统筹接，回答放回那一件里；做它的不被叫起来", async () => {
    bench.answer = (asked) =>
      heard(asked).includes("a.txt")
        ? { text: "记账做好了" }
        : { run: `echo hi > a.txt && ${COMMIT}` };
    const { line, coordinator } = await start();
    await bench.until(async () => (await bench.coordinatorMessages()).includes("记账做好了"));
    const before = bench.runs(line).length;
    await bench.talkIn(line, "这个还能导出吗");
    await bench.until(async () => (await bench.shownIn(line)).lines.length === 2);
    expect((await bench.shownIn(line)).lines).toEqual(["你：这个还能导出吗", "她：好"]);
    expect(bench.runs(line)).toHaveLength(before + 1);
    expect(await bench.coordinatorMessages()).toContain("由你接");
    expect((await bench.shownIn(coordinator)).lines.join()).not.toContain("导出");
  });

  it("反向：用户没在这件里说过话，做它的写给用户的不送出去，退回让它写给统筹", async () => {
    let sent = false;
    bench.answer = (asked) => {
      if (!sent) {
        sent = true;
        return tellOwner("我想用红色，行吗");
      }
      return heard(asked).includes("这句没有送出去") ? { text: "知道了" } : { run: "sleep 0.3" };
    };
    const { line } = await start();
    await bench.until(() => bench.asked.some((asked) => heard(asked).includes("这句没有送出去")));
    expect((await bench.shownIn(line)).lines).toEqual([]);
  });
});
