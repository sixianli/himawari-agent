import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  heard,
  lastSaid,
  type ProjectLineBench,
  projectLineBench,
  REAL_KEY,
  ranTool,
} from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

describe("一条项目线从派活到交回（真的 Pi 程序、真的任务树和账本）", { timeout: 60_000 }, () => {
  useSqliteContractExecution("direct");
  let bench: ProjectLineBench;

  beforeEach(async () => {
    bench = await projectLineBench();
  }, 60_000);
  afterEach(() => bench.close(), 60_000);

  const status = (threadId: string) =>
    bench.query<{ status: string }>(
      "SELECT status FROM subthreads WHERE thread_id = ?",
      threadId,
    )[0]?.status;
  const returned = (threadId: string, times = 1) =>
    bench.until(
      () =>
        status(threadId) === "returned" &&
        bench.query(
          "SELECT 1 FROM subthread_exchanges WHERE thread_id = ? AND kind = 'result'",
          threadId,
        ).length >= times,
    );
  const exists = (threadId: string, file: string) =>
    access(path.join(bench.home(threadId), "work", file)).then(
      () => true,
      () => false,
    );

  it("派活：只带任务说明，做完把结果交回主对话，钱记在这条线的账上，钥匙不进电脑", async () => {
    bench.answer = (asked) =>
      ranTool(asked) ? { text: "网页做好了" } : { run: "echo hi > a.txt" };
    const line = await bench.open({});
    await returned(line);
    expect(await exists(line, "a.txt")).toBe(true);
    const said = heard(bench.asked[0] as never);
    expect(said).toContain("做一个记账网页");
    expect(said).not.toContain("主人的私房话");
    expect(bench.asked.every(({ key }) => key === `Bearer ${REAL_KEY}`)).toBe(true);
    const models = await readFile(path.join(bench.home(line), ".pi/agent/models.json"), "utf8");
    expect(models).not.toContain(REAL_KEY);
    await bench.until(async () => (await bench.mainMessages()).includes("网页做好了"));
    const run = bench.runs(line)[0]?.id;
    expect(
      bench.query(
        "SELECT spent_cost_micros AS spent, reserved_cost_micros AS reserved, status FROM model_budget_accounts WHERE run_id = ?",
        run,
      ),
    ).toEqual([{ spent: 2200, reserved: 0, status: "active" }]);
    expect(
      bench.query(
        "SELECT purpose, input_tokens AS input FROM model_usage_observations WHERE run_id = ?",
        run,
      ),
    ).toEqual([
      { purpose: "project", input: 1000 },
      { purpose: "project", input: 1000 },
    ]);
  });

  it("交回以后再叫它改：同一条线、同一台电脑接着做，记得上一次做过什么", async () => {
    bench.answer = () => ({ text: "第一版" });
    const line = await bench.open({});
    await returned(line);
    bench.answer = () => ({ text: "第二版" });
    await bench.send(line, "改成蓝色");
    await returned(line, 2);
    expect(bench.runs(line).map((run) => run.status)).toEqual(["completed", "completed"]);
    expect(lastSaid(bench.asked.at(-1) as never)).toContain("改成蓝色");
    expect(heard(bench.asked.at(-1) as never)).toContain("第一版");
  });

  it("[ADR-0379] 自己想到的项目：说明里写明用户没交代过，凭什么想到的只留在服务器上，不进联网的电脑", async () => {
    bench.answer = () => ({ text: "第一版" });
    const line = await bench.open({ started_by: "self", basis: "主人在邮件里说想换个办法记账" });
    await returned(line);
    const said = heard(bench.asked[0] as never);
    expect(said).toContain("用户没有交代过");
    expect(said).toContain("做一个记账网页");
    expect(said).not.toContain("主人在邮件里说想换个办法记账");
    expect(said).not.toContain("主人的私房话");
    const [kept] = bench.query<{ startedBy: string; basisRef: string }>(
      "SELECT started_by AS startedBy, basis_ref AS basisRef FROM subthreads WHERE thread_id = ?",
      line,
    );
    expect(kept?.startedBy).toBe("self");
    expect(await bench.text(kept?.basisRef as string)).toBe("主人在邮件里说想换个办法记账");
  });

  it("[ADR-0379] 用户问到自己想到的项目：从此算用户交代的，转进电脑的话里不带用户的原话", async () => {
    bench.answer = () => ({ text: "第一版" });
    const line = await bench.open({ started_by: "self", basis: "主人在邮件里说想换个办法记账" });
    await returned(line);
    bench.answer = () => ({ text: "第二版" });
    await bench.send(line, "改成蓝色");
    await returned(line, 2);
    const said = heard(bench.asked.at(-1) as never);
    expect(said).toContain("从现在起算用户交代的");
    expect(said).toContain("改成蓝色");
    expect(said).not.toContain("主人的私房话");
    expect(
      bench.query("SELECT started_by AS startedBy FROM subthreads WHERE thread_id = ?", line),
    ).toEqual([{ startedBy: "owner" }]);
  });

  it("两条线都在做的时候，主对话照样马上有人回，不用等它们让位", async () => {
    let finish = () => {};
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    bench.answer = async () => {
      await held;
      return { text: "做好了" };
    };
    const first = await bench.open({});
    const second = await bench.open({ title: "修另一处", objective: "修另一处" });
    await bench.until(() => bench.asked.length === 2);
    const said = await bench.talkToMain();
    await bench.until(
      () =>
        bench.query<{ status: string }>("SELECT status FROM runs WHERE id = ?", said)[0]?.status ===
        "completed",
    );
    for (const line of [first, second])
      expect(bench.runs(line).map((run) => run.status)).toEqual(["running"]);
    finish();
    await returned(first);
    await returned(second);
  });

  it("插话：做到一半说的话直接送进去，不另开一次；主对话这时照常能用", async () => {
    bench.answer = (asked) =>
      lastSaid(asked)?.includes("改成蓝色") ? { text: "蓝色的好了" } : { run: "sleep 1" };
    const line = await bench.open({});
    await bench.until(() => bench.asked.length > 0);
    await bench.until(() => bench.mainRuns().every((run) => run.status === "completed"));
    expect(bench.runs(line).map((run) => run.status)).toEqual(["running"]);
    await bench.send(line, "改成蓝色");
    await returned(line);
    expect(bench.runs(line)).toHaveLength(1);
    expect(heard(bench.asked.at(-1) as never)).toContain("改成蓝色");
  });

  it("叫停：以后不再有任何动作，也不再问模型", async () => {
    bench.answer = () => ({ run: "sleep 2; echo late > late.txt" });
    const line = await bench.open({});
    await bench.until(() => bench.asked.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await bench.stop(line);
    await bench.until(() => bench.runs(line)[0]?.status === "cancelled");
    const asks = bench.asked.length;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await exists(line, "late.txt")).toBe(false);
    expect(bench.asked).toHaveLength(asks);
    expect(bench.runs(line)).toHaveLength(1);
  });

  it("到上限：下一次问模型就被拦住，停下告诉主对话；加了钱接着做", async () => {
    await bench.close();
    bench = await projectLineBench({ price: 1000 });
    bench.answer = (_asked, count) => (count < 5 ? { run: "true" } : { text: "做好了" });
    const line = await bench.open({ budget: 1.5 });
    await bench.until(
      async () =>
        bench.query(
          "SELECT 1 FROM subthread_exchanges WHERE thread_id = ? AND direction = 'to_main'",
          line,
        ).length > 0,
    );
    expect(bench.asked).toHaveLength(2);
    expect(status(line)).toBe("open");
    await bench.send(line, "接着做", 20);
    await returned(line);
    expect(bench.asked).toHaveLength(5);
  });

  it("换版本：正在做的不停，新版本接着收，结果只交回一次", async () => {
    bench.answer = (asked) =>
      ranTool(asked) ? { text: "做好了" } : { run: "sleep 4; echo hi > a.txt" };
    const line = await bench.open({});
    await bench.until(() => bench.asked.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await bench.restart("handover");
    await returned(line);
    expect(await exists(line, "a.txt")).toBe(true);
    expect(bench.asked).toHaveLength(2);
    expect(bench.runs(line).map((run) => run.status)).toEqual(["completed"]);
    expect(
      bench.query(
        "SELECT 1 FROM subthread_exchanges WHERE thread_id = ? AND kind = 'result'",
        line,
      ),
    ).toHaveLength(1);
  });

  it("换版本时模型正说到一半：等这一句说完再交接，不重问；它要的下一句由新版本接着转", async () => {
    let finishSaying = () => {};
    const said = new Promise<void>((resolve) => {
      finishSaying = resolve;
    });
    bench.answer = async (asked) => {
      if (ranTool(asked)) return { text: "做好了" };
      await said;
      return { run: "echo hi > a.txt" };
    };
    const line = await bench.open({});
    await bench.until(() => bench.asked.length > 0);
    setTimeout(finishSaying, 1000);
    await bench.restart("handover");
    await returned(line);
    expect(bench.failures).toEqual([]);
    expect(bench.asked).toHaveLength(2);
    expect(bench.runs(line).map((run) => run.status)).toEqual(["completed"]);
  });

  it("服务突然停了：重新起来以后叫它从断的地方接着做，最后照样交回", async () => {
    bench.answer = (asked) =>
      heard(asked).includes("上一次中途断了") ? { text: "补完了" } : { run: "sleep 1" };
    const line = await bench.open({});
    await bench.until(() => bench.asked.length > 0);
    await bench.restart("plain");
    await returned(line);
    expect(bench.runs(line).map((run) => run.status)).toEqual(["failed", "completed"]);
    await bench.until(async () => (await bench.mainMessages()).includes("补完了"));
  });

  it("模型那边一直出错：自己接着试两次，还不行就停下说没做完", async () => {
    bench.answer = () => ({ status: 400 });
    const line = await bench.open({});
    await bench.until(
      () =>
        bench.query(
          "SELECT 1 FROM subthread_exchanges WHERE thread_id = ? AND kind = 'stuck'",
          line,
        ).length === 1,
    );
    expect(bench.runs(line).map((run) => run.status)).toEqual(["failed", "failed", "failed"]);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(bench.runs(line)).toHaveLength(3);
    await bench.until(async () => (await bench.mainMessages()).includes("没有做完"));
  });
});
