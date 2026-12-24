import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fixedTimeZone, ThreadCommandService } from "@himawari-agent/application";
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
  admissionCostForConfiguredPiModel,
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
} from "@himawari-agent/runtime-pi";
import {
  createReferenceAdapterSet,
  ScriptedWorkerRunPort,
  testModelEgress,
} from "@himawari-agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackgroundRoomNotice } from "../../apps/agent-service/src/production-background-room.ts";
import { createProductionRunComposition } from "../../apps/agent-service/src/production-run-composition.ts";
import { createFauxModelFixture } from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

const ownerId = createOwnerId("owner-at-once");
const agentId = createAgentId("agent-at-once");
const deploymentId = createDeploymentId("deployment-at-once");
const authority: ProductAuthorityFence = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId: createAuthorityLeaseId("lease-at-once"), fencingToken: 1 };
const CONFIGURED_RUNS = 3;
const FREE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function busyProvider(limit: number) {
  const refused: string[] = [];
  const answering = new Set<() => void>();
  let open = false;
  const server = createServer((incoming, response) => {
    incoming.resume();
    incoming.once("end", () => {
      if (refused.length < limit) {
        refused.push(incoming.url ?? "");
        response.writeHead(429, { "content-type": "application/json", "retry-after": "0" });
        response.end(JSON.stringify({ error: { message: "slow down", type: "rate_limit" } }));
        return;
      }
      const answer = () => {
        answering.delete(answer);
        const frame = (delta: object, finish?: string) =>
          `data: ${JSON.stringify({
            id: "chatcmpl-at-once",
            model: "at-once",
            choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }],
            ...(finish
              ? { usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }
              : {}),
          })}\n\n`;
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          `${frame({ role: "assistant", content: "好的。" })}${frame({}, "stop")}data: [DONE]\n\n`,
        );
      };
      answering.add(answer);
      if (open) answer();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const descriptor: ConfiguredPiModelDescriptor = {
    ref: "at-once-model",
    routingClass: "primary",
    priority: 1,
    provider: "magpie",
    model: "group/main",
    version: "v1",
    name: "at-once",
    api: "openai-completions",
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    reasoning: false,
    input: ["text"],
    cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100_000,
    maxTokens: 4096,
    capabilities: ["text", "tool_calling"],
    disclosure: "external_remote",
    secretRequirement: {
      secretRef: "at-once-secret",
      secretVersion: "v1",
      purpose: "model-provider-auth",
    },
  };
  return {
    descriptor,
    models: new ConfiguredPiModelBindingPort({
      descriptors: [descriptor],
      secretSource: { productionSuitable: true, resolve: async () => "at-once-fixture-key" },
    }),
    refused,
    answering,
    answerEveryone: () => {
      open = true;
      for (const answer of [...answering]) answer();
    },
  };
}

async function service(
  computersThatStillFit?: (runs: number) => number,
  provider?: Awaited<ReturnType<typeof busyProvider>>,
) {
  const clock = { now: () => new Date().toISOString() };
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-at-once-"));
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
      (id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token,
        acquired_at, expires_at)
      VALUES (?, ?, ?, ?, 'holder-at-once', 1, 1, ?, ?)`)
    .run(
      lease.leaseId,
      ownerId,
      agentId,
      deploymentId,
      clock.now(),
      new Date(Date.now() + 86_400_000).toISOString(),
    );
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath,
    minimumFreeBytes: 0,
    now: () => clock.now(),
  });
  cleanups.push(() => repository.close());
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({ "at-once-key@v1": new Uint8Array(32).fill(31) }),
    activeKey: { keyRef: "at-once-key", kekVersion: "v1", dekVersion: "v1" },
  });
  const payloads = repository.payloadStore(ownerId, agentId);
  for (const ref of ["at-once-prompt", "at-once-system"])
    await payloads.put(
      await protector.protect({
        ownerId,
        agentId,
        ref,
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: Buffer.from("查一件要很久的事。"),
        createdAt: clock.now(),
      }),
    );
  const commands = new ThreadCommandService({
    repository: repository.threadRepository(),
    clock,
    authority: () => authority,
  });
  const adapters = createReferenceAdapterSet({ clock });
  const model = provider ?? (await createFauxModelFixture("好的。"));
  const working = new Map<string, () => void>();
  const asked: number[] = [];
  const notices: BackgroundRoomNotice[] = [];
  const failure = vi.fn();
  const composed = createProductionRunComposition({
    timeZone: fixedTimeZone("UTC"),
    egress: testModelEgress(),
    configuration: {
      ownerId,
      agentId,
      concurrency: { totalRuns: CONFIGURED_RUNS, foregroundReserved: 1, perCategory: {} },
      deadlines: { runMs: 300_000, workerRequestMs: 10_000, providerRequestMs: 10_000 },
    },
    repository,
    authority: {
      authorityFence: () => authority,
      authorityLease: () => lease,
      assertActive: async () => undefined,
      isAccepting: () => true,
    },
    models: model.models,
    modelRegistry: [
      {
        ...model.descriptor,
        ...(provider
          ? admissionCostForConfiguredPiModel(provider.descriptor)
          : { pricing: FREE, estimatedCostMicros: 1 }),
      },
    ],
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
        throw new Error("AT_ONCE_TOOL_UNEXPECTED");
      },
    },
    workers: new ScriptedWorkerRunPort(),
    policy: async ({ runId }) => {
      await new Promise<void>((resolve) => working.set(runId, resolve));
      working.delete(runId);
      return {
        modelRef: model.descriptor.ref,
        systemInstructionRef: "at-once-system",
        policyVersion: "at-once-policy",
        policies: [],
        capabilities: [],
        capabilityHandleRefs: [],
        memoryLimit: 5,
      };
    },
    clock,
    ids: adapters.ids,
    instanceId: "at-once",
    cwd: stateRoot,
    agentDir: path.join(stateRoot, "pi-agent"),
    ...(computersThatStillFit
      ? {
          computerRoom: async (runs) => {
            asked.push(runs.length);
            return computersThatStillFit(runs.length);
          },
        }
      : {}),
    onBackgroundRoomNotice: (notice) => notices.push(notice),
    onFailure: failure,
  });
  let index = 0;
  const admit = async (from: "owner" | "background"): Promise<RunId> => {
    index += 1;
    const created = await commands.create({
      ownerId,
      agentId,
      idempotencyKey: `at-once-thread-${index}`,
      resultRef: "at-once-prompt",
    });
    const admitted = await commands.admitOwnerMessage({
      ownerId,
      agentId,
      threadId: created.thread.id,
      expectedThreadRevision: created.thread.revision,
      sessionId: createSessionId(`at-once-session-${index}`),
      idempotencyKey: `at-once-message-${index}`,
      contentRef: "at-once-prompt",
      sourceProofRef: "owner:at-once",
      dataClassification: "private",
      resultRef: "at-once-prompt",
      ...(from === "background" ? { triggerSource: "external_event", internal: true } : {}),
    });
    if (!admitted.message.runId) throw new Error("AT_ONCE_RUN_MISSING");
    return admitted.message.runId;
  };
  const admitBackground = async (count: number) => {
    const runs: RunId[] = [];
    while (runs.length < count) runs.push(await admit("background"));
    return runs;
  };
  cleanups.push(async () => {
    provider?.answerEveryone();
    const finishing = setInterval(() => {
      for (const finish of working.values()) finish();
    }, 5);
    await composed.loop.stop(10_000).catch(() => undefined);
    clearInterval(finishing);
  });
  const runs = repository.runLifecycle(ownerId, agentId, authority);
  const status = async (runId: RunId) => (await runs.readRun(runId))?.run.status;
  const waitedFor = async (runIds: readonly RunId[]) => {
    const facts = await repository.threadRepository().readRoundFacts({ ownerId, agentId, runIds });
    return new Map(facts.map(({ runId, waitedForRunId }) => [runId, waitedForRunId]));
  };
  return { composed, status, admit, admitBackground, waitedFor, working, asked, notices, failure };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 1_500));

describe("[ADR-0369] how much background work runs at once is worked out when it is needed", () => {
  it("runs eight jobs at once when the machine still fits them, not the three the configuration names", async () => {
    const f = await service((runs) => 20 - runs);
    await f.admitBackground(8);
    await f.composed.loop.start();
    await vi.waitFor(() => expect(f.working.size).toBe(8), { timeout: 5_000 });
    expect(f.composed.room.mostAtOnce()).toBe(8);
    expect(f.notices).toEqual([]);
    expect(f.failure).not.toHaveBeenCalled();
  });

  it("fills the memory that is free, keeps a computer for the main conversation, and starts the next job when one ends", async () => {
    const f = await service((runs) => Math.max(0, 4 - runs));
    const jobs = await f.admitBackground(6);
    await f.composed.loop.start();
    await vi.waitFor(() => expect(f.working.size).toBe(3), { timeout: 5_000 });
    await settled();
    expect([...f.working.keys()]).toEqual(jobs.slice(0, 3));
    expect(f.notices).toEqual([
      { reason: "memory", waiting: 5, background: 1, atWork: 1, starting: 2 },
    ]);
    const [first, second, third, ...queued] = jobs as [RunId, RunId, RunId, ...RunId[]];
    expect(await f.waitedFor(jobs)).toEqual(
      new Map([
        [first, null],
        [second, null],
        [third, null],
        ...queued.map((runId) => [runId, first] as const),
      ]),
    );

    const question = await f.admit("owner");
    f.composed.loop.wakeup();
    await vi.waitFor(() => expect(f.working.has(question)).toBe(true), { timeout: 1_000 });
    expect(f.working.size).toBe(4);

    f.working.get(question)?.();
    f.working.get(jobs[0] as RunId)?.();
    await vi.waitFor(() => expect(f.working.has(jobs[3] as RunId)).toBe(true), { timeout: 8_000 });
    expect(f.working.size).toBe(3);
    expect(f.failure).not.toHaveBeenCalled();
  }, 30_000);

  it("REVERSE: does one job at a time when no computer fits, and still answers the owner at once", async () => {
    const f = await service(() => 0);
    await f.admitBackground(3);
    await f.composed.loop.start();
    await vi.waitFor(() => expect(f.working.size).toBe(1), { timeout: 5_000 });
    await settled();
    expect(f.working.size).toBe(1);
    const question = await f.admit("owner");
    f.composed.loop.wakeup();
    await vi.waitFor(() => expect(f.working.has(question)).toBe(true), { timeout: 1_000 });
    expect(f.working.size).toBe(2);
  });

  it("halves what it runs at once when the model provider says too many requests, and carries on once requests succeed", async () => {
    const provider = await busyProvider(4);
    const f = await service(undefined, provider);
    const first = await f.admitBackground(4);
    await f.composed.loop.start();
    await vi.waitFor(() => expect(f.working.size).toBe(4), { timeout: 5_000 });
    for (const finish of f.working.values()) finish();
    await vi.waitFor(() => expect(provider.answering.size).toBe(4), { timeout: 10_000 });
    expect(provider.refused).toHaveLength(4);

    const later = await f.admitBackground(3);
    await settled();
    expect(f.working.size).toBe(0);
    expect(f.notices).toMatchObject([{ reason: "model", background: 4, atWork: 4, starting: 0 }]);

    provider.answerEveryone();
    await vi.waitFor(
      async () => {
        for (const finish of f.working.values()) finish();
        for (const run of [...first, ...later]) expect(await f.status(run)).toBe("completed");
      },
      { timeout: 15_000 },
    );
    expect(f.failure).not.toHaveBeenCalled();
  }, 40_000);
});
