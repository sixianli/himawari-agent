import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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
  type TrustedModelAdmissionGate,
} from "@himawari-agent/platform-node";
import { createReferenceAdapterSet, ManualClock, testModelEgress } from "@himawari-agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import {
  DEFAULT_MEMORY_BACKGROUND_SETTINGS,
  type MemoryWorkRequest,
} from "../../apps/agent-service/src/production-memory-background.ts";
import { createProductionRunComposition } from "../../apps/agent-service/src/production-run-composition.ts";
import { createFauxModelFixture } from "../../packages/runtime-pi/test/faux-model-fixture.ts";

const ownerId = createOwnerId("owner-round-titles");
const agentId = createAgentId("agent-round-titles");
const deploymentId = createDeploymentId("deployment-round-titles");
const authority: ProductAuthorityFence = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId: createAuthorityLeaseId("lease-round-titles"), fencingToken: 1 };
const EARLIER_ROUNDS = 30;

describe("round titles of the main conversation", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function setup() {
    const clock = new ManualClock("2026-12-17T00:00:00.000Z");
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-round-titles-"));
    cleanups.push(() => rm(stateRoot, { recursive: true, force: true }));
    await mkdir(path.join(stateRoot, "data"));
    const databasePath = path.join(stateRoot, "data", "product.sqlite");
    const { copyMigratedDatabase } = await import(
      "@himawari-agent/persistence-sqlite/test-support"
    );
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
      VALUES (?, ?, ?, ?, 'holder-round-titles', 1, 1, ?, '2026-12-18T00:00:00.000Z')`)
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
        "round-titles-key@v1": new Uint8Array(32).fill(31),
      }),
      activeKey: { keyRef: "round-titles-key", kekVersion: "v1", dekVersion: "v1" },
    });
    const payloads = repository.payloadStore(ownerId, agentId);
    const put = async (ref: string, text: string) =>
      payloads.put(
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
    await put("round-titles-system", "你是助手。");
    const threads = repository.threadRepository();
    const commands = new ThreadCommandService({
      repository: threads,
      clock,
      authority: () => authority,
    });
    const main = await new ProductionMainThread({
      ownerId,
      agentId,
      threads,
      commands,
      payloads,
      protector,
      clock,
    }).ensure();
    const adapters = createReferenceAdapterSet({ clock });
    const model = await createFauxModelFixture(
      "好的。",
      undefined,
      [],
      Array.from({ length: EARLIER_ROUNDS }, () => "好的。"),
    );
    const compose = (
      titles?: Pick<
        Parameters<typeof createProductionRunComposition>[0],
        | "generateTitle"
        | "generateFileLabels"
        | "generateAppToolWords"
        | "memoryCapture"
        | "onTitleFailure"
      >,
    ) => {
      const composed = createProductionRunComposition({
        timeZone: fixedTimeZone("UTC"),
        egress: testModelEgress(),
        configuration: {
          ownerId,
          agentId,
          concurrency: { totalRuns: 1, foregroundReserved: 1, perCategory: {} },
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
        modelRegistry: [model.descriptor],
        protector,
        memory: adapters.memory,
        tools: {
          listAuthorized: async () => [],
          preflight: async () => ({
            allowed: true,
            permissionDecisionRef: "test-policy",
            reasonCode: "test",
          }),
          execute: async () => {
            throw new Error("No tools in this test");
          },
        },
        policy: async () => ({
          modelRef: model.descriptor.ref,
          systemInstructionRef: "round-titles-system",
          policyVersion: "round-titles-policy",
          policies: [],
          capabilities: [],
          memoryLimit: 5,
        }),
        clock,
        ids: adapters.ids,
        instanceId: "round-titles",
        cwd: stateRoot,
        agentDir: path.join(stateRoot, "pi-agent"),
        onFailure: vi.fn(),
        ...titles,
      });
      cleanups.push(async () => {
        await composed.roundTitleBackground?.stop();
        await composed.titles?.stop();
        await composed.loop.stop(1000).catch(() => undefined);
      });
      return composed;
    };
    let said = 0;
    const ownerSays = async (text: string) => {
      said += 1;
      const ref = `round-titles-owner-${said}`;
      await put(ref, text);
      const thread = await threads.read(ownerId, agentId, main);
      if (!thread) throw new Error("Missing main thread");
      const admitted = await commands.admitOwnerMessage({
        ownerId,
        agentId,
        threadId: main,
        expectedThreadRevision: thread.revision,
        sessionId: createSessionId("round-titles-session"),
        idempotencyKey: ref,
        contentRef: ref,
        sourceProofRef: `owner:${ref}`,
        dataClassification: "private",
        resultRef: ref,
      });
      return admitted.message.runId as RunId;
    };
    const runs = repository.runLifecycle(ownerId, agentId, authority);
    const rounds = async (runIds: readonly string[]) =>
      Promise.all(
        (await repository.subthreads().roundSummaries({ ownerId, agentId, runIds })).map(
          async (round) => {
            const payload = round.titleRef
              ? await payloads.get(round.titleRef as never)
              : undefined;
            return {
              runId: round.runId,
              title: payload
                ? new TextDecoder().decode(await protector.unprotect({ ownerId, agentId, payload }))
                : null,
            };
          },
        ),
      );
    const budget = repository.modelBudgetPort(ownerId, agentId, authority, lease);
    return { model, compose, ownerSays, runs, rounds, budget, main, repository };
  }

  it("[ADR-0337] titles every round from before titles existed even after the round that found them has ended", async () => {
    const { model, compose, ownerSays, runs, rounds, budget, main } = await setup();
    const before = compose();
    const earlier: RunId[] = [];
    for (let round = 1; round <= EARLIER_ROUNDS; round += 1) {
      earlier.push(await ownerSays(`第 ${round} 件事：帮我查一下大阪第 ${round} 家酒店`));
      await before.dispatcher.pump();
    }
    await before.loop.stop(1000).catch(() => undefined);
    expect((await rounds(earlier)).every((round) => round.title === null)).toBe(true);

    const failures: unknown[] = [];
    const generateTitle = vi.fn(
      async (request: MemoryWorkRequest, prompt: string, gate: TrustedModelAdmissionGate) => {
        await delay(20);
        const admitted = await gate.begin({
          modelRef: model.descriptor.ref,
          provider: model.descriptor.provider,
          model: model.descriptor.model,
          modelVersion: model.descriptor.version,
          dataClassification: request.dataClassification,
          logicalSlot: `thread-title:${request.runId}`,
          source: "model-port",
          ordinal: 1,
          pricing: model.descriptor.pricing,
          estimatedCostMicros: model.descriptor.estimatedCostMicros,
        });
        if (admitted.disposition !== "fresh") throw new Error("Title admission was denied");
        await admitted.permit.markStarted();
        await admitted.permit.settle({
          inputTokens: 20,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          answeredPricing: null,
        });
        const round = /第 (\d+) 件事/u.exec(prompt)?.[1] ?? "最新";
        return `大阪酒店 ${round}`;
      },
    );
    const after = compose({ generateTitle, onTitleFailure: (error) => failures.push(error) });
    after.roundTitleBackground?.start();
    const latest = await ownerSays("最新一件事：帮我比较这几家酒店");
    await after.dispatcher.pump();
    expect((await runs.readRun(latest))?.run.status).toBe("completed");

    await vi.waitFor(
      async () =>
        expect(
          (await rounds([...earlier, latest])).filter((round) => round.title === null),
        ).toEqual([]),
      { timeout: 15_000, interval: 50 },
    );
    expect(failures).toEqual([]);
    const titled = await rounds([earlier[0] as string, earlier[29] as string, latest]);
    expect(titled.map((round) => round.title)).toEqual([
      "大阪酒店 1",
      "大阪酒店 30",
      "大阪酒店 最新",
    ]);
    expect(generateTitle).toHaveBeenCalledTimes(EARLIER_ROUNDS + 1);
    const account = await budget.read({
      parent: { kind: "round-titles", threadId: main },
      limit: 100,
    });
    expect(account?.allocations).toHaveLength(EARLIER_ROUNDS + 1);
    expect(account?.allocations.every((allocation) => allocation.status === "settled")).toBe(true);
    expect(account?.account).toMatchObject({ status: "active", reservedCostMicros: 0 });
  }, 60_000);

  it("[ADR-0450] saying what an app's tool does is paid from the same background account as titles", async () => {
    const { model, compose, budget, main } = await setup();
    const { writeAppToolWords } = compose({
      memoryCapture: {
        timeZone: fixedTimeZone("UTC"),
        generate: async () => "",
        background: {
          settings: () => DEFAULT_MEMORY_BACKGROUND_SETTINGS,
          fallbackModelRef: async () => model.descriptor.ref,
        },
      },
      generateAppToolWords: async (request, prompt, gate) => {
        const admitted = await gate.begin({
          modelRef: model.descriptor.ref,
          provider: model.descriptor.provider,
          model: model.descriptor.model,
          modelVersion: model.descriptor.version,
          dataClassification: request.dataClassification,
          logicalSlot: request.runId,
          source: "model-port",
          ordinal: 1,
          pricing: model.descriptor.pricing,
          estimatedCostMicros: model.descriptor.estimatedCostMicros,
        });
        if (admitted.disposition !== "fresh") throw new Error("Words admission was denied");
        await admitted.permit.markStarted();
        await admitted.permit.settle({
          inputTokens: 20,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          answeredPricing: null,
        });
        return `words for ${prompt}`;
      },
    });
    expect(await writeAppToolWords?.("make-pages", "app-tool-words:one")).toBe(
      "words for make-pages",
    );
    expect(await writeAppToolWords?.("find-pages", "app-tool-words:two")).toBe(
      "words for find-pages",
    );
    const account = await budget.read({
      parent: { kind: "round-titles", threadId: main },
      limit: 10,
    });
    expect(account?.allocations.map(({ status }) => status)).toEqual(["settled", "settled"]);
  });

  it("[ADR-0385] names the files of finished rounds in the same background work and pays from the same account", async () => {
    const { model, compose, ownerSays, budget, main, repository } = await setup();
    const failures: unknown[] = [];
    const generateFileLabels = vi.fn(
      async (
        request: MemoryWorkRequest,
        prompt: string,
        gate: TrustedModelAdmissionGate,
        files: number,
      ) => {
        const admitted = await gate.begin({
          modelRef: model.descriptor.ref,
          provider: model.descriptor.provider,
          model: model.descriptor.model,
          modelVersion: model.descriptor.version,
          dataClassification: request.dataClassification,
          logicalSlot: `file-labels:${request.runId}`,
          source: "model-port",
          ordinal: 1,
          pricing: model.descriptor.pricing,
          estimatedCostMicros: model.descriptor.estimatedCostMicros,
        });
        if (admitted.disposition !== "fresh") throw new Error("Label admission was denied");
        await admitted.permit.markStarted();
        await admitted.permit.settle({
          inputTokens: 20,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          answeredPricing: null,
        });
        expect(files).toBe(1);
        expect(prompt).toContain("帮我做一张大阪酒店比较表");
        return '{"files":[{"id":"file-1","title":"大阪酒店比较","role":"result"}]}';
      },
    );
    const composed = compose({
      generateTitle: async () => "大阪酒店",
      generateFileLabels,
      onTitleFailure: (error) => failures.push(error),
    });
    const round = await ownerSays("帮我做一张大阪酒店比较表");
    await composed.dispatcher.pump();
    await repository.threadArtifacts().register({
      ownerId,
      agentId,
      artifact: {
        id: "file-1",
        threadId: main,
        runId: round,
        toolCallId: "call-1",
        source: "write",
        path: "hotels.xlsx",
        kind: "data",
        mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 10,
        sha256: null,
        copyRef: null,
        overlapped: false,
        createdAt: "2026-12-17T00:00:00.000Z",
      },
    });
    composed.roundTitleBackground?.start();
    await vi.waitFor(
      async () =>
        expect(
          await repository.fileLabels().labels({ ownerId, agentId, artifactIds: ["file-1"] }),
        ).toEqual([{ artifactId: "file-1", titleRef: "file-title:file-1", role: "result" }]),
      { timeout: 15_000, interval: 50 },
    );
    expect(failures).toEqual([]);
    expect(generateFileLabels).toHaveBeenCalledTimes(1);
    const account = await budget.read({
      parent: { kind: "round-titles", threadId: main },
      limit: 100,
    });
    expect(account?.allocations.map((allocation) => allocation.status)).toContain("settled");
  }, 60_000);

  it("[I-261224-r512] titles a round with the model in use now when the model used before had refused it", async () => {
    const { model, compose, ownerSays, rounds, budget, main } = await setup();
    const before = compose();
    const earlier = await ownerSays("第 1 件事：帮我查一下大阪的酒店");
    await before.dispatcher.pump();
    await before.loop.stop(1000).catch(() => undefined);

    const failures: unknown[] = [];
    const titlesWith = (
      current: { modelRef: string; estimatedCostMicros: number },
      refuses: boolean,
    ) =>
      vi.fn(
        async (request: MemoryWorkRequest, _prompt: string, gate: TrustedModelAdmissionGate) => {
          const admitted = await gate.begin({
            ...current,
            provider: model.descriptor.provider,
            model: model.descriptor.model,
            modelVersion: model.descriptor.version,
            dataClassification: request.dataClassification,
            logicalSlot: `thread-title:${request.runId}`,
            source: "model-port",
            ordinal: 1,
            pricing: model.descriptor.pricing,
          });
          if (admitted.disposition !== "fresh") throw new Error("Title admission was denied");
          await admitted.permit.markStarted();
          if (refuses) {
            await admitted.permit.settleRejected("provider_rejected" as never);
            throw new Error("OUT_OF_CREDIT");
          }
          await admitted.permit.settle({
            inputTokens: 20,
            outputTokens: 5,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            answeredPricing: null,
          });
          return "大阪酒店";
        },
      );
    const onTitleFailure = (error: unknown) => failures.push(error);

    const outOfCredit = compose({
      generateTitle: titlesWith(
        { modelRef: "model-without-credit", estimatedCostMicros: 40 },
        true,
      ),
      onTitleFailure,
    });
    outOfCredit.roundTitleBackground?.start();
    const during = await ownerSays("第 2 件事：帮我查一下京都的酒店");
    await outOfCredit.dispatcher.pump();
    await vi.waitFor(() => expect(failures).toHaveLength(1), { timeout: 15_000, interval: 50 });
    expect(failures[0]).toMatchObject({ message: "OUT_OF_CREDIT" });
    await outOfCredit.roundTitleBackground?.stop();
    await outOfCredit.loop.stop(1000).catch(() => undefined);

    const switched = compose({
      generateTitle: titlesWith({ modelRef: "model-in-use-now", estimatedCostMicros: 7 }, false),
      onTitleFailure,
    });
    switched.roundTitleBackground?.start();
    const latest = await ownerSays("第 3 件事：帮我比较这几家酒店");
    await switched.dispatcher.pump();
    await vi.waitFor(
      async () =>
        expect((await rounds([earlier, during, latest])).map((round) => round.title)).toEqual([
          "大阪酒店",
          "大阪酒店",
          "大阪酒店",
        ]),
      { timeout: 15_000, interval: 50 },
    );
    expect(failures).toHaveLength(1);
    const account = await budget.read({
      parent: { kind: "round-titles", threadId: main },
      limit: 100,
    });
    expect(account?.allocations.map((allocation) => allocation.modelRef).sort()).toEqual([
      "model-in-use-now",
      "model-in-use-now",
      "model-in-use-now",
      "model-without-credit",
    ]);
  }, 60_000);
});
