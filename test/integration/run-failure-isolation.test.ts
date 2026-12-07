import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ApplicationPortError,
  PORT_ERROR_CODES,
  ThreadCommandService,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createSessionId,
  type ProductAuthorityFence,
  type RunId,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import {
  createReferenceAdapterSet,
  ManualClock,
  ScriptedWorkerRunPort,
  testModelEgress,
} from "@himawari-agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FailureIsolation } from "../../apps/agent-service/src/production-failure-isolation.ts";
import { createProductionRunComposition } from "../../apps/agent-service/src/production-run-composition.ts";
import { createFauxModelFixture } from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

const ownerId = createOwnerId("owner-failure-isolation");
const agentId = createAgentId("agent-failure-isolation");
const deploymentId = createDeploymentId("deployment-failure-isolation");
const authority: ProductAuthorityFence = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId: createAuthorityLeaseId("lease-failure-isolation"), fencingToken: 1 };
const RUN_MS = 300_000;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function duplicateSnapshotWrite(): Error {
  return new ApplicationPortError(
    PORT_ERROR_CODES.DUPLICATE,
    "Payload memory-snapshot:run already exists",
  );
}

async function service(options: {
  readonly sharedResourcesHealthy?: () => Promise<void>;
  readonly maximumFailures?: number;
  readonly policyFailures: number;
}) {
  const clock = new ManualClock("2026-12-06T00:00:00.000Z");
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-failure-isolation-"));
  cleanups.push(() => rm(stateRoot, { recursive: true, force: true }));
  await mkdir(path.join(stateRoot, "data"));
  const databasePath = path.join(stateRoot, "data", "product.sqlite");
  await copyMigratedDatabase(databasePath);
  const database = openQualifiedDatabase(databasePath);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  database
    .prepare(`INSERT INTO deployments
    (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
    VALUES (?, ?, ?, 0, 'active', 1, 1)`)
    .run(deploymentId, ownerId, agentId);
  database
    .prepare(`INSERT INTO authority_leases
    (id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token, acquired_at, expires_at)
    VALUES (?, ?, ?, ?, 'holder-failure-isolation', 1, 1, ?, '2026-12-07T00:00:00.000Z')`)
    .run(lease.leaseId, ownerId, agentId, deploymentId, clock.now());
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath,
    minimumFreeBytes: 0,
    now: () => clock.now(),
  });
  cleanups.push(() => repository.close());
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({
      "isolation-key@v1": new Uint8Array(32).fill(23),
    }),
    activeKey: { keyRef: "isolation-key", kekVersion: "v1", dekVersion: "v1" },
  });
  const payloads = repository.payloadStore(ownerId, agentId);
  for (const ref of ["isolation-prompt", "isolation-system"]) {
    await payloads.put(
      await protector.protect({
        ownerId,
        agentId,
        ref,
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: Buffer.from("请用工具。"),
        createdAt: clock.now(),
      }),
    );
  }
  const commands = new ThreadCommandService({
    repository: repository.threadRepository(),
    clock,
    authority: () => authority,
  });
  const adapters = createReferenceAdapterSet({ clock });
  const model = await createFauxModelFixture("好的。");
  let policyCalls = 0;
  const failure = vi.fn();
  const isolated = vi.fn();
  const isolation = new FailureIsolation({
    sharedResourcesHealthy:
      options.sharedResourcesHealthy ??
      (async () => {
        await repository.deploymentAuthorityPort().assertCurrent(authority);
      }),
    maximumFailures: options.maximumFailures ?? 2,
    windowMs: RUN_MS,
    nowMs: () => Date.parse(clock.now()),
    onIsolated: isolated,
  });
  cleanups.push(async () => isolation.stop());
  const composed = createProductionRunComposition({
    egress: testModelEgress(),
    configuration: {
      ownerId,
      agentId,
      concurrency: { totalRuns: 1, foregroundReserved: 1, perCategory: {} },
      deadlines: { runMs: RUN_MS, workerRequestMs: 10_000, providerRequestMs: 10_000 },
    },
    repository,
    authority: {
      authorityFence: () => authority,
      authorityLease: () => lease,
      assertActive: async () => {
        await repository.deploymentAuthorityPort().assertCurrent(authority);
      },
      isAccepting: () => true,
    },
    models: model.models,
    modelRegistry: [model.descriptor],
    protector,
    memory: adapters.memory,
    tools: {
      listAuthorized: async () => [],
      preflight: async () => ({
        allowed: false,
        permissionDecisionRef: "test-policy",
        reasonCode: "test",
      }),
      execute: async () => {
        throw new Error("ISOLATION_TOOL_UNEXPECTED");
      },
    },
    workers: new ScriptedWorkerRunPort(),
    policy: async () => {
      policyCalls += 1;
      if (policyCalls <= options.policyFailures) throw duplicateSnapshotWrite();
      return {
        modelRef: model.descriptor.ref,
        systemInstructionRef: "isolation-system",
        policyVersion: "isolation-policy",
        policies: [],
        capabilities: [],
        capabilityHandleRefs: [],
        memoryLimit: 5,
      };
    },
    clock,
    ids: adapters.ids,
    instanceId: "failure-isolation",
    cwd: stateRoot,
    agentDir: path.join(stateRoot, "pi-agent"),
    onFailure: failure,
    isolateFailure: (error, source) => isolation.isolate(error, source),
  });
  cleanups.push(async () => {
    await composed.loop.stop(1000).catch(() => undefined);
  });
  let index = 0;
  const ownerMessage = async (): Promise<RunId> => {
    index += 1;
    const created = await commands.create({
      ownerId,
      agentId,
      idempotencyKey: `isolation-thread-${index}`,
      resultRef: "isolation-prompt",
    });
    const admitted = await commands.admitOwnerMessage({
      ownerId,
      agentId,
      threadId: created.thread.id,
      expectedThreadRevision: created.thread.revision,
      sessionId: createSessionId(`isolation-session-${index}`),
      idempotencyKey: `isolation-message-${index}`,
      contentRef: "isolation-prompt",
      sourceProofRef: "owner:isolation",
      dataClassification: "private",
      resultRef: "isolation-prompt",
    });
    if (!admitted.message.runId) throw new Error("ISOLATION_RUN_MISSING");
    return admitted.message.runId;
  };
  const runs = repository.runLifecycle(ownerId, agentId, authority);
  const checkpoints = repository.runCheckpointStore(ownerId, agentId, authority);
  const status = async (runId: RunId) => (await runs.readRun(runId))?.run.status;
  const diagnostic = async (runId: RunId) =>
    (await checkpoints.read(runId))?.checkpoint.diagnosticCode;
  return {
    composed,
    ownerMessage,
    status,
    diagnostic,
    failure,
    isolated,
    clock,
  };
}

describe("one Run failing does not stop the service", () => {
  it("isolates a snapshot write the service has never seen fail and keeps answering the next message", async () => {
    const f = await service({ policyFailures: 1 });
    const first = await f.ownerMessage();
    await expect(f.composed.dispatcher.pump()).resolves.toMatchObject({ claimed: 1, unknown: 1 });
    expect(f.failure).not.toHaveBeenCalled();
    expect(f.isolated).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "run_execution",
        code: PORT_ERROR_CODES.DUPLICATE,
        recent: 1,
      }),
    );
    expect(await f.status(first)).toBe("reconciling_external_result");
    const second = await f.ownerMessage();
    await expect(f.composed.dispatcher.pump()).resolves.toMatchObject({
      claimed: 1,
      settled: 1,
    });
    expect(await f.diagnostic(second)).toBe(null);
    expect(await f.status(second)).toBe("completed");
    expect(await f.status(first)).toBe("failed");
    expect(await f.diagnostic(first)).toBe("RUN_EXECUTION_FAILED_WITHOUT_RESULT");
    expect(f.failure).not.toHaveBeenCalled();
  });

  it("still stops the service when the shared resources are not healthy after the failure", async () => {
    const f = await service({
      policyFailures: 1,
      sharedResourcesHealthy: async () => {
        throw new Error("AGENT_AUTHORITY_LOST");
      },
    });
    await f.ownerMessage();
    await expect(f.composed.dispatcher.pump()).rejects.toMatchObject({
      code: PORT_ERROR_CODES.DUPLICATE,
    });
    expect(f.isolated).not.toHaveBeenCalled();
  });

  it("stops the service once isolated failures exceed the budget inside one window", async () => {
    const f = await service({ policyFailures: 2, maximumFailures: 1 });
    await f.ownerMessage();
    await expect(f.composed.dispatcher.pump()).resolves.toMatchObject({ claimed: 1, unknown: 1 });
    await f.ownerMessage();
    await expect(f.composed.dispatcher.pump()).rejects.toMatchObject({
      code: "ISOLATED_FAILURE_BUDGET_EXHAUSTED",
    });
  });
});
