import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ThreadCommandService } from "@himawari-agent/application";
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
import { createProductionRunComposition } from "../../apps/agent-service/src/production-run-composition.ts";
import { createFauxModelFixture } from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

const ownerId = createOwnerId("owner-run-observations");
const agentId = createAgentId("agent-run-observations");
const deploymentId = createDeploymentId("deployment-run-observations");
const authority: ProductAuthorityFence = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId: createAuthorityLeaseId("lease-run-observations"), fencingToken: 1 };
const RUN_MS = 300_000;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function service(options: { readonly observe: boolean }) {
  const clock = new ManualClock("2026-12-07T00:00:00.000Z");
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-run-observations-"));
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
    VALUES (?, ?, ?, ?, 'holder-run-observations', 1, 1, ?, '2026-12-08T00:00:00.000Z')`)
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
      "observation-key@v1": new Uint8Array(32).fill(29),
    }),
    activeKey: { keyRef: "observation-key", kekVersion: "v1", dekVersion: "v1" },
  });
  const payloads = repository.payloadStore(ownerId, agentId);
  for (const [ref, text] of [
    ["observation-prompt", "帮我查一下东京和大阪的天气。"],
    ["observation-system", "你是助手。"],
  ] as const) {
    await payloads.put(
      await protector.protect({
        ownerId,
        agentId,
        ref,
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: new TextEncoder().encode(text),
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
  const model = await createFauxModelFixture("东京晴，大阪那边没查到。", [
    { name: "weather", id: "call-tokyo", arguments: { city: "Tokyo" } },
    { name: "weather", id: "call-osaka", arguments: { city: "Osaka" } },
  ]);
  const recordingFailure = vi.fn();
  const failure = vi.fn();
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
      assertActive: async () => undefined,
      isAccepting: () => true,
    },
    models: model.models,
    modelRegistry: [model.descriptor],
    protector,
    memory: adapters.memory,
    tools: {
      listAuthorized: async () => [
        {
          name: "weather",
          capabilityRef: "test.weather",
          capabilityHandleRef: "weather-handle",
          description: "Read the weather for a city",
          parameters: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      ],
      preflight: async () => ({
        allowed: true,
        permissionDecisionRef: "test-policy",
        reasonCode: "test",
      }),
      execute: async (invocation) => {
        const city = (invocation.arguments as { city?: string }).city;
        return city === "Tokyo"
          ? {
              outcome: "succeeded" as const,
              resultRef: null,
              errorCode: null,
              externalActionId: null,
              modelContent: "晴",
            }
          : {
              outcome: "failed" as const,
              resultRef: null,
              errorCode: "WEATHER_CITY_UNKNOWN",
              externalActionId: null,
              modelContent: "没查到",
            };
      },
    },
    workers: new ScriptedWorkerRunPort(),
    policy: async () => ({
      modelRef: model.descriptor.ref,
      systemInstructionRef: "observation-system",
      policyVersion: "observation-policy",
      policies: [],
      capabilities: [],
      capabilityHandleRefs: ["weather-handle"],
      memoryLimit: 5,
    }),
    clock,
    ids: adapters.ids,
    instanceId: "run-observations",
    cwd: stateRoot,
    agentDir: path.join(stateRoot, "pi-agent"),
    onFailure: failure,
    ...(options.observe
      ? {
          runObservations: {
            store: repository.runObservations(),
            onFailure: recordingFailure,
          },
        }
      : {}),
  });
  cleanups.push(async () => {
    await composed.loop.stop(1000).catch(() => undefined);
  });
  const created = await commands.create({
    ownerId,
    agentId,
    idempotencyKey: "observation-thread",
    resultRef: "observation-prompt",
  });
  const admitted = await commands.admitOwnerMessage({
    ownerId,
    agentId,
    threadId: created.thread.id,
    expectedThreadRevision: created.thread.revision,
    sessionId: createSessionId("observation-session"),
    idempotencyKey: "observation-message",
    contentRef: "observation-prompt",
    sourceProofRef: "owner:observation",
    dataClassification: "private",
    resultRef: "observation-prompt",
  });
  const runId = admitted.message.runId as RunId;
  await composed.dispatcher.pump();
  const status = (await repository.runLifecycle(ownerId, agentId, authority).readRun(runId))?.run
    .status;
  const read = openQualifiedDatabase(databasePath);
  try {
    return {
      runId,
      status,
      failure,
      recordingFailure,
      toolCalls: read
        .prepare(
          "SELECT run_id AS runId, tool_call_id AS toolCallId, tool, outcome FROM tool_call_observations ORDER BY tool_call_id",
        )
        .all(),
      firstTexts: read.prepare("SELECT run_id AS runId FROM run_first_text_observations").all() as {
        runId: string;
      }[],
      metrics: await repository.developerMetrics().read({
        ownerId,
        agentId,
        since: "2026-12-06T00:00:00.000Z",
        until: "2026-12-08T00:00:00.000Z",
        stuckBefore: "2026-12-06T00:00:00.000Z",
      }),
    };
  } finally {
    read.close();
  }
}

describe("[ADR-0327] a real run leaves the numbers the developer overview reads", () => {
  it("keeps each tool call's outcome and when the answer text started, with no arguments or results", async () => {
    const observed = await service({ observe: true });
    expect(observed.status).toBe("completed");
    expect(observed.failure).not.toHaveBeenCalled();
    expect(observed.recordingFailure).not.toHaveBeenCalled();
    expect(observed.toolCalls).toEqual([
      { runId: observed.runId, toolCallId: "call-osaka", tool: "weather", outcome: "failed" },
      { runId: observed.runId, toolCallId: "call-tokyo", tool: "weather", outcome: "succeeded" },
    ]);
    expect(observed.firstTexts).toEqual([{ runId: observed.runId }]);
    expect(observed.metrics.firstTextMs).toHaveLength(1);
    expect(
      observed.metrics.toolCalls.map(({ tool, outcome, count }) => ({ tool, outcome, count })),
    ).toEqual([
      { tool: "weather", outcome: "failed", count: 1 },
      { tool: "weather", outcome: "succeeded", count: 1 },
    ]);
  });

  it("REVERSE: a service that is not given the observation store records nothing and still answers", async () => {
    const observed = await service({ observe: false });
    expect(observed.status).toBe("completed");
    expect(observed.toolCalls).toEqual([]);
    expect(observed.firstTexts).toEqual([]);
    expect(observed.metrics.toolCalls).toEqual([]);
    expect(observed.metrics.firstTextMs).toEqual([]);
  });
});
