import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AskedModel,
  COMMIT,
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
      ranTool(asked) ? { text: "网页做好了" } : { run: `echo hi > a.txt && ${COMMIT}` };
    const line = await bench.open({});
    await returned(line);
    expect(await exists(line, "a.txt")).toBe(true);
    const said = heard(bench.asked[0] as never);
    expect(said).toContain("做一个记账网页");
    expect(said).not.toContain("用户的私房话");
    expect(bench.asked.every(({ key }) => key === `Bearer ${REAL_KEY}`)).toBe(true);
    const models = await readFile(path.join(bench.home(line), ".pi/agent/models.json"), "utf8");
    expect(models).not.toContain(REAL_KEY);
    await bench.until(async () => (await bench.coordinatorMessages()).includes("网页做好了"));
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

  it("模型那边把请求转给了别的型号，就按实际答的那个型号的价记账", async () => {
    bench.answeredBy = { model: "opencode-go/cheaper", price: 0.25 };
    bench.answer = () => ({ text: "网页做好了" });
    const line = await bench.open({});
    await returned(line);
    expect(
      bench.query(
        "SELECT spent_cost_micros AS spent FROM model_budget_accounts WHERE run_id = ?",
        bench.runs(line)[0]?.id,
      ),
    ).toEqual([{ spent: 275 }]);
  });

  it("交回以后再叫它改：同一条线、同一台电脑接着做，记得上一次做过什么", async () => {
    bench.answer = () => ({ text: "第一版" });
    const line = await bench.open({});
    await returned(line);
    bench.answer = () => ({ text: "第二版" });
    await bench.send("改成蓝色");
    await returned(line, 2);
    expect(bench.runs(line).map((run) => run.status)).toEqual(["completed", "completed"]);
    expect(lastSaid(bench.asked.at(-1) as never)).toContain("改成蓝色");
    expect(heard(bench.asked.at(-1) as never)).toContain("第一版");
  });

  it("[ADR-0379] 项目要用户看过开工单、同意了才开，所以一律算用户交代的，做完一定交回", async () => {
    bench.answer = () => ({ text: "第一版" });
    const line = await bench.open({});
    await returned(line);
    expect(
      bench.query(
        "SELECT started_by AS startedBy, basis_ref AS basisRef FROM subthreads WHERE thread_id = ?",
        line,
      ),
    ).toEqual([{ startedBy: "owner", basisRef: null }]);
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
    const second = await bench.open({ project: "菜谱", title: "做菜谱", goal: "做菜谱" });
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
    await bench.send("改成蓝色");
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
    await bench.manage({ action: "budget", project: "记账网页", budget: 20 });
    await returned(line);
    expect(bench.asked).toHaveLength(5);
  });

  it("换版本：正在做的不停，新版本接着收，结果只交回一次", async () => {
    bench.answer = (asked) =>
      ranTool(asked) ? { text: "做好了" } : { run: `sleep 4; echo hi > a.txt; ${COMMIT}` };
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
      return { run: `echo hi > a.txt && ${COMMIT}` };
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
      heard(asked).includes("上一次中途断了，或者") ? { text: "补完了" } : { run: "sleep 1" };
    const line = await bench.open({});
    await bench.until(() => bench.asked.length > 0);
    await bench.restart("plain");
    await returned(line);
    expect(bench.runs(line).map((run) => run.status)).toEqual(["failed", "completed"]);
    await bench.until(async () => (await bench.coordinatorMessages()).includes("补完了"));
  });

  it.each([
    {
      name: "余额用完时回的 400 认成额度用完，连同模型和供应商原话交出去",
      body: {
        type: "error",
        error: {
          type: "invalid_request_error",
          message: "Your credit balance is too low to access the Anthropic API.",
        },
      },
      reason: "quota_exceeded",
      code: "PI_MODEL_QUOTA_EXCEEDED",
    },
    {
      name: "普通的 400 不当成额度用完",
      body: { type: "error", error: { type: "invalid_request_error", message: "bad request" } },
      reason: null,
      code: "PI_MODEL_ERROR",
    },
  ])("[ADR-0363-D1] 项目线的模型请求被拒：$name", async ({ body, reason, code }) => {
    bench.answer = () => ({ status: 400, body });
    await bench.open({});
    await bench.until(() => bench.failures.length > 0);
    expect(bench.modelResponses[0]).toMatchObject({
      modelRef: "magpie:project-model",
      status: 400,
      refusal: { reason, words: body.error.message },
    });
    expect(bench.failures[0]).toMatchObject({ code });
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
    await bench.until(async () => (await bench.coordinatorMessages()).includes("你来查原因"));
    for (const times of [6, 9]) {
      expect(await bench.coordinatorMessages()).not.toContain("你改过两次办法");
      await bench.asCoordinator("记账网页", { action: "change", text: "换个做法再试" });
      await bench.until(async () =>
        (await bench.coordinatorMessages()).includes(`连着断了 ${times} 次`),
      );
    }
    expect(await bench.coordinatorMessages()).toContain("你改过两次办法");
  });

  it("[ADR-0414-D10] 叫过一次还断：换一个从头开始的代理，只给它原来的任务和存好的进度，接着做完", async () => {
    const steps = [
      { text: "先写一半", done: true },
      { text: "再写另一半", done: false },
    ];
    bench.answer = (asked) => {
      const told = heard(asked);
      if (told.includes("【你来接着做】"))
        return ranTool(asked) ? { text: "接着做好了" } : { run: `cat half.txt && ${COMMIT}` };
      if (!told.includes("存好了，接着做。"))
        return { tool: "project_steps", arguments: { steps } };
      return told.includes("HALF-DONE-MARK") || told.includes("上一次中途断了，或者")
        ? { status: 400 }
        : { run: "echo HALF-DONE-MARK > half.txt" };
    };
    const line = await bench.open({ done_when: ["输入两个数，得到它们的和"] });
    await returned(line);
    expect(bench.runs(line).map((run) => run.status)).toEqual(["failed", "failed", "completed"]);
    const [first] = bench.asked;
    const called = bench.asked.filter((asked) => heard(asked).includes("上一次中途断了，或者"));
    const taken = bench.asked.filter((asked) => heard(asked).includes("【你来接着做】"));
    expect(called.length).toBeGreaterThan(0);
    expect(heard(called[0] as AskedModel)).toContain("echo HALF-DONE-MARK");
    expect(heard(taken[0] as AskedModel)).not.toContain("echo HALF-DONE-MARK");
    expect(taken[0]?.messages.filter(({ role }) => role === "assistant")).toEqual([]);
    const task = "输入两个数，得到它们的和";
    expect(heard(first as AskedModel)).toContain(task);
    expect(heard(taken[0] as AskedModel)).toContain(task);
    expect(heard(taken[0] as AskedModel)).toContain(
      String.raw`做完了：先写一半\n没做完：再写另一半`,
    );
    expect(heard(first as AskedModel)).not.toContain("前一个代理存的步骤");
    expect(await bench.asCoordinator("记账网页", { action: "view" })).toMatchObject({ steps });
    expect(heard(taken.at(-1) as AskedModel)).toContain("HALF-DONE-MARK");
  });

  it("[ADR-0414-D10] 剩下的模型额度只够用户聊天：停下告诉用户一次几点恢复，到点自己接着做，不算断过", async () => {
    bench.answer = (asked) => {
      if (heard(asked).includes("上一次中途断了")) return { text: "网页做好了" };
      bench.quotas = [
        {
          provider: "opencode-go",
          windows: [
            { name: "5 hours", remaining: 5, resetsAt: new Date(Date.now() + 5_000).toISOString() },
          ],
        },
      ];
      return { run: "git status" };
    };
    const line = await bench.open({});
    await bench.until(async () => (await bench.mainMessages()).includes("到时候我自己接着做"));
    expect(bench.runs(line).map((run) => run.status)).toEqual(["failed"]);
    expect(await bench.asCoordinator("记账网页", { action: "view" })).toMatchObject({
      order: { waits_for_model_until: expect.any(String) },
    });
    await returned(line);
    expect(bench.asked).toHaveLength(2);
    expect(bench.runs(line).map((run) => run.status)).toEqual(["failed", "completed"]);
    expect((await bench.mainMessages()).split("到时候我自己接着做")).toHaveLength(2);
    expect(
      ((await bench.asCoordinator("记账网页", { action: "view" })) as { order: object }).order,
    ).not.toHaveProperty("waits_for_model_until");
  });

  it("[ADR-0414-D10] 模型那边不让用：隔 15 分钟再试，试多少次都不算卡住，也不反复告诉用户", async () => {
    bench.answer = () => ({ status: 402 });
    const line = await bench.open({});
    for (const tries of [1, 2, 3, 4]) {
      await bench.until(
        () =>
          bench.runs(line).length === tries &&
          bench.runs(line).every(({ status }) => status === "failed"),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(bench.runs(line)).toHaveLength(tries);
      bench.query(
        "UPDATE model_invocation_rejections SET rejected_at = '2026-01-01T00:00:00.000Z' RETURNING 1",
      );
      bench.wake();
    }
    expect((await bench.mainMessages()).split("我隔一会儿试一次")).toHaveLength(2);
    expect(await bench.coordinatorMessages()).not.toContain("连着断了");
  }, 180_000);

  it("[I-261231-3tpp] 等着再问模型时服务重启了：到点照样自己接着做，也不重复告诉用户", async () => {
    bench.answer = (_asked, count) => (count === 1 ? { status: 402 } : { text: "网页做好了" });
    const line = await bench.open({});
    const told = async () => (await bench.mainMessages()).split("我隔一会儿试一次").length - 1;
    await bench.until(async () => (await told()) === 1);
    const waitsUntil = async () => {
      const { order } = (await bench.asCoordinator("记账网页", { action: "view" })) as {
        order: { waits_for_model_until?: string };
      };
      return order.waits_for_model_until;
    };
    const first = await bench.until(waitsUntil);
    bench.query(
      "UPDATE model_invocation_rejections SET rejected_at = ? RETURNING invocation_id",
      new Date(Date.now() - 15 * 60_000 + 8_000).toISOString(),
    );
    bench.wake();
    await bench.until(async () => (await waitsUntil()) !== first);
    await bench.restart("handover");
    expect(bench.runs(line).map((run) => run.status)).toEqual(["failed"]);
    await returned(line);
    expect(bench.runs(line).map((run) => run.status)).toEqual(["failed", "completed"]);
    expect(await told()).toBe(1);
  });

  it("[I-261223-dwv9] 正在问模型时，那一次的预留不算已经花掉的；问完的照实算", async () => {
    await bench.close();
    bench = await projectLineBench({ reserveMicros: 900_000 });
    const seen: unknown[] = [];
    bench.answer = async (asked) => {
      const [{ reserved }] = bench.query<{ reserved: number }>(
        "SELECT sum(reserved_cost_micros) AS reserved FROM model_budget_accounts",
      ) as [{ reserved: number }];
      const { order } = (await bench.asCoordinator("记账网页", { action: "view" })) as {
        order: { spent_dollars: string };
      };
      seen.push({ reserved, spent: order.spent_dollars });
      return ranTool(asked) ? { text: "网页做好了" } : { run: `echo hi > a.txt && ${COMMIT}` };
    };
    await returned(await bench.open({}));
    expect(seen).toEqual([
      { reserved: 900_000, spent: "0.00" },
      { reserved: 900_000, spent: "0.00" },
    ]);
  });

  it("模型那边只报平安、一个字不答：到时限就断开重问，同一次里接着做完，不用等人叫停", async () => {
    await bench.close();
    bench = await projectLineBench({ modelSilentMs: 1_000 });
    bench.answer = (_asked, count) =>
      count === 1 ? { heartbeat: ": keep-alive\n\n" } : { text: "网页做好了" };
    const line = await bench.open({});
    await returned(line);
    expect(bench.asked).toHaveLength(2);
    expect(bench.runs(line).map((run) => run.status)).toEqual(["completed"]);
    expect(bench.failures.join("\n")).toContain("PROJECT_MODEL_SILENT");
  });
});
