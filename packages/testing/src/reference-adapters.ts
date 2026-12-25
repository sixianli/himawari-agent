import type {
  AgentRuntimePort,
  AttentionDecision,
  AttentionPort,
  AttentionStatePort,
  AuditLedgerPort,
  AuthorityLeasePort,
  AuthorizationStorePort,
  ClockPort,
  DeliveryAttemptResult,
  DeliveryPort,
  IdGeneratorPort,
  MemoryPort,
  ModelDescriptor,
  ModelInvocationEvent,
  ModelPort,
  PayloadStorePort,
  ProductStateRepositoryPort,
  ReliableEventPort,
  ReliableEventSinkPort,
  RunCheckpointStore,
  RunPayloadArtifactPort,
  RuntimeEvent,
  RuntimeToolDescriptor,
  RuntimeToolExecutionResult,
  RuntimeToolPort,
  SchedulerPort,
  SecretPort,
  SessionDeletionStatePort,
  StateStorePort,
  TraceStorePort,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, type AgentId, type OwnerId } from "@himawari-agent/domain";
import {
  DeterministicIdGenerator,
  type FailureScheduler,
  ManualClock,
  NO_FAILURES,
} from "./deterministic.js";
import {
  DeterministicDeliveryPort,
  DeterministicPayloadProtector,
  IdempotentRuntimeToolPort,
  InMemoryAttentionStatePort,
  InMemoryAuditLedger,
  InMemoryAuthorityLeasePort,
  InMemoryAuthorizationStore,
  InMemoryMemoryPort,
  InMemoryPayloadStore,
  InMemoryProductStateRepository,
  InMemoryReliableEventSink,
  InMemoryRunCheckpointStore,
  InMemoryRunPayloadArtifactStore,
  InMemoryScheduler,
  InMemorySecretPort,
  InMemorySessionDeletionState,
  InMemoryTraceStore,
  ScriptedAgentRuntime,
  ScriptedAttentionPort,
  ScriptedModelPort,
} from "./in-memory/index.js";

export interface ReferenceAdapterOptions {
  readonly scope?: { readonly ownerId: OwnerId; readonly agentId: AgentId };
  readonly clock?: ClockPort;
  readonly ids?: IdGeneratorPort;
  readonly failures?: FailureScheduler;
  readonly model?: {
    readonly descriptors: readonly ModelDescriptor[];
    readonly events: readonly ModelInvocationEvent[];
  };
  readonly runtime?: { readonly events: readonly RuntimeEvent[] };
  readonly runtimeTools?: {
    readonly descriptors: readonly RuntimeToolDescriptor[];
    readonly execution?: RuntimeToolExecutionResult;
  };
  readonly attention?: { readonly decision: AttentionDecision };
  readonly delivery?: {
    readonly results: Readonly<Record<string, DeliveryAttemptResult>>;
    readonly defaultResult?: DeliveryAttemptResult;
  };
}

export interface ReferenceAdapterSet {
  readonly state: StateStorePort;
  readonly runCheckpoints: RunCheckpointStore;
  readonly runPayloadArtifacts: RunPayloadArtifactPort;
  readonly reliableEvents: ReliableEventPort;
  readonly productState: ProductStateRepositoryPort;
  readonly eventSink: ReliableEventSinkPort;
  readonly trace: TraceStorePort;
  readonly payload: PayloadStorePort;
  readonly payloadProtector: DeterministicPayloadProtector;
  readonly audit: AuditLedgerPort;
  readonly authorization: AuthorizationStorePort;
  readonly deletionState: SessionDeletionStatePort;
  readonly memory: MemoryPort;
  readonly model: ModelPort;
  readonly runtime: AgentRuntimePort;
  readonly runtimeTools: RuntimeToolPort;
  readonly secret: SecretPort;
  readonly scheduler: SchedulerPort;
  readonly attention: AttentionPort;
  readonly attentionState: AttentionStatePort;
  readonly delivery: DeliveryPort;
  readonly authority: AuthorityLeasePort;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
}

export function createReferenceAdapterSet(
  options: ReferenceAdapterOptions = {},
): ReferenceAdapterSet {
  const clock = options.clock ?? new ManualClock();
  const ids = options.ids ?? new DeterministicIdGenerator();
  const failures = options.failures ?? NO_FAILURES;
  const attentionDecision = options.attention?.decision ?? {
    candidateId: "attention-default",
    level: "SILENT" as const,
    reasonCode: "default_silent",
    interruptAuthorizationRef: null,
  };
  const authority = new InMemoryAuthorityLeasePort(clock, failures);
  const productState = new InMemoryProductStateRepository(authority, failures);
  const payloadProtector = new DeterministicPayloadProtector();
  const payload = new InMemoryPayloadStore(failures);
  const runPayloadArtifacts = new InMemoryRunPayloadArtifactStore(
    options.scope?.ownerId ?? createOwnerId("reference-owner"),
    options.scope?.agentId ?? createAgentId("reference-agent"),
    payload,
    failures,
  );
  const authorization = new InMemoryAuthorizationStore(failures);

  return Object.freeze({
    state: productState,
    runCheckpoints: new InMemoryRunCheckpointStore(),
    reliableEvents: productState,
    productState,
    eventSink: new InMemoryReliableEventSink(failures),
    trace: new InMemoryTraceStore(failures),
    payload,
    runPayloadArtifacts,
    payloadProtector,
    audit: new InMemoryAuditLedger(failures),
    authorization,
    deletionState: new InMemorySessionDeletionState(failures),
    memory: new InMemoryMemoryPort(failures),
    model: new ScriptedModelPort(options.model?.descriptors, options.model?.events),
    runtime: new ScriptedAgentRuntime(() => clock.now(), options.runtime?.events),
    runtimeTools: new IdempotentRuntimeToolPort({
      ...(options.runtimeTools?.descriptors
        ? { descriptors: options.runtimeTools.descriptors }
        : {}),
      ...(options.runtimeTools?.execution ? { execution: options.runtimeTools.execution } : {}),
    }),
    secret: new InMemorySecretPort(ids, failures),
    scheduler: new InMemoryScheduler(failures),
    attention: new ScriptedAttentionPort(attentionDecision),
    attentionState: new InMemoryAttentionStatePort(failures),
    delivery: new DeterministicDeliveryPort(
      options.delivery?.results,
      options.delivery?.defaultResult,
    ),
    authority,
    clock,
    ids,
  });
}
