import type {
  BackgroundRunRecord,
  FinishBackgroundRunInput,
  RunExecutionLease,
  RuntimeToolExecutionResult,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import { ApplicationPortError, fixedTimeZone, PORT_ERROR_CODES } from "@himawari-agent/application";
import { describe, expect, it, vi } from "vitest";
import {
  PRODUCTION_AUTHORITY_LIFECYCLE_ERROR_CODES,
  ProductionAuthorityLifecycleError,
} from "../src/production-authority-lifecycle.js";
import { ProductionBackgroundCommands } from "../src/production-background-commands.js";
import { ProductionBackgroundRuns } from "../src/production-background-runs.js";

const ownerId = "owner-background" as RunExecutionLease["ownerId"];
const agentId = "agent-background" as RunExecutionLease["agentId"];
const runId = "run-background" as RunExecutionLease["runId"];

const bash = {
  runId,
  toolCallId: "call-tests",
  capabilityRef: "project.coding.bash",
  capabilityHandleRef: null,
  arguments: { command: "npm test" },
  dataClassification: "private",
  executionDeadlineAt: "2099-01-01T00:00:00.000Z",
} as unknown as RuntimeToolInvocation;

const lease = {
  runId,
  ownerId,
  agentId,
  executionLeaseId: "execution-background" as RunExecutionLease["executionLeaseId"],
  revision: 1,
  authorityLeaseId: "authority-lease" as RunExecutionLease["authorityLeaseId"],
  fencingToken: 3,
  deploymentId: "deployment-background" as RunExecutionLease["deploymentId"],
  authorityEpoch: 1,
  consumerId: "agent-service",
  claimedAt: "2026-10-27T00:00:00.000Z",
  expiresAt: "2026-10-27T00:00:30.000Z",
  releasedAt: null,
} as unknown as RunExecutionLease;

function controlled() {
  let resolve: (value: RuntimeToolExecutionResult) => void = () => undefined;
  const result = new Promise<RuntimeToolExecutionResult>((done) => {
    resolve = done;
  });
  const execute = vi.fn((signal: AbortSignal) => {
    signal.addEventListener("abort", () =>
      resolve({
        outcome: "result_unknown",
        resultRef: null,
        errorCode: "WORKER_AUTHORITY_WITHDRAWN",
        externalActionId: null,
        modelContent: "已请求停止。",
      }),
    );
    return result;
  });
  return { execute, resolve };
}

function harness(
  records: BackgroundRunRecord[] = [],
  resume?: (
    commands: ProductionBackgroundCommands,
    runId: string,
    taskRefs: readonly string[],
  ) => Promise<void>,
) {
  const commands = new ProductionBackgroundCommands({
    limits: { waitMs: 10, maximumMs: 60_000 },
    timeZone: fixedTimeZone("UTC"),
    now: () => new Date().toISOString(),
  });
  const finished: FinishBackgroundRunInput[] = [];
  const notices: { ref: string; text: string }[] = [];
  const order: string[] = [];
  const failures: unknown[] = [];
  const renew = vi.fn(async () => ({ ...lease, replayed: false }));
  const stopRun = vi.fn(async () => {
    order.push("stop");
    return { released: true };
  });
  const assertActive = vi.fn(async () => undefined);
  const runs = new ProductionBackgroundRuns({
    ownerId,
    agentId,
    commands,
    ...(resume
      ? { resume: (id: string, taskRefs: readonly string[]) => resume(commands, id, taskRefs) }
      : {}),
    dispatch: { renew },
    runs: {
      finishBackgroundRun: async (input) => {
        order.push("finish");
        finished.push(input);
        return { finished: true, noticeRunId: input.notice.runId };
      },
      listBackgroundRuns: async () => records,
    },
    resources: { stopRun },
    storeNotice: async (input) => {
      notices.push(input);
    },
    authority: () => ({
      leaseId: "authority-current" as RunExecutionLease["authorityLeaseId"],
      fencingToken: 4,
    }),
    assertActive,
    clock: { now: () => new Date().toISOString() },
    onFailure: (_runId, error) => failures.push(error),
    renewalIntervalMs: 5,
    finishRetryMs: 1,
    releaseRetryMs: 1,
  });
  const receipt = async () => ({ ref: "receipt" });
  return {
    commands,
    runs,
    finished,
    notices,
    order,
    failures,
    renew,
    assertActive,
    stopRun,
    receipt,
  };
}

function runningRecord(taskRef: string): BackgroundRunRecord {
  return {
    runId,
    threadId: "thread-background",
    holds: [{ taskRef, startedAt: lease.claimedAt, deadlineAt: lease.expiresAt }],
    runStatus: "running",
    leaseLive: false,
    resourcesReleased: true,
  };
}

function done(modelContent: string): RuntimeToolExecutionResult {
  return {
    outcome: "succeeded",
    resultRef: "payload-result",
    errorCode: null,
    externalActionId: null,
    modelContent,
  };
}

describe("ProductionBackgroundRuns", () => {
  it("[BG-3] keeps the lease alive, then stops the sandbox and starts the notice turn", async () => {
    const h = harness();
    const command = controlled();
    await h.commands.run(bash, undefined, command.execute, h.receipt, async (text) => ({
      ref: `label:${text}`,
    }));
    expect(h.runs.held(runId)).toEqual([expect.objectContaining({ commandRef: "label:npm test" })]);
    h.runs.adopt(lease);
    expect(h.runs.holding(runId)).toBe(true);
    await vi.waitFor(() => expect(h.renew).toHaveBeenCalled());
    command.resolve(done("Tests 42 passed"));
    await h.runs.drain();
    expect(h.failures).toEqual([]);
    expect(h.order).toEqual(["stop", "finish"]);
    expect(h.finished[0]).toMatchObject({
      runId,
      authority: { leaseId: lease.authorityLeaseId, fencingToken: lease.fencingToken },
      executionLease: { executionLeaseId: lease.executionLeaseId },
      outcomes: [{ outcome: "completed" }],
      notice: { dataClassification: "private" },
    });
    expect(h.notices[0]?.text).toContain("系统通知");
    expect(h.notices[0]?.text).toContain("Tests 42 passed");
    expect(h.notices[0]?.text).toContain("还差的步骤能直接做的先做完，再用一两句话告诉用户结果");
    expect(h.notices[0]?.ref).toBe(h.finished[0]?.notice.contentRef);
    const outputRef = h.finished[0]?.outcomes[0]?.outputRef;
    expect(outputRef).toMatch(/^background-output:/);
    expect(h.notices.find((notice) => notice.ref === outputRef)?.text).toBe("Tests 42 passed");
    expect(h.runs.holding(runId)).toBe(false);
  });

  it("[BG-3] reports a stop the owner asked for", async () => {
    const h = harness();
    const command = controlled();
    await h.commands.run(bash, undefined, command.execute, h.receipt);
    h.runs.adopt(lease);
    expect(await h.runs.cancel(runId)).toBe(true);
    await h.runs.drain();
    expect(h.finished[0]?.outcomes).toEqual([expect.objectContaining({ outcome: "stopped" })]);
    expect(h.notices[0]?.text).toContain("已被停止");
    expect(await h.runs.cancel(runId)).toBe(false);
  });

  it("[BG-3] keeps the owner's stop when the sandbox takes a while to release", async () => {
    const h = harness();
    h.stopRun.mockResolvedValueOnce({ released: false }).mockResolvedValueOnce({ released: false });
    const command = controlled();
    await h.commands.run(bash, undefined, command.execute, h.receipt);
    h.runs.adopt(lease);
    expect(await h.runs.cancel(runId)).toBe(true);
    await h.runs.drain();
    expect(h.failures).toEqual([]);
    expect(h.stopRun).toHaveBeenCalledTimes(3);
    expect(h.finished[0]?.outcomes).toEqual([expect.objectContaining({ outcome: "stopped" })]);
    expect(h.notices[0]?.text).toContain("已被停止");
    expect(h.notices[0]?.text).not.toContain("重启");
  });

  it("[ADR-0369] 只是租约断了、这个进程还管着：命令照跑，做完后照实报结果", async () => {
    const records: BackgroundRunRecord[] = [];
    const h = harness(records, async () => undefined);
    h.renew.mockRejectedValue(new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "lease gone"));
    const command = controlled();
    const moved = await h.commands.run(bash, undefined, command.execute, h.receipt);
    const taskRef = moved.modelContent.match(/background-command:[0-9a-f]{24}/)?.[0] ?? "";
    h.runs.adopt(lease);
    await vi.waitFor(() => expect(h.assertActive).toHaveBeenCalledTimes(2));
    expect(command.execute.mock.calls[0]?.[0].aborted).toBe(false);
    command.resolve(done("Tests 42 passed"));
    await h.runs.drain();
    expect(h.finished).toEqual([]);
    records.push(runningRecord(taskRef));
    await h.runs.recover();
    await h.runs.drain();
    expect(h.finished[0]?.outcomes).toEqual([
      expect.objectContaining({ taskRef, outcome: "completed" }),
    ]);
    expect(h.notices[0]?.text).toContain("Tests 42 passed");
    expect(h.notices[0]?.text).not.toContain("重启");
  });

  it("[ADR-0369] 已经由别的进程接手：放手不停命令，也不抢着写结果", async () => {
    const h = harness();
    h.assertActive.mockRejectedValue(
      new ProductionAuthorityLifecycleError(
        PRODUCTION_AUTHORITY_LIFECYCLE_ERROR_CODES.LOST,
        "another process took over",
      ),
    );
    const command = controlled();
    await h.commands.run(bash, undefined, command.execute, h.receipt);
    h.runs.adopt(lease);
    await h.runs.drain();
    expect(command.execute.mock.calls[0]?.[0].aborted).toBe(false);
    expect(h.stopRun).not.toHaveBeenCalled();
    expect(h.finished).toEqual([]);
    expect(h.failures).toHaveLength(1);
  });

  it("[ADR-0369] 重启后接回停着的那一轮的命令，不耽误别的活；做完才收拾并开通知", async () => {
    const taskRef = "background-command:0123456789abcdef01234567";
    const command = controlled();
    const h = harness([runningRecord(taskRef)], async (commands, id, taskRefs) => {
      expect(id).toBe(runId);
      for (const ref of taskRefs)
        commands.resume(
          {
            taskRef: ref,
            invocation: bash,
            startedAt: Date.parse(lease.claimedAt),
            deadlineAt: Date.parse(lease.expiresAt),
          },
          command.execute,
        );
    });
    expect(await h.runs.recover()).toBe(0);
    expect(await h.runs.recover()).toBe(0);
    await vi.waitFor(() => expect(command.execute).toHaveBeenCalledTimes(1));
    expect(h.runs.holding(runId)).toBe(true);
    expect(h.stopRun).not.toHaveBeenCalled();
    command.resolve(done("Tests 42 passed"));
    await h.runs.drain();
    expect(h.order).toEqual(["stop", "finish"]);
    expect(h.finished[0]?.outcomes).toEqual([
      expect.objectContaining({ taskRef, outcome: "completed" }),
    ]);
    expect(h.notices[0]?.text).toContain("Tests 42 passed");
    expect(h.notices[0]?.text).not.toContain("重启");
  });

  it("[ADR-0369] 反向：接不回来的命令照旧说被中断", async () => {
    const taskRef = "background-command:0123456789abcdef01234567";
    const h = harness([runningRecord(taskRef)], async () => undefined);
    await h.runs.recover();
    await h.runs.drain();
    expect(h.finished[0]?.outcomes).toEqual([
      expect.objectContaining({ taskRef, outcome: "interrupted" }),
    ]);
    expect(h.notices[0]?.text).toContain("重启");
  });

  it("keeps the command running when one renewal could not reach the database", async () => {
    const h = harness();
    h.renew.mockRejectedValueOnce(new Error("SQLITE_IOERR"));
    const command = controlled();
    await h.commands.run(bash, undefined, command.execute, h.receipt);
    h.runs.adopt(lease);
    await vi.waitFor(() => expect(h.renew.mock.calls.length).toBeGreaterThan(1));
    expect(h.failures).toEqual([]);
    expect(h.runs.holding(runId)).toBe(true);
    await h.commands.stopRun(runId);
    await h.runs.drain();
    expect(h.finished).toHaveLength(1);
  });

  it("[BG-4] marks commands interrupted after a restart and finishes without a lease", async () => {
    const h = harness([
      {
        runId,
        threadId: "thread-background",
        holds: [
          {
            taskRef: "background-command:cccccccccccccccccccccccc",
            startedAt: "2026-10-27T00:00:00.000Z",
            deadlineAt: "2026-10-27T00:30:00.000Z",
          },
        ],
        runStatus: "running",
        leaseLive: false,
        resourcesReleased: false,
      },
      {
        runId: "run-still-held" as RunExecutionLease["runId"],
        threadId: "thread-background",
        holds: [],
        runStatus: "running",
        leaseLive: true,
        resourcesReleased: true,
      },
    ]);
    expect(await h.runs.recover()).toBe(1);
    expect(h.stopRun).toHaveBeenCalledWith(runId, "run_finished");
    expect(h.finished).toHaveLength(1);
    expect(h.finished[0]).toMatchObject({
      authority: { fencingToken: 4 },
      outcomes: [
        { taskRef: "background-command:cccccccccccccccccccccccc", outcome: "interrupted" },
      ],
    });
    expect(h.finished[0]?.executionLease).toBeUndefined();
    expect(h.notices[0]?.text).toContain("重启");
  });

  it("[BG-4] waits for the sandbox to be released before finishing an interrupted Run", async () => {
    const h = harness([
      {
        runId,
        threadId: "thread-background",
        holds: [
          {
            taskRef: "background-command:dddddddddddddddddddddddd",
            startedAt: "2026-10-27T00:00:00.000Z",
            deadlineAt: "2026-10-27T00:30:00.000Z",
          },
        ],
        runStatus: "running",
        leaseLive: false,
        resourcesReleased: false,
      },
    ]);
    h.stopRun.mockResolvedValueOnce({ released: false });
    expect(await h.runs.recover()).toBe(0);
    expect(h.finished).toEqual([]);
  });
});
