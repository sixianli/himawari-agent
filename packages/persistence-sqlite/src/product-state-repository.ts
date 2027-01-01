import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type {
  AcceptanceStorePort,
  ActionLedgerStorePort,
  AppConnectionStorePort,
  ApplePushStorePort,
  AuditLedgerPort,
  AuthorityFence,
  AuthorityLeasePort,
  AuthorizationStorePort,
  AutomaticReviewStorePort,
  BackgroundWorkStatePort,
  CacheKeepaliveStorePort,
  ChatAppStorePort,
  ChatDeletionStorePort,
  ClockPort,
  CommandResultLookup,
  CommandResultRecord,
  CommitStateAndEventsInput,
  CommitStateAndEventsResult,
  ConversationTurnStorePort,
  DecisionLedgerPort,
  DeploymentAuthorityStatePort,
  DeviceActionStorePort,
  ExternalMemoryProposalStorePort,
  FileLabelStorePort,
  GovernanceMutationReceiptStorePort,
  InboxStorePort,
  LegacyRunStoragePort,
  MadeLookStorePort,
  MailAllowanceStorePort,
  MainThreadReviewStorePort,
  McpConnectionStorePort,
  McpMemorySyncStorePort,
  McpOAuthStorePort,
  MemoryBasisStorePort,
  MemoryBookStorePort,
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
  OwnerLookStorePort,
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
  ProductStateRepositoryPort,
  ProjectGithubStorePort,
  ProjectStorePort,
  PushOutboxStorePort,
  RealEvalStorePort,
  ReliableEventPort,
  ReliableEventRecord,
  RunCheckpointStore,
  RunDispatchPort,
  RunExecutionSourcePort,
  RunLifecyclePort,
  RunLogRetentionPort,
  RunPayloadArtifactAuthority,
  RunPayloadArtifactPort,
  RunReconciliationPort,
  SchedulerPort,
  SensitiveInterceptionStorePort,
  SessionDeletionStatePort,
  SessionDeviceStatePort,
  SkillTrialStorePort,
  SoulStorePort,
  SpeechAllowanceStorePort,
  StateRecord,
  StoredChangesPort,
  SubthreadStorePort,
  ThreadArtifactStorePort,
  ThreadPromptBundleStorePort,
  ThreadRepositoryPort,
  ToolRecoveryStorePort,
  TraceStorePort,
  TrialStorePort,
  VaultStorePort,
  VoiceCallStorePort,
} from "@himawari-agent/application";
import {
  ApplicationPortError,
  PORT_ERROR_CODES,
  type UnitOfWorkPort,
} from "@himawari-agent/application";
import type { DeveloperMetricsPort } from "@himawari-agent/application/developer-metrics";
import type { RunObservationStorePort } from "@himawari-agent/application/run-observations";
import type { StepResultStorePort } from "@himawari-agent/application/step-results";
import type {
  AgentAuthorityLease,
  AgentId,
  AuthorityLeaseId,
  DeploymentAuthorityState,
  DeploymentId,
  OwnerId,
  ProductAuthorityFence,
} from "@himawari-agent/domain";
import {
  SqliteDurableAdapters,
  type SqliteRecoveryAuthorityScope,
  type SqliteReliableEventConsumerDeduplicator,
  type SqliteReliableEventOutbox,
  type SqliteStartupRecovery,
} from "./durable-adapters.js";
import type {
  AppliedMigration,
  RehearsedMigrations,
  VerifiedMigrationSnapshot,
} from "./migration-engine.js";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "./migration-engine.js";
import {
  SqliteExecutionContext,
  type SqliteOperationName,
  type SqliteRequestPayload,
  type SqliteRequestResult,
  type SqliteSlowOperation,
  type SqliteStuckWrite,
  type SqliteTimedOperation,
  type SqliteWorkerConfiguration,
} from "./sqlite-execution-context.js";
import {
  acquireStateRootLock,
  SQLITE_PERSISTENCE_ERROR_CODES,
  SqlitePersistenceError,
  type StateRootLock,
} from "./state-root-lock.js";

export interface SqliteExtraReadThreadBudget {
  tryAcquire(): boolean;
  release(): void;
}

export interface SqliteProductStateRepositoryOptions {
  readonly stateRoot: string;
  readonly databasePath?: string;
  readonly migrationSnapshot?: VerifiedMigrationSnapshot;
  readonly migrationRehearsal?: () => Promise<RehearsedMigrations | undefined>;
  readonly onMigrated?: (applied: readonly AppliedMigration[]) => void;
  readonly standby?: boolean;
  readonly busyTimeoutMs?: number;
  readonly minimumFreeBytes?: number;
  readonly warningFreeBytes?: number;
  readonly now?: () => string;
  readonly qualification?: SqliteWorkerConfiguration["qualification"];
  readonly onSlowOperation?: (operation: SqliteSlowOperation) => void;
  readonly onOperation?: (operation: SqliteTimedOperation) => void;
  readonly onStuckWrite?: (write: SqliteStuckWrite) => void;
  readonly transactionScopeTimeoutMs?: number;
  readonly extraReadThreadBudget?: SqliteExtraReadThreadBudget;
  readonly proactiveSources?: SqliteWorkerConfiguration["proactiveSources"];
  readonly checkpointIntervalMs?: number;
  readonly onCheckpoint?: (checkpoint: SqliteBackgroundCheckpoint) => void;
  readonly onCheckpointFailure?: (error: unknown) => void;
}

export const DEFAULT_TRANSACTION_SCOPE_TIMEOUT_MS = 2000;
export const DEFAULT_CHECKPOINT_INTERVAL_MS = 1000;

export interface SqliteBackgroundCheckpoint extends SqliteCheckpointResult {
  readonly runMs: number;
}

interface TransactionScope {
  ended: boolean;
}

export interface SqliteCheckpointResult {
  readonly busy: number;
  readonly log: number;
  readonly checkpointed: number;
}

export interface SqliteOperationalStatus {
  readonly databaseBytes: number;
  readonly freeBytes: number;
  readonly minimumFreeBytes: number;
  readonly warningFreeBytes: number;
  readonly storageMode: "normal" | "warning" | "write_restricted";
  readonly walBytes: number;
  readonly busyTimeoutMs: number;
  readonly lastTransactionDurationMs: number;
  readonly queuedWriters: number;
  readonly maxObservedQueuedWriters: number;
  readonly outboxPending: number;
  readonly backgroundJobsPending: number;
  readonly memoryProjectionPending: number;
  readonly deletionPending: number;
}

type StartingContext = Promise<SqliteExecutionContext>;

async function allStarted(
  starting: readonly [StartingContext, StartingContext, StartingContext],
): Promise<[SqliteExecutionContext, SqliteExecutionContext, SqliteExecutionContext]> {
  try {
    return await Promise.all(starting);
  } catch (error) {
    await Promise.allSettled(starting.map(async (context) => (await context).close()));
    throw error;
  }
}

function validBusyTimeout(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 30_000) {
    throw new RangeError("busyTimeoutMs must be an integer between 1 and 30000");
  }
  return value;
}

function validMinimumFreeBytes(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("minimumFreeBytes must be a non-negative safe integer");
  }
  return value;
}

const READ_WORKER_COUNT = 3;
const SLOW_SCOPE_MILLISECONDS = 500;
const HOUSEKEEPING_WRITES: ReadonlySet<string> = new Set([
  "authority.renew",
  "checkpoint",
  "reclaimFreePages",
  "pairedDevices.recordRequests",
]);

function validCheckpointInterval(value: number): number {
  if (!Number.isInteger(value) || value < 10 || value > 600_000)
    throw new RangeError("checkpointIntervalMs must be an integer between 10 and 600000");
  return value;
}

function validScopeTimeout(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 30_000)
    throw new RangeError("transactionScopeTimeoutMs must be an integer between 1 and 30000");
  return value;
}

interface LiveConnections {
  readonly lock: StateRootLock;
  readonly context: SqliteExecutionContext;
  readonly checkpointContext: SqliteExecutionContext;
  readonly readContext: SqliteExecutionContext;
  readonly startReadContext: () => Promise<SqliteExecutionContext>;
}

export class SqliteProductStateRepository implements ProductStateRepositoryPort {
  readonly stateRoot: string;
  readonly databasePath: string;
  private live: LiveConnections | undefined;
  private readonly connect: () => Promise<LiveConnections>;
  private promoting: Promise<void> | undefined;
  private readonly checkpointIntervalMs: number;
  private checkpointTimer: NodeJS.Timeout | undefined;
  private checkpointInFlight: Promise<void> | undefined;
  private readonly onCheckpoint: ((checkpoint: SqliteBackgroundCheckpoint) => void) | undefined;
  private readonly onCheckpointFailure: ((error: unknown) => void) | undefined;
  private readonly readContexts: SqliteExecutionContext[] = [];
  private readonly readStarts = new Set<Promise<void>>();
  private readonly now: () => string;
  private readonly extraReadThreadBudget: SqliteExtraReadThreadBudget | undefined;
  private extraReadThreads = 0;
  private readonly durable: SqliteDurableAdapters;
  private closed = false;
  private readonly scopes = new AsyncLocalStorage<TransactionScope>();
  private scopeGate: Promise<void> | undefined;
  private scopeBroken = false;
  private readonly scopeTimeoutMs: number;
  private readonly onSlowScope: ((operation: SqliteSlowOperation) => void) | undefined;
  private storedVersion = 0;
  private readonly storedListeners = new Set<() => void>();
  private queuedWriters = 0;
  private maxObservedQueuedWriters = 0;

  private constructor(input: {
    stateRoot: string;
    databasePath: string;
    connect: () => Promise<LiveConnections>;
    checkpointIntervalMs: number;
    onCheckpoint: ((checkpoint: SqliteBackgroundCheckpoint) => void) | undefined;
    onCheckpointFailure: ((error: unknown) => void) | undefined;
    now: () => string;
    scopeTimeoutMs: number;
    onSlowScope: ((operation: SqliteSlowOperation) => void) | undefined;
    extraReadThreadBudget?: SqliteExtraReadThreadBudget;
  }) {
    this.scopeTimeoutMs = input.scopeTimeoutMs;
    this.onSlowScope = input.onSlowScope;
    this.stateRoot = input.stateRoot;
    this.databasePath = input.databasePath;
    this.connect = input.connect;
    this.checkpointIntervalMs = input.checkpointIntervalMs;
    this.onCheckpoint = input.onCheckpoint;
    this.onCheckpointFailure = input.onCheckpointFailure;
    this.now = input.now;
    this.extraReadThreadBudget = input.extraReadThreadBudget;
    this.durable = new SqliteDurableAdapters({
      read: (operation, payload) => this.readRequest(operation, payload),
      write: (operation, payload) => this.writeRequest(operation, payload),
    });
  }

  static async open(
    options: SqliteProductStateRepositoryOptions,
  ): Promise<SqliteProductStateRepository> {
    const stateRoot = path.resolve(options.stateRoot);
    const databasePath = path.resolve(
      options.databasePath ?? path.join(stateRoot, "product.sqlite"),
    );
    const busyTimeoutMs = validBusyTimeout(options.busyTimeoutMs ?? 5000);
    const checkpointIntervalMs = validCheckpointInterval(
      options.checkpointIntervalMs ?? DEFAULT_CHECKPOINT_INTERVAL_MS,
    );
    const scopeTimeoutMs = validScopeTimeout(
      options.transactionScopeTimeoutMs ?? DEFAULT_TRANSACTION_SCOPE_TIMEOUT_MS,
    );
    const minimumFreeBytes = validMinimumFreeBytes(options.minimumFreeBytes ?? 256 * 1024 * 1024);
    const warningFreeBytes = validMinimumFreeBytes(
      options.warningFreeBytes ?? Math.max(minimumFreeBytes, 1024 * 1024 * 1024),
    );
    if (warningFreeBytes < minimumFreeBytes) {
      throw new RangeError("warningFreeBytes must be greater than or equal to minimumFreeBytes");
    }
    const connect = async (): Promise<LiveConnections> => {
      const lock = await acquireStateRootLock(stateRoot);
      try {
        const migrations = await loadBundledMigrations();
        const rehearsed = await options.migrationRehearsal?.();
        const database = openQualifiedDatabase(databasePath);
        let schemaSequence: number;
        try {
          const applied: AppliedMigration[] = [];
          ({ currentSequence: schemaSequence } = applyMigrations(database, migrations, {
            onApplied: (migration) => applied.push(migration),
            ...(options.migrationSnapshot ? { snapshot: options.migrationSnapshot } : {}),
            ...(rehearsed ? { rehearsed } : {}),
          }));
          if (applied.length > 0) options.onMigrated?.(applied);
        } finally {
          database.close();
        }
        const handlers = {
          ...(options.onSlowOperation ? { onSlowOperation: options.onSlowOperation } : {}),
          ...(options.onOperation ? { onOperation: options.onOperation } : {}),
          ...(options.onStuckWrite ? { onStuckWrite: options.onStuckWrite } : {}),
        };
        const settings = {
          databasePath,
          writerSequence: schemaSequence,
          busyTimeoutMs,
          minimumFreeBytes,
          warningFreeBytes,
        };
        const startReadContext = () =>
          SqliteExecutionContext.start(
            {
              ...settings,
              readOnly: true,
              ...(options.qualification?.holdBeforeReadMs === undefined
                ? {}
                : { qualification: { holdBeforeReadMs: options.qualification.holdBeforeReadMs } }),
              ...(options.proactiveSources ? { proactiveSources: options.proactiveSources } : {}),
            },
            handlers,
          );
        const [context, checkpointContext, readContext] = await allStarted([
          SqliteExecutionContext.start(
            {
              ...settings,
              ...(options.qualification ? { qualification: options.qualification } : {}),
              ...(options.proactiveSources ? { proactiveSources: options.proactiveSources } : {}),
            },
            handlers,
          ),
          SqliteExecutionContext.start(
            settings,
            options.onSlowOperation ? { onSlowOperation: options.onSlowOperation } : {},
          ),
          startReadContext(),
        ]);
        return { lock, context, checkpointContext, readContext, startReadContext };
      } catch (error) {
        await lock.release();
        throw error;
      }
    };
    const repository = new SqliteProductStateRepository({
      stateRoot,
      databasePath,
      connect,
      checkpointIntervalMs,
      onCheckpoint: options.onCheckpoint,
      onCheckpointFailure: options.onCheckpointFailure,
      now: options.now ?? (() => new Date().toISOString()),
      scopeTimeoutMs,
      onSlowScope: options.onSlowOperation,
      ...(options.extraReadThreadBudget
        ? { extraReadThreadBudget: options.extraReadThreadBudget }
        : {}),
    });
    if (!options.standby) await repository.promote();
    return repository;
  }

  get standing(): boolean {
    return this.live === undefined;
  }

  async promote(): Promise<void> {
    this.assertOpen();
    if (this.live) return;
    this.promoting ??= (async () => {
      const live = await this.connect();
      if (this.closed) {
        await live.readContext.close();
        await live.checkpointContext.close();
        await live.context.close();
        await live.lock.release();
        throw new SqlitePersistenceError(
          SQLITE_PERSISTENCE_ERROR_CODES.REPOSITORY_CLOSED,
          "The repository closed while it was taking over the state root",
        );
      }
      this.readContexts.push(live.readContext);
      this.live = live;
      this.checkpointTimer = setInterval(
        () => this.checkpointInBackground(),
        this.checkpointIntervalMs,
      );
      this.checkpointTimer.unref();
    })().finally(() => {
      this.promoting = undefined;
    });
    await this.promoting;
  }

  private standingBy(): SqlitePersistenceError {
    return new SqlitePersistenceError(
      SQLITE_PERSISTENCE_ERROR_CODES.REPOSITORY_STANDING_BY,
      "The repository is standing by and has not taken over the state root",
    );
  }

  private get connections(): LiveConnections {
    if (!this.live) throw this.standingBy();
    return this.live;
  }

  read(key: string): Promise<StateRecord | undefined> {
    this.assertOpen();
    return this.readRequest("read", { key });
  }

  readAuthorityRevision(): Promise<number> {
    this.assertOpen();
    return this.readRequest("readAuthorityRevision", {});
  }

  readScopedState(
    ownerId: OwnerId,
    agentId: AgentId,
    key: string,
  ): Promise<StateRecord | undefined> {
    this.assertOpen();
    return this.readRequest("readScopedState", { ownerId, agentId, key });
  }

  listPending(limit: number): Promise<readonly ReliableEventRecord[]> {
    this.assertOpen();
    return this.readRequest("listPending", { limit });
  }

  markPublished(eventId: string, publishedAt: string): Promise<ReliableEventRecord> {
    return this.writeRequest("markPublished", { eventId, publishedAt });
  }

  findCommandResult(lookup: CommandResultLookup): Promise<CommandResultRecord | undefined> {
    this.assertOpen();
    return this.readRequest("findCommandResult", lookup);
  }

  findCommandCommit(lookup: CommandResultLookup): Promise<CommitStateAndEventsResult | undefined> {
    this.assertOpen();
    return this.readRequest("findCommandCommit", lookup);
  }

  commitStateAndEvents(input: CommitStateAndEventsInput): Promise<CommitStateAndEventsResult> {
    return this.writeRequest("commit", { input });
  }

  authorityLeasePort(clock: ClockPort): AuthorityLeasePort {
    return Object.freeze({
      claim: (lease: AgentAuthorityLease, durationMs: number) =>
        this.writeRequest("authority.claim", {
          lease,
          durationMs,
          now: clock.now(),
        }),
      current: (agentId: AgentId) =>
        this.readRequest("authority.current", {
          agentId,
          now: clock.now(),
        }),
      renew: (leaseId: AuthorityLeaseId, durationMs: number) =>
        this.writeRequest("authority.renew", {
          leaseId,
          durationMs,
          now: clock.now(),
        }),
      release: (leaseId: AuthorityLeaseId) =>
        this.writeRequest("authority.release", { leaseId, now: clock.now() }),
    });
  }

  deploymentAuthorityPort(): DeploymentAuthorityStatePort {
    return Object.freeze({
      read: (deploymentId: DeploymentId) =>
        this.readRequest("deployment.read", {
          deploymentId,
        }),
      save: (deployment: DeploymentAuthorityState, expectedRevision: number) =>
        this.writeRequest("deployment.save", {
          deployment,
          expectedRevision,
        }),
      assertCurrent: (fence: ProductAuthorityFence) =>
        this.readRequest("deployment.assertCurrent", { fence }),
    });
  }

  reliableEventPort(ownerId: OwnerId, agentId: AgentId): ReliableEventPort {
    return this.durable.reliableEventPort(ownerId, agentId);
  }

  runCheckpointStore(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
  ): RunCheckpointStore {
    return this.durable.runCheckpointStore(ownerId, agentId, authority, this.now);
  }

  runReconciliation(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
    authorityLease: AuthorityFence,
    consumerId: string,
  ): RunReconciliationPort {
    return this.durable.runReconciliation(ownerId, agentId, authority, authorityLease, consumerId);
  }

  runDispatch(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
    authorityLease: { readonly leaseId: AuthorityLeaseId; readonly fencingToken: number },
    consumerId: string,
  ): RunDispatchPort {
    return this.durable.runDispatch(ownerId, agentId, authority, authorityLease, consumerId);
  }

  modelBudgetPort(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
    authorityLease: { readonly leaseId: AuthorityLeaseId; readonly fencingToken: number },
  ): ModelBudgetPort {
    return this.durable.modelBudgetPort(ownerId, agentId, authority, authorityLease);
  }

  modelInvocationIdentityPort(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
    authorityLease: { readonly leaseId: AuthorityLeaseId; readonly fencingToken: number },
  ): ModelInvocationIdentityPort {
    return this.durable.modelInvocationIdentityPort(ownerId, agentId, authority, authorityLease);
  }

  reliableEventOutbox(): SqliteReliableEventOutbox {
    return this.durable.reliableEventOutbox();
  }

  reliableEventConsumerDeduplicator(): SqliteReliableEventConsumerDeduplicator {
    return this.durable.reliableEventConsumerDeduplicator();
  }

  traceStore(): TraceStorePort {
    return this.durable.traceStore();
  }

  payloadStore(ownerId: OwnerId, agentId: AgentId): PayloadStorePort {
    return this.durable.payloadStore(ownerId, agentId);
  }

  payloadBatch(ownerId: OwnerId, agentId: AgentId): PayloadBatchPort {
    return this.durable.payloadBatch(ownerId, agentId);
  }

  runPayloadArtifactPort(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: RunPayloadArtifactAuthority,
  ): RunPayloadArtifactPort {
    return this.durable.runPayloadArtifactPort(ownerId, agentId, authority, this.now);
  }

  auditLedger(): AuditLedgerPort {
    return this.durable.auditLedger();
  }

  automaticReviewStore(): AutomaticReviewStorePort {
    return this.durable.automaticReviewStore();
  }

  authorizationStore(): AuthorizationStorePort {
    return this.durable.authorizationStore();
  }

  governanceMutationReceiptStore(): GovernanceMutationReceiptStorePort {
    return this.durable.governanceMutationReceiptStore();
  }

  scheduler(): SchedulerPort {
    return this.durable.scheduler();
  }

  backgroundWorkState(): BackgroundWorkStatePort {
    return this.durable.backgroundWorkState();
  }

  sessionDeletionState(): SessionDeletionStatePort {
    return this.durable.sessionDeletionState();
  }

  sessionDeviceState(): SessionDeviceStatePort {
    return this.durable.sessionDeviceState();
  }

  productMemoryState(): ProductMemoryStatePort {
    return this.durable.productMemoryState();
  }

  memoryIndex(): MemoryIndexStorePort {
    return this.durable.memoryIndex();
  }

  chatDeletions(): ChatDeletionStorePort {
    return this.durable.chatDeletions();
  }

  conversationTurns(): ConversationTurnStorePort {
    return this.durable.conversationTurns();
  }

  memoryEpisodes(): MemoryEpisodeStorePort {
    return this.durable.memoryEpisodes();
  }

  memoryBasis(): MemoryBasisStorePort {
    return this.durable.memoryBasis();
  }

  ownerRules(): OwnerRuleStorePort {
    return this.durable.ownerRules();
  }

  mainThreadReviews(): MainThreadReviewStorePort {
    return this.durable.mainThreadReviews();
  }

  skillTrials(): SkillTrialStorePort {
    return this.durable.skillTrials();
  }

  soul(): SoulStorePort {
    return this.durable.soul();
  }

  ownerSkills(): OwnerSkillStorePort {
    return this.durable.ownerSkills();
  }

  mailAllowance(): MailAllowanceStorePort {
    return this.durable.mailAllowance();
  }

  speechAllowance(): SpeechAllowanceStorePort {
    return this.durable.speechAllowance();
  }

  phoneCalls(): PhoneCallStorePort {
    return this.durable.phoneCalls();
  }

  ownMailbox(): OwnMailboxStorePort {
    return this.durable.ownMailbox();
  }

  trials(): TrialStorePort {
    return this.durable.trials();
  }

  missedRecords(): MissedRecordStorePort {
    return this.durable.missedRecords();
  }

  toolRecovery(): ToolRecoveryStorePort {
    return this.durable.toolRecovery();
  }

  owed(): OwedStorePort {
    return this.durable.owed();
  }

  inbox(): InboxStorePort {
    return this.durable.inbox();
  }

  acceptance(): AcceptanceStorePort {
    return this.durable.acceptance();
  }

  projectGithub(): ProjectGithubStorePort {
    return this.durable.projectGithub();
  }

  projects(): ProjectStorePort {
    return this.durable.projects();
  }

  subthreads(): SubthreadStorePort {
    return this.durable.subthreads();
  }

  memoryReminders(): MemoryReminderStorePort {
    return this.durable.memoryReminders();
  }

  memoryCheckup(): MemoryCheckupStorePort {
    return this.durable.memoryCheckup();
  }

  externalMemoryProposals(): ExternalMemoryProposalStorePort {
    return this.durable.externalMemoryProposals();
  }

  mcpConnections(): McpConnectionStorePort {
    return this.durable.mcpConnections();
  }

  mcpOAuth(): McpOAuthStorePort {
    return this.durable.mcpOAuth();
  }

  vault(): VaultStorePort {
    return this.durable.vault();
  }

  mcpMemorySync(): McpMemorySyncStorePort {
    return this.durable.mcpMemorySync();
  }

  memoryReviews(): MemoryReviewStorePort {
    return this.durable.memoryReviews();
  }

  memoryChangeBatches(): MemoryChangeBatchStorePort {
    return this.durable.memoryChangeBatches();
  }

  modelUsage(): ModelUsageStorePort {
    return this.durable.modelUsage();
  }

  realEval(): RealEvalStorePort {
    return this.durable.realEval();
  }

  decisionLedger(): DecisionLedgerPort {
    return this.durable.decisionLedger();
  }

  pushOutbox(): PushOutboxStorePort {
    return this.durable.pushOutbox();
  }

  applePush(): ApplePushStorePort {
    return this.durable.applePush();
  }

  pairedDevices(): PairedDeviceStorePort {
    return this.durable.pairedDevices();
  }

  deviceActions(): DeviceActionStorePort {
    return this.durable.deviceActions();
  }

  perception(): PerceptionStorePort {
    return this.durable.perception();
  }

  proactive(): ProactiveStorePort {
    return this.durable.proactive();
  }

  appConnections(): AppConnectionStorePort {
    return this.durable.appConnections();
  }

  chatApps(): ChatAppStorePort {
    return this.durable.chatApps();
  }

  pendingAuthorizations(): PendingAuthorizationStorePort {
    return this.durable.pendingAuthorizations();
  }

  actionLedger(): ActionLedgerStorePort {
    return this.durable.actionLedger();
  }

  developerMetrics(): DeveloperMetricsPort {
    return this.durable.developerMetrics();
  }

  modelRequestTexts(): ModelRequestTextIndexPort {
    return this.durable.modelRequestTexts();
  }

  runLogRetention(): RunLogRetentionPort {
    return this.durable.runLogRetention();
  }

  legacyRunStorage(): LegacyRunStoragePort {
    return this.durable.legacyRunStorage();
  }

  runObservations(): RunObservationStorePort {
    return this.durable.runObservations();
  }

  ownerTimeZones(): OwnerTimeZoneStorePort {
    return this.durable.ownerTimeZones();
  }

  modelJobEvents(): ModelJobEventStorePort {
    return this.durable.modelJobEvents();
  }

  modelAvailability(): ModelAvailabilityStorePort {
    return this.durable.modelAvailability();
  }

  cacheKeepalive(): CacheKeepaliveStorePort {
    return this.durable.cacheKeepalive();
  }

  voiceCalls(): VoiceCallStorePort {
    return this.durable.voiceCalls();
  }

  modelRouteAlerts(): ModelRouteAlertPort {
    return this.durable.modelRouteAlerts();
  }

  madeLooks(): MadeLookStorePort {
    return this.durable.madeLooks();
  }

  ownerLooks(): OwnerLookStorePort {
    return this.durable.ownerLooks();
  }

  ownerPreferences(): OwnerPreferencesStorePort {
    return this.durable.ownerPreferences();
  }

  stepResults(): StepResultStorePort {
    return this.durable.stepResults();
  }

  fileLabels(): FileLabelStorePort {
    return this.durable.fileLabels();
  }

  threadArtifacts(): ThreadArtifactStorePort {
    return this.durable.threadArtifacts();
  }

  threadPromptBundles(): ThreadPromptBundleStorePort {
    return this.durable.threadPromptBundles();
  }

  sensitiveInterceptions(): SensitiveInterceptionStorePort {
    return this.durable.sensitiveInterceptions();
  }

  memoryBook(): MemoryBookStorePort {
    return this.durable.memoryBook();
  }

  memoryProjectionJobs(): MemoryProjectionJobStatePort {
    return this.durable.memoryProjectionJobs();
  }

  threadRepository(): ThreadRepositoryPort {
    return this.durable.threadRepository();
  }

  runExecutionSource(ownerId: OwnerId, agentId: AgentId): RunExecutionSourcePort {
    return Object.freeze<RunExecutionSourcePort>({
      read: (runId) =>
        this.readRequest("thread.readRunExecutionSource", { ownerId, agentId, runId }),
    });
  }

  runLifecycle(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ProductAuthorityFence,
  ): RunLifecyclePort {
    return this.durable.runLifecycle(ownerId, agentId, authority, this.now);
  }

  recoverySnapshot(): Promise<SqliteStartupRecovery> {
    this.assertOpen();
    return this.durable.recoverySnapshot();
  }

  startupRecovery(scope: SqliteRecoveryAuthorityScope): Promise<SqliteStartupRecovery> {
    this.assertOpen();
    return this.durable.startupRecovery(scope, this.now());
  }

  checkpoint(): Promise<SqliteCheckpointResult> {
    return this.writeRequest("checkpoint", {});
  }

  reclaimFreePages(pages: number): Promise<{ reclaimed: number; remaining: number }> {
    return this.writeRequest("reclaimFreePages", { pages });
  }

  private checkpointInBackground(): void {
    if (this.closed || this.checkpointInFlight) return;
    const startedAt = performance.now();
    this.checkpointInFlight = this.connections.checkpointContext
      .request("checkpoint", {})
      .then(
        (result) => {
          this.onCheckpoint?.({
            ...result,
            runMs: Math.round(performance.now() - startedAt),
          });
        },
        (error: unknown) => {
          this.onCheckpointFailure?.(error);
        },
      )
      .finally(() => {
        this.checkpointInFlight = undefined;
      });
  }

  async operationalStatus(): Promise<SqliteOperationalStatus> {
    this.assertOpen();
    const worker = await this.connections.context.request("status", {});
    return Object.freeze({
      ...worker,
      queuedWriters: this.queuedWriters,
      maxObservedQueuedWriters: this.maxObservedQueuedWriters,
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    while (this.scopeGate) await this.scopeGate;
    if (this.closed) return;
    this.closed = true;
    if (this.checkpointTimer) clearInterval(this.checkpointTimer);
    await this.promoting?.catch(() => undefined);
    const live = this.live;
    if (!live) return;
    const failures: unknown[] = [];
    const settled = async (step: () => Promise<unknown> | undefined) => {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    };
    await settled(() => this.checkpointInFlight);
    await settled(() => live.checkpointContext.close());
    await settled(() => Promise.all(this.readStarts));
    await Promise.all(this.readContexts.map((read) => settled(() => read.close())));
    await settled(() => live.context.close());
    while (this.extraReadThreads > 0) {
      this.extraReadThreads -= 1;
      try {
        this.extraReadThreadBudget?.release();
      } catch {}
    }
    await live.lock.release();
    if (failures.length > 0) throw failures[0];
  }

  get readWorkerCount(): number {
    return this.readContexts.length;
  }

  private readRequest<Name extends SqliteOperationName>(
    operation: Name,
    payload: SqliteRequestPayload<Name>,
  ): Promise<SqliteRequestResult<Name>> {
    const live = this.live;
    if (!live) return Promise.reject(this.standingBy());
    const scope = this.scopes.getStore();
    if (scope) {
      this.assertScopeOpen(scope);
      return this.connections.context.request(operation, payload);
    }
    let chosen = this.readContexts[0];
    for (const candidate of this.readContexts)
      if (chosen && candidate.pendingCount < chosen.pendingCount) chosen = candidate;
    if (!chosen) throw new Error("SQLITE_READ_WORKER_MISSING");
    if (
      chosen.pendingCount > 0 &&
      !this.closed &&
      this.readContexts.length + this.readStarts.size < READ_WORKER_COUNT &&
      (this.extraReadThreadBudget?.tryAcquire() ?? true)
    ) {
      const budget = this.extraReadThreadBudget;
      const release = () => {
        if (budget) budget.release();
      };
      const starting: Promise<void> = live
        .startReadContext()
        .then(
          (started) => {
            if (this.closed) return started.close().finally(release);
            this.readContexts.push(started);
            if (budget) this.extraReadThreads += 1;
          },
          () => release(),
        )
        .catch(() => undefined)
        .finally(() => {
          this.readStarts.delete(starting);
        });
      this.readStarts.add(starting);
    }
    return chosen.request(operation, payload);
  }

  private async writeRequest<Name extends SqliteOperationName>(
    operation: Name,
    payload: SqliteRequestPayload<Name>,
  ): Promise<SqliteRequestResult<Name>> {
    this.assertOpen();
    const scope = this.scopes.getStore();
    if (scope) {
      this.assertScopeOpen(scope);
      return this.connections.context.request(operation, payload);
    }
    while (this.scopeGate) await this.scopeGate;
    this.assertScopeUsable();
    this.queuedWriters += 1;
    this.maxObservedQueuedWriters = Math.max(this.maxObservedQueuedWriters, this.queuedWriters);
    try {
      return await this.connections.context.request(operation, payload);
    } finally {
      this.queuedWriters -= 1;
      if (!HOUSEKEEPING_WRITES.has(operation)) this.noteStoredChange();
    }
  }

  private assertScopeUsable(): void {
    if (this.scopeBroken)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.CONFLICT,
        "A transaction could not be rolled back; the write lane is closed",
        { reason: "TRANSACTION_ROLLBACK_UNCONFIRMED" },
      );
  }

  private assertScopeOpen(scope: TransactionScope): void {
    if (scope.ended)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.CONFLICT,
        "The transaction scope has ended; this call was refused",
        { reason: "TRANSACTION_SCOPE_ENDED" },
      );
  }

  storedChanges(): StoredChangesPort {
    return Object.freeze<StoredChangesPort>({
      version: () => this.storedVersion,
      subscribe: (listener) => {
        this.storedListeners.add(listener);
        return () => {
          this.storedListeners.delete(listener);
        };
      },
    });
  }

  private noteStoredChange(): void {
    this.storedVersion += 1;
    for (const listener of [...this.storedListeners]) listener();
  }

  unitOfWork(): UnitOfWorkPort {
    return Object.freeze<UnitOfWorkPort>({ run: (work) => this.runInTransaction(work) });
  }

  async runInTransaction<TResult>(work: () => Promise<TResult>): Promise<TResult> {
    this.assertOpen();
    const joined = this.scopes.getStore();
    if (joined) {
      this.assertScopeOpen(joined);
      return work();
    }
    const requestedAt = performance.now();
    while (this.scopeGate) await this.scopeGate;
    this.assertScopeUsable();
    let release: () => void = () => undefined;
    this.scopeGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scope: TransactionScope = { ended: false };
    const startedAt = performance.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      await this.connections.context.request("transaction.begin", {});
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          scope.ended = true;
          reject(
            new ApplicationPortError(
              PORT_ERROR_CODES.CONFLICT,
              `The transaction scope exceeded ${this.scopeTimeoutMs} ms`,
              { reason: "TRANSACTION_SCOPE_TIMEOUT" },
            ),
          );
        }, this.scopeTimeoutMs);
      });
      deadline.catch(() => undefined);
      const running = this.scopes.run(scope, work);
      running.catch(() => undefined);
      const result = await Promise.race([running, deadline]);
      if (scope.ended)
        throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "The transaction scope ended", {
          reason: "TRANSACTION_SCOPE_ENDED",
        });
      scope.ended = true;
      await this.connections.context.request("transaction.commit", {});
      this.noteStoredChange();
      return result;
    } catch (error) {
      scope.ended = true;
      try {
        await this.connections.context.request("transaction.rollback", {});
      } catch {
        this.scopeBroken = true;
      }
      throw error;
    } finally {
      scope.ended = true;
      if (timer) clearTimeout(timer);
      this.scopeGate = undefined;
      release();
      const totalMs = Math.round(performance.now() - requestedAt);
      if (this.onSlowScope && totalMs >= SLOW_SCOPE_MILLISECONDS) {
        const runMs = Math.round(performance.now() - startedAt);
        try {
          this.onSlowScope({
            lane: "write",
            operation: "transaction.scope",
            totalMs,
            queueWaitMs: totalMs - runMs,
            runMs,
            queuedBehind: 0,
          });
        } catch {}
      }
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new SqlitePersistenceError(
        SQLITE_PERSISTENCE_ERROR_CODES.REPOSITORY_CLOSED,
        "The SQLite product-state repository is closed",
      );
    }
  }
}
