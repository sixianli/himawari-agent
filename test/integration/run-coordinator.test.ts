import {
  type AgentRuntimePort,
  activeHandoverPause,
  ContextFormationService,
  PORT_ERROR_CODES,
  RunCoordinator,
  type RunExecutionLeaseClaim,
  RunHandoverPausedError,
  type RuntimeCancelReason,
  type RuntimeEvent,
  type RuntimeRequest,
  type RuntimeToolInvocation,
  SessionTraceRecorder,
} from "@himawari-agent/application";
import {
  createAgent,
  createAgentAuthorityLease,
  createAgentId,
  createAuthorityHolderId,
  createAuthorityLeaseId,
  createDeploymentId,
  createIdempotencyKey,
  createOwner,
  createOwnerId,
  createRun,
  createRunExecutionLeaseId,
  createRunId,
  createSession,
  createSessionId,
  createThread,
  createThreadId,
  createTrigger,
  createTriggerId,
} from "@himawari-agent/domain";
import {
  createReferenceAdapterSet,
  IdempotentRuntimeToolPort,
  InMemoryRunLifecycle,
  ManualClock,
  ScriptedAgentRuntime,
  ScriptedWorkerRunPort,
} from "@himawari-agent/testing";
import { describe, expect, it, vi } from "vitest";

const T0 = "2026-08-25T00:00:00.000Z";
const T1 = "2026-08-25T00:00:01.000Z";
const T2 = "2026-08-25T00:00:02.000Z";

function runCommands(suffix: string) {
  const command = (status: string) => ({
    idempotencyKey: createIdempotencyKey(`run-${suffix}-${status}`),
    commandFingerprint: `run:${suffix}:${status}:v1`,
    payloadRef: `payload-run-${suffix}-${status}`,
  });
  return {
    buildingContext: command("building-context"),
    running: command("running"),
    reconcilingExternalResult: command("reconciling-external-result"),
    completed: command("completed"),
    failed: command("failed"),
    cancelled: command("cancelled"),
  };
}

async function fixture(
  suffix: string,
  runtime: AgentRuntimePort,
  workers: ScriptedWorkerRunPort = new ScriptedWorkerRunPort(),
  resources?: ConstructorParameters<typeof RunCoordinator>[0]["resources"],
  nextRound?: ConstructorParameters<typeof RunCoordinator>[0]["nextRound"],
  words?: ConstructorParameters<typeof RunCoordinator>[0]["words"],
) {
  const owner = createOwner(createOwnerId(`owner-${suffix}`));
  const agent = createAgent({ id: createAgentId(`agent-${suffix}`), owner });
  const thread = createThread({ id: createThreadId(`thread-${suffix}`), agent });
  const session = createSession({ id: createSessionId(`session-${suffix}`), agent, thread });
  const trigger = createTrigger({
    id: createTriggerId(`trigger-${suffix}`),
    idempotencyKey: createIdempotencyKey(`trigger-${suffix}`),
    agent,
    thread,
  });
  const run = createRun({ id: createRunId(`run-${suffix}`), session, trigger });
  const clock = new ManualClock(T0);
  const adapters = createReferenceAdapterSet({ clock });
  const lease = createAgentAuthorityLease({
    id: createAuthorityLeaseId(`lease-${suffix}`),
    agent,
    holderId: createAuthorityHolderId(`coordinator-${suffix}`),
  });
  const authorityRecord = await adapters.authority.claim(lease, 60_000);
  const authority = {
    leaseId: lease.id,
    fencingToken: authorityRecord.fencingToken,
  };
  const executionLease = Object.freeze({
    executionLeaseId: createRunExecutionLeaseId(`execution-${suffix}`),
    expectedLeaseRevision: 1,
    authorityLeaseId: lease.id,
    authorityFencingToken: authorityRecord.fencingToken,
    deploymentId: createDeploymentId(`deployment-${suffix}`),
    authorityEpoch: 1,
    fencingToken: authorityRecord.fencingToken,
    consumerId: `coordinator-${suffix}`,
  }) satisfies RunExecutionLeaseClaim;
  const runs = new InMemoryRunLifecycle(adapters.productState, clock);
  await runs.admitRun({
    run,
    idempotencyKey: createIdempotencyKey(`admit-${suffix}`),
    commandFingerprint: `admit:${suffix}:v1`,
    authority,
    payloadRef: `payload-admit-${suffix}`,
  });
  const trace = new SessionTraceRecorder({
    trace: adapters.trace,
    artifacts: adapters.runPayloadArtifacts,
    protector: adapters.payloadProtector,
    audit: adapters.audit,
    clock,
    ids: adapters.ids,
  });
  const context = new ContextFormationService({
    memory: adapters.memory,
    trace,
    artifacts: adapters.runPayloadArtifacts,
    payloads: adapters.payload,
    protector: adapters.payloadProtector,
    clock,
    ids: adapters.ids,
  });
  const coordinator = new RunCoordinator({
    ...(resources ? { resources } : {}),
    ...(nextRound ? { nextRound } : {}),
    ...(words ? { words } : {}),
    clock,
    runs,
    checkpoints: adapters.runCheckpoints,
    context,
    runtime,
    workers,
    trace,
  });
  const input = {
    ownerId: owner.id,
    agentId: agent.id,
    runId: run.id,
    authority,
    executionLease,
    context: {
      ownerId: owner.id,
      agentId: agent.id,
      sessionId: session.id,
      threadId: thread.id,
      runId: run.id,
      trigger: {
        id: trigger.id,
        sourceType: "user_message" as const,
        payloadRef: `payload-trigger-${suffix}`,
        occurredAt: T0,
      },
      threadMessages: [
        {
          id: `message-${suffix}`,
          role: "user" as const,
          payloadRef: `payload-message-${suffix}`,
          occurredAt: T0,
        },
      ],
      sourceWatermark: null,
      policyVersion: "context-policy-v1",
      policies: [],
      memoryQueryRef: `payload-query-${suffix}`,
      memoryQueryTerms: ["dinner"],
      memoryLimit: 5,
      capabilities: [],
      correlationId: `correlation-${suffix}`,
      causationId: `trigger-event-${suffix}`,
      parentEventId: null,
      actorId: "run-coordinator",
      dataClassification: "private" as const,
    },
    runtime: {
      ownerId: owner.id,
      agentId: agent.id,
      runId: run.id,
      sessionId: session.id,
      threadId: thread.id,
      modelRef: "model-primary",
      systemInstructionRef: `payload-system-${suffix}`,
      capabilityHandleRefs: [] as readonly string[],
      budget: { maxTurns: 3 },
      correlationId: `correlation-${suffix}`,
      dataClassification: "private" as const,
    },
    workers: [],
    delegableCapabilityHandleRefs: [] as readonly string[],
    delegableContextRefs: [] as readonly string[],
    commands: runCommands(suffix),
  };
  return { adapters, coordinator, input, run, runs, trace, context, authority, clock };
}

describe("Task 13 Run Coordinator and worker orchestration", () => {
  it("persists repeated suspensions and resumes the same Run without restarting the user request", async () => {
    const suffix = "generic-suspension";
    const runId = createRunId(`run-${suffix}`);
    const requests: RuntimeRequest[] = [];
    const runtime: AgentRuntimePort = {
      async *run(request) {
        requests.push(request);
        if (requests.length <= 2)
          yield {
            type: "runtime.suspended",
            runId,
            occurredAt: T1,
            continuationRef: `continuation-${requests.length}`,
            approval: {
              approvalRequestId: `approval-${requests.length}`,
              semanticSnapshotHash: "frozen",
              expiresAt: T2,
            },
          };
        else
          yield {
            type: "runtime.completed",
            runId,
            occurredAt: T2,
            output: { kind: "assistant-answer", contentRef: "final-generic-answer" },
          };
      },
      async cancel() {},
    };
    const setup = await fixture(suffix, runtime);
    const first = await setup.coordinator.execute(setup.input);
    expect(first.run.run.status).toBe("awaiting_approval");
    expect(first.checkpoint.terminalStatus).toBeNull();
    expect(first.checkpoint.suspension?.continuationRef).toBe("continuation-1");
    const second = await setup.coordinator.execute(setup.input);
    expect(second.run.run.status).toBe("awaiting_approval");
    expect(requests[1]?.continuationRef).toBe("continuation-1");
    const third = await setup.coordinator.execute(setup.input);
    expect(third.run.run.status).toBe("completed");
    expect(requests[2]?.continuationRef).toBe("continuation-2");
    await setup.coordinator.execute(setup.input);
    expect(requests).toHaveLength(3);
  });
  it("[ADR-0299] gives the step after an approval a whole round, however long the owner took to answer", async () => {
    const suffix = "paused-suspension";
    const runId = createRunId(`run-${suffix}`);
    const requests: RuntimeRequest[] = [];
    const runtime: AgentRuntimePort = {
      async *run(request) {
        requests.push(request);
        if (requests.length <= 2)
          yield {
            type: "runtime.suspended",
            runId,
            occurredAt: T1,
            continuationRef: `paused-continuation-${requests.length}`,
            approval: {
              approvalRequestId: `paused-approval-${requests.length}`,
              semanticSnapshotHash: "frozen",
              expiresAt: "2026-09-01T00:00:00.000Z",
            },
          };
        else
          yield {
            type: "runtime.completed",
            runId,
            occurredAt: T2,
            output: { kind: "assistant-answer", contentRef: "final-paused-answer" },
          };
      },
      async cancel() {},
    };
    const setup = await fixture(suffix, runtime);
    const input = { ...setup.input, roundMs: 15_000 };
    setup.clock.set("2026-08-25T00:00:05.000Z");
    expect((await setup.coordinator.execute(input)).run.run.status).toBe("awaiting_approval");
    setup.clock.set("2026-08-25T00:00:30.000Z");
    const second = await setup.coordinator.execute(input);
    expect(second.run.run.status).toBe("awaiting_approval");
    expect(requests[1]?.executionDeadlineAt).toBe("2026-08-25T00:00:45.000Z");
    setup.clock.set("2026-08-25T00:00:50.000Z");
    const third = await setup.coordinator.execute(input);
    expect(third.run.run.status).toBe("completed");
    expect(requests[2]?.executionDeadlineAt).toBe("2026-08-25T00:01:05.000Z");
  });
  it("does not resume a cancelled approval wait after a late decision", async () => {
    const suffix = "cancel-suspension";
    const runId = createRunId(`run-${suffix}`);
    let attempts = 0;
    const runtime: AgentRuntimePort = {
      async *run() {
        attempts += 1;
        yield {
          type: "runtime.suspended",
          runId,
          occurredAt: T1,
          continuationRef: "cancelled-continuation",
          approval: {
            approvalRequestId: "cancelled-approval",
            semanticSnapshotHash: "frozen",
            expiresAt: T2,
          },
        };
      },
      async cancel() {},
    };
    const setup = await fixture(suffix, runtime);
    await setup.coordinator.execute(setup.input);
    await setup.coordinator.cancel({
      ownerId: setup.input.ownerId,
      agentId: setup.input.agentId,
      runId,
      authority: setup.input.authority,
      command: setup.input.commands.cancelled,
      reasonCode: "OWNER_CANCELLED",
    });
    const resumed = await setup.coordinator.execute(setup.input);
    expect(resumed.run.run.status).toBe("cancelled");
    expect(attempts).toBe(1);
  });
  it("[ADR-0369] 停下来等你同意时不停后台命令；反向：你叫停时一起停掉", async () => {
    const suffix = "approval-keeps-background";
    const runId = createRunId(`run-${suffix}`);
    const runtime: AgentRuntimePort = {
      async *run() {
        yield {
          type: "runtime.suspended",
          runId,
          occurredAt: T1,
          continuationRef: "background-continuation",
          approval: {
            approvalRequestId: "background-approval",
            semanticSnapshotHash: "frozen",
            expiresAt: T2,
          },
        };
      },
      async cancel() {},
    };
    const setup = await fixture(suffix, runtime);
    const stop = vi.fn(async () => undefined);
    const coordinator = new RunCoordinator({
      clock: setup.clock,
      runs: setup.runs,
      checkpoints: setup.adapters.runCheckpoints,
      context: setup.context,
      runtime,
      workers: new ScriptedWorkerRunPort(),
      trace: setup.trace,
      background: { held: () => [], stop },
    });
    const waiting = await coordinator.execute(setup.input);
    expect(waiting.run.run.status).toBe("awaiting_approval");
    expect(stop).not.toHaveBeenCalled();
    await coordinator.cancel({
      ownerId: setup.input.ownerId,
      agentId: setup.input.agentId,
      runId,
      authority: setup.input.authority,
      command: setup.input.commands.cancelled,
      reasonCode: "OWNER_CANCELLED",
    });
    expect(stop).toHaveBeenCalledWith(runId);
  });
  describe("[ADR-0369] rounds", () => {
    const ROUND_MS = 1000;
    const STALL_MS = ROUND_MS + 30_000;

    function stepping(
      runId: ReturnType<typeof createRunId>,
      options: { idle?: () => number } = {},
    ) {
      const waiting: (() => void)[] = [];
      const requests: RuntimeRequest[] = [];
      const cancel = vi.fn(async () => {
        for (const go of waiting.splice(0)) go();
      });
      const noteRound = vi.fn();
      let done = false;
      const runtime: AgentRuntimePort = {
        async *run(request) {
          requests.push(request);
          while (!done) {
            await new Promise<void>((resolve) => waiting.push(resolve));
            yield {
              type: "runtime.model_started",
              runId,
              occurredAt: T1,
              requestedModel: "model-primary",
            } as RuntimeEvent;
          }
          yield {
            type: "runtime.completed",
            runId,
            output: { kind: "assistant-answer", contentRef: "long-answer" },
            occurredAt: T1,
          };
        },
        cancel,
        noteRound,
        ...(options.idle ? { idleMs: options.idle } : {}),
      };
      return {
        runtime,
        requests,
        cancel,
        noteRound,
        step: () => {
          for (const go of waiting.splice(0)) go();
        },
        finish: () => {
          done = true;
          for (const go of waiting.splice(0)) go();
        },
      };
    }

    it("keeps working through many rounds and completes instead of failing at the first one", async () => {
      const suffix = "many-rounds";
      const runId = createRunId(`run-${suffix}`);
      const scripted = stepping(runId);
      const nextRound = vi.fn(async ({ elapsedMs }: { elapsedMs: number }) => ({
        modelContent: `round at ${elapsedMs}`,
      }));
      const setup = await fixture(suffix, scripted.runtime, undefined, undefined, nextRound);
      vi.useFakeTimers();
      try {
        const execution = setup.coordinator.execute({ ...setup.input, roundMs: ROUND_MS });
        await vi.advanceTimersByTimeAsync(0);
        for (let second = 0; second < 120; second += 1) {
          await vi.advanceTimersByTimeAsync(ROUND_MS);
          scripted.step();
        }
        scripted.finish();
        await vi.advanceTimersByTimeAsync(0);
        expect((await execution).run.run.status).toBe("completed");
        expect(scripted.cancel).not.toHaveBeenCalled();
        expect(nextRound.mock.calls.length).toBeGreaterThanOrEqual(119);
        expect(nextRound.mock.calls[2]?.[0]).toMatchObject({
          runId,
          threadId: setup.input.runtime.threadId,
          elapsedMs: 3 * ROUND_MS,
        });
        expect(scripted.noteRound).toHaveBeenCalledWith(runId, { modelContent: "round at 3000" });
        expect(scripted.requests).toHaveLength(1);
        expect(scripted.requests[0]).toMatchObject({
          stepLimitMs: ROUND_MS,
          executionDeadlineAt: new Date(Date.parse(T0) + ROUND_MS).toISOString(),
        });
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("interrupts a step that has gone silent for longer than a whole round and never accepts its late answer", async () => {
      const suffix = "stalled-step";
      const runId = createRunId(`run-${suffix}`);
      const scripted = stepping(runId);
      const setup = await fixture(suffix, scripted.runtime);
      vi.useFakeTimers();
      try {
        const execution = setup.coordinator.execute({ ...setup.input, roundMs: ROUND_MS });
        const rejected = expect(execution).rejects.toMatchObject({
          reasonCode: "RUN_EXECUTION_DEADLINE_EXCEEDED",
        });
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(STALL_MS - 1);
        expect(scripted.cancel).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await rejected;
        expect(scripted.cancel).toHaveBeenCalledExactlyOnceWith(runId, "execution_interrupted");
        expect((await setup.adapters.runCheckpoints.read(runId))?.checkpoint).toMatchObject({
          phase: "runtime_running",
          terminalStatus: null,
          output: null,
        });
        expect(vi.getTimerCount()).toBe(0);
        const restarted = new RunCoordinator({
          runs: setup.runs,
          checkpoints: setup.adapters.runCheckpoints,
          context: setup.context,
          runtime: scripted.runtime,
          workers: new ScriptedWorkerRunPort(),
          trace: setup.trace,
          clock: setup.clock,
        });
        expect((await restarted.execute(setup.input)).run.run.status).toBe(
          "reconciling_external_result",
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not call a model that is still streaming stalled, only one that stopped streaming", async () => {
      const suffix = "streaming-step";
      const runId = createRunId(`run-${suffix}`);
      let streamedAt = 0;
      const scripted = stepping(runId, { idle: () => performance.now() - streamedAt });
      const setup = await fixture(suffix, scripted.runtime);
      vi.useFakeTimers();
      try {
        const execution = setup.coordinator.execute({ ...setup.input, roundMs: ROUND_MS });
        const rejected = expect(execution).rejects.toMatchObject({
          reasonCode: "RUN_EXECUTION_DEADLINE_EXCEEDED",
        });
        for (let tick = 0; tick < 10; tick += 1) {
          streamedAt = performance.now();
          await vi.advanceTimersByTimeAsync(STALL_MS / 2);
        }
        expect(scripted.cancel).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(STALL_MS);
        await rejected;
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops at once when the owner stops it in a later round, and gives no further notes", async () => {
      const suffix = "stopped-in-round";
      const runId = createRunId(`run-${suffix}`);
      const scripted = stepping(runId);
      const nextRound = vi.fn(async () => ({ modelContent: "go on" }));
      const setup = await fixture(suffix, scripted.runtime, undefined, undefined, nextRound);
      vi.useFakeTimers();
      try {
        const execution = setup.coordinator
          .execute({ ...setup.input, roundMs: ROUND_MS })
          .catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(0);
        for (let round = 0; round < 3; round += 1) {
          await vi.advanceTimersByTimeAsync(ROUND_MS);
          scripted.step();
        }
        await vi.advanceTimersByTimeAsync(0);
        const cancelled = await setup.coordinator.cancel({
          ownerId: setup.input.ownerId,
          agentId: setup.input.agentId,
          runId,
          authority: setup.input.authority,
          command: setup.input.commands.cancelled,
          reasonCode: "OWNER_CANCELLED",
        });
        expect(cancelled.run.status).toBe("cancelled");
        expect(scripted.cancel).toHaveBeenCalledWith(runId, "run_cancelled");
        scripted.finish();
        await vi.advanceTimersByTimeAsync(0);
        await execution;
        const notes = scripted.noteRound.mock.calls.length;
        await vi.advanceTimersByTimeAsync(5 * ROUND_MS);
        expect(scripted.noteRound).toHaveBeenCalledTimes(notes);
        expect((await setup.runs.readRun(runId))?.run.status).toBe("cancelled");
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps working when the round check itself fails", async () => {
      const suffix = "round-check-fails";
      const runId = createRunId(`run-${suffix}`);
      const scripted = stepping(runId);
      const setup = await fixture(suffix, scripted.runtime, undefined, undefined, async () => {
        throw new Error("spending could not be read");
      });
      vi.useFakeTimers();
      try {
        const execution = setup.coordinator.execute({ ...setup.input, roundMs: ROUND_MS });
        await vi.advanceTimersByTimeAsync(3 * ROUND_MS);
        scripted.finish();
        await vi.advanceTimersByTimeAsync(0);
        expect((await execution).run.run.status).toBe("completed");
        expect(scripted.noteRound).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([0, 1.5, 86_400_001])(
      "rejects a round of %s milliseconds before any model work",
      async (roundMs) => {
        const runtime = new ScriptedAgentRuntime(() => T0, []);
        const setup = await fixture(`round-${roundMs}`, runtime);
        await expect(setup.coordinator.execute({ ...setup.input, roundMs })).rejects.toMatchObject({
          code: PORT_ERROR_CODES.INVALID_OPERATION,
        });
        expect(runtime.observedRequests()).toHaveLength(0);
        expect(await setup.adapters.trace.readRun(setup.run.id, 0, 20)).toHaveLength(0);
      },
    );
  });

  it("persists runtime tool uncertainty and never accepts a following completion or reruns it", async () => {
    const suffix = "runtime-tool-unknown";
    const runId = createRunId(`run-${suffix}`);
    let attempts = 0;
    let advancedAfterUnknown = false;
    const runtime: AgentRuntimePort = {
      async *run() {
        attempts += 1;
        yield {
          type: "runtime.result_unknown" as const,
          runId,
          toolCallId: "uncertain-tool-call",
          capabilityRef: "restaurant-search",
          externalActionId: "external:unknown",
          occurredAt: T1,
        };
        advancedAfterUnknown = true;
        yield {
          type: "runtime.completed" as const,
          runId,
          output: { kind: "assistant-answer" as const, contentRef: "must-not-commit" },
          occurredAt: T2,
        };
      },
      async cancel() {},
    };
    const setup = await fixture(suffix, runtime);
    const result = await setup.coordinator.execute(setup.input);
    expect(result.run.run.status).toBe("reconciling_external_result");
    expect(result.checkpoint).toMatchObject({
      phase: "reconciling_external_result",
      terminalStatus: null,
      output: null,
      diagnosticCode: "RUNTIME_TOOL_RESULT_UNKNOWN",
    });
    expect(advancedAfterUnknown).toBe(false);
    const restarted = new RunCoordinator({
      runs: setup.runs,
      checkpoints: setup.adapters.runCheckpoints,
      context: setup.context,
      runtime,
      workers: new ScriptedWorkerRunPort(),
      trace: setup.trace,
    });
    expect((await restarted.execute(setup.input)).run.run.status).toBe(
      "reconciling_external_result",
    );
    expect(attempts).toBe(1);
    expect(
      (await setup.adapters.trace.readRun(runId, 0, 30)).map((event) => event.eventType),
    ).toContain("runtime.result_unknown");
  });

  it("passes the frozen dispatch lease claim unchanged to the runtime", async () => {
    const suffix = "task-13-runtime-lease";
    const runId = createRunId(`run-${suffix}`);
    let observed: RuntimeRequest | undefined;
    const runtime: AgentRuntimePort = {
      async *run(request: RuntimeRequest): AsyncIterable<RuntimeEvent> {
        observed = request;
        yield {
          type: "runtime.completed",
          runId,
          output: { kind: "assistant-answer", contentRef: "payload-answer" },
          occurredAt: T1,
        };
      },
      async cancel() {},
    };
    const setup = await fixture(suffix, runtime);

    await setup.coordinator.execute(setup.input);

    expect(observed?.executionLease).toBe(setup.input.executionLease);
    expect(Object.isFrozen(observed?.executionLease)).toBe(true);
  });

  it("rejects a lease claim that does not match the active authority fence", async () => {
    const suffix = "task-13-runtime-lease-mismatch";
    const runtime = new ScriptedAgentRuntime(() => T0, []);
    const setup = await fixture(suffix, runtime);
    const mismatchedClaim = Object.freeze({
      ...setup.input.executionLease,
      authorityFencingToken: setup.authority.fencingToken + 1,
      fencingToken: setup.authority.fencingToken + 1,
    });

    await expect(
      setup.coordinator.execute({ ...setup.input, executionLease: mismatchedClaim }),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_AUTHORITATIVE });
    expect(runtime.observedRequests()).toHaveLength(0);
  });

  it("rejects an unfrozen lease claim before runtime admission", async () => {
    const suffix = "task-13-runtime-lease-unfrozen";
    const runtime = new ScriptedAgentRuntime(() => T0, []);
    const setup = await fixture(suffix, runtime);
    const mutableClaim = { ...setup.input.executionLease };

    await expect(
      setup.coordinator.execute({ ...setup.input, executionLease: mutableClaim }),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_AUTHORITATIVE });
    expect(runtime.observedRequests()).toHaveLength(0);
  });

  it("coordinates context, an explicitly delegated worker, runtime events and terminal Run state", async () => {
    const suffix = "task-13-complete";
    const runId = createRunId(`run-${suffix}`);
    const runtime = new ScriptedAgentRuntime(
      () => T0,
      [
        { type: "runtime.model_started", runId, occurredAt: T0 },
        {
          type: "runtime.tool_intent",
          runId,
          capabilityRef: "restaurant-search",
          toolCallId: "call-restaurant",
          toolName: "restaurant_search",
          occurredAt: T1,
        },
        {
          type: "runtime.tool_result",
          runId,
          capabilityRef: "restaurant-search",
          toolCallId: "call-restaurant",
          toolName: "restaurant_search",
          outcome: {
            outcome: "succeeded",
            productOutcome: "",
            errorCode: "",
            execution: null,
            displayImageRef: null,
          },
          occurredAt: T1,
        },
        {
          type: "runtime.completed",
          runId,
          output: { kind: "assistant-answer", contentRef: "payload-answer" },
          occurredAt: T2,
        },
      ],
    );
    const workers = new ScriptedWorkerRunPort([
      {
        type: "worker.progress",
        workerRunId: "worker-ignored",
        sequence: 1,
        payloadRef: "payload-worker-progress",
        occurredAt: T0,
      },
      {
        type: "worker.completed",
        workerRunId: "worker-ignored",
        resultRef: "payload-worker-result",
        costMicros: 100,
        durationMs: 50,
        occurredAt: T1,
      },
    ]);
    const setup = await fixture(suffix, runtime, workers);
    const handleRef = "capability-handle-restaurant";
    const worker = {
      workerRunId: "worker-run-restaurant",
      idempotencyKey: "worker-command-restaurant",
      ownerId: setup.input.ownerId,
      agentId: setup.input.agentId,
      parentRunId: setup.run.id,
      taskRef: "payload-worker-task",
      selectedModelRef: "model-worker-fixture",
      allowedModelRefs: ["model-worker-fixture"],
      outputSchema: { type: "object" },
      delegatedContextRefs: [setup.input.context.trigger.payloadRef],
      capabilityHandleRefs: [handleRef],
      secretRefs: [] as readonly string[],
      dataClassification: "private" as const,
      budget: { maxDurationMs: 1_000, maxCostMicros: 1_000, maxProgressEvents: 2 },
      deadlineAt: T2,
    };

    const result = await setup.coordinator.execute({
      ...setup.input,
      runtime: { ...setup.input.runtime, capabilityHandleRefs: [handleRef] },
      workers: [{ request: worker }],
      delegableCapabilityHandleRefs: [handleRef],
    });

    expect(result.run.run.status).toBe("completed");
    expect(result.workerResultRefs).toEqual(["payload-worker-result"]);
    expect(runtime.observedRequests()[0]?.contextEnvelopeRef).toBe(result.checkpoint.contextRef);
    expect(runtime.observedRequests()[0]?.workerResultRefs).toEqual([
      { workerRunId: "worker-run-restaurant", resultRef: "payload-worker-result" },
    ]);
    expect(workers.observedRequests()[0]).toMatchObject({
      parentRunId: setup.run.id,
      capabilityHandleRefs: [handleRef],
      secretRefs: [],
    });
    const events = await setup.adapters.trace.readRun(setup.run.id, 0, 30);
    expect(events.map(({ eventType }) => eventType)).toEqual([
      "memory.query",
      "memory.candidates",
      "memory.selection",
      "context.formed",
      "worker.delegated",
      "worker.progress",
      "worker.completed",
      "runtime.model_started",
      "runtime.tool_intent",
      "runtime.tool_result",
      "runtime.completed",
    ]);
    expect(events[4]?.parentEventId).toBe(events[3]?.id);
    expect(events[5]?.causationId).toBe(events[4]?.id);
  });

  it("writes the Run checkpoint once for a streamed answer while keeping the Trace chain linked", async () => {
    const suffix = "streamed-checkpoint";
    const runId = createRunId(`run-${suffix}`);
    const messages = Array.from({ length: 5 }, (_, index) => ({
      type: "runtime.message" as const,
      runId,
      phase: "updated" as const,
      role: "assistant",
      sequence: index + 1,
      payloadRef: `payload-message-${index}`,
      occurredAt: T1,
    }));
    const runtime = new ScriptedAgentRuntime(
      () => T0,
      [
        { type: "runtime.model_started", runId, occurredAt: T0 },
        ...messages,
        {
          type: "runtime.completed",
          runId,
          output: { kind: "assistant-answer", contentRef: "payload-answer" },
          occurredAt: T2,
        },
      ],
    );
    const setup = await fixture(suffix, runtime);
    const writes: string[] = [];
    const compareAndSet = setup.adapters.runCheckpoints.compareAndSet.bind(
      setup.adapters.runCheckpoints,
    );
    vi.spyOn(setup.adapters.runCheckpoints, "compareAndSet").mockImplementation(async (input) => {
      writes.push(input.checkpoint.phase);
      return compareAndSet(input);
    });

    const result = await setup.coordinator.execute(setup.input);

    expect(result.run.run.status).toBe("completed");
    expect(writes).toEqual(["context_formed", "runtime_running", "runtime_settled", "completed"]);
    expect(result.checkpoint.runtimeEventCount).toBe(7);
    const events = await setup.adapters.trace.readRun(setup.run.id, 0, 30);
    const runtimeEvents = events.slice(4);
    expect(runtimeEvents.map(({ eventType }) => eventType)).toEqual([
      "runtime.model_started",
      ...messages.map(() => "runtime.message"),
      "runtime.completed",
    ]);
    for (const [index, event] of runtimeEvents.entries())
      expect(event.parentEventId).toBe(events[index + 3]?.id);
    expect(result.checkpoint.lastTraceEventId).toBe(runtimeEvents.at(-1)?.id);
  });

  it("rejects worker authority or context that was not explicitly delegated", async () => {
    const suffix = "task-13-scope";
    const runId = createRunId(`run-${suffix}`);
    const setup = await fixture(
      suffix,
      new ScriptedAgentRuntime(
        () => T0,
        [
          {
            type: "runtime.completed",
            runId,
            output: { kind: "assistant-answer", contentRef: "payload-answer" },
            occurredAt: T1,
          },
        ],
      ),
      new ScriptedWorkerRunPort(),
    );

    await expect(
      setup.coordinator.execute({
        ...setup.input,
        workers: [
          {
            request: {
              workerRunId: "worker-run-illegal",
              idempotencyKey: "worker-command-illegal",
              ownerId: setup.input.ownerId,
              agentId: setup.input.agentId,
              parentRunId: setup.run.id,
              taskRef: "payload-worker-task-illegal",
              selectedModelRef: "model-worker-fixture",
              allowedModelRefs: ["model-worker-fixture"],
              outputSchema: { type: "object" },
              delegatedContextRefs: ["payload-not-delegated"],
              capabilityHandleRefs: ["capability-handle-not-delegated"],
              secretRefs: [],
              dataClassification: "private",
              budget: { maxDurationMs: 1_000, maxCostMicros: 1_000, maxProgressEvents: 1 },
              deadlineAt: T2,
            },
          },
        ],
      }),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_AUTHORITATIVE });
    expect((await setup.runs.readRun(setup.run.id))?.run.status).toBe("running");
  });

  it("fails the parent Run when a worker exceeds its explicit budget", async () => {
    const suffix = "task-13-budget";
    const runId = createRunId(`run-${suffix}`);
    const workers = new ScriptedWorkerRunPort([
      {
        type: "worker.completed",
        workerRunId: "worker-budget",
        resultRef: "payload-too-expensive",
        costMicros: 2_000,
        durationMs: 50,
        occurredAt: T1,
      },
    ]);
    const setup = await fixture(
      suffix,
      new ScriptedAgentRuntime(
        () => T0,
        [
          {
            type: "runtime.completed",
            runId,
            output: { kind: "assistant-answer", contentRef: "payload-answer" },
            occurredAt: T2,
          },
        ],
      ),
      workers,
    );
    const result = await setup.coordinator.execute({
      ...setup.input,
      workers: [
        {
          request: {
            workerRunId: "worker-budget",
            idempotencyKey: "worker-command-budget",
            ownerId: setup.input.ownerId,
            agentId: setup.input.agentId,
            parentRunId: setup.run.id,
            taskRef: "payload-worker-budget",
            selectedModelRef: "model-worker-fixture",
            allowedModelRefs: ["model-worker-fixture"],
            outputSchema: { type: "object" },
            delegatedContextRefs: [setup.input.context.trigger.payloadRef],
            capabilityHandleRefs: [],
            secretRefs: [],
            dataClassification: "private",
            budget: { maxDurationMs: 1_000, maxCostMicros: 1_000, maxProgressEvents: 1 },
            deadlineAt: T2,
          },
        },
      ],
    });

    expect(result.run.run.status).toBe("failed");
    expect(result.checkpoint.terminalStatus).toBe("failed");
    expect(
      (await setup.adapters.trace.readRun(setup.run.id, 0, 20)).map(({ eventType }) => eventType),
    ).toContain("worker.failed");
  });

  it("resumes after a crash without repeating an external tool action", async () => {
    const suffix = "task-13-resume";
    const runId = createRunId(`run-${suffix}`);
    const tools = new IdempotentRuntimeToolPort({
      descriptors: [
        {
          capabilityRef: "restaurant-booking",
          capabilityHandleRef: "capability-handle-booking",
          name: "restaurant_booking",
          description: "Book a restaurant",
          parameters: { type: "object" },
        },
      ],
      execution: {
        outcome: "succeeded",
        resultRef: "payload-booking-result",
        errorCode: null,
        externalActionId: "booking-external-01",
        modelContent: "Booked",
      },
    });
    let attempts = 0;
    const invocation: RuntimeToolInvocation = {
      runId,
      toolCallId: "tool-call-stable-01",
      capabilityRef: "restaurant-booking",
      capabilityHandleRef: "capability-handle-booking",
      arguments: { restaurant: "Himawari" },
      dataClassification: "private",
    };
    const crashingRuntime: AgentRuntimePort = {
      async *run(): AsyncIterable<RuntimeEvent> {
        attempts += 1;
        await tools.execute(invocation);
        if (attempts === 1) throw new Error("simulated runtime crash after external action");
        yield {
          type: "runtime.tool_result",
          runId,
          capabilityRef: invocation.capabilityRef,
          toolCallId: "call-booking",
          toolName: "booking",
          outcome: {
            outcome: "succeeded",
            productOutcome: "",
            errorCode: "",
            execution: null,
            displayImageRef: null,
          },
          occurredAt: T1,
        };
        yield {
          type: "runtime.completed",
          runId,
          output: { kind: "assistant-answer", contentRef: "payload-answer" },
          occurredAt: T2,
        };
      },
      async cancel() {},
    };
    const setup = await fixture(suffix, crashingRuntime);

    await expect(setup.coordinator.execute(setup.input)).rejects.toThrow("simulated runtime crash");
    const restarted = new RunCoordinator({
      runs: setup.runs,
      checkpoints: setup.adapters.runCheckpoints,
      context: setup.context,
      runtime: crashingRuntime,
      workers: new ScriptedWorkerRunPort(),
      trace: setup.trace,
    });
    const result = await restarted.execute(setup.input);

    expect(result.resumed).toBe(true);
    expect(result.run.run.status).toBe("reconciling_external_result");
    expect(result.checkpoint.diagnosticCode).toBe("RUNTIME_ATTEMPT_INTERRUPTED");
    expect(tools.underlyingExecutionCount()).toBe(1);
    expect(attempts).toBe(1);
  });

  it("propagates cancellation to an active runtime and settles the Run as cancelled", async () => {
    const suffix = "task-13-cancel";
    const runId = createRunId(`run-${suffix}`);
    let signalStarted: (() => void) | undefined;
    let releaseRuntime: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const released = new Promise<void>((resolve) => {
      releaseRuntime = resolve;
    });
    let cancelled: RuntimeCancelReason | undefined;
    const blockingRuntime: AgentRuntimePort = {
      async *run(_request: RuntimeRequest): AsyncIterable<RuntimeEvent> {
        signalStarted?.();
        await released;
        if (cancelled) {
          yield {
            type: "runtime.cancelled",
            runId,
            reasonCode: "OWNER_REQUESTED",
            occurredAt: T1,
          };
        }
      },
      async cancel(cancelledRunId, reason) {
        if (cancelledRunId === runId) cancelled = reason;
        releaseRuntime?.();
      },
    };
    const setup = await fixture(suffix, blockingRuntime);
    const execution = setup.coordinator.execute(setup.input);
    await started;
    await setup.coordinator.cancel({
      ownerId: setup.input.ownerId,
      agentId: setup.input.agentId,
      runId,
      authority: setup.authority,
      command: setup.input.commands.cancelled,
      reasonCode: "OWNER_REQUESTED",
    });

    await expect(execution).resolves.toMatchObject({
      run: { run: { status: "cancelled" } },
      checkpoint: { terminalStatus: "cancelled" },
    });
    expect(cancelled).toBe("run_cancelled");
  });
});

it.each([true, false])("checks resource release before completing a Run: %s", async (released) => {
  const suffix = `resources-${released}`;
  const runtime: AgentRuntimePort = {
    async *run() {
      yield {
        type: "runtime.completed",
        runId: createRunId(`run-${suffix}`),
        output: { kind: "assistant-answer", contentRef: "answer" },
        occurredAt: T0,
      };
    },
    cancel: async () => {},
  };
  const stopRun = vi.fn(async () => ({ released }));
  const f = await fixture(suffix, runtime, undefined, { stopRun });
  const result = await f.coordinator.execute(f.input);
  expect(stopRun).toHaveBeenCalledWith(f.input.runId, "run_finished");
  expect(result.run.run.status).toBe(released ? "completed" : "reconciling_external_result");
});

describe("[I-261223-74o2] a Run that ends without an answer keeps what it already said", () => {
  const endingWords = () => ({
    stopped: vi.fn(async () => "words-when-stopped"),
    failed: vi.fn(async () => "words-when-failed"),
  });
  const keptOn = (f: Awaited<ReturnType<typeof fixture>>) => {
    const transition = vi.spyOn(f.runs, "transitionRun");
    const cancel = vi.spyOn(f.runs, "cancelRun");
    return { transition, cancel };
  };

  it.each(["PI_RUNTIME_ERROR", "PI_TOOL_LOOP_DETECTED", "RUNTIME_FINAL_ANSWER_INVALID"])(
    "keeps the words and the place it stopped for %s, not only for one kind of error",
    async (errorCode) => {
      const suffix = `ending-words-${errorCode.toLowerCase()}`;
      const runId = createRunId(`run-${suffix}`);
      const words = endingWords();
      const f = await fixture(
        suffix,
        {
          async *run() {
            yield { type: "runtime.failed", runId, errorCode, occurredAt: T1 };
          },
          async cancel() {},
        },
        undefined,
        undefined,
        undefined,
        words,
      );
      const { transition } = keptOn(f);
      expect((await f.coordinator.execute(f.input)).run.run.status).toBe("failed");
      expect(words.failed).toHaveBeenCalledExactlyOnceWith(runId, f.input.runtime.threadId);
      expect(
        transition.mock.calls.flatMap(([input]) =>
          "stoppedAnswerRef" in input && input.stoppedAnswerRef ? [input.stoppedAnswerRef] : [],
        ),
      ).toEqual(["words-when-failed"]);
    },
  );

  it("keeps what was said when the owner stops a Run that is waiting and has no live model", async () => {
    const words = endingWords();
    const f = await fixture(
      "ending-words-stopped",
      { run: vi.fn(async function* () {}), cancel: vi.fn(async () => {}) },
      undefined,
      undefined,
      undefined,
      words,
    );
    const { cancel } = keptOn(f);
    await f.coordinator.cancel({
      ownerId: f.input.ownerId,
      agentId: f.input.agentId,
      runId: f.input.runId,
      authority: f.authority,
      command: f.input.commands.cancelled,
      reasonCode: "OWNER_REQUESTED",
    });
    expect(words.stopped).toHaveBeenCalledExactlyOnceWith(f.input.runId);
    expect(cancel.mock.calls[0]?.[0]).toMatchObject({ stoppedAnswerRef: "words-when-stopped" });
  });

  it("[reverse] adds nothing to a finished answer, and still fails cleanly when the words cannot be read", async () => {
    const words = endingWords();
    const done = await fixture(
      "ending-words-done",
      {
        async *run(request) {
          yield {
            type: "runtime.completed",
            runId: request.runId,
            output: { kind: "assistant-answer", contentRef: "answer" },
            occurredAt: T1,
          };
        },
        async cancel() {},
      },
      undefined,
      undefined,
      undefined,
      words,
    );
    expect((await done.coordinator.execute(done.input)).run.run.status).toBe("completed");
    expect(words.failed).not.toHaveBeenCalled();
    expect(words.stopped).not.toHaveBeenCalled();

    const unreadable = endingWords();
    unreadable.failed.mockRejectedValue(new Error("trace unreadable"));
    const broken = await fixture(
      "ending-words-unreadable",
      {
        async *run(request) {
          yield {
            type: "runtime.failed",
            runId: request.runId,
            errorCode: "PI_TOOL_LOOP_DETECTED",
            occurredAt: T1,
          };
        },
        async cancel() {},
      },
      undefined,
      undefined,
      undefined,
      unreadable,
    );
    expect((await broken.coordinator.execute(broken.input)).run.run.status).toBe("failed");
  });
});

it("rechecks cleanup when a cancelled Run receives another stop without restarting it", async () => {
  const runtime = { run: vi.fn(async function* () {}), cancel: vi.fn(async () => {}) };
  const stopRun = vi.fn(async () => ({ released: false }));
  const f = await fixture("cancel-cleanup-retry", runtime, undefined, { stopRun });
  const command = {
    ownerId: f.input.ownerId,
    agentId: f.input.agentId,
    runId: f.input.runId,
    authority: f.authority,
    command: f.input.commands.cancelled,
    reasonCode: "OWNER_REQUESTED",
  };
  await f.coordinator.cancel(command);
  stopRun.mockResolvedValue({ released: true });
  const repeated = await f.coordinator.cancel(command);
  expect(repeated.run.status).toBe("cancelled");
  expect(stopRun).toHaveBeenCalledTimes(2);
  expect(runtime.cancel).toHaveBeenCalledTimes(1);
  expect(runtime.run).not.toHaveBeenCalled();
});

it.each(["reject", "throw"] as const)(
  "still stops resources when runtime cancellation fails via %s",
  async (failure) => {
    const error = new Error("runtime stop unavailable");
    const runtime = {
      run: vi.fn(async function* () {}),
      cancel: vi.fn(() => {
        if (failure === "throw") throw error;
        return Promise.reject(error);
      }),
    };
    const stopRun = vi.fn(async () => ({ released: false }));
    const f = await fixture(`cancel-independent-${failure}`, runtime, undefined, { stopRun });
    const result = await f.coordinator
      .cancel({
        ownerId: f.input.ownerId,
        agentId: f.input.agentId,
        runId: f.input.runId,
        authority: f.authority,
        command: f.input.commands.cancelled,
        reasonCode: "OWNER_REQUESTED",
      })
      .catch((error: unknown) => error);
    expect(stopRun).toHaveBeenCalledWith(f.input.runId, "run_cancelled");
    expect(result).toBeInstanceOf(AggregateError);
    expect((result as AggregateError).errors).toEqual([error]);
    expect((await f.runs.readRun(f.input.runId))?.run.status).toBe("cancelled");
    expect(runtime.run).not.toHaveBeenCalled();
  },
);

it("starts resource stopping while runtime cancellation is still pending", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runtime = { run: vi.fn(async function* () {}), cancel: vi.fn(() => pending) };
  const stopRun = vi.fn(async () => ({ released: false }));
  const f = await fixture("cancel-independent-pending", runtime, undefined, { stopRun });
  const result = f.coordinator.cancel({
    ownerId: f.input.ownerId,
    agentId: f.input.agentId,
    runId: f.input.runId,
    authority: f.authority,
    command: f.input.commands.cancelled,
    reasonCode: "OWNER_REQUESTED",
  });
  try {
    await vi.waitFor(() => expect(stopRun).toHaveBeenCalledWith(f.input.runId, "run_cancelled"));
    expect((await f.runs.readRun(f.input.runId))?.run.status).toBe("cancelled");
  } finally {
    release();
    await result;
  }
  expect(runtime.run).not.toHaveBeenCalled();
});

it.each([false, true])(
  "still cancels the active Worker when resource stopping fails, retry=%s",
  async (retry) => {
    let ready!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const workers = new ScriptedWorkerRunPort();
    vi.spyOn(workers, "run").mockImplementation(async function* (request) {
      ready();
      await pending;
      yield {
        type: "worker.cancelled",
        workerRunId: request.workerRunId,
        reasonCode: "OWNER_REQUESTED",
        occurredAt: T1,
      };
    });
    const workerError = new Error("worker stop unavailable");
    const cancelWorker = vi.spyOn(workers, "cancel").mockImplementation(async () => {
      if (retry) throw workerError;
      release();
    });
    const runtime = { run: vi.fn(async function* () {}), cancel: vi.fn(async () => {}) };
    const error = new Error("resource stop unavailable");
    const stopRun = vi.fn(async (): Promise<{ released: boolean }> => {
      throw error;
    });
    const f = await fixture("cancel-independent-worker", runtime, workers, { stopRun });
    const request = {
      workerRunId: "independent-worker",
      idempotencyKey: "independent-worker-command",
      ownerId: f.input.ownerId,
      agentId: f.input.agentId,
      parentRunId: f.run.id,
      taskRef: "worker-task",
      selectedModelRef: "model-worker-fixture",
      allowedModelRefs: ["model-worker-fixture"],
      outputSchema: { type: "object" },
      delegatedContextRefs: [f.input.context.trigger.payloadRef],
      capabilityHandleRefs: [],
      secretRefs: [],
      dataClassification: "private" as const,
      budget: { maxDurationMs: 1000, maxCostMicros: 1000, maxProgressEvents: 2 },
      deadlineAt: T2,
    };
    const execution = f.coordinator
      .execute({ ...f.input, workers: [{ request }] })
      .catch((error: unknown) => error);
    try {
      await started;
      const result = await f.coordinator
        .cancel({
          ownerId: f.input.ownerId,
          agentId: f.input.agentId,
          runId: f.input.runId,
          authority: f.authority,
          command: f.input.commands.cancelled,
          reasonCode: "OWNER_REQUESTED",
        })
        .catch((error: unknown) => error);
      expect(cancelWorker).toHaveBeenCalledWith(request.workerRunId, "OWNER_REQUESTED");
      expect(result).toBeInstanceOf(AggregateError);
      expect((result as AggregateError).errors).toEqual(retry ? [error, workerError] : [error]);
      expect((await f.runs.readRun(f.input.runId))?.run.status).toBe("cancelled");
      if (retry) {
        stopRun.mockImplementation(async () => ({ released: true }));
        cancelWorker.mockImplementation(async () => {
          release();
        });
        await f.coordinator.cancel({
          ownerId: f.input.ownerId,
          agentId: f.input.agentId,
          runId: f.input.runId,
          authority: f.authority,
          command: f.input.commands.cancelled,
          reasonCode: "OWNER_REQUESTED",
        });
        expect(cancelWorker).toHaveBeenCalledTimes(2);
      }
    } finally {
      release();
      await execution;
    }
    expect(runtime.run).not.toHaveBeenCalled();
  },
);

it("retries a failed cancellation of a still-active runtime on a repeated Stop", async () => {
  const suffix = "cancel-runtime-retry";
  let ready!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runtime: AgentRuntimePort = {
    async *run(request) {
      ready();
      await pending;
      yield {
        type: "runtime.cancelled",
        runId: request.runId,
        reasonCode: "OWNER_REQUESTED",
        occurredAt: T1,
      };
    },
    cancel: vi.fn(async () => {
      throw new Error("runtime stop unavailable");
    }),
  };
  const stopRun = vi.fn(async () => ({ released: false }));
  const f = await fixture(suffix, runtime, undefined, { stopRun });
  const command = {
    ownerId: f.input.ownerId,
    agentId: f.input.agentId,
    runId: f.input.runId,
    authority: f.authority,
    command: f.input.commands.cancelled,
    reasonCode: "OWNER_REQUESTED",
  };
  const execution = f.coordinator.execute(f.input);
  try {
    await started;
    await expect(f.coordinator.cancel(command)).rejects.toBeInstanceOf(AggregateError);
    vi.mocked(runtime.cancel).mockImplementation(async () => {
      release();
    });
    expect((await f.coordinator.cancel(command)).run.status).toBe("cancelled");
    expect(runtime.cancel).toHaveBeenCalledTimes(2);
  } finally {
    release();
    await execution;
  }
});

it("records synchronous resource stop failures during execution interruption", async () => {
  let ready!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runtime: AgentRuntimePort = {
    async *run(request) {
      ready();
      await pending;
      yield {
        type: "runtime.cancelled",
        runId: request.runId,
        reasonCode: "AUTHORITY_LOST",
        occurredAt: T1,
      };
    },
    cancel: vi.fn(async () => {
      release();
    }),
  };
  const error = new Error("resource stop unavailable");
  const stopRun = vi.fn(() => {
    throw error;
  });
  const f = await fixture("interrupt-independent-resource", runtime, undefined, { stopRun });
  const execution = f.coordinator.execute(f.input);
  const ended = expect(execution).rejects.toMatchObject({ reasonCode: "AUTHORITY_LOST" });
  try {
    await started;
    const result = await f.coordinator.interruptExecution({
      runId: f.input.runId,
      executionLeaseId: f.input.executionLease.executionLeaseId,
      reasonCode: "AUTHORITY_LOST",
    });
    expect(result).toMatchObject({
      runtimeCancellationAttempted: true,
      failures: [{ target: "resource", error }],
    });
    expect(runtime.cancel).toHaveBeenCalledOnce();
  } finally {
    release();
    await ended;
  }
});

it.each(["runtime", "resource"] as const)(
  "bounds a pending %s cancellation without pretending cleanup finished",
  async (target) => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runtime = {
      run: vi.fn(async function* () {}),
      cancel: vi.fn(() => (target === "runtime" ? pending : Promise.resolve())),
    };
    const stopRun = vi.fn(async () => {
      if (target === "resource") await pending;
      return { released: false };
    });
    const f = await fixture(`cancel-timeout-${target}`, runtime, undefined, { stopRun });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const result = f.coordinator
      .cancel({
        ownerId: f.input.ownerId,
        agentId: f.input.agentId,
        runId: f.input.runId,
        authority: f.authority,
        command: f.input.commands.cancelled,
        reasonCode: "OWNER_REQUESTED",
      })
      .then(
        (value) => {
          settled = true;
          return value;
        },
        (error) => {
          settled = true;
          return error;
        },
      );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(runtime.cancel).toHaveBeenCalledOnce();
      expect(stopRun).toHaveBeenCalledOnce();
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(30_001);
      expect(settled).toBe(true);
      expect(await result).toMatchObject({ errors: [new Error("RUN_CLEANUP_TIMEOUT")] });
      expect((await f.runs.readRun(f.input.runId))?.run.status).toBe("cancelled");
      expect(runtime.run).not.toHaveBeenCalled();
    } finally {
      release();
      await result;
      vi.useRealTimers();
    }
  },
);

it("bounds execution interruption when the runtime stop never responds", async () => {
  let ready!: () => void, release!: () => void, finishStop!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stopped = new Promise<void>((resolve) => {
    finishStop = resolve;
  });
  const runtime: AgentRuntimePort = {
    async *run(request) {
      ready();
      await pending;
      yield {
        type: "runtime.cancelled",
        runId: request.runId,
        reasonCode: "AUTHORITY_LOST",
        occurredAt: T1,
      };
    },
    cancel: vi.fn(() => stopped),
  };
  const stopRun = vi.fn(async () => ({ released: false }));
  const f = await fixture("interrupt-runtime-timeout", runtime, undefined, { stopRun });
  const execution = f.coordinator.execute(f.input);
  const ended = expect(execution).rejects.toMatchObject({ reasonCode: "AUTHORITY_LOST" });
  await started;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let settled = false;
  const result = f.coordinator
    .interruptExecution({
      runId: f.input.runId,
      executionLeaseId: f.input.executionLease.executionLeaseId,
      reasonCode: "AUTHORITY_LOST",
    })
    .then((value) => {
      settled = true;
      return value;
    });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(stopRun).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(30_001);
    expect(settled).toBe(true);
    expect(await result).toMatchObject({
      failures: [{ target: "runtime", error: new Error("RUN_CLEANUP_TIMEOUT") }],
    });
  } finally {
    finishStop();
    release();
    await result;
    await ended;
    vi.useRealTimers();
  }
});

it.each(["pending", "rejected"] as const)(
  "preserves completed output and enters reconciliation when resource cleanup is %s",
  async (failure) => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runtime = {
      run: vi.fn(async function* (request: RuntimeRequest) {
        yield {
          type: "runtime.completed" as const,
          runId: request.runId,
          output: { kind: "assistant-answer" as const, contentRef: "completed-answer" },
          occurredAt: T1,
        };
      }),
      cancel: vi.fn(async () => {}),
    };
    const stopRun = vi.fn(async () => {
      if (failure === "rejected") throw new Error("resource transport unavailable");
      await pending;
      return { released: false };
    });
    const f = await fixture(`completion-cleanup-${failure}`, runtime, undefined, { stopRun });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const result = f.coordinator.execute(f.input).then(
      (value) => {
        settled = true;
        return value;
      },
      (error) => {
        settled = true;
        return error;
      },
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(stopRun).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(30_001);
      expect(settled).toBe(true);
      expect(await result).toMatchObject({
        run: { run: { status: "reconciling_external_result" } },
        checkpoint: {
          diagnosticCode: "RUN_RESOURCE_CLEANUP_UNCONFIRMED",
          output: { contentRef: "completed-answer" },
        },
      });
      expect(
        (await f.adapters.trace.readRun(f.run.id, 0, 30)).map(({ eventType }) => eventType),
      ).toContain("runtime.resource_cleanup_unconfirmed");
      release();
      await vi.advanceTimersByTimeAsync(0);
      const resumed = await f.coordinator.execute(f.input);
      expect(resumed.run.run.status).toBe("reconciling_external_result");
      expect(runtime.run).toHaveBeenCalledOnce();
    } finally {
      release();
      await result;
      vi.useRealTimers();
    }
  },
);

it("delivers the stored completion after resource cleanup without rerunning expired work", async () => {
  const runtime = {
    run: vi.fn(async function* (request: RuntimeRequest) {
      yield {
        type: "runtime.completed" as const,
        runId: request.runId,
        output: { kind: "assistant-answer" as const, contentRef: "completed-answer" },
        occurredAt: T1,
      };
    }),
    cancel: vi.fn(async () => {}),
  };
  const stopRun = vi.fn(async () => ({ released: false }));
  const f = await fixture("recover-completed", runtime, undefined, { stopRun });
  const input = { ...f.input, executionDeadlineAt: T1 };
  expect((await f.coordinator.execute(input)).run.run.status).toBe("reconciling_external_result");
  f.clock.set(T2);
  stopRun.mockResolvedValue({ released: true });
  const recovered = await f.coordinator.recoverCompleted(input);
  expect(recovered.run.run.status).toBe("completed");
  expect(recovered.checkpoint.output).toEqual({
    kind: "assistant-answer",
    contentRef: "completed-answer",
  });
  expect((await f.coordinator.recoverCompleted(input)).run.run.status).toBe("completed");
  expect(runtime.run).toHaveBeenCalledOnce();
  expect(stopRun).toHaveBeenCalledOnce();
});

it.each(["missing-output", "unknown-result", "failed-runtime"] as const)(
  "refuses completion recovery for %s without another runtime call",
  async (failure) => {
    const runtime = {
      run: vi.fn(async function* (request: RuntimeRequest) {
        yield {
          type: "runtime.completed" as const,
          runId: request.runId,
          output: { kind: "assistant-answer" as const, contentRef: "completed-answer" },
          occurredAt: T1,
        };
      }),
      cancel: vi.fn(async () => {}),
    };
    const f = await fixture(`recovery-${failure}`, runtime, undefined, {
      stopRun: async () => ({ released: false }),
    });
    await f.coordinator.execute(f.input);
    const current = await f.adapters.runCheckpoints.read(f.run.id);
    if (!current) throw new Error("missing checkpoint");
    await f.adapters.runCheckpoints.compareAndSet({
      runId: f.run.id,
      expectedRevision: current.revision,
      checkpoint: {
        ...current.checkpoint,
        ...(failure === "missing-output" ? { output: null } : {}),
        ...(failure === "unknown-result" ? { diagnosticCode: "RUNTIME_RESULT_UNKNOWN" } : {}),
        ...(failure === "failed-runtime" ? { terminalStatus: "failed" as const } : {}),
      },
    });
    await expect(f.coordinator.recoverCompleted(f.input)).rejects.toThrow(
      "RUN_COMPLETION_RECOVERY_NOT_ELIGIBLE",
    );
    expect((await f.runs.readRun(f.run.id))?.run.status).toBe("reconciling_external_result");
    expect(runtime.run).toHaveBeenCalledOnce();
  },
);

describe("a failed turn is retried once, from the conversation its failure still allows", () => {
  function scripted(passes: readonly RuntimeEvent[][]) {
    const requests: RuntimeRequest[] = [];
    const runtime: AgentRuntimePort = {
      async *run(request) {
        requests.push(request);
        for (const event of passes[requests.length - 1] ?? []) yield event;
      },
      async cancel() {},
    };
    return { requests, runtime };
  }
  const failed = (
    runId: ReturnType<typeof createRunId>,
    errorCode: string,
    cause: { readonly causeCode?: string; readonly modelCalls?: number } = {},
  ): RuntimeEvent => ({
    type: "runtime.failed",
    runId,
    errorCode,
    ...cause,
    occurredAt: T1,
  });

  it.each([
    ["PI_MODEL_ERROR", "PROVIDER_STATUS_400", "previous_round"],
    ["PI_CONTEXT_WINDOW_EXHAUSTED", undefined, "previous_round"],
    ["PI_RUNTIME_ERROR", "PI_HISTORY_MESSAGE_INVALID", "previous_round"],
    ["PI_MODEL_ERROR", "PROVIDER_STATUS_404", undefined],
    ["PI_MODEL_ERROR", undefined, undefined],
    ["PI_MODEL_RATE_LIMITED", "PROVIDER_STATUS_429", undefined],
    ["PI_FINAL_ANSWER_EMPTY", undefined, undefined],
  ])("[ADR-0405] retries %s (%s) from: %s", async (errorCode, causeCode, historyFallback) => {
    const suffix = `history-retry-${errorCode}-${causeCode}`.toLowerCase().replaceAll("_", "-");
    const runId = createRunId(`run-${suffix}`);
    const { requests, runtime } = scripted([
      [
        { type: "runtime.model_started", runId, occurredAt: T0 },
        failed(runId, errorCode, { ...(causeCode ? { causeCode } : {}), modelCalls: 1 }),
      ],
      [
        { type: "runtime.model_started", runId, occurredAt: T1 },
        {
          type: "runtime.completed",
          runId,
          occurredAt: T2,
          output: { kind: "assistant-answer", contentRef: "answer-after-retry" },
        },
      ],
    ]);
    const setup = await fixture(suffix, runtime);
    const result = await setup.coordinator.execute(setup.input);
    expect(result.run.run.status).toBe("completed");
    expect(requests).toHaveLength(2);
    expect(requests[0]?.historyFallback).toBeUndefined();
    expect(requests[1]?.historyFallback).toBe(historyFallback);
    expect(requests[1]?.modelCallsBefore).toBe(1);
    expect(requests[1]?.contextEnvelopeRef).toBe(requests[0]?.contextEnvelopeRef);
  });

  it("fails with the second reason when the retry also fails, and tries only once more", async () => {
    const suffix = "history-retry-fails";
    const runId = createRunId(`run-${suffix}`);
    const { requests, runtime } = scripted([
      [failed(runId, "PI_MODEL_ERROR")],
      [failed(runId, "PI_MODEL_UNAVAILABLE")],
      [failed(runId, "PI_MODEL_ERROR")],
    ]);
    const setup = await fixture(suffix, runtime);
    const result = await setup.coordinator.execute(setup.input);
    expect(result.run.run.status).toBe("failed");
    expect(result.checkpoint.diagnosticCode).toBe("PI_MODEL_UNAVAILABLE");
    expect(requests).toHaveLength(2);
    await setup.coordinator.execute(setup.input);
    expect(requests).toHaveLength(2);
  });

  it("does not retry a pass that already started a tool, so no action runs twice", async () => {
    const suffix = "history-retry-after-tool";
    const runId = createRunId(`run-${suffix}`);
    const { requests, runtime } = scripted([
      [
        {
          type: "runtime.tool_intent",
          runId,
          capabilityRef: "send-mail",
          toolCallId: "call-send-mail",
          toolName: "send_mail",
          occurredAt: T0,
        },
        failed(runId, "PI_MODEL_ERROR"),
      ],
      [
        {
          type: "runtime.completed",
          runId,
          occurredAt: T2,
          output: { kind: "assistant-answer", contentRef: "should-not-run" },
        },
      ],
    ]);
    const setup = await fixture(suffix, runtime);
    const result = await setup.coordinator.execute(setup.input);
    expect(result.run.run.status).toBe("failed");
    expect(requests).toHaveLength(1);
  });

  it.each([
    "PI_MODEL_QUOTA_EXCEEDED",
    "PI_MODEL_KEY_REJECTED",
    "PI_MODEL_REFUSED",
    "PI_MODEL_GONE",
  ])("[ADR-0405] does not retry %s, because asking again cannot help", async (errorCode) => {
    const suffix = `no-retry-${errorCode}`.toLowerCase().replaceAll("_", "-");
    const runId = createRunId(`run-${suffix}`);
    const { requests, runtime } = scripted([[failed(runId, errorCode)]]);
    const setup = await fixture(suffix, runtime);
    const result = await setup.coordinator.execute(setup.input);
    expect(result.run.run.status).toBe("failed");
    expect(result.checkpoint.diagnosticCode).toBe(errorCode);
    expect(requests).toHaveLength(1);
  });

  it("does not retry a turn that was stopped", async () => {
    const suffix = "history-retry-cancelled";
    const runId = createRunId(`run-${suffix}`);
    const { requests, runtime } = scripted([
      [{ type: "runtime.cancelled", runId, reasonCode: "PI_ABORTED", occurredAt: T1 }],
    ]);
    const setup = await fixture(suffix, runtime);
    const result = await setup.coordinator.execute(setup.input);
    expect(result.run.run.status).toBe("cancelled");
    expect(requests).toHaveLength(1);
  });
});

describe("[ADR-0351] a stopping service hands its Runs over at a step boundary", () => {
  function handoverRuntime(runId: ReturnType<typeof createRunId>, answersWithoutTool = false) {
    const requests: RuntimeRequest[] = [];
    let pauseRequested = false;
    let reachBoundary: () => void = () => {};
    const boundary = new Promise<void>((resolve) => {
      reachBoundary = resolve;
    });
    const runtime: AgentRuntimePort = {
      pauseForHandover() {
        pauseRequested = true;
      },
      async *run(request) {
        requests.push(request);
        if (request.continuationRef === undefined) {
          yield {
            type: "runtime.model_started",
            runId,
            occurredAt: T1,
            requestedModel: "model-primary",
          } as RuntimeEvent;
          await boundary;
          if (pauseRequested && !answersWithoutTool) {
            yield {
              type: "runtime.handover_paused",
              runId,
              continuationRef: "continuation-before-tool",
              toolCallId: "call-next-step",
              occurredAt: T1,
            };
            return;
          }
        }
        yield {
          type: "runtime.completed",
          runId,
          occurredAt: T2,
          output: { kind: "assistant-answer", contentRef: "final-after-handover" },
        };
      },
      async cancel() {},
    };
    return { runtime, requests, reachBoundary };
  }

  it("pauses before the next tool and lets the next service continue from that point", async () => {
    const suffix = "handover-pause";
    const runId = createRunId(`run-${suffix}`);
    const scripted = handoverRuntime(runId);
    const setup = await fixture(suffix, scripted.runtime);
    const running = setup.coordinator.execute(setup.input);
    const outcome = running.then(
      () => "settled",
      (error: unknown) => error,
    );
    await vi.waitFor(() => expect(scripted.requests).toHaveLength(1));
    const handover = setup.coordinator.pauseAllForHandover(5_000);
    scripted.reachBoundary();
    await expect(handover).resolves.toEqual({ paused: 1, unsettled: 0 });
    await setup.coordinator.interruptAllExecutions("SERVICE_STOPPING");
    expect(await outcome).toBeInstanceOf(RunHandoverPausedError);

    const paused = await setup.adapters.runCheckpoints.read(runId);
    expect(paused?.checkpoint.phase).toBe("runtime_running");
    expect(activeHandoverPause(paused?.checkpoint)?.continuationRef).toBe(
      "continuation-before-tool",
    );
    expect((await setup.runs.readRun(runId))?.run.status).toBe("running");

    const nextService = new RunCoordinator({
      clock: setup.clock,
      runs: setup.runs,
      checkpoints: setup.adapters.runCheckpoints,
      context: setup.context,
      runtime: scripted.runtime,
      workers: new ScriptedWorkerRunPort(),
      trace: setup.trace,
    });
    const resumed = await nextService.execute(setup.input);
    expect(resumed.run.run.status).toBe("completed");
    expect(resumed.checkpoint.diagnosticCode).not.toBe("RUNTIME_ATTEMPT_INTERRUPTED");
    expect(scripted.requests.map((request) => request.continuationRef)).toEqual([
      undefined,
      "continuation-before-tool",
    ]);
    expect(resumed.checkpoint.handoverPause).toBeUndefined();
  });

  it("does not resume from a pause once the Run has moved past it", async () => {
    const suffix = "handover-stale";
    const runId = createRunId(`run-${suffix}`);
    const scripted = handoverRuntime(runId);
    const setup = await fixture(suffix, scripted.runtime);
    const running = setup.coordinator.execute(setup.input).catch((error: unknown) => error);
    await vi.waitFor(() => expect(scripted.requests).toHaveLength(1));
    const handover = setup.coordinator.pauseAllForHandover(5_000);
    scripted.reachBoundary();
    await handover;
    await setup.coordinator.interruptAllExecutions("SERVICE_STOPPING");
    await running;
    const paused = await setup.adapters.runCheckpoints.read(runId);
    if (!paused) throw new Error("checkpoint missing");
    await setup.adapters.runCheckpoints.compareAndSet({
      runId,
      expectedRevision: paused.revision,
      checkpoint: { ...paused.checkpoint, lastTraceEventId: null },
      executionLease: setup.input.executionLease,
    });

    const nextService = new RunCoordinator({
      clock: setup.clock,
      runs: setup.runs,
      checkpoints: setup.adapters.runCheckpoints,
      context: setup.context,
      runtime: scripted.runtime,
      workers: new ScriptedWorkerRunPort(),
      trace: setup.trace,
    });
    const result = await nextService.execute(setup.input);
    expect(result.run.run.status).toBe("reconciling_external_result");
    expect(result.checkpoint.diagnosticCode).toBe("RUNTIME_ATTEMPT_INTERRUPTED");
    expect(scripted.requests).toHaveLength(1);
  });

  it("waits no longer than the limit for a Run that never reaches a step boundary", async () => {
    const suffix = "handover-limit";
    const runId = createRunId(`run-${suffix}`);
    const scripted = handoverRuntime(runId);
    const setup = await fixture(suffix, scripted.runtime);
    const running = setup.coordinator.execute(setup.input).catch((error: unknown) => error);
    await vi.waitFor(() => expect(scripted.requests).toHaveLength(1));
    await expect(setup.coordinator.pauseAllForHandover(20)).resolves.toEqual({
      paused: 0,
      unsettled: 1,
    });
    await setup.coordinator.interruptAllExecutions("SERVICE_STOPPING");
    scripted.reachBoundary();
    expect(await running).toBeInstanceOf(Error);
    expect(await running).not.toBeInstanceOf(RunHandoverPausedError);
  });

  it("returns as soon as a Run that is writing its answer finishes it", async () => {
    const suffix = "handover-finish";
    const runId = createRunId(`run-${suffix}`);
    const scripted = handoverRuntime(runId, true);
    const setup = await fixture(suffix, scripted.runtime);
    const running = setup.coordinator.execute(setup.input);
    await vi.waitFor(() => expect(scripted.requests).toHaveLength(1));
    const handover = setup.coordinator.pauseAllForHandover(60_000);
    scripted.reachBoundary();
    await expect(handover).resolves.toEqual({ paused: 0, unsettled: 0 });
    await expect(running).resolves.toEqual(
      expect.objectContaining({
        run: expect.objectContaining({
          run: expect.objectContaining({ status: "completed" }),
        }),
      }),
    );
  });
});
