import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type CoordinatedRunResult,
  claimFromRunExecutionLease,
  type ExecuteCoordinatedRunInput,
  ThreadCommandService,
} from "@himawari-agent/application";
import {
  createAgentId,
  createDeploymentId,
  createIdempotencyKey,
  createOwnerId,
  createSessionId,
  type RunId,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { ManualClock } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionAuthorityLifecycle } from "../../apps/agent-service/src/production-authority-lifecycle.js";
import type { BackgroundCommandResult } from "../../apps/agent-service/src/production-background-commands.js";
import { ProductionBackgroundRuns } from "../../apps/agent-service/src/production-background-runs.js";
import { FailureIsolation } from "../../apps/agent-service/src/production-failure-isolation.js";
import { ProductionRunDispatchLoop } from "../../apps/agent-service/src/production-run-dispatch-loop.js";
import { ProductionRunDispatcher } from "../../apps/agent-service/src/production-run-dispatcher.js";
import { createProductionRunReconciler } from "../../apps/agent-service/src/production-run-reconciler.js";
import { fixedRunRoom } from "../../apps/agent-service/test/fixed-run-room.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-stall");
const AGENT_ID = createAgentId("agent-stall");
const DEPLOYMENT_ID = createDeploymentId("deployment-stall");
const PAYLOAD_REF = "payload-stall";
const LEASE_MS = 30_000;
const NEVER_DURING_THE_TEST_MS = LEASE_MS - 1;

const COMMAND_REF = "background-command:stall";

type Ending = "answers" | "answers and leaves a command running";
type Outlived = "the job's lease" | "every lease";

const roots: string[] = [];
const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function until(what: string, condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2500;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Still waiting for: ${what}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

async function service(options: {
  readonly outlived: Outlived;
  readonly renewEveryMs: number;
  readonly scanEveryMs?: number;
  readonly ending?: Ending;
}) {
  const clock = new ManualClock("2026-12-24T00:00:00.000Z");
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-stall-"));
  roots.push(stateRoot);
  await mkdir(path.join(stateRoot, "data"));
  const databasePath = path.join(stateRoot, "data", "product.sqlite");
  await copyMigratedDatabase(databasePath);
  const database = openQualifiedDatabase(databasePath);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT_ID, OWNER_ID);
  database
    .prepare(`INSERT INTO deployments
      (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
      VALUES (?, ?, ?, 0, 'active', 1, 1)`)
    .run(DEPLOYMENT_ID, OWNER_ID, AGENT_ID);
  database
    .prepare(`INSERT INTO payloads
      (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, content_type, lifecycle_state, created_at)
      VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', 'sha256:fixture', 'text/plain', 'active', ?)`)
    .run(PAYLOAD_REF, OWNER_ID, AGENT_ID, clock.now());
  database.close();

  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath,
    minimumFreeBytes: 0,
    now: () => clock.now(),
  });
  cleanups.push(() => repository.close());
  const takeAuthority = async () => {
    const authority = new ProductionAuthorityLifecycle({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      deploymentId: DEPLOYMENT_ID,
      deployment: repository.deploymentAuthorityPort(),
      leases: repository.authorityLeasePort(clock),
      clock,
      leaseDurationMs: options.outlived === "every lease" ? LEASE_MS : 2 * LEASE_MS,
    });
    await authority.start();
    return authority;
  };
  const authority = await takeAuthority();
  const fence = authority.authorityFence();
  const held = authority.authorityLease();
  const dispatch = repository.runDispatch(OWNER_ID, AGENT_ID, fence, held, "service-stall");
  const commands = new ThreadCommandService({
    repository: repository.threadRepository(),
    clock,
    authority: () => fence,
  });

  const started: ExecuteCoordinatedRunInput[] = [];
  let renewalsMayRun = Promise.resolve();
  let scanAnswer: { readonly read: () => void; readonly mayArrive: Promise<void> } | undefined;
  const interrupted: string[] = [];
  const refused: string[] = [];
  const finish = new Map<string, () => void>();
  const isolation = new FailureIsolation({
    sharedResourcesHealthy: () => authority.assertActive(),
    maximumFailures: 20,
    windowMs: 60_000,
    nowMs: () => Date.parse(clock.now()),
  });
  cleanups.push(async () => isolation.stop());
  const lifecycle = repository.runLifecycle(OWNER_ID, AGENT_ID, fence);
  const command = async (input: ExecuteCoordinatedRunInput, name: string) => {
    const stored = await lifecycle.readRun(input.runId);
    if (!stored) throw new Error("The Run is missing");
    return {
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      runId: input.runId,
      expectedRevision: stored.revision,
      idempotencyKey: createIdempotencyKey(`${name}:${input.runId}`),
      commandFingerprint: `${name}:${input.runId}`,
      payloadRef: PAYLOAD_REF,
      authority: held,
      executionLease: input.executionLease,
    };
  };
  const move = async (
    input: ExecuteCoordinatedRunInput,
    nextStatus: "building_context" | "running",
  ) => lifecycle.transitionRun({ ...(await command(input, nextStatus)), nextStatus });
  const answer = async (input: ExecuteCoordinatedRunInput) =>
    lifecycle.completeRun({
      ...(await command(input, "completed")),
      output: { kind: "assistant-answer", contentRef: PAYLOAD_REF },
      dataClassification: "private",
      ...(options.ending === "answers and leaves a command running"
        ? {
            background: {
              holds: [
                {
                  taskRef: COMMAND_REF,
                  startedAt: clock.now(),
                  deadlineAt: new Date(Date.parse(clock.now()) + 3_600_000).toISOString(),
                },
              ],
            },
          }
        : {}),
    });
  let commandEnded: (results: readonly BackgroundCommandResult[]) => void = () => {};
  const commandResults = new Promise<readonly BackgroundCommandResult[]>((resolve) => {
    commandEnded = resolve;
  });
  const backgroundFailures: string[] = [];
  const endCommand = () =>
    commandEnded([
      {
        taskRef: COMMAND_REF,
        command: "make",
        output: "",
        dataClassification: "private",
        outcome: "completed",
        notice: "done",
        delivered: false,
      },
    ]);
  const background = new ProductionBackgroundRuns({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    commands: {
      held: () => [{ taskRef: COMMAND_REF }],
      settled: () => commandResults,
      leaveRun: () => {},
    } as unknown as ConstructorParameters<typeof ProductionBackgroundRuns>[0]["commands"],
    dispatch,
    runs: lifecycle,
    storeNotice: async ({ ref }) => {
      const writer = openQualifiedDatabase(databasePath);
      try {
        writer
          .prepare(`INSERT INTO payloads
            (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
              content_digest, content_type, lifecycle_state, created_at)
            VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', 'sha256:fixture', 'text/plain', 'active', ?)`)
          .run(ref, OWNER_ID, AGENT_ID, clock.now());
      } finally {
        writer.close();
      }
    },
    authority: () => held,
    assertActive: () => authority.assertActive(),
    clock,
    onFailure: (runId, error) => backgroundFailures.push(`${runId} ${String(error)}`),
    renewalIntervalMs: NEVER_DURING_THE_TEST_MS,
    finishRetryMs: 1,
  });
  const reconciled: string[] = [];
  let ended = 0;
  const reconcilerFor = (consumer: string) =>
    createProductionRunReconciler({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      runs: lifecycle,
      recovery: repository.runReconciliation(OWNER_ID, AGENT_ID, fence, held, consumer),
      clock,
    });
  const reconcile = reconcilerFor("service-stall");
  const dispatcher = new ProductionRunDispatcher({
    authority,
    dispatch: {
      ...dispatch,
      renew: async (input) => {
        await renewalsMayRun;
        return dispatch.renew(input);
      },
      listReconciliationRequired: async (input) => {
        const page = await dispatch.listReconciliationRequired(input);
        if (page.length > 0 && scanAnswer) {
          const { read, mayArrive } = scanAnswer;
          read();
          await mayArrive;
        }
        return page;
      },
    },
    coordinator: {
      execute: async (input) => {
        started.push(input);
        await move(input, "building_context");
        await move(input, "running");
        await repository.runCheckpointStore(OWNER_ID, AGENT_ID, fence).compareAndSet({
          runId: input.runId,
          expectedRevision: null,
          checkpoint: {
            phase: "runtime_running",
            contextRef: null,
            workerResults: {},
            runtimeEventCount: 0,
            lastTraceEventId: null,
            terminalStatus: null,
            output: null,
            diagnosticCode: null,
          },
          executionLease: input.executionLease,
        });
        await new Promise<void>((resolve) => finish.set(input.runId, resolve));
        await answer(input).catch((error: unknown) => {
          refused.push(input.runId);
          throw error;
        });
        return {
          run: { revision: 2, run: { id: input.runId, status: "completed" } },
          checkpoint: { phase: "completed", terminalStatus: "completed" },
          parked: options.ending === "answers and leaves a command running",
        } as unknown as CoordinatedRunResult;
      },
      recoverCompleted: async () => {
        throw new Error("unexpected completion recovery");
      },
      interruptExecution: async ({ runId }) => {
        interrupted.push(runId);
        finish.get(runId)?.();
        return undefined;
      },
    },
    input: async ({ candidate, lease }) =>
      ({
        ownerId: candidate.ownerId,
        agentId: candidate.agentId,
        runId: candidate.runId,
        authority: { leaseId: lease.authorityLeaseId, fencingToken: lease.fencingToken },
        executionLease: claimFromRunExecutionLease(lease),
        context: {},
        runtime: {},
        workers: [],
        delegableCapabilityHandleRefs: [],
        delegableContextRefs: [],
        commands: {},
      }) as unknown as ExecuteCoordinatedRunInput,
    reconcile: async (input) => {
      reconciled.push(`${input.candidate.runId} ${input.reasonCode}`);
      await reconcile(input);
    },
    clock,
    executionLeaseDurationMs: LEASE_MS,
    executionLeaseRenewalIntervalMs: options.renewEveryMs,
    recoveryPageSize: 3,
    room: fixedRunRoom(3),
    background,
    onCapacityFreed: () => {
      ended += 1;
    },
    instanceId: "service-stall",
    isolateFailure: (error, source) => isolation.isolate(error, source),
  });
  const failures: string[] = [];
  const loop = new ProductionRunDispatchLoop({
    dispatcher: {
      pump: () => dispatcher.fill(),
      drain: (timeoutMs) => dispatcher.drain(timeoutMs),
      recover: (limit?: number) => dispatcher.recover(limit),
    },
    fallbackScanIntervalMs: options.scanEveryMs ?? 20,
    onFailure: ({ phase, error }) => failures.push(`${phase} ${String(error)}`),
  });
  cleanups.push(async () => {
    for (const done of finish.values()) done();
    endCommand();
    await loop.stop(5000);
    await background.drain();
    await authority.stop();
  });

  let asked = 0;
  return {
    authority,
    backgroundFailures,
    clock,
    endCommand,
    ended: () => ended,
    failures,
    finish,
    interrupted,
    loop,
    reconciled,
    refused,
    started,
    status: async (runId: RunId) => (await lifecycle.readRun(runId))?.run.status,
    takeAuthority,
    holdRenewals() {
      let resume = () => {};
      renewalsMayRun = new Promise<void>((resolve) => {
        resume = resolve;
      });
      return resume;
    },
    holdScanAnswer() {
      let read = false;
      let arrive = () => {};
      const mayArrive = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      scanAnswer = {
        read: () => {
          read = true;
        },
        mayArrive,
      };
      return { wasRead: () => read, arrive };
    },
    async collectElsewhere(runId: RunId) {
      const abandoned = await repository
        .runDispatch(OWNER_ID, AGENT_ID, fence, held, "another-consumer")
        .listReconciliationRequired({ now: clock.now(), limit: 10 });
      const candidate = abandoned.find((each) => each.runId === runId);
      if (!candidate) throw new Error("The other consumer found nothing to collect");
      await reconcilerFor("another-consumer")({
        candidate,
        reasonCode: "PERSISTED_EXECUTION_RECONCILIATION_REQUIRED",
      });
    },
    async ask(): Promise<RunId> {
      asked += 1;
      const created = await commands.create({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        idempotencyKey: `create-${asked}`,
        resultRef: PAYLOAD_REF,
      });
      const admitted = await commands.admitOwnerMessage({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        threadId: created.thread.id,
        expectedThreadRevision: created.thread.revision,
        sessionId: createSessionId(`session-stall-${asked}`),
        idempotencyKey: `submit-${asked}`,
        contentRef: PAYLOAD_REF,
        sourceProofRef: "proof:owner",
        dataClassification: "private",
        resultRef: PAYLOAD_REF,
      });
      if (!admitted.message.runId) throw new Error("Thread admission did not create a Run");
      return admitted.message.runId;
    },
    stall() {
      clock.set(new Date(Date.parse(clock.now()) + LEASE_MS + 1000).toISOString());
    },
    lease(runId: RunId) {
      const reader = openQualifiedDatabase(databasePath);
      try {
        return reader
          .prepare(
            "SELECT revision, execution_lease_id AS id, expires_at AS expiresAt, released_at AS releasedAt FROM run_execution_leases WHERE run_id = ?",
          )
          .get(runId) as {
          revision: number;
          id: string;
          expiresAt: string;
          releasedAt: string | null;
        };
      } finally {
        reader.close();
      }
    },
  };
}

describe("work that is running when the whole server stops for longer than its lease", () => {
  useSqliteContractExecution("worker");

  it.each(["the job's lease", "every lease"] as const)(
    "[%s] keeps the job when the renewal is the first thing to run after the stall",
    async (outlived) => {
      const himawari = await service({ outlived, renewEveryMs: 20 });
      const runId = await himawari.ask();
      await himawari.loop.start();
      await until("the job to start", () => himawari.finish.has(runId));
      const before = himawari.lease(runId);

      himawari.stall();
      await until("the renewal", () => himawari.lease(runId).expiresAt > himawari.clock.now());
      himawari.finish.get(runId)?.();
      await until("the job to end", () => himawari.lease(runId).releasedAt !== null);

      expect(himawari.interrupted).toEqual([]);
      expect(himawari.reconciled).toEqual([]);
      expect(himawari.failures).toEqual([]);
      expect(himawari.lease(runId)).toMatchObject({ id: before.id, revision: before.revision + 1 });
      expect(himawari.started).toHaveLength(1);
      expect(await himawari.status(runId)).toBe("completed");
    },
  );

  it.each(["the job's lease", "every lease"] as const)(
    "[%s] does not collect its own running job as abandoned when the scan runs before the renewal",
    async (outlived) => {
      const himawari = await service({ outlived, renewEveryMs: NEVER_DURING_THE_TEST_MS });
      const runId = await himawari.ask();
      await himawari.loop.start();
      await until("the job to start", () => himawari.finish.has(runId));

      himawari.stall();
      const next = await himawari.ask();
      himawari.loop.wakeup();
      await until("the next job to start", () => himawari.finish.has(next));
      himawari.finish.get(runId)?.();
      himawari.finish.get(next)?.();
      await until(
        "both jobs to end",
        () => himawari.lease(runId).releasedAt !== null && himawari.lease(next).releasedAt !== null,
      );

      expect(himawari.reconciled).toEqual([]);
      expect(himawari.interrupted).toEqual([]);
      expect(himawari.failures).toEqual([]);
      expect(himawari.loop.state).toBe("running");
      expect(himawari.started.map((input) => input.runId)).toEqual([runId, next]);
      expect(await himawari.status(runId)).toBe("completed");
    },
  );

  it.each(["answers", "answers and leaves a command running"] as const)(
    "does not collect a job that %s while the scan that listed it is still coming back",
    async (ending) => {
      const himawari = await service({
        outlived: "the job's lease",
        renewEveryMs: NEVER_DURING_THE_TEST_MS,
        ending,
      });
      const runId = await himawari.ask();
      await himawari.loop.start();
      await until("the job to start", () => himawari.finish.has(runId));

      const scan = himawari.holdScanAnswer();
      himawari.stall();
      await until("the scan to list the job", scan.wasRead);
      himawari.finish.get(runId)?.();
      await until("the job to end", () => himawari.ended() === 1);
      scan.arrive();
      const next = await himawari.ask();
      himawari.loop.wakeup();
      await until("the next job to start", () => himawari.finish.has(next));

      expect(himawari.reconciled).toEqual([]);
      if (ending === "answers and leaves a command running") {
        expect(await himawari.status(runId)).toBe("running");
        himawari.endCommand();
        await until("the command to end", () => himawari.lease(runId).releasedAt !== null);
      }
      expect(await himawari.status(runId)).toBe("completed");
      expect(himawari.backgroundFailures).toEqual([]);
      expect(himawari.failures).toEqual([]);
    },
  );

  it("records the answer when the job ends before anything has renewed", async () => {
    const himawari = await service({
      outlived: "every lease",
      renewEveryMs: NEVER_DURING_THE_TEST_MS,
      scanEveryMs: NEVER_DURING_THE_TEST_MS,
    });
    const runId = await himawari.ask();
    await himawari.loop.start();
    await until("the job to start", () => himawari.finish.has(runId));

    himawari.stall();
    himawari.finish.get(runId)?.();
    await until("the job to end", () => himawari.lease(runId).releasedAt !== null);

    expect(himawari.refused).toEqual([]);
    expect(await himawari.status(runId)).toBe("completed");
  });

  it("gives the job up when another consumer collected it during the stall, and keeps taking new work", async () => {
    const himawari = await service({ outlived: "the job's lease", renewEveryMs: 20 });
    const runId = await himawari.ask();
    await himawari.loop.start();
    await until("the job to start", () => himawari.finish.has(runId));

    const resume = himawari.holdRenewals();
    himawari.stall();
    await himawari.collectElsewhere(runId);
    const collected = await himawari.status(runId);
    resume();
    await until("the old holder to be interrupted", () => himawari.interrupted.length > 0);
    await until("its late answer to be refused", () => himawari.refused.length > 0);
    const next = await himawari.ask();
    himawari.loop.wakeup();
    await until("the next job to start", () => himawari.finish.has(next));

    expect(himawari.interrupted).toEqual([runId]);
    expect(himawari.refused).toEqual([runId]);
    expect(await himawari.status(runId)).toBe(collected);
    expect(himawari.started.map((input) => input.runId)).toEqual([runId, next]);
    expect(himawari.failures).toEqual([]);
    expect(himawari.loop.state).toBe("running");
  });

  it("stops the whole service when another service took over during the stall", async () => {
    const himawari = await service({
      outlived: "every lease",
      renewEveryMs: NEVER_DURING_THE_TEST_MS,
      scanEveryMs: NEVER_DURING_THE_TEST_MS,
    });
    const runId = await himawari.ask();
    await himawari.loop.start();
    await until("the job to start", () => himawari.finish.has(runId));

    himawari.stall();
    const successor = await himawari.takeAuthority();
    himawari.finish.get(runId)?.();
    await until("its late answer to be refused", () => himawari.refused.length > 0);
    himawari.loop.wakeup();
    await until("the old service to stop", () => himawari.loop.state === "failed");

    expect(himawari.authority.state).toBe("lost");
    await expect(successor.assertActive()).resolves.toBeUndefined();
    expect(await himawari.status(runId)).toBe("running");
    expect(himawari.started).toHaveLength(1);
  });
});
