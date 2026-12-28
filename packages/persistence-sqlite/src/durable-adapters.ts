import type {
  AcceptanceStorePort,
  ActionLedgerStorePort,
  AppConnectionStorePort,
  ApplePushStorePort,
  AttentionStatePort,
  AuditLedgerPort,
  AuthorityFence,
  AuthorizationStorePort,
  AutomaticReviewStorePort,
  BackgroundWorkStatePort,
  CacheKeepaliveStorePort,
  CapabilityExecutionHandleStorePort,
  CapabilityInvocationReceiptPort,
  CapabilityInvocationResultPort,
  CapabilityRegistryStorePort,
  ChatAppStorePort,
  ConversationTurnStorePort,
  DecisionLedgerPort,
  DeviceActionStorePort,
  ExecutionEnvironmentStorePort,
  ExternalMemoryProposalStorePort,
  FileLabelStorePort,
  GatewayReadModelPort,
  GovernanceMutationReceiptStorePort,
  InboxStorePort,
  LegacyRunStoragePort,
  MailAllowanceStorePort,
  MainThreadReviewStorePort,
  McpConnectionStorePort,
  McpMemorySyncStorePort,
  McpOAuthStorePort,
  MemoryBasisStorePort,
  MemoryBookStorePort,
  MemoryCaptureBacklogPort,
  MemoryChangeBatchStorePort,
  MemoryCheckupStorePort,
  MemoryEpisodeStorePort,
  MemoryIndexStorePort,
  MemoryProjectionJobStatePort,
  MemoryReminderStorePort,
  MemoryReviewStorePort,
  MissedRecordStorePort,
  ModelAvailabilityStorePort,
  ModelBudgetPort,
  ModelInvocationIdentityPort,
  ModelJobEventStorePort,
  ModelRequestTextIndexPort,
  ModelRouteAlertPort,
  ModelUsageStorePort,
  OwedStorePort,
  OwnerPreferencesStorePort,
  OwnerRuleStorePort,
  OwnerSkillStorePort,
  OwnerTimeZoneStorePort,
  OwnMailboxStorePort,
  PairedDeviceStorePort,
  PayloadBatchPort,
  PayloadStorePort,
  PendingAuthorizationStorePort,
  PerceptionStorePort,
  PhoneCallStorePort,
  ProactiveStorePort,
  ProductMemoryStatePort,
  ProjectGithubStorePort,
  ProjectStorePort,
  RealEvalStorePort,
  ReliableEventPort,
  ReliableEventSinkPort,
  ReviewPrereviewStorePort,
  RunCheckpointStore,
  RunDispatchCandidate,
  RunDispatchPort,
  RunExecutionLease,
  RunExecutionLeaseReceipt,
  RunLifecyclePort,
  RunLogRetentionPort,
  RunPayloadArtifactAuthority,
  RunPayloadArtifactPort,
  RunReconciliationCandidate,
  RunReconciliationPort,
  SandboxExecutionJournalPort,
  SandboxExecutionPreparationPort,
  SandboxJobJournalPort,
  SchedulerPort,
  SensitiveInterceptionStorePort,
  SessionDeletionStatePort,
  SessionDeviceStatePort,
  SkillTrialStorePort,
  SubthreadStorePort,
  ThreadArtifactStorePort,
  ThreadPromptBundleStorePort,
  ThreadRepositoryPort,
  ToolRecoveryStorePort,
  TraceStorePort,
  TrialStorePort,
  VaultStorePort,
  VoiceCallStorePort,
  WebPushStorePort,
} from "@himawari-agent/application";
import type { DeveloperMetricsPort } from "@himawari-agent/application/developer-metrics";
import type { RunObservationStorePort } from "@himawari-agent/application/run-observations";
import type { StepResultStorePort } from "@himawari-agent/application/step-results";
import type { AgentId, OwnerId, ProductAuthorityFence } from "@himawari-agent/domain";
import type {
  EventSubscription,
  RunSnapshot,
  StreamEvent,
  ThreadSnapshot,
} from "@himawari-agent/gateway-contracts";
import type {
  GatewayProjectionMetadata,
  ReliableEventClaim,
  SqliteRecoveryAuthorityScope,
  SqliteStartupRecovery,
} from "./sqlite-durable-operations.js";

export type {
  GatewayProjectionMetadata,
  ReliableEventClaim,
  SqliteRecoveryAuthorityScope,
  SqliteStartupRecovery,
};

export interface SqliteDurableAdapterContext {
  read<TResult>(operation: string, payload: unknown): Promise<TResult>;
  write<TResult>(operation: string, payload: unknown): Promise<TResult>;
}

export interface SqliteReliableEventOutbox {
  claim(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly claimId: string;
    readonly claimedAt: string;
    readonly expiresAt: string;
    readonly limit: number;
  }): Promise<readonly ReliableEventClaim[]>;
  acknowledge(input: {
    readonly eventId: string;
    readonly claimId: string;
    readonly publishedAt: string;
    readonly acknowledgementRef: string;
  }): Promise<ReliableEventClaim["event"]>;
}

export interface SqliteReliableEventConsumerDeduplicator {
  consumeOnce(input: {
    readonly consumerId: string;
    readonly eventId: string;
    readonly processedAt: string;
  }): Promise<boolean>;
}

export interface SqliteGatewayReadModel extends GatewayReadModelPort {
  upsertThreadSnapshot(snapshot: ThreadSnapshot): Promise<ThreadSnapshot>;
  upsertRunSnapshot(snapshot: RunSnapshot): Promise<RunSnapshot>;
  appendEvent(event: StreamEvent): Promise<StreamEvent>;
  setRetentionWatermark(sequence: number, updatedAt: string): Promise<GatewayProjectionMetadata>;
  metadata(): Promise<GatewayProjectionMetadata>;
}

export class SqliteDurableAdapters {
  private readonly context: SqliteDurableAdapterContext;

  constructor(context: SqliteDurableAdapterContext) {
    this.context = context;
  }

  runLifecycle(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
    now: () => string,
  ): RunLifecyclePort {
    return Object.freeze<RunLifecyclePort>({
      readRun: (runId) => this.context.read("runLifecycle.read", { ownerId, agentId, runId }),
      transitionRun: (input) =>
        this.context.write("runLifecycle.transition", {
          ownerId,
          agentId,
          authority,
          input,
          now: now(),
        }),
      cancelRun: (input) =>
        this.context.write("runLifecycle.cancel", {
          ownerId,
          agentId,
          authority,
          input,
          now: now(),
        }),
      completeRun: (input) =>
        this.context.write("runLifecycle.complete", {
          ownerId,
          agentId,
          authority,
          input,
          now: now(),
        }),
      finishBackgroundRun: (input) =>
        this.context.write("runLifecycle.finishBackground", {
          ownerId,
          agentId,
          authority,
          input,
          now: now(),
        }),
      listBackgroundRuns: () =>
        this.context.read("runLifecycle.listBackground", { ownerId, agentId, now: now() }),
      listUnattendedRuns: (input) =>
        this.context.read("runLifecycle.listUnattended", { ownerId, agentId, ...input }),
    });
  }

  reliableEventPort(ownerId: OwnerId, agentId: AgentId): ReliableEventPort {
    return Object.freeze<ReliableEventPort>({
      append: (event) =>
        this.context.write("event.append", {
          ownerId,
          agentId,
          event,
        }),
      listPending: (limit) => this.context.read("event.listPending", { ownerId, agentId, limit }),
      markPublished: (eventId, publishedAt) =>
        this.context.write("event.markPublished", {
          ownerId,
          agentId,
          eventId,
          publishedAt,
        }),
    });
  }

  runCheckpointStore(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
    now: () => string,
  ): RunCheckpointStore {
    return Object.freeze<RunCheckpointStore>({
      read: (runId) => this.context.read("runCheckpoint.read", { ownerId, agentId, runId }),
      compareAndSet: (input) =>
        this.context.write("runCheckpoint.compareAndSet", {
          ownerId,
          agentId,
          authority,
          ...input,
          updatedAt: now(),
        }),
    });
  }

  runReconciliation(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
    authorityLease: AuthorityFence,
    consumerId: string,
  ): RunReconciliationPort {
    const scope = { ownerId, agentId, authority, authorityLease, consumerId };
    return Object.freeze<RunReconciliationPort>({
      settleExpired: (input) =>
        this.context.write("runDispatch.settleExpired", { ...scope, input }),
      quarantine: (input) => this.context.write("runDispatch.quarantine", { ...scope, input }),
      failUnstarted: (input) =>
        this.context.write("runDispatch.failUnstarted", { ...scope, input }),
    });
  }

  runDispatch(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
    authorityLease: AuthorityFence,
    consumerId: string,
  ): RunDispatchPort {
    const scope = { ownerId, agentId, authority, authorityLease, consumerId };
    return Object.freeze<RunDispatchPort>({
      listClaimable: (input) =>
        this.context.read<readonly RunDispatchCandidate[]>("runDispatch.listClaimable", {
          ...scope,
          input,
        }),
      listSetAside: (input) =>
        this.context.read<Awaited<ReturnType<RunDispatchPort["listSetAside"]>>>(
          "runDispatch.listSetAside",
          { ...scope, input },
        ),
      noteWaitingFor: (input) =>
        this.context.write<void>("runDispatch.noteWaitingFor", { ...scope, input }),
      listReconciliationRequired: (input) =>
        this.context.read<readonly RunReconciliationCandidate[]>(
          "runDispatch.listReconciliationRequired",
          { ...scope, input },
        ),
      claim: (input) =>
        this.context.write<RunExecutionLeaseReceipt>("runDispatch.claim", {
          ...scope,
          input,
        }),
      renew: (input) =>
        this.context.write<RunExecutionLeaseReceipt>("runDispatch.renew", {
          ...scope,
          input,
        }),
      release: (input) =>
        this.context.write<RunExecutionLeaseReceipt>("runDispatch.release", {
          ...scope,
          input,
        }),
      assertHeld: (input) =>
        this.context.read<RunExecutionLease>("runDispatch.assertHeld", {
          ...scope,
          input,
        }),
      currentExecutionLease: (input) =>
        this.context.read<RunExecutionLease | undefined>("runDispatch.currentExecutionLease", {
          ...scope,
          input,
        }),
    });
  }

  reliableEventOutbox(): SqliteReliableEventOutbox {
    return Object.freeze<SqliteReliableEventOutbox>({
      claim: (input) => this.context.write("event.claim", input),
      acknowledge: (input) => this.context.write("event.acknowledge", input),
    });
  }

  reliableEventConsumerDeduplicator(): SqliteReliableEventConsumerDeduplicator {
    return Object.freeze<SqliteReliableEventConsumerDeduplicator>({
      consumeOnce: (input) => this.context.write("event.consumeOnce", input),
    });
  }

  traceStore(): TraceStorePort {
    return Object.freeze<TraceStorePort>({
      appendNext: (event) => this.context.write("trace.appendNext", { event }),
      append: (event) => this.context.write("trace.append", { event }),
      readRun: (runId, afterSequence, limit) =>
        this.context.read("trace.readRun", { runId, afterSequence, limit }),
      readSession: (sessionId, afterRecordedAt, limit) =>
        this.context.read("trace.readSession", { sessionId, afterRecordedAt, limit }),
      readRecentByType: (input) => this.context.read("trace.readRecentByType", input),
    });
  }

  payloadStore(ownerId: OwnerId, agentId: AgentId): PayloadStorePort {
    return Object.freeze<PayloadStorePort>({
      put: (payload) => this.context.write("payload.put", { ownerId, agentId, payload }),
      get: (ref) => this.context.read("payload.get", { ownerId, agentId, ref }),
      delete: (ref) => this.context.write("payload.delete", { ownerId, agentId, ref }),
    });
  }

  payloadBatch(ownerId: OwnerId, agentId: AgentId): PayloadBatchPort {
    return Object.freeze<PayloadBatchPort>({
      getMany: (refs) => this.context.read("payload.getMany", { ownerId, agentId, refs }),
    });
  }

  runPayloadArtifactPort(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: RunPayloadArtifactAuthority,
    now: () => string,
  ): RunPayloadArtifactPort {
    return Object.freeze<RunPayloadArtifactPort>({
      lookup: (input) =>
        this.context.read("runPayloadArtifact.lookup", {
          ownerId,
          agentId,
          ...input,
          authority: {
            product: authority.product,
            leaseId: authority.lease.leaseId,
            leaseFencingToken: authority.lease.fencingToken,
          },
          now: now(),
        }),
      commit: (input) =>
        this.context.write("runPayloadArtifact.commit", {
          ownerId,
          agentId,
          ...input,
          authority: {
            product: authority.product,
            leaseId: authority.lease.leaseId,
            leaseFencingToken: authority.lease.fencingToken,
          },
          now: now(),
        }),
      appendConversation: (input) =>
        this.context.write("runPayloadArtifact.appendConversation", {
          ownerId,
          agentId,
          purpose: "runtime_history",
          operationKey: "conversation",
          ...input,
          authority: {
            product: authority.product,
            leaseId: authority.lease.leaseId,
            leaseFencingToken: authority.lease.fencingToken,
          },
          now: now(),
        }),
      readConversation: (head) =>
        this.context.read("runPayloadArtifact.readConversation", {
          ownerId,
          agentId,
          runId: head.runId,
          purpose: "runtime_history",
          operationKey: "conversation",
          head,
          authority: {
            product: authority.product,
            leaseId: authority.lease.leaseId,
            leaseFencingToken: authority.lease.fencingToken,
          },
          now: now(),
        }),
      conversationHead: (runId) =>
        this.context.read("runPayloadArtifact.conversationHead", {
          ownerId,
          agentId,
          runId,
          purpose: "runtime_history",
          operationKey: "conversation",
          authority: {
            product: authority.product,
            leaseId: authority.lease.leaseId,
            leaseFencingToken: authority.lease.fencingToken,
          },
          now: now(),
        }),
    });
  }

  auditLedger(): AuditLedgerPort {
    return Object.freeze<AuditLedgerPort>({
      append: (record) => this.context.write("audit.append", { record }),
      listByAgent: (agentId, afterId) =>
        this.context.read("audit.listByAgent", { agentId, afterId }),
    });
  }

  automaticReviewStore(): AutomaticReviewStorePort {
    return Object.freeze<AutomaticReviewStorePort>({
      readDelegation: (input) => this.context.read("automaticReview.readDelegation", input),
      get: (reviewId) => this.context.read("automaticReview.get", { reviewId }),
      claim: (input) => this.context.write("automaticReview.claim", { input }),
      finish: (input) => this.context.write("automaticReview.finish", { input }),
    });
  }

  authorizationStore(): AuthorizationStorePort {
    return Object.freeze<AuthorizationStorePort>({
      isPolicyAuthorizationCurrent: async ({ ownerId, agentId, key, revision }) => {
        const state = await this.context.read<
          { revision: number; value: { enabled?: boolean } } | undefined
        >("readScopedState", { ownerId, agentId, key });
        return state?.revision === revision && state.value.enabled === true;
      },
      getAuthorizationReservation: (id) =>
        this.context.read("authorization.reservation.get", { id }),
      reserveAuthorization: (input) => this.context.write("authorization.reserve", { input }),
      releaseAuthorization: (input) => this.context.write("authorization.release", { input }),
      commitAuthorization: (input) => this.context.write("authorization.commit", { input }),
      createApproval: (request, approvedWith) =>
        this.context.write("authorization.createApproval", { request, approvedWith }),
      findApprovalByIntent: (intentId) =>
        this.context.read("authorization.findApprovalByIntent", { intentId }),
      getApproval: (approvalRequestId) =>
        this.context.read("authorization.getApproval", { approvalRequestId }),
      listApprovals: (ownerId, agentId, filter) =>
        this.context.read("authorization.listApprovals", {
          ownerId,
          agentId,
          status: filter?.status ?? null,
        }),
      approvalChangeMarker: (ownerId, agentId) =>
        this.context.read("authorization.approvalChangeMarker", { ownerId, agentId }),
      resolveApproval: (input) => this.context.write("authorization.resolveApproval", { input }),
      listGrants: (ownerId, agentId) =>
        this.context.read("authorization.listGrants", { ownerId, agentId }),
      consumeGrant: (input) => this.context.write("authorization.consumeGrant", { input }),
      revokeGrant: (grantId, revokedAt, reasonCode, expectedRevision) =>
        this.context.write("authorization.revokeGrant", {
          grantId,
          revokedAt,
          reasonCode,
          expectedRevision,
        }),
    });
  }

  governanceMutationReceiptStore(): GovernanceMutationReceiptStorePort {
    return Object.freeze<GovernanceMutationReceiptStorePort>({
      get: (ownerId, agentId, idempotencyKey) =>
        this.context.read("governance.receipt.get", { ownerId, agentId, idempotencyKey }),
      create: (receipt) => this.context.write("governance.receipt.create", { receipt }),
      complete: (receipt, expectedRevision) =>
        this.context.write("governance.receipt.complete", { receipt, expectedRevision }),
    });
  }

  capabilityStore(
    ownerId: OwnerId,
    agentId: AgentId,
  ): CapabilityRegistryStorePort & CapabilityExecutionHandleStorePort {
    return Object.freeze<CapabilityRegistryStorePort & CapabilityExecutionHandleStorePort>({
      create: (record) => this.context.write("capability.create", { ownerId, agentId, record }),
      get: (capabilityRef) =>
        this.context.read("capability.get", { ownerId, agentId, capabilityRef }),
      list: () => this.context.read("capability.list", { ownerId, agentId }),
      save: (record, expectedRevision) =>
        this.context.write("capability.save", {
          ownerId,
          agentId,
          record,
          expectedRevision,
        }),
      listScheduledJobRefs: (capabilityRef) =>
        this.context.read("capability.listScheduledJobRefs", { ownerId, agentId, capabilityRef }),
      invalidateCapabilityAuthority: (record, expectedRevision, revokedAt) =>
        this.context.write("capability.invalidateAuthority", {
          ownerId,
          agentId,
          record,
          expectedRevision,
          revokedAt,
        }),
      switchCapabilityVersion: (record, expectedRevision, switchedAt) =>
        this.context.write("capability.switchVersion", {
          ownerId,
          agentId,
          record,
          expectedRevision,
          switchedAt,
        }),
      applyCapabilityUpgrades: (upgrades, upgradedAt, registrations = []) =>
        this.context.write("capability.applyUpgrades", {
          ownerId,
          agentId,
          upgrades,
          upgradedAt,
          registrations,
        }),
      createExecutionHandle: (handle, options) =>
        this.context.write("capability.createHandle", { handle, options }),
      listRunExecutionHandles: (runId, at) =>
        this.context.read("capability.listRunHandles", { ownerId, agentId, runId, at }),
      getExecutionHandle: (handleRef) =>
        this.context.read("capability.getHandle", { ownerId, agentId, handleRef }),
      revokeExecutionHandle: (handleRef, revokedAt) =>
        this.context.write("capability.revokeHandle", {
          ownerId,
          agentId,
          handleRef,
          revokedAt,
        }),
      consumeExecutionHandle: (input) => this.context.write("capability.consumeHandle", { input }),
      revokeCapabilityHandles: (capabilityRef, revokedAt) =>
        this.context.write("capability.revokeHandles", {
          ownerId,
          agentId,
          capabilityRef,
          revokedAt,
        }),
      endRunExecutionHandles: (runId, endedAt) =>
        this.context.write("capability.endRunHandles", {
          ownerId,
          agentId,
          runId,
          endedAt,
        }),
    });
  }

  capabilityInvocationReceiptPort(
    ownerId: OwnerId,
    agentId: AgentId,
  ): CapabilityInvocationReceiptPort {
    return Object.freeze<CapabilityInvocationReceiptPort>({
      consume: (input) =>
        this.context.write("capabilityInvocation.consume", { ownerId, agentId, input }),
      read: (input) => this.context.read("capabilityInvocation.read", { ownerId, agentId, input }),
    });
  }

  sandboxExecutionPreparations(
    ownerId: OwnerId,
    agentId: AgentId,
  ): SandboxExecutionPreparationPort {
    return Object.freeze<SandboxExecutionPreparationPort>({
      listRecoveryCandidates: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.listRecoveryCandidates", {
          ownerId,
          agentId,
          input,
        }),
      scheduleRecovery: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.scheduleRecovery", {
          ownerId,
          agentId,
          input,
        }),
      beginReservationRecovery: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.beginReservationRecovery", {
          ownerId,
          agentId,
          input,
        }),
      finishReservationRecovery: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.finishReservationRecovery", {
          ownerId,
          agentId,
          input,
        }),
      validatePreparation: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.validatePreparation", {
          ownerId,
          agentId,
          input,
        }),
      releaseReservation: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.releaseReservation", {
          ownerId,
          agentId,
          input,
        }),
      interruptReservation: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.interruptReservation", {
          ownerId,
          agentId,
          input,
        }),
      listRunningPrograms: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.listRunningPrograms", {
          ownerId,
          agentId,
          input,
        }),
      readRunInventory: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.readRunInventory", {
          ownerId,
          agentId,
          input,
        }),
      readQueuedByInvocation: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.readQueuedByInvocation", {
          ownerId,
          agentId,
          input,
        }),
      enqueue: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.enqueue", { ownerId, agentId, input }),
      rebindQueued: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.rebindQueued", {
          ownerId,
          agentId,
          input,
        }),
      cancelQueued: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.cancelQueued", {
          ownerId,
          agentId,
          input,
        }),
      reserve: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.reserve", { ownerId, agentId, input }),
      bindAndStart: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.bindAndStart", {
          ownerId,
          agentId,
          input,
        }),
      readAdmission: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.readAdmission", {
          ownerId,
          agentId,
          input,
        }),
      assertResultAuthority: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.assertResultAuthority", {
          ownerId,
          agentId,
          input,
        }),
      authorizeReservationResult: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.authorizeReservationResult", {
          ownerId,
          agentId,
          input,
        }),
      readAdmissionByInvocation: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.readAdmissionByInvocation", {
          ownerId,
          agentId,
          input,
        }),
      readAdmissionByResource: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.readAdmissionByResource", {
          ownerId,
          agentId,
          input,
        }),
      listAdmissions: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.listAdmissions", {
          ownerId,
          agentId,
          input,
        }),
    });
  }

  executionEnvironmentStore(ownerId: OwnerId, agentId: AgentId): ExecutionEnvironmentStorePort {
    const operation = (name: keyof ExecutionEnvironmentStorePort) =>
      `capabilityInvocation.executionEnvironment.${name}`;
    return Object.freeze<ExecutionEnvironmentStorePort>({
      reserve: (input) => this.context.write(operation("reserve"), { ownerId, agentId, input }),
      beginCreate: (input) =>
        this.context.write(operation("beginCreate"), { ownerId, agentId, input }),
      recordCreated: (input) =>
        this.context.write(operation("recordCreated"), { ownerId, agentId, input }),
      recordCreateUnknown: (input) =>
        this.context.write(operation("recordCreateUnknown"), { ownerId, agentId, input }),
      linkCall: (input) => this.context.write(operation("linkCall"), { ownerId, agentId, input }),
      completeCall: (input) =>
        this.context.write(operation("completeCall"), { ownerId, agentId, input }),
      requestStop: (input) =>
        this.context.write(operation("requestStop"), { ownerId, agentId, input }),
      acknowledgeStop: (input) =>
        this.context.write(operation("acknowledgeStop"), { ownerId, agentId, input }),
      acceptRelease: (input) =>
        this.context.write(operation("acceptRelease"), { ownerId, agentId, input }),
      read: (environmentId) =>
        this.context.read(operation("read"), { ownerId, agentId, input: { environmentId } }),
      readRun: (runId) =>
        this.context.read(operation("readRun"), { ownerId, agentId, input: { runId } }),
      listLeftovers: (input) =>
        this.context.read(operation("listLeftovers"), { ownerId, agentId, input }),
    });
  }

  sandboxExecutionJournal(ownerId: OwnerId, agentId: AgentId): SandboxExecutionJournalPort {
    return Object.freeze<SandboxExecutionJournalPort>({
      admit: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.admit", { ownerId, agentId, input }),
      read: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.read", { ownerId, agentId, input }),
      listPending: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.listPending", {
          ownerId,
          agentId,
          input,
        }),
      beginRecovery: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.beginRecovery", {
          ownerId,
          agentId,
          input,
        }),
      finishRecovery: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.finishRecovery", {
          ownerId,
          agentId,
          input,
        }),
      interruptRecovery: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.interruptRecovery", {
          ownerId,
          agentId,
          input,
        }),
      start: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.start", { ownerId, agentId, input }),
      append: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.append", { ownerId, agentId, input }),
      recordOperation: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.recordOperation", {
          ownerId,
          agentId,
          input,
        }),
      readResultRecovery: (input) =>
        this.context.read("capabilityInvocation.sandboxV2.readResultRecovery", {
          ownerId,
          agentId,
          input,
        }),
      importResult: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.importResult", {
          ownerId,
          agentId,
          input,
        }),
      prepareIntent: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.prepareIntent", {
          ownerId,
          agentId,
          input,
        }),
      dispatchIntent: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.dispatchIntent", {
          ownerId,
          agentId,
          input,
        }),
      acknowledgeIntent: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.acknowledgeIntent", {
          ownerId,
          agentId,
          input,
        }),
      observeIntent: (input) =>
        this.context.write("capabilityInvocation.sandboxV2.observeIntent", {
          ownerId,
          agentId,
          input,
        }),
    });
  }

  sandboxJobJournal(ownerId: OwnerId, agentId: AgentId): SandboxJobJournalPort {
    return Object.freeze<SandboxJobJournalPort>({
      readByInvocation: (input) =>
        this.context.read("capabilityInvocation.sandboxByInvocation", { ownerId, agentId, input }),
      listPending: (input) =>
        this.context.read("capabilityInvocation.sandboxListPending", { ownerId, agentId, input }),
      admit: (input) =>
        this.context.write("capabilityInvocation.sandboxAdmit", { ownerId, agentId, input }),
      append: (input) =>
        this.context.write("capabilityInvocation.sandboxAppend", { ownerId, agentId, input }),
      read: (input) =>
        this.context.read("capabilityInvocation.sandboxRead", { ownerId, agentId, input }),
    });
  }

  capabilityInvocationResultPort(
    ownerId: OwnerId,
    agentId: AgentId,
  ): CapabilityInvocationResultPort {
    return Object.freeze<CapabilityInvocationResultPort>({
      lookupFrozen: (input) =>
        this.context.read("capabilityInvocationResult.lookupFrozen", {
          ownerId,
          agentId,
          input,
        }),
      observeOutput: (input) =>
        this.context.write("capabilityInvocationResult.observeOutput", {
          ownerId,
          agentId,
          input,
        }),
      lookupOutput: (input) =>
        this.context.read("capabilityInvocationResult.lookupOutput", {
          ownerId,
          agentId,
          input,
        }),
    });
  }

  modelBudgetPort(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
    authorityLease: AuthorityFence,
  ): ModelBudgetPort {
    const scope = { ownerId, agentId, authority, authorityLease };
    return Object.freeze<ModelBudgetPort>({
      read: (input) => this.context.read("modelBudget.read", { scope, input }),
      reserve: (input) => this.context.write("modelBudget.reserve", { scope, input }),
      markStarted: (input) => this.context.write("modelBudget.markStarted", { scope, input }),
      settle: (input) => this.context.write("modelBudget.settle", { scope, input }),
      markUnknown: (input) => this.context.write("modelBudget.markUnknown", { scope, input }),
      releaseReserved: (input) =>
        this.context.write("modelBudget.releaseReserved", { scope, input }),
      finalize: (input) => this.context.write("modelBudget.finalize", { scope, input }),
    });
  }

  modelInvocationIdentityPort(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
    authorityLease: AuthorityFence,
  ): ModelInvocationIdentityPort {
    const scope = { ownerId, agentId, authority, authorityLease };
    return Object.freeze<ModelInvocationIdentityPort>({
      begin: (input) => this.context.write("modelInvocation.begin", { scope, input }),
      markStarted: (input) => this.context.write("modelInvocation.markStarted", { scope, input }),
      releaseReserved: (input) =>
        this.context.write("modelInvocation.releaseReserved", { scope, input }),
      settle: (input) => this.context.write("modelInvocation.settle", { scope, input }),
      settleRejected: (input) =>
        this.context.write("modelInvocation.settleRejected", { scope, input }),
      markUnknown: (input) => this.context.write("modelInvocation.markUnknown", { scope, input }),
      read: (input) => this.context.read("modelInvocation.read", { scope, input }),
    });
  }

  scheduler(): SchedulerPort {
    return Object.freeze<SchedulerPort>({
      read: (jobId) => this.context.read("scheduler.read", { jobId }),
      upsert: (job, expectedRevision) =>
        this.context.write("scheduler.upsert", { job, expectedRevision }),
      listDue: (at, limit) => this.context.read("scheduler.listDue", { at, limit }),
      cancel: (jobId, expectedRevision) =>
        this.context.write("scheduler.cancel", { jobId, expectedRevision }),
    });
  }

  backgroundWorkState(): BackgroundWorkStatePort {
    return Object.freeze<BackgroundWorkStatePort>({
      readJob: (jobId) => this.context.read("background.readJob", { jobId }),
      saveJob: (job, expectedRevision) =>
        this.context.write("background.saveJob", { job, expectedRevision }),
      readOccurrence: (occurrenceId) =>
        this.context.read("background.readOccurrence", { occurrenceId }),
      createOccurrence: (occurrence) =>
        this.context.write("background.createOccurrence", { occurrence }),
      reserveAdmission: (input) => this.context.write("background.reserveAdmission", { input }),
      claimOccurrence: (input) => this.context.write("background.claimOccurrence", { input }),
      settleOccurrence: (input) => this.context.write("background.settleOccurrence", { input }),
      listByJob: (jobId, limit) => this.context.read("background.listByJob", { jobId, limit }),
      listRecoverable: (ownerId, agentId, now, limit) =>
        this.context.read("background.listRecoverable", { ownerId, agentId, now, limit }),
    });
  }

  attentionState(): AttentionStatePort {
    return Object.freeze<AttentionStatePort>({
      readPolicyState: (ownerId, agentId) =>
        this.context.read("attention.readPolicy", { ownerId, agentId }),
      commitDecision: (input) => this.context.write("attention.commitDecision", { input }),
      readDelivery: (requestId) => this.context.read("attention.readDelivery", { requestId }),
      claimDelivery: (requestId, clientId, claimedAt) =>
        this.context.write("attention.claimDelivery", { requestId, clientId, claimedAt }),
      settleDelivery: (input) => this.context.write("attention.settleDelivery", { input }),
    });
  }

  sessionDeletionState(): SessionDeletionStatePort {
    return Object.freeze<SessionDeletionStatePort>({
      create: (record) => this.context.write("deletion.create", { record }),
      get: (deletionId) => this.context.read("deletion.get", { deletionId }),
      save: (record, expectedRevision) =>
        this.context.write("deletion.save", { record, expectedRevision }),
    });
  }

  sessionDeviceState(): SessionDeviceStatePort {
    return Object.freeze<SessionDeviceStatePort>({
      readSession: (sessionId) => this.context.read("identity.readSession", { sessionId }),
      findSessionByAuthenticationRef: (authenticationRef) =>
        this.context.read("identity.findSessionByAuthenticationRef", { authenticationRef }),
      listSessions: (ownerId, includeRevoked) =>
        this.context.read("identity.listSessions", { ownerId, includeRevoked }),
      listDevices: (ownerId, includeRevoked) =>
        this.context.read("identity.listDevices", { ownerId, includeRevoked }),
      saveDevice: (device, expectedRevision) =>
        this.context.write("identity.saveDevice", { device, expectedRevision }),
      revokeDevice: (deviceId, expectedRevision, revokedAt) =>
        this.context.write("identity.revokeDevice", { deviceId, expectedRevision, revokedAt }),
      saveSession: (session, expectedRevision) =>
        this.context.write("identity.saveSession", { session, expectedRevision }),
      revokeSession: (sessionId, expectedRevision, revokedAt) =>
        this.context.write("identity.revokeSession", { sessionId, expectedRevision, revokedAt }),
    });
  }

  productMemoryState(): ProductMemoryStatePort {
    return Object.freeze<ProductMemoryStatePort>({
      read: (memoryId) => this.context.read("memory.read", { memoryId }),
      readMany: (input) => this.context.read("memory.readMany", input),
      searchActive: (input) => this.context.read("memory.searchActive", input),
      save: (memory, expectedRevision) =>
        this.context.write("memory.save", { memory, expectedRevision }),
      saveWithProjection: (input) => this.context.write("memory.saveWithProjection", input),
      downstreamOf: (input) => this.context.read("memory.downstreamOf", input),
      upstreamOf: (input) => this.context.read("memory.upstreamOf", input),
      listActive: (ownerId, agentId) =>
        this.context.read("memory.listActive", { ownerId, agentId }),
      markUsed: (memoryIds, usedAt) => this.context.write("memory.markUsed", { memoryIds, usedAt }),
      appendHistory: (input) => this.context.write("memory.appendHistory", input),
      listHistory: (input) => this.context.read("memory.listHistory", input),
      readHistory: (input) => this.context.read("memory.readHistory", input),
      listHistoryAfter: (input) => this.context.read("memory.listHistoryAfter", input),
      numbers: (input) => this.context.read("memory.numbers", input),
      byNumber: (input) => this.context.read("memory.byNumber", input),
    });
  }

  memoryIndex(): MemoryIndexStorePort {
    return Object.freeze<MemoryIndexStorePort>({
      upsert: (document) => this.context.write("memoryIndex.upsert", { document }),
      delete: (memoryId) => this.context.write("memoryIndex.delete", { memoryId }),
      clearScope: (ownerId, agentId) =>
        this.context.write("memoryIndex.clearScope", { ownerId, agentId }),
      search: (input) => this.context.read("memoryIndex.search", input),
      listUnindexed: (input) => this.context.read("memoryIndex.listUnindexed", input),
    });
  }

  memoryBasis(): MemoryBasisStorePort {
    return Object.freeze<MemoryBasisStorePort>({
      readBasis: (changeId) => this.context.read("memoryBasis.readBasis", { changeId }),
      readBasisChain: (input) => this.context.read("memoryBasis.readBasisChain", input),
      listHeldPairs: (input) => this.context.read("memoryBasis.listHeldPairs", input),
    });
  }

  memoryBook(): MemoryBookStorePort {
    return Object.freeze<MemoryBookStorePort>({
      readSettings: (scope) => this.context.read("memoryBook.readSettings", scope),
      writeSettings: (input) => this.context.write("memoryBook.writeSettings", input),
      markViewed: (input) => this.context.write("memoryBook.markViewed", input),
      setProfilePin: (input) => this.context.write("memoryBook.setProfilePin", input),
      listProfilePins: (scope) => this.context.read("memoryBook.listProfilePins", scope),
      latestGeneration: (scope) => this.context.read("memoryBook.latestGeneration", scope),
      directGeneration: (scope) => this.context.write("memoryBook.directGeneration", scope),
      listInactive: (input) => this.context.read("memory.listInactive", input),
      listExpiredTrash: (input) => this.context.read("memoryBook.listExpiredTrash", input),
      listSubCategories: (scope) => this.context.read("memoryBook.listSubCategories", scope),
      recordPeople: (input) => this.context.write("memoryBook.recordPeople", input),
      listPeople: (scope) => this.context.read("memoryBook.listPeople", scope),
      listPersonSuggestions: (scope) =>
        this.context.read("memoryBook.listPersonSuggestions", scope),
      decidePersonSuggestion: (input) =>
        this.context.write("memoryBook.decidePersonSuggestion", input),
      createImportBatch: (input) => this.context.write("memoryBook.createImportBatch", input),
      listImportBatches: (input) => this.context.read("memoryBook.listImportBatches", input),
      markImportUndone: (input) => this.context.write("memoryBook.markImportUndone", input),
      findOwnerMessages: (input) => this.context.read("memoryBook.findOwnerMessages", input),
    });
  }

  memoryCheckup(): MemoryCheckupStorePort {
    return Object.freeze<MemoryCheckupStorePort>({
      listWeek: (input) => this.context.read("memoryCheckup.listWeek", input),
      createWeek: (input) => this.context.write("memoryCheckup.createWeek", input),
      read: (input) => this.context.read("memoryCheckup.read", input),
      recordAction: (input) => this.context.write("memoryCheckup.recordAction", input),
      recordUndo: (input) => this.context.write("memoryCheckup.recordUndo", input),
      listConfirmedSince: (input) => this.context.read("memoryCheckup.listConfirmedSince", input),
    });
  }

  reviewPrereview(): ReviewPrereviewStorePort {
    return Object.freeze<ReviewPrereviewStorePort>({
      listDone: (input) => this.context.read("reviewPrereview.listDone", input),
      listRecentFailures: (input) => this.context.read("reviewPrereview.listRecentFailures", input),
      countSince: (input) => this.context.read("reviewPrereview.countSince", input),
      ownerHistory: (input) => this.context.read("reviewPrereview.ownerHistory", input),
      listPairs: (input) => this.context.read("reviewPrereview.listPairs", input),
      record: (input) => this.context.write("reviewPrereview.record", input),
      recordFailure: (input) => this.context.write("reviewPrereview.recordFailure", input),
    });
  }

  externalMemoryProposals(): ExternalMemoryProposalStorePort {
    return Object.freeze<ExternalMemoryProposalStorePort>({
      submit: (input) => this.context.write("externalMemoryProposal.submit", input),
      read: (input) => this.context.read("externalMemoryProposal.read", input),
      readMany: (input) => this.context.read("externalMemoryProposal.readMany", input),
      listWaiting: (input) => this.context.read("externalMemoryProposal.listWaiting", input),
      listPending: (input) => this.context.read("externalMemoryProposal.listPending", input),
      decide: (input) => this.context.write("externalMemoryProposal.decide", input),
      listBatch: (input) => this.context.read("externalMemoryProposal.listBatch", input),
      listBatches: (input) => this.context.read("externalMemoryProposal.listBatches", input),
      countSaved: (input) => this.context.read("externalMemoryProposal.countSaved", input),
      listSaved: (input) => this.context.read("externalMemoryProposal.listSaved", input),
      undoBatch: (input) => this.context.write("externalMemoryProposal.undoBatch", input),
      dropDiscardedText: (input) =>
        this.context.write("externalMemoryProposal.dropDiscardedText", input),
    });
  }

  mcpMemorySync(): McpMemorySyncStorePort {
    return Object.freeze<McpMemorySyncStorePort>({
      push: (input) => this.context.write("mcpMemorySync.push", input),
      limits: (input) => this.context.read("mcpMemorySync.limits", input),
      projectNotes: (input) => this.context.read("mcpMemorySync.projectNotes", input),
      replacedMemory: (input) => this.context.read("mcpMemorySync.replacedMemory", input),
      overview: (input) => this.context.read("mcpMemorySync.overview", input),
      decideProject: (input) => this.context.write("mcpMemorySync.decideProject", input),
      resolveAttention: (input) => this.context.write("mcpMemorySync.resolveAttention", input),
    });
  }

  vault(): VaultStorePort {
    return Object.freeze<VaultStorePort>({
      listItems: (input) => this.context.read("vault.listItems", input),
      readManifest: (input) => this.context.read("vault.readManifest", input),
      applyChange: (input) => this.context.write("vault.applyChange", input),
      createRequest: (input) => this.context.write("vault.createRequest", input),
      readRequest: (input) => this.context.read("vault.readRequest", input),
      listPendingRequests: (input) => this.context.read("vault.listPendingRequests", input),
      decideRequest: (input) => this.context.write("vault.decideRequest", input),
      expireOverdue: (input) => this.context.write("vault.expireOverdue", input),
      recordUsage: (input) => this.context.write("vault.recordUsage", input),
      listUsage: (input) => this.context.read("vault.listUsage", input),
    });
  }

  mcpOAuth(): McpOAuthStorePort {
    return Object.freeze<McpOAuthStorePort>({
      registerClient: (input) => this.context.write("mcpOAuth.registerClient", input),
      readClient: (input) => this.context.read("mcpOAuth.readClient", input),
      bindGrant: (input) => this.context.write("mcpOAuth.bindGrant", input),
      issueTokens: (input) => this.context.write("mcpOAuth.issueTokens", input),
      findAccess: (input) => this.context.read("mcpOAuth.findAccess", input),
      rotateRefresh: (input) => this.context.write("mcpOAuth.rotateRefresh", input),
      revokeToken: (input) => this.context.write("mcpOAuth.revokeToken", input),
      pruneExpired: (input) => this.context.write("mcpOAuth.pruneExpired", input),
    });
  }

  mcpConnections(): McpConnectionStorePort {
    return Object.freeze<McpConnectionStorePort>({
      list: (input) => this.context.read("mcpConnection.list", input),
      read: (input) => this.context.read("mcpConnection.read", input),
      change: (input) => this.context.write("mcpConnection.change", input),
      touch: (input) => this.context.write("mcpConnection.touch", input),
      addUsage: (input) => this.context.write("mcpConnection.addUsage", input),
      usage: (input) => this.context.read("mcpConnection.usage", input),
    });
  }

  ownerRules(): OwnerRuleStorePort {
    return Object.freeze<OwnerRuleStorePort>({
      list: (input) => this.context.read("ownerRule.list", input),
      read: (input) => this.context.read("ownerRule.read", input),
      create: (input) => this.context.write("ownerRule.create", input),
      setStatus: (input) => this.context.write("ownerRule.setStatus", input),
    });
  }

  acceptance(): AcceptanceStorePort {
    return Object.freeze<AcceptanceStorePort>({
      begin: (input) => this.context.write("acceptance.begin", input),
      addRun: (input) => this.context.write("acceptance.addRun", input),
      report: (input) => this.context.write("acceptance.report", input),
      finish: (input) => this.context.write("acceptance.finish", input),
      read: (input) => this.context.read("acceptance.read", input),
      list: (input) => this.context.read("acceptance.list", input),
    });
  }

  projects(): ProjectStorePort {
    return Object.freeze<ProjectStorePort>({
      create: (input) => this.context.write("project.create", input),
      setCoordinator: (input) => this.context.write("project.setCoordinator", input),
      coordinatedBy: (input) => this.context.read("project.coordinatedBy", input),
      keepWords: (input) => this.context.write("project.keepWords", input),
      drop: (input) => this.context.write("project.drop", input),
      listDrops: (input) => this.context.read("project.listDrops", input),
      keepForFinal: (input) => this.context.write("project.keepForFinal", input),
      addLetter: (input) => this.context.write("project.addLetter", input),
      settleLetter: (input) => this.context.write("project.settleLetter", input),
      listLetters: (input) => this.context.read("project.listLetters", input),
      addNote: (input) => this.context.write("project.addNote", input),
      removeNote: (input) => this.context.write("project.removeNote", input),
      listNotes: (input) => this.context.read("project.listNotes", input),
      listWords: (input) => this.context.read("project.listWords", input),
      listOwnerMessages: (input) => this.context.read("project.listOwnerMessages", input),
      questionBefore: (input) => this.context.read("project.questionBefore", input),
      noteQuestion: (input) => this.context.write("project.noteQuestion", input),
      askedAt: (input) => this.context.read("project.askedAt", input),
      readLimit: (input) => this.context.read("project.readLimit", input),
      setLimit: (input) => this.context.write("project.setLimit", input),
      listHeardWords: (input) => this.context.read("project.listHeardWords", input),
      markAnswered: (input) => this.context.write("project.markAnswered", input),
      placeOrder: (input) => this.context.write("project.placeOrder", input),
      read: (input) => this.context.read("project.read", input),
      list: (input) => this.context.read("project.list", input),
      setRequirements: (input) => this.context.write("project.setRequirements", input),
      setReminders: (input) => this.context.write("project.setReminders", input),
      addVersion: (input) => this.context.write("project.addVersion", input),
      openLine: (input) => this.context.write("project.openLine", input),
      openOnline: (input) => this.context.write("project.openOnline", input),
      setComputer: (input) => this.context.write("project.setComputer", input),
      listLeftOnline: (input) => this.context.read("project.listLeftOnline", input),
      closeOnline: (input) => this.context.write("project.closeOnline", input),
      readBudget: (input) => this.context.read("project.readBudget", input),
      readLine: (input) => this.context.read("project.readLine", input),
      resumeLine: (input) => this.context.write("project.resumeLine", input),
      rememberRun: (input) => this.context.write("project.rememberRun", input),
      projectsOfRuns: (input) => this.context.read("project.projectsOfRuns", input),
      listEndedRuns: (input) => this.context.read("project.listEndedRuns", input),
      markReported: (input) => this.context.write("project.markReported", input),
    });
  }

  projectGithub(): ProjectGithubStorePort {
    return Object.freeze<ProjectGithubStorePort>({
      connect: (input) => this.context.write("projectGithub.connect", input),
      repository: (input) => this.context.read("projectGithub.repository", input),
      pulls: (input) => this.context.read("projectGithub.pulls", input),
      savePull: (input) => this.context.write("projectGithub.savePull", input),
      setAutoMerge: (input) => this.context.write("projectGithub.setAutoMerge", input),
      saveMerge: (input) => this.context.write("projectGithub.saveMerge", input),
      dropMerge: (input) => this.context.write("projectGithub.dropMerge", input),
      planLine: (input) => this.context.write("projectGithub.planLine", input),
      plannedLines: (input) => this.context.read("projectGithub.plannedLines", input),
      dropPlannedLine: (input) => this.context.write("projectGithub.dropPlannedLine", input),
      notify: (input) => this.context.write("projectGithub.notify", input),
      listDue: (input) => this.context.read("projectGithub.listDue", input),
    });
  }

  subthreads(): SubthreadStorePort {
    return Object.freeze<SubthreadStorePort>({
      open: (input) => this.context.write("subthread.open", input),
      read: (input) => this.context.read("subthread.read", input),
      readByOpenKey: (input) => this.context.read("subthread.readByOpenKey", input),
      list: (input) => this.context.read("subthread.list", input),
      settle: (input) => this.context.write("subthread.settle", input),
      stopTree: (input) => this.context.write("subthread.stopTree", input),
      countAsOwners: (input) => this.context.write("subthread.countAsOwners", input),
      reopen: (input) => this.context.write("subthread.reopen", input),
      branchSpentMicros: (input) => this.context.read("subthread.branchSpentMicros", input),
      listOrphans: (input) => this.context.read("subthread.listOrphans", input),
      taskTreeFacts: (input) => this.context.read("subthread.taskTreeFacts", input),
      recordRoundTitle: (input) => this.context.write("subthread.recordRoundTitle", input),
      untitledRounds: (input) => this.context.read("subthread.untitledRounds", input),
      roundSummaries: (input) => this.context.read("subthread.roundSummaries", input),
      createTask: (input) => this.context.write("subthread.createTask", input),
      updateTask: (input) => this.context.write("subthread.updateTask", input),
      listTasks: (input) => this.context.read("subthread.listTasks", input),
      listTaskChanges: (input) => this.context.read("subthread.listTaskChanges", input),
      markStuck: (input) => this.context.write("subthread.markStuck", input),
      noteActivity: (input) => this.context.write("subthread.noteActivity", input),
      listWaiting: (input) => this.context.read("subthread.listWaiting", input),
      listQueued: (input) => this.context.read("subthread.listQueued", input),
      listOwnUnread: (input) => this.context.read("subthread.listOwnUnread", input),
      lastHandedToMain: (input) => this.context.read("subthread.lastHandedToMain", input),
      spentMicros: (input) => this.context.read("subthread.spentMicros", input),
      listExchanges: (input) => this.context.read("subthread.listExchanges", input),
      recordExchange: (input) => this.context.write("subthread.recordExchange", input),
      listAwaitingApproval: (input) => this.context.read("subthread.listAwaitingApproval", input),
      createTimer: (input) => this.context.write("subthread.createTimer", input),
      readTimer: (input) => this.context.read("subthread.readTimer", input),
      listTimers: (input) => this.context.read("subthread.listTimers", input),
      listActiveTimers: (input) => this.context.read("subthread.listActiveTimers", input),
      listDueTimers: (input) => this.context.read("subthread.listDueTimers", input),
      advanceTimer: (input) => this.context.write("subthread.advanceTimer", input),
      setTimerStatus: (input) => this.context.write("subthread.setTimerStatus", input),
      createCondition: (input) => this.context.write("subthread.createCondition", input),
      readCondition: (input) => this.context.read("subthread.readCondition", input),
      listConditions: (input) => this.context.read("subthread.listConditions", input),
      changeCondition: (input) => this.context.write("subthread.changeCondition", input),
      noteConditionsChecked: (input) =>
        this.context.write("subthread.noteConditionsChecked", input),
      recordResult: (input) => this.context.write("subthread.recordResult", input),
      listResults: (input) => this.context.read("subthread.listResults", input),
      readResult: (input) => this.context.write("subthread.readResult", input),
      waitResult: (input) => this.context.write("subthread.waitResult", input),
      listResultNotices: (input) => this.context.read("subthread.listResultNotices", input),
      deleteResultNotice: (input) => this.context.write("subthread.deleteResultNotice", input),
    });
  }

  mainThreadReviews(): MainThreadReviewStorePort {
    return Object.freeze<MainThreadReviewStorePort>({
      create: (input) => this.context.write("mainThreadReview.create", input),
      listDue: (input) => this.context.read("mainThreadReview.listDue", input),
      listOpen: (input) => this.context.read("mainThreadReview.listOpen", input),
      readLapsed: (input) => this.context.read("mainThreadReview.readLapsed", input),
      read: (input) => this.context.read("mainThreadReview.read", input),
      change: (input) => this.context.write("mainThreadReview.change", input),
    });
  }

  skillTrials(): SkillTrialStorePort {
    return Object.freeze<SkillTrialStorePort>({
      open: (input) => this.context.write("skillTrial.open", input),
      read: (input) => this.context.read("skillTrial.read", input),
      list: (input) => this.context.read("skillTrial.list", input),
      grades: (input) => this.context.read("skillTrial.grades", input),
      grade: (input) => this.context.write("skillTrial.grade", input),
      settle: (input) => this.context.write("skillTrial.settle", input),
      spentMicros: (input) => this.context.read("skillTrial.spentMicros", input),
    });
  }

  ownerSkills(): OwnerSkillStorePort {
    return Object.freeze<OwnerSkillStorePort>({
      list: (input) => this.context.read("ownerSkill.list", input),
      read: (input) => this.context.read("ownerSkill.read", input),
      listVersions: (input) => this.context.read("ownerSkill.listVersions", input),
      versionsOfRuns: (input) => this.context.read("ownerSkill.versionsOfRuns", input),
      readVersion: (input) => this.context.read("ownerSkill.readVersion", input),
      saveVersion: (input) => this.context.write("ownerSkill.saveVersion", input),
      set: (input) => this.context.write("ownerSkill.set", input),
      remove: (input) => this.context.write("ownerSkill.remove", input),
      recordRead: (input) => this.context.write("ownerSkill.recordRead", input),
      readCounts: (input) => this.context.read("ownerSkill.readCounts", input),
    });
  }

  mailAllowance(): MailAllowanceStorePort {
    return Object.freeze<MailAllowanceStorePort>({
      rememberFree: (input) => this.context.write("mailAllowance.rememberFree", input),
      freeIn: (input) => this.context.read("mailAllowance.freeIn", input),
      reserve: (input) => this.context.write("mailAllowance.reserve", input),
      used: (input) => this.context.read("mailAllowance.used", input),
      release: (input) => this.context.write("mailAllowance.release", input),
    });
  }

  phoneCalls(): PhoneCallStorePort {
    return Object.freeze<PhoneCallStorePort>({
      add: (input) => this.context.write("phoneCalls.add", input),
      read: (input) => this.context.read("phoneCalls.read", input),
      list: (input) => this.context.read("phoneCalls.list", input),
      listDue: (input) => this.context.read("phoneCalls.listDue", input),
      nextCallAt: (input) => this.context.read("phoneCalls.nextCallAt", input),
      listRunning: (input) => this.context.read("phoneCalls.listRunning", input),
      start: (input) => this.context.write("phoneCalls.start", input),
      tryAgainAt: (input) => this.context.write("phoneCalls.tryAgainAt", input),
      finish: (input) => this.context.write("phoneCalls.finish", input),
      listUntold: (input) => this.context.read("phoneCalls.listUntold", input),
      markTold: (input) => this.context.write("phoneCalls.markTold", input),
      yenHundredthsBetween: (input) => this.context.read("phoneCalls.yenHundredthsBetween", input),
      shopRefusedAi: (input) => this.context.write("phoneCalls.shopRefusedAi", input),
      forgetRefusal: (input) => this.context.write("phoneCalls.forgetRefusal", input),
      refusal: (input) => this.context.read("phoneCalls.refusal", input),
      listRefusals: (input) => this.context.read("phoneCalls.listRefusals", input),
      settings: (input) => this.context.read("phoneCalls.settings", input),
      setPaused: (input) => this.context.write("phoneCalls.setPaused", input),
      setMostYenAMonth: (input) => this.context.write("phoneCalls.setMostYenAMonth", input),
    });
  }

  ownMailbox(): OwnMailboxStorePort {
    return Object.freeze<OwnMailboxStorePort>({
      addAddress: (input) => this.context.write("ownMailbox.addAddress", input),
      readAddress: (input) => this.context.read("ownMailbox.readAddress", input),
      listAddresses: (input) => this.context.read("ownMailbox.listAddresses", input),
      setAddressClosed: (input) => this.context.write("ownMailbox.setAddressClosed", input),
      startRegistration: (input) => this.context.write("ownMailbox.startRegistration", input),
      pausedAt: (input) => this.context.read("ownMailbox.pausedAt", input),
      setPaused: (input) => this.context.write("ownMailbox.setPaused", input),
      onBehalfOf: (input) => this.context.read("ownMailbox.onBehalfOf", input),
      setOnBehalfOf: (input) => this.context.write("ownMailbox.setOnBehalfOf", input),
      addMail: (input) => this.context.write("ownMailbox.addMail", input),
      readMail: (input) => this.context.read("ownMailbox.readMail", input),
      listMails: (input) => this.context.read("ownMailbox.listMails", input),
      listConversation: (input) => this.context.read("ownMailbox.listConversation", input),
      listFiles: (input) => this.context.read("ownMailbox.listFiles", input),
      listUntold: (input) => this.context.read("ownMailbox.listUntold", input),
      markTold: (input) => this.context.write("ownMailbox.markTold", input),
      markRead: (input) => this.context.write("ownMailbox.markRead", input),
      listRead: (input) => this.context.read("ownMailbox.listRead", input),
      listReadInRuns: (input) => this.context.read("ownMailbox.listReadInRuns", input),
    });
  }

  trials(): TrialStorePort {
    return Object.freeze<TrialStorePort>({
      start: (input) => this.context.write("trial.start", input),
      read: (input) => this.context.read("trial.read", input),
      listUnfinished: (input) => this.context.read("trial.listUnfinished", input),
      listBySubject: (input) => this.context.read("trial.listBySubject", input),
      noteSkillRead: (input) => this.context.write("trial.noteSkillRead", input),
      recordAction: (input) => this.context.write("trial.recordAction", input),
      listActions: (input) => this.context.read("trial.listActions", input),
      settle: (input) => this.context.write("trial.settle", input),
      listFiles: (input) => this.context.read("trial.listFiles", input),
      listGivenFiles: (input) => this.context.read("trial.listGivenFiles", input),
      listRuns: (input) => this.context.read("trial.listRuns", input),
      noteDraftDropped: (input) => this.context.write("trial.noteDraftDropped", input),
      expire: (input) => this.context.write("trial.expire", input),
    });
  }

  missedRecords(): MissedRecordStorePort {
    return Object.freeze<MissedRecordStorePort>({
      create: (input) => this.context.write("mainThreadReview.missed.create", input),
      latest: (input) => this.context.read("mainThreadReview.missed.latest", input),
    });
  }

  toolRecovery(): ToolRecoveryStorePort {
    return Object.freeze<ToolRecoveryStorePort>({
      wait: (input) => this.context.write("toolRecovery.wait", input),
      read: (input) => this.context.read("toolRecovery.read", input),
      list: (input) => this.context.read("toolRecovery.list", input),
      open: (input) => this.context.read("toolRecovery.open", input),
      startTry: (input) => this.context.write("toolRecovery.startTry", input),
      endTry: (input) => this.context.write("toolRecovery.endTry", input),
      hurry: (input) => this.context.write("toolRecovery.hurry", input),
      expire: (input) => this.context.write("toolRecovery.expire", input),
      cancel: (input) => this.context.write("toolRecovery.cancel", input),
      noteTold: (input) => this.context.write("toolRecovery.noteTold", input),
    });
  }

  owed(): OwedStorePort {
    return Object.freeze<OwedStorePort>({
      syncAbilities: (input) => this.context.write("owed.syncAbilities", input),
      record: (input) => this.context.write("owed.record", input),
      keep: (input) => this.context.write("owed.keep", input),
      change: (input) => this.context.write("owed.change", input),
      undo: (input) => this.context.write("owed.undo", input),
      readChange: (input) => this.context.read("owed.readChange", input),
      read: (input) => this.context.read("owed.read", input),
      list: (input) => this.context.read("owed.list", input),
      requests: (input) => this.context.read("owed.requests", input),
      asks: (input) => this.context.read("owed.asks", input),
      ask: (input) => this.context.write("owed.ask", input),
      askedInRun: (input) => this.context.read("owed.askedInRun", input),
      releaseUnsaid: (input) => this.context.write("owed.releaseUnsaid", input),
      chose: (input) => this.context.write("owed.chose", input),
      markSeen: (input) => this.context.write("owed.markSeen", input),
      spokeBeforeKeeping: (input) => this.context.read("owed.spokeBeforeKeeping", input),
      readReview: (input) => this.context.read("owed.readReview", input),
      settleReview: (input) => this.context.write("owed.settleReview", input),
    });
  }

  inbox(): InboxStorePort {
    return Object.freeze<InboxStorePort>({
      enqueue: (input) => this.context.write("inbox.enqueue", input),
      claimBatch: (input) => this.context.write("inbox.claimBatch", input),
      finish: (input) => this.context.write("inbox.finish", input),
      noteRun: (input) => this.context.write("inbox.noteRun", input),
      release: (input) => this.context.write("inbox.release", input),
      recoverStalled: (input) => this.context.write("inbox.recoverStalled", input),
      releaseRunning: (input) => this.context.write("inbox.releaseRunning", input),
      usage: (input) => this.context.write("inbox.usage", input),
      settledSummaries: (input) => this.context.write("inbox.settledSummaries", input),
      summaryReferenced: (input) => this.context.write("inbox.summaryReferenced", input),
      clearSummary: (input) => this.context.write("inbox.clearSummary", input),
      recordUrgency: (input) => this.context.write("inbox.recordUrgency", input),
      readUrgency: (input) => this.context.write("inbox.readUrgency", input),
      unhandled: (input) => this.context.read("inbox.unhandled", input),
    });
  }

  memoryReviews(): MemoryReviewStorePort {
    return Object.freeze<MemoryReviewStorePort>({
      expand: (input) => this.context.write("memoryReview.expand", input),
      listOpen: (input) => this.context.read("memoryReview.listOpen", input),
      resolve: (input) => this.context.write("memoryReview.resolve", input),
      reportMissed: (input) => this.context.write("memoryReview.reportMissed", input),
      agreement: (input) => this.context.read("memoryReview.agreement", input),
    });
  }

  memoryCaptureBacklog(): MemoryCaptureBacklogPort {
    return Object.freeze<MemoryCaptureBacklogPort>({
      enqueue: (entry) => this.context.write("memoryCaptureBacklog.enqueue", { entry }),
      oldest: (input) => this.context.read("memoryCaptureBacklog.oldest", input),
      recordAttempt: (input) => this.context.write("memoryCaptureBacklog.recordAttempt", input),
      has: (generationId) => this.context.read("memoryCaptureBacklog.has", { generationId }),
      remove: (generationId) => this.context.write("memoryCaptureBacklog.remove", { generationId }),
    });
  }

  memoryChangeBatches(): MemoryChangeBatchStorePort {
    return Object.freeze<MemoryChangeBatchStorePort>({
      position: (input) => this.context.read("memoryChangeBatch.position", input),
      resumable: (input) => this.context.read("memoryChangeBatch.resumable", input),
      sourceMessagesAfter: (input) =>
        this.context.read("memoryChangeBatch.sourceMessagesAfter", input),
      begin: (input) => this.context.write("memoryChangeBatch.begin", input),
      attachOutput: (input) => this.context.write("memoryChangeBatch.attachOutput", input),
      recordItem: (item) => this.context.write("memoryChangeBatch.recordItem", { item }),
      finish: (input) => this.context.write("memoryChangeBatch.finish", input),
      split: (input) => this.context.write("memoryChangeBatch.split", input),
      read: (id) => this.context.read("memoryChangeBatch.read", { id }),
      listItems: (batchId) => this.context.read("memoryChangeBatch.listItems", { batchId }),
      list: (input) => this.context.read("memoryChangeBatch.list", input),
      listForRuns: (input) => this.context.read("memoryChangeBatch.listForRuns", input),
      markItemUndone: (input) => this.context.write("memoryChangeBatch.markItemUndone", input),
      markUndone: (input) => this.context.write("memoryChangeBatch.markUndone", input),
      pendingCascades: (input) => this.context.read("memoryChangeBatch.pendingCascades", input),
      cascadeBacklog: (input) => this.context.read("memoryChangeBatch.cascadeBacklog", input),
      cascadeRequest: (input) => this.context.read("memoryChangeBatch.cascadeRequest", input),
      outcomesSince: (input) => this.context.read("memoryChangeBatch.outcomesSince", input),
      requestCascadeForNew: (input) =>
        this.context.write("memoryChangeBatch.requestCascadeForNew", input),
      finishCascade: (input) => this.context.write("memoryChangeBatch.finishCascade", input),
      writtenByBatch: (input) => this.context.read("memoryChangeBatch.writtenByBatch", input),
      recordFlag: (input) => this.context.write("memoryChangeBatch.recordFlag", input),
      listFlags: (batchId) => this.context.read("memoryChangeBatch.listFlags", { batchId }),
    });
  }

  memoryReminders(): MemoryReminderStorePort {
    return Object.freeze<MemoryReminderStorePort>({
      schedule: (reminder) => this.context.write("memoryReminder.schedule", { reminder }),
      listDue: (input) => this.context.read("memoryReminder.listDue", input),
      countDue: (input) => this.context.read("memoryReminder.countDue", input),
      listUpcoming: (input) => this.context.read("memoryReminder.listUpcoming", input),
      listCancelled: (input) => this.context.read("memoryReminder.listCancelled", input),
      listFloating: (input) => this.context.read("memoryReminder.listFloating", input),
      moveFloating: (input) => this.context.write("memoryReminder.moveFloating", input),
      read: (id) => this.context.read("memoryReminder.read", { id }),
      update: (input) => this.context.write("memoryReminder.update", input),
    });
  }
  proactive(): ProactiveStorePort {
    return Object.freeze<ProactiveStorePort>({
      readSettings: (input) => this.context.read("proactive.readSettings", input),
      setEnabled: (input) => this.context.write("proactive.setEnabled", input),
      readConnection: (input) => this.context.read("proactive.readConnection", input),
      listConnections: (input) => this.context.read("proactive.listConnections", input),
      setDefaultConnection: (input) => this.context.write("proactive.setDefaultConnection", input),
      saveConnection: (input) => this.context.write("proactive.saveConnection", input),
      markConnection: (input) => this.context.write("proactive.markConnection", input),
      removeSource: (input) => this.context.write("proactive.removeSource", input),
      clearRecords: (input) => this.context.write("proactive.clearRecords", input),
      readDecisionPayloads: (input) => this.context.read("proactive.readDecisionPayloads", input),
      unprocessed: (input) => this.context.read("proactive.unprocessed", input),
      readInsight: (input) => this.context.read("proactive.readInsight", input),
      record: (input) => this.context.write("proactive.record", input),
      costSince: (input) => this.context.read("proactive.costSince", input),
      listInsights: (input) => this.context.read("proactive.listInsights", input),
      listDecisions: (input) => this.context.read("proactive.listDecisions", input),
      listProcessed: (input) => this.context.read("proactive.listProcessed", input),
      reviewedCount: (input) => this.context.read("proactive.reviewedCount", input),
      updateInsight: (input) => this.context.write("proactive.updateInsight", input),
      rateDecision: (input) => this.context.write("proactive.rateDecision", input),
      rateProcessed: (input) => this.context.write("proactive.rateProcessed", input),
      markReviewed: (input) => this.context.write("proactive.markReviewed", input),
      pendingPush: (input) => this.context.read("proactive.pendingPush", input),
      listReadyPushes: (input) => this.context.read("proactive.listReadyPushes", input),
      markPushEnqueued: (input) => this.context.write("proactive.markPushEnqueued", input),
      readPush: (input) => this.context.read("proactive.readPush", input),
      readInsights: (input) => this.context.read("proactive.readInsights", input),
      listSourceSettings: (input) => this.context.read("proactive.listSourceSettings", input),
      writeSourceSettings: (input) => this.context.write("proactive.writeSourceSettings", input),
      processedSince: (input) => this.context.read("proactive.processedSince", input),
    });
  }
  appConnections(): AppConnectionStorePort {
    return Object.freeze<AppConnectionStorePort>({
      listProfiles: (input) => this.context.read("appConnections.listProfiles", input),
      saveProfile: (input) => this.context.write("appConnections.saveProfile", input),
      read: (input) => this.context.read("appConnections.read", input),
      list: (input) => this.context.read("appConnections.list", input),
      save: (input) => this.context.write("appConnections.save", input),
      mark: (input) => this.context.write("appConnections.mark", input),
      remove: (input) => this.context.write("appConnections.remove", input),
      listApps: (input) => this.context.read("appConnections.listApps", input),
      addApp: (input) => this.context.write("appConnections.addApp", input),
      removeApp: (input) => this.context.write("appConnections.removeApp", input),
      readClient: (input) => this.context.read("appConnections.readClient", input),
      saveClient: (input) => this.context.write("appConnections.saveClient", input),
    });
  }
  chatApps(): ChatAppStorePort {
    return Object.freeze<ChatAppStorePort>({
      listConnections: (input) => this.context.read("chatApps.listConnections", input),
      saveConnection: (input) => this.context.write("chatApps.saveConnection", input),
      removeConnection: (input) => this.context.write("chatApps.removeConnection", input),
      receive: (input) => this.context.write("chatApps.receive", input),
      readMessage: (input) => this.context.read("chatApps.readMessage", input),
      listWaiting: (input) => this.context.read("chatApps.listWaiting", input),
      settleMessage: (input) => this.context.write("chatApps.settleMessage", input),
      clearContent: (input) => this.context.write("chatApps.clearContent", input),
      listOpenTurns: (input) => this.context.read("chatApps.listOpenTurns", input),
      recordDelivery: (input) => this.context.write("chatApps.recordDelivery", input),
      closeTurn: (input) => this.context.write("chatApps.closeTurn", input),
      copiesOfMessage: (input) => this.context.read("chatApps.copiesOfMessage", input),
      replaceCopies: (input) => this.context.write("chatApps.replaceCopies", input),
      appOfRun: (input) => this.context.read("chatApps.appOfRun", input),
      countReceived: (input) => this.context.read("chatApps.countReceived", input),
    });
  }
  actionLedger(): ActionLedgerStorePort {
    return Object.freeze<ActionLedgerStorePort>({
      record: (input) => this.context.write("actionLedger.record", input),
      start: (input) => this.context.write("actionLedger.start", input),
      settle: (input) => this.context.write("actionLedger.settle", input),
      confirm: (input) => this.context.write("actionLedger.confirm", input),
      withdraw: (input) => this.context.write("actionLedger.withdraw", input),
      get: (input) => this.context.read("actionLedger.get", input),
      latestUndo: (input) => this.context.read("actionLedger.latestUndo", input),
      list: (input) => this.context.read("actionLedger.list", input),
    });
  }
  developerMetrics(): DeveloperMetricsPort {
    return Object.freeze<DeveloperMetricsPort>({
      readFacts: (input) => this.context.read("developerMetrics.readFacts", input),
      readStepDuration: (input) => this.context.read("developerMetrics.readStepDuration", input),
      readRun: (input) => this.context.read("developerMetrics.readRun", input),
      readMachine: (input) => this.context.read("developerMetrics.readMachine", input),
      recordReleaseStart: (input) =>
        this.context.write("developerMetrics.recordReleaseStart", input),
      recordOwnerStop: (input) => this.context.write("developerMetrics.recordOwnerStop", input),
      recordMachineSample: (input) =>
        this.context.write("developerMetrics.recordMachineSample", input),
      recordServiceStop: (input) => this.context.write("developerMetrics.recordServiceStop", input),
      forgetMachineSamples: (input) =>
        this.context.write("developerMetrics.forgetMachineSamples", input),
      recordAppReport: (input) => this.context.write("developerMetrics.recordAppReport", input),
      recordAppScroll: (input) => this.context.write("developerMetrics.recordAppScroll", input),
    });
  }
  pendingAuthorizations(): PendingAuthorizationStorePort {
    return Object.freeze<PendingAuthorizationStorePort>({
      save: (input) => this.context.write("pendingAuthorizations.save", input),
      list: (input) => this.context.read("pendingAuthorizations.list", input),
      remove: (input) => this.context.write("pendingAuthorizations.remove", input),
      removeExpired: (input) => this.context.write("pendingAuthorizations.removeExpired", input),
    });
  }
  ownerTimeZones(): OwnerTimeZoneStorePort {
    return Object.freeze<OwnerTimeZoneStorePort>({
      changes: (input) => this.context.read("ownerTimeZones.changes", input),
      report: (input) => this.context.write("ownerTimeZones.report", input),
    });
  }
  cacheKeepalive(): CacheKeepaliveStorePort {
    return Object.freeze<CacheKeepaliveStorePort>({
      remember: (input) => this.context.write("cacheKeepalive.remember", input),
      active: (input) => this.context.read("cacheKeepalive.active", input),
      warmed: (input) => this.context.write("cacheKeepalive.warmed", input),
      stop: (input) => this.context.write("cacheKeepalive.stop", input),
    });
  }

  voiceCalls(): VoiceCallStorePort {
    return Object.freeze<VoiceCallStorePort>({
      asked: (input) => this.context.write("voiceCalls.asked", input),
      metered: (input) => this.context.write("voiceCalls.metered", input),
      ready: (input) => this.context.write("voiceCalls.ready", input),
      ended: (input) => this.context.write("voiceCalls.ended", input),
      endLeftOver: (input) => this.context.write("voiceCalls.endLeftOver", input),
      since: (input) => this.context.read("voiceCalls.since", input),
    });
  }

  modelAvailability(): ModelAvailabilityStorePort {
    return Object.freeze<ModelAvailabilityStorePort>({
      list: (input) => this.context.read("modelAvailability.list", input),
      record: (input) => this.context.write("modelAvailability.record", input),
      clear: (input) => this.context.write("modelAvailability.clear", input),
    });
  }

  modelJobEvents(): ModelJobEventStorePort {
    return Object.freeze<ModelJobEventStorePort>({
      list: (input) => this.context.read("modelJobEvents.list", input),
      append: (input) => this.context.write("modelJobEvents.append", input),
    });
  }

  modelRouteAlerts(): ModelRouteAlertPort {
    return Object.freeze<ModelRouteAlertPort>({
      read: (input) => this.context.read("modelRouteAlerts.read", input),
      alert: (input) => this.context.read("modelRouteAlerts.alert", input),
      recordAlert: (input) => this.context.write("modelRouteAlerts.recordAlert", input),
    });
  }

  ownerPreferences(): OwnerPreferencesStorePort {
    return Object.freeze<OwnerPreferencesStorePort>({
      read: (input) => this.context.read("ownerPreferences.read", input),
      write: (input) => this.context.write("ownerPreferences.write", input),
    });
  }

  decisionLedger(): DecisionLedgerPort {
    return Object.freeze<DecisionLedgerPort>({
      append: (input) => this.context.write("decisionLedger.append", input),
      recordSpoken: (input) => this.context.write("decisionLedger.recordSpoken", input),
      spokenMessages: (input) => this.context.read("decisionLedger.spokenMessages", input),
      readSpoken: (input) => this.context.read("decisionLedger.readSpoken", input),
      spokenStats: (input) => this.context.read("decisionLedger.spokenStats", input),
      unneededSpoken: (input) => this.context.read("decisionLedger.unneededSpoken", input),
      appendIfChanged: (input) => this.context.write("decisionLedger.appendIfChanged", input),
      list: (input) => this.context.read("decisionLedger.list", input),
      read: (input) => this.context.read("decisionLedger.read", input),
      rate: (input) => this.context.write("decisionLedger.rate", input),
      listReviewPool: (input) => this.context.read("decisionLedger.listReviewPool", input),
      rateMany: (input) => this.context.write("decisionLedger.rateMany", input),
      readCalibrationRows: (input) =>
        this.context.read("decisionLedger.readCalibrationRows", input),
      readMailTrace: (input) => this.context.read("decisionLedger.readMailTrace", input),
    });
  }

  modelUsage(): ModelUsageStorePort {
    return Object.freeze<ModelUsageStorePort>({
      record: (input) => this.context.write("modelUsage.record", input),
      isFollowUpTurn: (input) => this.context.read("modelUsage.isFollowUpTurn", input),
      toolUsageStats: (input) => this.context.read("modelUsage.toolUsageStats", input),
      toolAppendOutcomes: (input) => this.context.read("modelUsage.toolAppendOutcomes", input),
      toolsCalledSinceEarlierCompaction: (input) =>
        this.context.read("modelUsage.toolsCalledSinceEarlierCompaction", input),
    });
  }

  runObservations(): RunObservationStorePort {
    return Object.freeze<RunObservationStorePort>({
      recordToolCall: (input) => this.context.write("runObservations.recordToolCall", input),
      recordFirstText: (input) => this.context.write("runObservations.recordFirstText", input),
      recordEnding: (input) => this.context.write("runObservations.recordEnding", input),
    });
  }

  legacyRunStorage(): LegacyRunStoragePort {
    return Object.freeze<LegacyRunStoragePort>({
      unrecordedSnapshots: (input) =>
        this.context.read("legacyRunStorage.unrecordedSnapshots", input),
      openContinuations: (input) => this.context.read("legacyRunStorage.openContinuations", input),
      legacyForkPins: (input) => this.context.read("legacyRunStorage.legacyForkPins", input),
      repointForkPin: (input) => this.context.write("legacyRunStorage.repointForkPin", input),
    });
  }

  runLogRetention(): RunLogRetentionPort {
    return Object.freeze<RunLogRetentionPort>({
      expire: (input) => this.context.write("runLogRetention.expire", input),
      purgeLegacy: (input) => this.context.write("runLogRetention.purgeLegacy", input),
    });
  }

  modelRequestTexts(): ModelRequestTextIndexPort {
    return Object.freeze<ModelRequestTextIndexPort>({
      touch: (input) => this.context.write("modelRequestTexts.touch", input),
      record: (input) => this.context.write("modelRequestTexts.record", input),
      locate: (input) => this.context.read("modelRequestTexts.locate", input),
      expired: (input) => this.context.read("modelRequestTexts.expired", input),
      forget: (input) => this.context.write("modelRequestTexts.forget", input),
    });
  }

  realEval(): RealEvalStorePort {
    return Object.freeze<RealEvalStorePort>({
      listQuestions: (input) => this.context.read("realEval.listQuestions", input),
      addQuestion: (input) => this.context.write("realEval.addQuestion", input),
      retireQuestion: (input) => this.context.write("realEval.retireQuestion", input),
      recordRun: (input) => this.context.write("realEval.recordRun", input),
      listRuns: (input) => this.context.read("realEval.listRuns", input),
    });
  }

  deviceActions(): DeviceActionStorePort {
    return Object.freeze<DeviceActionStorePort>({
      insert: (input) => this.context.write("deviceActions.insert", input),
      read: (input) => this.context.read("deviceActions.read", input),
      readInvocation: (input) => this.context.read("deviceActions.readInvocation", input),
      list: (input) => this.context.read("deviceActions.list", input),
      settleDue: (input) => this.context.write("deviceActions.settleDue", input),
      claim: (input) => this.context.write("deviceActions.claim", input),
      report: (input) => this.context.write("deviceActions.report", input),
      forget: (input) => this.context.write("deviceActions.forget", input),
      decide: (input) => this.context.write("deviceActions.decide", input),
      setSupportedActions: (input) =>
        this.context.write("deviceActions.setSupportedActions", input),
      listAbilityChoices: (input) => this.context.read("deviceActions.listAbilityChoices", input),
      writeAbilityChoice: (input) => this.context.write("deviceActions.writeAbilityChoice", input),
    });
  }

  pairedDevices(): PairedDeviceStorePort {
    return Object.freeze<PairedDeviceStorePort>({
      listPasskeys: (input) => this.context.read("pairedDevices.listPasskeys", input),
      readPasskey: (credentialId) => this.context.read("pairedDevices.readPasskey", credentialId),
      signInDevice: (input) => this.context.write("pairedDevices.signInDevice", input),
      addPasskey: (input) => this.context.write("pairedDevices.addPasskey", input),
      readDevice: (deviceId) => this.context.read("pairedDevices.readDevice", deviceId),
      listDevices: (input) => this.context.read("pairedDevices.listDevices", input),
      renameDevice: (input) => this.context.write("pairedDevices.renameDevice", input),
      revokeDevice: (input) => this.context.write("pairedDevices.revokeDevice", input),
      recordNonce: (input) => this.context.write("pairedDevices.recordNonce", input),
      touchDevice: (input) => this.context.write("pairedDevices.touchDevice", input),
      readSetupCodeLock: (input) => this.context.read("pairedDevices.readSetupCodeLock", input),
      recordWrongSetupCode: (input) =>
        this.context.write("pairedDevices.recordWrongSetupCode", input),
      clearWrongSetupCodes: (input) =>
        this.context.write("pairedDevices.clearWrongSetupCodes", input),
    });
  }

  applePush(): ApplePushStorePort {
    return Object.freeze<ApplePushStorePort>({
      saveRegistration: (input) => this.context.write("applePush.saveRegistration", input),
      removeRegistration: (input) => this.context.write("applePush.removeRegistration", input),
      listRegistrations: (input) => this.context.read("applePush.listRegistrations", input),
      markRegistration: (input) => this.context.write("applePush.markRegistration", input),
      routeOutbox: (input) => this.context.write("applePush.routeOutbox", input),
      listDue: (input) => this.context.read("applePush.listDue", input),
      recordAttempt: (input) => this.context.write("applePush.recordAttempt", input),
      issueActionTokens: (input) => this.context.write("applePush.issueActionTokens", input),
      readActionToken: (input) => this.context.read("applePush.readActionToken", input),
      consumeActionToken: (input) => this.context.write("applePush.consumeActionToken", input),
      setCompanion: (input) => this.context.write("applePush.setCompanion", input),
      listActivityRuns: (input) => this.context.read("applePush.listActivityRuns", input),
      readActivityRuns: (input) => this.context.read("applePush.readActivityRuns", input),
      saveBackgroundActivity: (input) =>
        this.context.write("applePush.saveBackgroundActivity", input),
      removeBackgroundActivity: (input) =>
        this.context.write("applePush.removeBackgroundActivity", input),
      listBackgroundActivities: (input) =>
        this.context.read("applePush.listBackgroundActivities", input),
      markBackgroundActivity: (input) =>
        this.context.write("applePush.markBackgroundActivity", input),
      prune: (input) => this.context.write("applePush.prune", input),
    });
  }

  perception(): PerceptionStorePort {
    return Object.freeze<PerceptionStorePort>({
      readSettings: (input) => this.context.read("perception.readSettings", input),
      writeSettings: (input) => this.context.write("perception.writeSettings", input),
      knownRecordIds: (input) => this.context.read("perception.knownRecordIds", input),
      releaseContent: (input) => this.context.write("perception.releaseContent", input),
      knownMediaDigests: (input) => this.context.read("perception.knownMediaDigests", input),
      ingestRecords: (input) => this.context.write("perception.ingestRecords", input),
      listDay: (input) => this.context.read("perception.listDay", input),
      searchRecords: (input) => this.context.read("perception.searchRecords", input),
      listStaleSearchRecords: (input) =>
        this.context.read("perception.listStaleSearchRecords", input),
      replaceSearchTerms: (input) => this.context.write("perception.replaceSearchTerms", input),
      countDay: (input) => this.context.read("perception.countDay", input),
      readEpisode: (input) => this.context.read("perception.readEpisode", input),
      setRecordStatus: (input) => this.context.write("perception.setRecordStatus", input),
      syncMirror: (input) => this.context.write("perception.syncMirror", input),
      listMirror: (input) => this.context.read("perception.listMirror", input),
      insertTrackPoints: (input) => this.context.write("perception.insertTrackPoints", input),
      countTrackPoints: (input) => this.context.read("perception.countTrackPoints", input),
      listTrackPoints: (input) => this.context.read("perception.listTrackPoints", input),
      latestRecordBefore: (input) => this.context.read("perception.latestRecordBefore", input),
      namePlaces: (input) => this.context.write("perception.namePlaces", input),
      createUploadGrant: (input) => this.context.write("perception.createUploadGrant", input),
      readUploadGrant: (input) => this.context.read("perception.readUploadGrant", input),
      completeUploadGrant: (input) => this.context.write("perception.completeUploadGrant", input),
      recordMedia: (input) => this.context.write("perception.recordMedia", input),
      listMedia: (input) => this.context.read("perception.listMedia", input),
      readUsage: (input) => this.context.read("perception.readUsage", input),
      reserveUsage: (input) => this.context.write("perception.reserveUsage", input),
      reportDeviceUsage: (input) => this.context.write("perception.reportDeviceUsage", input),
      markUsageWarned: (input) => this.context.write("perception.markUsageWarned", input),
      prune: (input) => this.context.write("perception.prune", input),
      planDeletion: (input) => this.context.write("perception.planDeletion", input),
      readDeletion: (input) => this.context.read("perception.readDeletion", input),
      startDeletion: (input) => this.context.write("perception.startDeletion", input),
      cleanDeletion: (input) => this.context.write("perception.cleanDeletion", input),
      openDeletions: (input) => this.context.read("perception.openDeletions", input),
      readDeletionScopes: (input) => this.context.read("perception.readDeletionScopes", input),
      listRecordsBetween: (input) => this.context.read("perception.listRecordsBetween", input),
      readRecords: (input) => this.context.read("perception.readRecords", input),
      listEpisodesToExtract: (input) =>
        this.context.read("perception.listEpisodesToExtract", input),
      readExtraction: (input) => this.context.read("perception.readExtraction", input),
      commandUtterances: (input) => this.context.read("perception.commandUtterances", input),
      beginExtraction: (input) => this.context.write("perception.beginExtraction", input),
      settleExtraction: (input) => this.context.write("perception.settleExtraction", input),
      recordCommandUtterance: (input) =>
        this.context.write("perception.recordCommandUtterance", input),
      recordUse: (input) => this.context.write("perception.recordUse", input),
      listUses: (input) => this.context.read("perception.listUses", input),
      writeHealthFallback: (input) => this.context.write("perception.writeHealthFallback", input),
      readHealthFallback: (input) => this.context.read("perception.readHealthFallback", input),
      deleteHealthFallback: (input) => this.context.write("perception.deleteHealthFallback", input),
    });
  }

  webPush(): WebPushStorePort {
    return Object.freeze<WebPushStorePort>({
      readKinds: (input) => this.context.read("webPush.readKinds", input),
      setKind: (input) => this.context.write("webPush.setKind", input),
      readCursor: (input) => this.context.read("webPush.readCursor", input),
      enqueue: (input) => this.context.write("webPush.enqueue", input),
      listRecent: (input) => this.context.read("webPush.listRecent", input),
      deferItem: (input) => this.context.write("webPush.deferItem", input),
      listFinishedRuns: (input) => this.context.read("webPush.listFinishedRuns", input),
      prune: (input) => this.context.write("webPush.prune", input),
    });
  }

  sensitiveInterceptions(): SensitiveInterceptionStorePort {
    return Object.freeze<SensitiveInterceptionStorePort>({
      record: (input) => this.context.write("sensitiveInterception.record", input),
      list: (input) => this.context.read("sensitiveInterception.list", input),
      summarize: (input) => this.context.read("sensitiveInterception.summarize", input),
      passwordFingerprints: (input) =>
        this.context.read("sensitiveInterception.passwordFingerprints", input),
      clear: (input) => this.context.write("sensitiveInterception.clear", input),
      threadOfRun: (input) => this.context.read("sensitiveInterception.threadOfRun", input),
    });
  }

  threadPromptBundles(): ThreadPromptBundleStorePort {
    return Object.freeze<ThreadPromptBundleStorePort>({
      latest: (input) => this.context.read("threadPromptBundle.latest", input),
      get: (input) => this.context.read("threadPromptBundle.get", input),
      create: (input) => this.context.write("threadPromptBundle.create", input),
      requestRebuild: (input) => this.context.write("threadPromptBundle.requestRebuild", input),
    });
  }

  stepResults(): StepResultStorePort {
    return Object.freeze<StepResultStorePort>({
      read: (input) => this.context.read("stepResult.read", input),
      record: (input) => this.context.write("stepResult.record", input),
    });
  }

  fileLabels(): FileLabelStorePort {
    return Object.freeze<FileLabelStorePort>({
      unlabeled: (input) => this.context.read("fileLabel.unlabeled", input),
      record: (input) => this.context.write("fileLabel.record", input),
      labels: (input) => this.context.read("fileLabel.labels", input),
    });
  }

  threadArtifacts(): ThreadArtifactStorePort {
    return Object.freeze<ThreadArtifactStorePort>({
      register: (input) => this.context.write("threadArtifact.register", input),
      latest: (input) => this.context.read("threadArtifact.latest", input),
      get: (input) => this.context.read("threadArtifact.get", input),
      versions: (input) => this.context.read("threadArtifact.versions", input),
      list: (input) => this.context.read("threadArtifact.list", input),
      handedBack: (input) => this.context.read("threadArtifact.handedBack", input),
      markDeleted: (input) => this.context.write("threadArtifact.markDeleted", input),
      hold: (input) => this.context.write("threadArtifact.hold", input),
      held: (input) => this.context.read("threadArtifact.held", input),
      settleHeld: (input) => this.context.write("threadArtifact.settleHeld", input),
    });
  }

  conversationTurns(): ConversationTurnStorePort {
    return Object.freeze<ConversationTurnStorePort>({
      upsert: (document) => this.context.write("conversationTurn.upsert", { document }),
      search: (input) => this.context.read("conversationTurn.search", input),
      listBehind: (input) => this.context.read("conversationTurn.listBehind", input),
      listUnembedded: (input) => this.context.read("conversationTurn.listUnembedded", input),
      span: (input) => this.context.read("conversationTurn.span", input),
      attachEmbedding: (input) => this.context.write("conversationTurn.attachEmbedding", input),
    });
  }

  memoryEpisodes(): MemoryEpisodeStorePort {
    return Object.freeze<MemoryEpisodeStorePort>({
      upsert: (document) => this.context.write("memoryEpisode.upsert", { document }),
      search: (input) => this.context.read("memoryEpisode.search", input),
      listUnembedded: (input) => this.context.read("memoryEpisode.listUnembedded", input),
      attachEmbedding: (input) => this.context.write("memoryEpisode.attachEmbedding", input),
      listUnsummarized: (input) => this.context.read("memoryEpisode.listUnsummarized", input),
      listDaySummaries: (input) => this.context.read("memoryEpisode.listDaySummaries", input),
    });
  }

  memoryProjectionJobs(): MemoryProjectionJobStatePort {
    return Object.freeze<MemoryProjectionJobStatePort>({
      propose: ({ job, requeueCompleted = false }) =>
        this.context.write("memoryJob.propose", { job, requeueCompleted }),
      listPending: (now, limit) => this.context.write("memoryJob.listPending", { now, limit }),
      claim: (input) => this.context.write("memoryJob.claim", input),
      complete: (input) => this.context.write("memoryJob.complete", input),
      retry: (input) => this.context.write("memoryJob.retry", input),
      listByMemory: (memoryId) => this.context.read("memoryJob.listByMemory", { memoryId }),
    });
  }

  threadRepository(): ThreadRepositoryPort {
    return Object.freeze<ThreadRepositoryPort>({
      readDetailSnapshot: (query) => this.context.read("thread.readDetailSnapshot", { query }),
      create: (input) => this.context.write("thread.create", { input }),
      read: (ownerId, agentId, threadId) =>
        this.context.read("thread.read", { ownerId, agentId, threadId }),
      update: (input) => this.context.write("thread.update", { input }),
      findReceipt: (ownerId, agentId, idempotencyKey) =>
        this.context.read("thread.findReceipt", { ownerId, agentId, idempotencyKey }),
      admitOwnerMessage: (input) => this.context.write("thread.admitOwnerMessage", { input }),
      readFoldedOwnerMessages: (input) =>
        this.context.read("thread.readFoldedOwnerMessages", input),
      readRunOwnerMessages: (input) => this.context.read("thread.readRunOwnerMessages", input),
      readCarriedOwnerWords: (input) => this.context.read("thread.readCarriedOwnerWords", input),
      carryOwnerWords: (input) => this.context.write("thread.carryOwnerWords", { input }),
      readRetryableQuestion: (input) => this.context.read("thread.readRetryableQuestion", input),
      unfoldOwnerRun: (input) => this.context.write("thread.unfoldOwnerRun", { input }),
      foldOwnerRuns: (input) => this.context.write("thread.foldOwnerRuns", { input }),
      setRunAside: (input) => this.context.write("thread.setRunAside", { input }),
      listSetAside: (input) => this.context.read("thread.listSetAside", { input }),
      readRoundFacts: (query) => this.context.read("thread.readRoundFacts", { query }),
      decideOwnerWords: (input) => this.context.write("thread.decideOwnerWords", { input }),
      markOwnerWords: (input) => this.context.write("thread.markOwnerWords", { input }),
      moveOwnerWords: (input) => this.context.write("thread.moveOwnerWords", { input }),
      readTakenBackOwnerWords: (input) =>
        this.context.read("thread.readTakenBackOwnerWords", { input }),
      unheardOwnerWords: (input) => this.context.read("thread.unheardOwnerWords", { input }),
      makeWay: (input) => this.context.write("thread.makeWay", { input }),
      commitAssistantMessage: (input) =>
        this.context.write("thread.commitAssistantMessage", { input }),
      fork: (input) => this.context.write("thread.fork", { input }),
      list: (query) => this.context.read("thread.list", { query }),
      listMessages: (ownerId, agentId, threadId, afterSequence, limit) =>
        this.context.read("thread.listMessages", {
          ownerId,
          agentId,
          threadId,
          afterSequence,
          limit,
        }),
      listMessageSpans: (query) => this.context.read("thread.listMessageSpans", { query }),
      readContextSnapshot: (query) => this.context.read("thread.readContextSnapshot", { query }),
      readLatestRuntimeHistory: (ownerId, agentId, threadId) =>
        this.context.read("thread.readLatestRuntimeHistory", { ownerId, agentId, threadId }),
      readRuntimeHistoryBefore: (ownerId, agentId, runId) =>
        this.context.read("thread.readRuntimeHistoryBefore", { ownerId, agentId, runId }),
      readCommittedMessagesByIds: (query) =>
        this.context.read("thread.readCommittedMessagesByIds", { query }),
      listRunAnswers: (query) => this.context.read("thread.listRunAnswers", { query }),
      listRoundsInBackground: (ownerId, agentId, threadId) =>
        this.context.read("thread.listRoundsInBackground", { ownerId, agentId, threadId }),
      listRuns: (ownerId, agentId, threadId) =>
        this.context.read("thread.listRuns", { ownerId, agentId, threadId }),
      listGatewayEvents: (ownerId, agentId, afterCursor, limit) =>
        this.context.read("thread.listGatewayEvents", {
          ownerId,
          agentId,
          afterCursor,
          limit,
        }),
      hasCommittedTurn: (ownerId, agentId, threadId, turnId, atOrBeforeWatermark) =>
        this.context.read("thread.hasCommittedTurn", {
          ownerId,
          agentId,
          threadId,
          turnId,
          atOrBeforeWatermark,
        }),
      projectSearch: (input) => this.context.write("thread.projectSearch", { input }),
      projectTitleSearch: (input) => this.context.write("thread.projectTitleSearch", { input }),
      search: (query) => this.context.read("thread.search", { query }),
      inspectDeletionImpact: (ownerId, agentId, threadId) =>
        this.context.read("thread.inspectDeletionImpact", { ownerId, agentId, threadId }),
      resolveDeletionTask: (input) => this.context.write("thread.resolveDeletionTask", { input }),
      requestDeletion: (input) => this.context.write("thread.requestDeletion", { input }),
      readMain: (ownerId, agentId) => this.context.read("thread.readMain", { ownerId, agentId }),
      claimMain: (input) => this.context.write("thread.claimMain", { input }),
      postAgentMessage: (input) => this.context.write("thread.postAgentMessage", { input }),
      keepCallLines: (input) => this.context.write("thread.keepCallLines", { input }),
      stopCallReading: (input) => this.context.write("thread.stopCallReading", { input }),
      readCallSpeech: (input) => this.context.read("thread.readCallSpeech", input),
      readCallTalkBefore: (input) => this.context.read("thread.readCallTalkBefore", input),
      readRunThought: (input) => this.context.read("thread.readRunThought", input),
    });
  }

  gatewayReadModel(): SqliteGatewayReadModel {
    const context = this.context;
    return Object.freeze<SqliteGatewayReadModel>({
      upsertThreadSnapshot: (snapshot) => context.write("gateway.upsertThread", { snapshot }),
      upsertRunSnapshot: (snapshot) => context.write("gateway.upsertRun", { snapshot }),
      appendEvent: (event) => context.write("gateway.appendEvent", { event }),
      getThreadSnapshot: (query) => context.read("gateway.getThread", { query }),
      getRunSnapshot: (query) => context.read("gateway.getRun", { query }),
      queryTrace: (query) => context.read("gateway.queryTrace", { query }),
      async *subscribe(subscription: EventSubscription): AsyncIterable<StreamEvent> {
        const events = await context.read<readonly StreamEvent[]>("gateway.subscribe", {
          subscription,
        });
        for (const event of events) yield event;
      },
      setRetentionWatermark: (sequence, updatedAt) =>
        context.write("gateway.setRetentionWatermark", { sequence, updatedAt }),
      metadata: () => context.read("gateway.metadata", {}),
    });
  }

  recoverySnapshot(): Promise<SqliteStartupRecovery> {
    return this.context.read("recovery.inspect", {});
  }

  startupRecovery(
    scope: SqliteRecoveryAuthorityScope,
    now: string,
  ): Promise<SqliteStartupRecovery> {
    return this.context.write("recovery.run", { scope, now });
  }
}

export interface SqliteReliableEventPublisherOptions {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly outbox: SqliteReliableEventOutbox;
  readonly sink: ReliableEventSinkPort;
  readonly claimId: () => string;
  readonly now: () => string;
  readonly claimDurationMs?: number;
}

export class SqliteReliableEventPublisher {
  private readonly options: SqliteReliableEventPublisherOptions;

  constructor(options: SqliteReliableEventPublisherOptions) {
    this.options = options;
  }

  async publishBatch(limit: number): Promise<readonly ReliableEventClaim["event"][]> {
    const claimedAt = this.options.now();
    const expiresAt = new Date(
      new Date(claimedAt).valueOf() + (this.options.claimDurationMs ?? 30_000),
    ).toISOString();
    const claimId = this.options.claimId();
    const claims = await this.options.outbox.claim({
      ownerId: this.options.ownerId,
      agentId: this.options.agentId,
      claimId,
      claimedAt,
      expiresAt,
      limit,
    });
    const published = [];
    for (const claim of claims) {
      const delivery = await this.options.sink.publish(claim.event);
      published.push(
        await this.options.outbox.acknowledge({
          eventId: claim.event.id,
          claimId,
          publishedAt: this.options.now(),
          acknowledgementRef: `${delivery.outcome}:${delivery.eventId}`,
        }),
      );
    }
    return published;
  }
}
