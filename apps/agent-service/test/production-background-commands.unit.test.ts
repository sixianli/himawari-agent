import type {
  RuntimeBackgroundCommandNotice,
  RuntimeToolExecutionResult,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import { fixedTimeZone } from "@himawari-agent/application";
import { describe, expect, it, vi } from "vitest";
import {
  BACKGROUND_COMMAND_REF_PREFIX,
  backgroundCommandLimits,
  ProductionBackgroundCommands,
} from "../src/production-background-commands.js";

const bash = {
  runId: "run-background",
  toolCallId: "call-tests",
  capabilityRef: "project.coding.bash",
  capabilityHandleRef: null,
  arguments: { command: "npm test" },
  dataClassification: "private",
  executionDeadlineAt: "2099-01-01T00:00:00.000Z",
} as unknown as RuntimeToolInvocation;

function finished(modelContent: string): RuntimeToolExecutionResult {
  return {
    outcome: "succeeded",
    resultRef: "payload-result",
    errorCode: null,
    externalActionId: null,
    modelContent,
  };
}

function controlled() {
  let resolve: (value: RuntimeToolExecutionResult) => void = () => undefined;
  let received: AbortSignal | undefined;
  const result = new Promise<RuntimeToolExecutionResult>((done) => {
    resolve = done;
  });
  const execute = vi.fn((signal: AbortSignal) => {
    received = signal;
    signal.addEventListener("abort", () =>
      resolve({
        outcome: "result_unknown",
        resultRef: null,
        errorCode: "WORKER_AUTHORITY_WITHDRAWN",
        externalActionId: null,
        modelContent: "执行许可已失效，已请求停止。",
      }),
    );
    return result;
  });
  return { execute, resolve, signal: () => received };
}

function commands(waitMs = 20) {
  const receipts: unknown[] = [];
  const background = new ProductionBackgroundCommands({
    limits: { waitMs, maximumMs: 60_000 },
    timeZone: fixedTimeZone("UTC"),
    now: () => new Date().toISOString(),
  });
  const receipt = async (value: unknown) => {
    receipts.push(value);
    return { ref: `receipt-${receipts.length}` };
  };
  return { background, receipt, receipts };
}

function manage(action: string, resourceRef: string, extra: Record<string, unknown> = {}) {
  return {
    ...bash,
    toolCallId: `manage-${action}-${Math.random()}`,
    capabilityRef: `execution.task.${action}`,
    arguments: { resourceRef, ...extra },
  } as RuntimeToolInvocation;
}

function taskRefOf(result: RuntimeToolExecutionResult): string {
  const match = result.modelContent.match(/background-command:[0-9a-f]{24}/);
  if (!match) throw new Error("task ref missing");
  return match[0];
}

describe("ProductionBackgroundCommands", () => {
  it("returns a command that finishes inside the wait window unchanged", async () => {
    const { background, receipt, receipts } = commands();
    const result = await background.run(bash, undefined, async () => finished("exit 0"), receipt);
    expect(result.modelContent).toBe("exit 0");
    expect(receipts).toHaveLength(0);
    expect(background.running(bash.runId)).toBe(0);
  });

  it("moves a slow command to the background and notifies once with its result", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    const notices: RuntimeBackgroundCommandNotice[] = [];
    background.subscribe(bash.runId, (notice) => {
      notices.push(notice);
      return true;
    });
    const moved = await background.run(bash, undefined, command.execute, receipt);
    expect(moved).toMatchObject({ outcome: "succeeded", resultRef: "receipt-1" });
    expect(moved.modelContent).toContain("已转入后台继续运行，没有被停止");
    expect(moved.modelContent).toContain("不需要反复查询状态");
    expect(command.signal()?.aborted).toBe(false);
    expect(background.running(bash.runId)).toBe(1);
    command.resolve(finished("Tests 42 passed"));
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(notices[0]?.taskRef).toBe(taskRefOf(moved));
    expect(notices[0]?.modelContent).toContain("Tests 42 passed");
    expect(notices[0]?.modelContent).toContain("命令：npm test");
    expect(background.running(bash.runId)).toBe(0);
  });

  it("[I-261223-xkg9] 结果说好马上交给模型的，就不再转入后台", async () => {
    const { background, receipt, receipts } = commands();
    const command = controlled();
    const running = background.run(bash, undefined, command.execute, receipt);
    expect(background.movedToBackground(bash)).toBe(false);
    expect(background.answerNow(bash)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    command.resolve(finished("saved"));
    expect((await running).modelContent).toBe("saved");
    expect(receipts).toHaveLength(0);
    expect(background.running(bash.runId)).toBe(0);
  });

  it("[I-261223-xkg9] 反向：已经转入后台的，不能再说马上交给模型；结束后不留记录", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    await background.run(bash, undefined, command.execute, receipt);
    expect(background.movedToBackground(bash)).toBe(true);
    expect(background.answerNow(bash)).toBe(false);
    command.resolve(finished("late"));
    await vi.waitFor(() => expect(background.running(bash.runId)).toBe(0));
    expect(background.movedToBackground(bash)).toBe(false);
  });

  it("keeps a notice that arrives before anyone listens", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    await background.run(bash, undefined, command.execute, receipt);
    command.resolve(finished("done early"));
    await vi.waitFor(() => expect(background.running(bash.runId)).toBe(0));
    const notices: RuntimeBackgroundCommandNotice[] = [];
    background.subscribe(bash.runId, (notice) => {
      notices.push(notice);
      return true;
    });
    expect(notices.map((notice) => notice.modelContent).join("")).toContain("done early");
  });

  it("[ADR-0299] says a command is still waiting for the workspace instead of claiming it ran 30 seconds", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    const moved = await background.run(
      bash,
      undefined,
      command.execute,
      receipt,
      undefined,
      async () => true,
    );
    expect(moved.modelContent).toContain("还没开始运行");
    expect(moved.modelContent).toContain("排队");
    expect(moved.modelContent).not.toContain("命令运行超过");
    command.resolve(finished("ok"));
  });

  it("[ADR-0299] REVERSE: says a started command has run past the wait window", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    const moved = await background.run(
      bash,
      undefined,
      command.execute,
      receipt,
      undefined,
      async () => false,
    );
    expect(moved.modelContent).toContain("命令运行超过");
    expect(moved.modelContent).not.toContain("排队");
    command.resolve(finished("ok"));
  });

  it("reports status, withholds output while running and pages it after the end", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    const ref = taskRefOf(await background.run(bash, undefined, command.execute, receipt));
    const running = JSON.parse(
      (await background.manage(manage("status", ref), receipt)).modelContent,
    );
    expect(running).toMatchObject({ resourceRef: ref, status: "running", outcome: null });
    const early = JSON.parse(
      (await background.manage(manage("output", ref), receipt)).modelContent,
    );
    expect(early).toMatchObject({ status: "running", text: "", end: false });
    command.resolve(finished("abcdefghij"));
    await vi.waitFor(() => expect(background.running(bash.runId)).toBe(0));
    const first = JSON.parse(
      (await background.manage(manage("output", ref, { limit: 4 }), receipt)).modelContent,
    );
    expect(first).toMatchObject({ text: "abcd", nextCursor: "4", end: false });
    const rest = JSON.parse(
      (await background.manage(manage("output", ref, { cursor: "4", limit: 100 }), receipt))
        .modelContent,
    );
    expect(rest).toMatchObject({ text: "efghij", nextCursor: null, end: true });
  });

  it("stops a command on request and says so in the notice", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    const notices: RuntimeBackgroundCommandNotice[] = [];
    background.subscribe(bash.runId, (notice) => {
      notices.push(notice);
      return true;
    });
    const ref = taskRefOf(await background.run(bash, undefined, command.execute, receipt));
    const stopped = JSON.parse(
      (await background.manage(manage("cancel", ref), receipt)).modelContent,
    );
    expect(command.signal()?.aborted).toBe(true);
    expect(stopped).toMatchObject({ status: "stopped" });
    expect(notices[0]?.modelContent).toContain("已按要求停止");
  });

  it("stops every command of a Run when the Run ends without sending a notice", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    const notices: RuntimeBackgroundCommandNotice[] = [];
    background.subscribe(bash.runId, (notice) => {
      notices.push(notice);
      return true;
    });
    await background.run(bash, undefined, command.execute, receipt);
    await background.stopRun(bash.runId);
    expect(command.signal()?.aborted).toBe(true);
    expect(notices).toHaveLength(0);
    expect(background.running(bash.runId)).toBe(0);
    expect(background.held(bash.runId)).toEqual([]);
  });

  const resumed = (runId = bash.runId as string) => ({
    taskRef: "background-command:0123456789abcdef01234567",
    invocation: { ...bash, runId } as RuntimeToolInvocation,
    commandRef: "label-1",
    startedAt: Date.parse("2026-12-22T00:00:00.000Z"),
    deadlineAt: Date.parse("2026-12-22T00:30:00.000Z"),
  });

  it("[ADR-0369] 换版本后接回的命令做完时，把结果照常告诉这一轮，只告诉一次", async () => {
    const { background } = commands();
    const work = controlled();
    const notices: RuntimeBackgroundCommandNotice[] = [];
    background.resume(resumed(), work.execute);
    expect(background.held(bash.runId)).toEqual([
      {
        taskRef: resumed().taskRef,
        startedAt: "2026-12-22T00:00:00.000Z",
        deadlineAt: "2026-12-22T00:30:00.000Z",
        commandRef: "label-1",
      },
    ]);
    background.resume(resumed(), async () => {
      throw new Error("FOLLOWED_TWICE");
    });
    background.subscribe(bash.runId, (notice) => {
      notices.push(notice);
      return true;
    });
    await vi.waitFor(() => expect(work.signal()).toBeDefined());
    work.resolve(finished("Tests 42 passed"));
    await expect(background.settled(bash.runId)).resolves.toMatchObject([
      { outcome: "completed", delivered: true },
    ]);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.modelContent).toContain("命令：npm test");
    expect(notices[0]?.modelContent).toContain("Tests 42 passed");
  });

  it("[ADR-0369] 接回的命令算已经在后台：它的结果不当成马上交给模型的，做完不留记录", async () => {
    const before = commands();
    await before.background.run(bash, undefined, controlled().execute, before.receipt);
    const taskRef = before.background.held(bash.runId)[0]?.taskRef ?? "";
    const { background } = commands();
    const work = controlled();
    background.resume({ ...resumed(), taskRef }, work.execute);
    await vi.waitFor(() => expect(work.signal()).toBeDefined());
    expect(background.movedToBackground(bash)).toBe(true);
    expect(background.answerNow(bash)).toBe(false);
    work.resolve(finished("late"));
    await background.settled(bash.runId);
    expect(background.movedToBackground(bash)).toBe(false);
  });

  it("[ADR-0369] 反向：接不回来就说命令被中断、结果没有拿到，不假装知道结果", async () => {
    for (const follow of [
      async () => undefined,
      async () => {
        throw new Error("COMPUTER_UNAVAILABLE");
      },
      async () => ({ ...finished("？"), outcome: "result_unknown" as const }),
    ]) {
      const { background } = commands();
      const notices: RuntimeBackgroundCommandNotice[] = [];
      background.subscribe(bash.runId, (notice) => {
        notices.push(notice);
        return true;
      });
      background.resume(resumed(), follow as () => Promise<undefined>);
      await expect(background.settled(bash.runId)).resolves.toMatchObject([
        { outcome: "interrupted", delivered: true },
      ]);
      expect(notices).toHaveLength(1);
      expect(notices[0]?.modelContent).toContain("npm test");
      expect(notices[0]?.modelContent).toContain("命令被中断，结果没有拿到");
      expect(notices[0]?.modelContent).toContain("不要假装知道结果");
    }
  });

  it("[ADR-0369] 接回的命令可以按要求停掉", async () => {
    const { background, receipt } = commands();
    const work = controlled();
    background.resume(resumed(), work.execute);
    await vi.waitFor(() => expect(work.signal()).toBeDefined());
    await background.manage(manage("cancel", resumed().taskRef), receipt);
    expect(work.signal()?.aborted).toBe(true);
    await expect(background.settled(bash.runId)).resolves.toMatchObject([{ outcome: "stopped" }]);
  });

  it("[ADR-0369] 交给别的进程以后，这边放手：不停命令，也不再报它的结果；别的轮照旧", async () => {
    const { background, receipt } = commands();
    const mine = controlled();
    const others = controlled();
    const otherRun = { ...bash, runId: "run-other" } as RuntimeToolInvocation;
    const notices: RuntimeBackgroundCommandNotice[] = [];
    background.subscribe(bash.runId, (notice) => {
      notices.push(notice);
      return true;
    });
    await background.run(bash, undefined, mine.execute, receipt);
    await background.run(otherRun, undefined, others.execute, receipt);
    const settled = background.settled(bash.runId);
    background.leaveRun(bash.runId);
    await expect(settled).resolves.toEqual([]);
    expect(mine.signal()?.aborted).toBe(false);
    mine.resolve(finished("exit 0"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notices).toEqual([]);
    expect(background.running(otherRun.runId)).toBe(1);
    await background.stopRun(otherRun.runId);
  });

  it("[BG-2] keeps running after the caller's signal ends once the command is in the background", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    const caller = new AbortController();
    await background.run(bash, caller.signal, command.execute, receipt);
    caller.abort();
    expect(command.signal()?.aborted).toBe(false);
    expect(background.held(bash.runId)).toHaveLength(1);
  });

  it("[BG-2] stops a command whose caller gives up inside the wait window", async () => {
    const { background, receipt } = commands(200);
    const command = controlled();
    const caller = new AbortController();
    const result = background.run(bash, caller.signal, command.execute, receipt);
    caller.abort();
    expect((await result).outcome).toBe("result_unknown");
    expect(background.held(bash.runId)).toEqual([]);
  });

  it("[BG-2] holds a finished result nobody received and reports it once settled", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    const ref = taskRefOf(await background.run(bash, undefined, command.execute, receipt));
    background.subscribe(bash.runId, () => false)();
    const settled = background.settled(bash.runId);
    command.resolve(finished("Tests 42 passed"));
    expect(await settled).toEqual([
      expect.objectContaining({ taskRef: ref, outcome: "completed", delivered: false }),
    ]);
    expect(background.held(bash.runId).map((hold) => hold.taskRef)).toEqual([ref]);
  });

  it("keeps only the command's own output lines for the web, not the tool envelope", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    await background.run(bash, undefined, command.execute, receipt);
    const settled = background.settled(bash.runId);
    command.resolve(
      finished(
        JSON.stringify({
          schemaVersion: "pi-result.v1",
          tool: "bash",
          isError: false,
          content: [{ type: "text", text: "Test Files  3 passed\nTests  42 passed\n" }],
          details: {},
          fullOutput: null,
          commandExitCode: 0,
          source: { toolCallId: "call-tests" },
        }),
      ),
    );
    expect((await settled)[0]?.output).toBe("Test Files  3 passed\nTests  42 passed");
  });

  it("[BG-2] marks a requested stop and lets another Run of the same thread read it", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    const threaded = {
      ...bash,
      context: { threadId: "thread-background" },
    } as unknown as RuntimeToolInvocation;
    const ref = taskRefOf(await background.run(threaded, undefined, command.execute, receipt));
    await background.cancelRun(bash.runId);
    expect(await background.settled(bash.runId)).toEqual([
      expect.objectContaining({ taskRef: ref, outcome: "stopped" }),
    ]);
    const later = {
      ...manage("status", ref),
      runId: "run-later",
      context: { threadId: "thread-background" },
    } as unknown as RuntimeToolInvocation;
    expect(JSON.parse((await background.manage(later, receipt)).modelContent)).toMatchObject({
      status: "stopped",
    });
  });

  it("refuses to manage a command that belongs to another Run", async () => {
    const { background, receipt } = commands();
    const command = controlled();
    const ref = taskRefOf(await background.run(bash, undefined, command.execute, receipt));
    expect(
      await background.manage(
        { ...manage("cancel", ref), runId: "another-run" } as RuntimeToolInvocation,
        receipt,
      ),
    ).toMatchObject({ outcome: "failed", errorCode: "BACKGROUND_COMMAND_NOT_FOUND" });
    expect(command.signal()?.aborted).toBe(false);
    expect(background.manages(manage("status", ref))).toBe(true);
    expect(background.manages(manage("status", "task-resource"))).toBe(false);
    expect(ref.startsWith(BACKGROUND_COMMAND_REF_PREFIX)).toBe(true);
  });

  it("caps the wait window at the configured maximum", () => {
    expect(backgroundCommandLimits({})).toEqual({ waitMs: 30_000, maximumMs: 1_800_000 });
    expect(backgroundCommandLimits({ commandWaitMs: 60_000, backgroundCommandMs: 10_000 })).toEqual(
      { waitMs: 10_000, maximumMs: 10_000 },
    );
  });
});
