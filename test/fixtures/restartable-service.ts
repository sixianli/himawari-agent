import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import {
  ApprovalService,
  fixedTimeZone,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  type PayloadProtectorPort,
  type PayloadStorePort,
  ThreadCommandService,
  type VaultStorePort,
} from "@himawari-agent/application";
import {
  type AgentId,
  createAgentId,
  createAuthorityHolderId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createSessionId,
  type OwnerId,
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
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.ts";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.ts";
import {
  type LeftHandOvers,
  leftHandOvers,
} from "../../apps/agent-service/src/production-browser-hand-overs.ts";
import {
  type BrowserMemory,
  DurableBrowserMemory,
} from "../../apps/agent-service/src/production-browser-memory.ts";
import { createProductionRunComposition } from "../../apps/agent-service/src/production-run-composition.ts";
import {
  ProductionRuntimeTools,
  type ProductionRuntimeToolsOptions,
} from "../../apps/agent-service/src/production-runtime-tools.ts";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.ts";
import type { ProductionToolRecovery } from "../../apps/agent-service/src/production-tool-recovery.ts";
import { runtimeToolFixture } from "../../apps/agent-service/test/runtime-tools.fixture.ts";
import {
  createFauxModelFixture,
  createScriptedModelFixture,
  type FauxProviderFailure,
  type ScriptedReply,
} from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import { copyMigratedDatabase } from "./sqlite-migrated-template.ts";

export interface ScriptedToolCall {
  readonly name: string;
  readonly id: string;
  readonly arguments: Record<string, unknown>;
}

export type RestartableServiceTools = Partial<ProductionRuntimeToolsOptions>;

export interface NewVersion {
  readonly tools?: RestartableServiceTools;
  readonly model?: { readonly version: string; readonly priority: number };
}

export interface ServiceForTools {
  readonly now: () => string;
  readonly browserMemory: BrowserMemory;
  readonly vaultStore: VaultStorePort;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly repository: SqliteProductStateRepository;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly externalContent: ContextExternalContent;
  readonly authority: () => ProductAuthorityFence;
  readonly leftHandOvers: LeftHandOvers;
}

export interface RestartableServiceScript {
  readonly toolBatches: readonly (readonly ScriptedToolCall[] | FauxProviderFailure)[];
  readonly answers: readonly (string | FauxProviderFailure)[];
  readonly tools: (service: ServiceForTools) => RestartableServiceTools;
  readonly onRunSettled?: (runId: string, status: "completed" | "failed" | "cancelled") => void;
  readonly replies?: readonly ScriptedReply[];
  readonly recovery?: () => ProductionToolRecovery;
  readonly systemClock?: boolean;
  readonly totalRuns?: number;
}

const ownerId = createOwnerId("owner-restartable");
const agentId = createAgentId("agent-restartable");
const deploymentId = createDeploymentId("deployment-restartable");
const PROMPT_REF = "restartable-prompt";
const SYSTEM_REF = "restartable-system";
const LEASE_MS = 24 * 60 * 60_000;

export async function openRestartableService(script: RestartableServiceScript) {
  const clock = script.systemClock
    ? { now: () => new Date().toISOString(), advance: () => undefined }
    : new ManualClock("2026-12-07T00:00:00.000Z");
  const stateRoot = await mkdtemp(path.join(testTemporaryRoot(), "restartable-service-"));
  await mkdir(path.join(stateRoot, "data"));
  const databasePath = path.join(stateRoot, "data", "product.sqlite");
  await copyMigratedDatabase(databasePath);
  const database = openQualifiedDatabase(databasePath);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  database
    .prepare(
      `INSERT INTO deployments
        (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
       VALUES (?, ?, ?, 0, 'active', 1, 0)`,
    )
    .run(deploymentId, ownerId, agentId);
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath,
    minimumFreeBytes: 0,
    now: () => clock.now(),
  });
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({
      "restartable-key@v1": new Uint8Array(32).fill(29),
    }),
    activeKey: { keyRef: "restartable-key", kekVersion: "v1", dekVersion: "v1" },
  });
  const payloads = repository.payloadStore(ownerId, agentId);
  const putText = async (ref: string, text: string) =>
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
  await putText(PROMPT_REF, "新对话");
  await putText(SYSTEM_REF, "你是助手。");
  const adapters = createReferenceAdapterSet({ clock });
  const [firstBatch, ...followingBatches] = script.toolBatches;
  const [answer = "", ...laterAnswers] = script.answers;
  const model = script.replies
    ? await createScriptedModelFixture(script.replies)
    : await createFauxModelFixture(answer, firstBatch, followingBatches, laterAnswers);
  const leases = repository.authorityLeasePort(clock);
  const store = repository.authorizationStore();
  const source = repository.runExecutionSource(ownerId, agentId);
  const registry = productionToolActionRegistry();
  const failures: string[] = [];
  let processes = 0;

  const startProcess = async (version: NewVersion = {}) => {
    processes += 1;
    const descriptor = { ...model.descriptor, ...version.model };
    const instanceId = `agent-service:${processes}`;
    const claimed = await leases.claim(
      {
        id: createAuthorityLeaseId(`authority:${instanceId}`),
        ownerId,
        agentId,
        holderId: createAuthorityHolderId(instanceId),
      },
      LEASE_MS,
    );
    const authority = { deploymentId, authorityEpoch: 1, fencingToken: claimed.fencingToken };
    const lease = { leaseId: claimed.lease.id, fencingToken: claimed.fencingToken };
    const peer = {
      agentServiceInstanceId: instanceId,
      agentServiceBootId: `${instanceId}:boot`,
      workerInstanceId: `execution-worker:${deploymentId}`,
      workerBootId: `${instanceId}:worker-boot`,
      ...authority,
    };
    const externalContent = new ContextExternalContent({
      configuration: { ownerId, agentId },
      state: repository,
      source,
      authority: () => lease,
      clock,
    });
    const tools = new ProductionRuntimeTools({
      ...runtimeToolFixture().options,
      ownerId,
      agentId,
      peer: () => peer,
      authority: () => ({ ...peer, product: authority, lease }),
      artifacts: repository.runPayloadArtifactPort(ownerId, agentId, {
        product: authority,
        lease,
      }),
      payloads,
      protector,
      clock,
      ids: adapters.ids,
      toolActions: registry,
      externalContent,
      ownerScope: new OwnerScopeAuthorization({
        externalContent,
        configuration: { ownerId, agentId },
        store,
        audit: repository.auditLedger(),
        state: repository,
        authority: () => lease,
        source,
        installedCapabilities: { inspect: async () => undefined },
        registry,
        clock,
        ids: adapters.ids,
        intentLifetimeMs: 600_000,
      }),
      assertRunActive: async (runId) => {
        const run = await repository.runLifecycle(ownerId, agentId, authority).readRun(runId);
        if (run?.run.status !== "running") throw new Error("RUN_NOT_ACTIVE");
      },
      ...(version.tools ??
        script.tools({
          now: () => clock.now(),
          browserMemory: new DurableBrowserMemory({
            configuration: { ownerId, agentId },
            state: repository,
            authority: () => lease,
            clock,
          }),
          vaultStore: repository.vault(),
          ownerId,
          agentId,
          repository,
          payloads,
          protector,
          externalContent,
          authority: () => authority,
          leftHandOvers: leftHandOvers({ ownerId, agentId, store }),
        })),
    });
    const composed = createProductionRunComposition({
      ...(script.onRunSettled ? { onRunSettled: script.onRunSettled } : {}),
      timeZone: fixedTimeZone("UTC"),
      egress: testModelEgress(),
      configuration: {
        ownerId,
        agentId,
        concurrency: {
          totalRuns: script.totalRuns ?? 1,
          foregroundReserved: 1,
          perCategory: {},
        },
        deadlines: { runMs: 300_000, workerRequestMs: 10_000, providerRequestMs: 10_000 },
      },
      repository,
      authority: {
        authorityFence: () => authority,
        authorityLease: () => lease,
        assertActive: async () => undefined,
        isAccepting: () => true,
      },
      models: {
        resolve: async (ref) => ({ ...(await model.models.resolve(ref)), descriptor }),
      },
      modelRegistry: [descriptor],
      protector,
      memory: adapters.memory,
      tools,
      ...(script.recovery ? { recovery: script.recovery() } : {}),
      workers: new ScriptedWorkerRunPort(),
      policy: async () => ({
        modelRef: model.descriptor.ref,
        systemInstructionRef: SYSTEM_REF,
        policyVersion: "restartable-policy",
        policies: [],
        capabilities: [],
        capabilityHandleRefs: [],
        memoryLimit: 5,
      }),
      clock,
      ids: adapters.ids,
      instanceId,
      cwd: stateRoot,
      agentDir: path.join(stateRoot, "pi-agent"),
      onModelStreamFailed: (_request, { message }) => {
        failures.push(message);
      },
      onFailure: (error: unknown) => {
        failures.push(error instanceof Error ? error.message : String(error));
      },
    });
    return { claimed, authority, composed, tools };
  };

  let current = await startProcess();
  let messages = 0;
  const commands = new ThreadCommandService({
    repository: repository.threadRepository(),
    clock,
    authority: () => current.authority,
  });
  const created = await commands.create({
    ownerId,
    agentId,
    idempotencyKey: "restartable-thread",
    resultRef: PROMPT_REF,
  });
  let threadRevision = created.thread.revision;

  const approvals = async () =>
    (await store.listApprovals(ownerId, agentId)) as readonly GovernedApprovalRequest[];
  const recorded = async (runId: RunId, eventType: string): Promise<readonly unknown[]> => {
    const events = await repository.traceStore().readRun(runId, 0, 200);
    return Promise.all(
      events
        .filter((event) => event.eventType === eventType)
        .map(async ({ payloadRef }) => {
          const payload = payloadRef ? await payloads.get(payloadRef) : undefined;
          if (!payload) throw new Error("RESTARTABLE_TRACE_PAYLOAD_MISSING");
          return JSON.parse(
            new TextDecoder().decode(await protector.unprotect({ ownerId, agentId, payload })),
          );
        }),
    );
  };
  const waitingCards = async () => (await approvals()).filter(({ status }) => status === "pending");

  return {
    clock,
    ownerId,
    agentId,
    approvals,
    waitingCards,
    failures,
    observed: model.observed,
    threadId: created.thread.id,
    process: () => current,
    pump: () => current.composed.dispatcher.pump(),
    async ownerSays(text = "帮我办这件事"): Promise<RunId> {
      messages += 1;
      const contentRef = `restartable-message:${messages}`;
      await putText(contentRef, text);
      const admitted = await commands.admitOwnerMessage({
        ownerId,
        agentId,
        threadId: created.thread.id,
        expectedThreadRevision: threadRevision,
        sessionId: createSessionId("restartable-session"),
        idempotencyKey: contentRef,
        contentRef,
        sourceProofRef: "owner:restartable",
        dataClassification: "private",
        resultRef: contentRef,
      });
      threadRevision = admitted.thread.revision;
      return admitted.message.runId as RunId;
    },
    async statusOf(runId: RunId) {
      return (await repository.runLifecycle(ownerId, agentId, current.authority).readRun(runId))
        ?.run.status;
    },
    async failureOf(runId: RunId) {
      return (await recorded(runId, "runtime.failed")).at(-1) as
        | { readonly errorCode: string; readonly causeCode?: string }
        | undefined;
    },
    async historyRecoveriesOf(runId: RunId) {
      return recorded(runId, "runtime.history_recovered");
    },
    async loseConversationOf(runId: RunId) {
      const stored = openQualifiedDatabase(databasePath);
      const { changes } = stored
        .prepare(
          `DELETE FROM conversation_items WHERE (segment_id, position) IN
            (SELECT segment_id, length FROM conversation_heads WHERE run_id = ?)`,
        )
        .run(runId);
      stored.close();
      if (changes !== 1) throw new Error("RESTARTABLE_CONVERSATION_NOT_LOST");
    },
    async checkpointOf(runId: RunId) {
      return (await repository.runCheckpointStore(ownerId, agentId, current.authority).read(runId))
        ?.checkpoint;
    },
    async forgetWhoStopped(runId: RunId) {
      const stored = openQualifiedDatabase(databasePath);
      const { changes } = stored
        .prepare(
          `UPDATE run_coordination_checkpoints
              SET suspension_json = json_remove(suspension_json, '$.authority')
            WHERE run_id = ? AND json_extract(suspension_json, '$.authority') IS NOT NULL`,
        )
        .run(runId);
      stored.close();
      return changes;
    },
    async restart(version?: NewVersion) {
      await current.composed.loop.stop(1_000).catch(() => undefined);
      return this.takeOver(version);
    },
    async handOver(settle: () => Promise<unknown>, version?: NewVersion) {
      const { coordinator, loop } = current.composed;
      const [, settled] = await Promise.all([settle(), coordinator.pauseAllForHandover(30_000)]);
      await coordinator.interruptAllExecutions("SERVICE_STOPPING");
      await loop.stop(5_000).catch(() => undefined);
      await this.takeOver(version);
      return settled;
    },
    async answer(card: GovernedApprovalRequest | undefined, approved: boolean) {
      if (!card) throw new Error("RESTARTABLE_CARD_MISSING");
      const intent = card.intentSnapshot as GovernedActionIntent;
      await new ApprovalService({ store, clock }).respond({
        approvalRequestId: card.id,
        expectedRevision: card.revision,
        semanticSnapshotHash: card.semanticSnapshotHash,
        response: approved
          ? {
              decision: "approved",
              recentAuthenticationRef: null,
              grant: new GrantService({ store, clock, ids: adapters.ids }).create({
                kind: "one_time",
                intent,
                approvalRequestId: card.id,
                expiresAt: intent.expiresAt,
                maxUses: 1,
                maxTotalCostMicros: 0,
                scope: {
                  capabilityRef: intent.capabilityRef,
                  capabilityVersion: intent.capabilityVersion,
                  operations: [intent.operation],
                  exactResourceRef: intent.resourceRef,
                  resourceIdentities: [...intent.resourceRefs],
                  resourcePrefixes: [],
                  maxDataClassification: intent.dataClassification,
                  sideEffects: [intent.sideEffect],
                  maxCostMicrosPerUse: 0,
                  maxFrequency: intent.frequency,
                  disclosure: intent.disclosure,
                  recipients: [...intent.recipients],
                  credentialOrAccessChange: false,
                },
              }),
            }
          : { decision: "denied" },
      });
    },
    async takeOver(version?: NewVersion) {
      const previous = current;
      await leases.release(previous.claimed.lease.id);
      current = await startProcess(version);
      return previous;
    },
    async close() {
      await current.composed.loop.stop(1_000).catch(() => undefined);
      await repository.close();
      await rm(stateRoot, { recursive: true, force: true });
    },
  };
}
