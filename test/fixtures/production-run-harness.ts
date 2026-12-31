import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  defaultThinkingLevel,
  type ExecutionLiveFeed,
  fixedTimeZone,
  OpeningLine,
  type RunEndingReviewPort,
  type RuntimeToolDescriptor,
  type RuntimeToolExecutionResult,
  type RuntimeToolInvocation,
  ThreadCommandService,
} from "@himawari-agent/application";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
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
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { createReferenceAdapterSet, ManualClock, testModelEgress } from "@himawari-agent/testing";
import { vi } from "vitest";
import type { ProductionOwnerSteering } from "../../apps/agent-service/src/production-owner-steering.ts";
import { createProductionRunComposition } from "../../apps/agent-service/src/production-run-composition.ts";
import {
  createFauxModelFixture,
  createScriptedModelFixture,
  type ScriptedReply,
} from "../../packages/runtime-pi/test/faux-model-fixture.ts";

interface FauxToolCall {
  readonly name: string;
  readonly id: string;
  readonly arguments: Record<string, unknown>;
}

export interface ProductionTurnScript {
  readonly prompt: string;
  readonly saidThrough?: string;
  readonly answer: string;
  readonly toolBatches: readonly (readonly FauxToolCall[])[];
  readonly execute: (
    invocation: RuntimeToolInvocation,
  ) => RuntimeToolExecutionResult | Promise<RuntimeToolExecutionResult>;
  readonly refuse?: (
    invocation: RuntimeToolInvocation,
  ) => { readonly reasonCode: string; readonly errorCode: ToolFailureCode } | undefined;
  readonly tools?: readonly RuntimeToolDescriptor[];
  readonly observe: boolean;
  readonly beforeRun?: (databasePath: string) => void;
  readonly replies?: readonly ScriptedReply[];
  readonly tokensPerSecond?: number;
  readonly inMainThread?: boolean;
  readonly otherModelRef?: string;
  readonly answersInTime?: Parameters<typeof createProductionRunComposition>[0]["answersInTime"];
  readonly live?: ExecutionLiveFeed;
  readonly storedTexts?: Readonly<Record<string, string>>;
  readonly recall?: Pick<
    Parameters<typeof createProductionRunComposition>[0],
    "conversationRecall" | "recallPick"
  >;
  readonly endings?: (turn: {
    readonly ownerId: typeof ownerId;
    readonly agentId: typeof agentId;
    readonly repository: SqliteProductStateRepository;
    readonly protector: EnvelopePayloadProtector;
    readonly now: () => string;
  }) => RunEndingReviewPort | undefined;
}

type Composition = Parameters<typeof createProductionRunComposition>[0];
type ScriptedModel = Awaited<ReturnType<typeof createScriptedModelFixture>>;
type Model = Omit<ScriptedModel, "descriptor" | "observed"> & {
  readonly descriptor: Composition["modelRegistry"][number];
  readonly observed: readonly ScriptedModel["observed"][number][];
};
const SYSTEM_REF = "production-turn-system";

export const SYSTEM_TEXT = { [SYSTEM_REF]: "你是助手。" };

export function runsWithTestModel({
  model,
  otherModelRef,
  tools = [],
  execute,
  refuse,
  steering,
  totalRuns = 1,
  ...options
}: Omit<
  Composition,
  "timeZone" | "egress" | "configuration" | "models" | "modelRegistry" | "tools" | "policy" | "ids"
> & {
  readonly ownerId: Composition["configuration"]["ownerId"];
  readonly agentId: Composition["configuration"]["agentId"];
  readonly ids: Composition["ids"];
  readonly model: Model & {
    readonly descriptor: { readonly thinkingLevels?: readonly string[] };
  };
  readonly otherModelRef?: string | undefined;
  readonly tools?: readonly RuntimeToolDescriptor[] | undefined;
  readonly execute: ProductionTurnScript["execute"];
  readonly refuse?: ProductionTurnScript["refuse"];
  readonly steering?: ProductionOwnerSteering;
  readonly totalRuns?: number;
}) {
  const { ownerId, agentId, ...rest } = options;
  const thinkingLevel = defaultThinkingLevel(model.descriptor.thinkingLevels ?? []);
  const otherDescriptor = otherModelRef && { ...model.descriptor, ref: otherModelRef };
  const models: Model["models"] = {
    resolve: async (ref, ...others) =>
      otherDescriptor && ref === otherDescriptor.ref
        ? {
            ...(await model.models.resolve(model.descriptor.ref, ...others)),
            descriptor: otherDescriptor,
          }
        : model.models.resolve(ref, ...others),
  };
  return createProductionRunComposition({
    ...rest,
    timeZone: fixedTimeZone("UTC"),
    egress: testModelEgress(),
    configuration: {
      ownerId,
      agentId,
      concurrency: { totalRuns, foregroundReserved: 1, perCategory: {} },
      deadlines: { runMs: RUN_MS, workerRequestMs: 10_000, providerRequestMs: 10_000 },
    },
    models,
    modelRegistry: [model.descriptor, ...(otherDescriptor ? [otherDescriptor] : [])],
    tools: {
      listAuthorized: async () => [
        {
          name: "weather",
          capabilityRef: "test.weather",
          description: "Read the weather for a city",
          parameters: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
        ...tools,
      ],
      preflight: async (invocation) => {
        const refused = refuse?.(invocation);
        return refused
          ? { allowed: false, permissionDecisionRef: "test-policy", ...refused }
          : { allowed: true, permissionDecisionRef: "test-policy", reasonCode: "test" };
      },
      execute: async (invocation) => execute(invocation),
      ...(steering
        ? {
            subscribeSteer: (runId, listener) => steering.subscribe(runId, listener),
            followStepEnds: (runId) => steering.follow(runId),
            carriedNotes: (runId) => steering.carriedNotes(runId),
            wordsHeard: (runId, refs, at) => steering.heard(runId, refs, at),
            wordsHeld: (runId, ref) => steering.held(runId, ref),
          }
        : {}),
    },
    policy: async () => ({
      modelRef: model.descriptor.ref,
      systemInstructionRef: SYSTEM_REF,
      policyVersion: "production-turn-policy",
      policies: [],
      capabilities: [],
      memoryLimit: 5,
      ...(thinkingLevel ? { thinkingLevel } : {}),
    }),
  });
}

const ownerId = createOwnerId("owner-production-turn");
const agentId = createAgentId("agent-production-turn");
const deploymentId = createDeploymentId("deployment-production-turn");
const authority: ProductAuthorityFence = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId: createAuthorityLeaseId("lease-production-turn"), fencingToken: 1 };
const RUN_MS = 300_000;

export async function runProductionTurn(
  script: ProductionTurnScript,
  cleanups: (() => Promise<void>)[],
) {
  const clock = new ManualClock("2026-12-07T00:00:00.000Z");
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-production-turn-"));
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
    VALUES (?, ?, ?, ?, 'holder-production-turn', 1, 1, ?, '2026-12-08T00:00:00.000Z')`)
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
      "production-turn-key@v1": new Uint8Array(32).fill(29),
    }),
    activeKey: { keyRef: "production-turn-key", kekVersion: "v1", dekVersion: "v1" },
  });
  const payloads = repository.payloadStore(ownerId, agentId);
  for (const [ref, text] of [
    ["production-turn-prompt", script.prompt],
    ...Object.entries(SYSTEM_TEXT),
    ...Object.entries(script.storedTexts ?? {}),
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
  const [firstBatch, ...followingBatches] = script.toolBatches;
  const model = script.replies
    ? await createScriptedModelFixture(script.replies, script.tokensPerSecond)
    : await createFauxModelFixture(script.answer, firstBatch, followingBatches);
  const recordingFailure = vi.fn();
  const failure = vi.fn();
  const endings = script.endings?.({
    ownerId,
    agentId,
    repository,
    protector,
    now: () => clock.now(),
  });
  const composed = runsWithTestModel({
    ...(endings ? { endings } : {}),
    ...(script.recall ?? {}),
    ...(script.answersInTime ? { answersInTime: script.answersInTime } : {}),
    ...(script.live ? { live: script.live, openingLine: new OpeningLine(script.live) } : {}),
    ownerId,
    agentId,
    model,
    otherModelRef: script.otherModelRef,
    tools: script.tools,
    execute: script.execute,
    ...(script.refuse ? { refuse: script.refuse } : {}),
    repository,
    authority: {
      authorityFence: () => authority,
      authorityLease: () => lease,
      assertActive: async () => undefined,
      isAccepting: () => true,
    },
    protector,
    memory: adapters.memory,
    clock,
    ids: adapters.ids,
    instanceId: "production-turn",
    cwd: stateRoot,
    agentDir: path.join(stateRoot, "pi-agent"),
    onFailure: failure,
    ...(script.observe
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
    idempotencyKey: "production-turn-thread",
    resultRef: "production-turn-prompt",
  });
  if (script.inMainThread)
    await repository.threadRepository().claimMain({
      ownerId,
      agentId,
      threadId: created.thread.id,
      claimedAt: clock.now(),
    });
  const admitted = await commands.admitOwnerMessage({
    ownerId,
    agentId,
    threadId: created.thread.id,
    expectedThreadRevision: created.thread.revision,
    sessionId: createSessionId("production-turn-session"),
    idempotencyKey: "production-turn-message",
    contentRef: "production-turn-prompt",
    sourceProofRef: script.saidThrough ?? "owner:production-turn",
    dataClassification: "private",
    resultRef: "production-turn-prompt",
  });
  const runId = admitted.message.runId as RunId;
  script.beforeRun?.(databasePath);
  await composed.dispatcher.pump();
  const status = (await repository.runLifecycle(ownerId, agentId, authority).readRun(runId))?.run
    .status;
  return {
    ownerId,
    agentId,
    authority,
    lease,
    databasePath,
    repository,
    protector,
    threadId: created.thread.id,
    runId,
    status,
    failure,
    recordingFailure,
    modelRequests: model.observed,
  };
}
