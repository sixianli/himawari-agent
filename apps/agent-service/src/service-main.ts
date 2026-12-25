import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  ApprovalRequest,
  CapabilityManifest,
  ModelInvocationAdmissionResolver,
  PayloadProtectorPort,
  ProductMemoryRecord,
} from "@himawari-agent/application";
import {
  APPROVAL_WAIT_DEFAULT_MS,
  autoCommitThreshold,
  type ClockPort,
  claimFromRunExecutionLease,
  classificationRank,
  createProactiveSeal,
  type DataClassification,
  DEVICE_CONFIGURATION_DEFAULTS,
  DurableMemoryService,
  defaultDeviceHardLimits,
  ExecutionLiveFeed,
  enforceableOwnerRule,
  type IdGeneratorPort,
  judgmentMoment,
  LegacyRunStorageConversion,
  MailAllowance,
  MemoryCheckupService,
  MODEL_REQUEST_TEXT_RETENTION_DAYS,
  modelUsagePurpose,
  modelVisibleClassifications,
  OwnerProfileService,
  OwnerScreenBook,
  OwnerTimeZoneBook,
  type PayloadRef,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  type ProductConfiguration,
  RemoteExecutionBackend,
  RUN_LOG_RETENTION_DAYS,
  RuleReviewService,
  RunAccountReader,
  RunLogRetentionService,
  type RuntimeRequest,
  type RuntimeToolInvocation,
  recoverSandboxExecutionsAtStartup,
  recoverSandboxJobsAtStartup,
  reviewCapacity,
  reviewMemoryVisible,
  ThreadCommandService,
  unreadablePushRule,
  VaultService,
  WorkerDelegationAdmissionService,
} from "@himawari-agent/application";
import { MACHINE_SAMPLE_RETENTION_DAYS } from "@himawari-agent/application/developer-metrics";
import { storedClassification } from "@himawari-agent/application/runtime-port";
import {
  type ExecutionAdmissionPeerBinding,
  payloadBrokerV1BodyBytes,
  SANDBOX_TOOL_MEMORY_LIMIT_BYTES,
  type SandboxExecutionSupport,
  SRT_TASK_ENVIRONMENT_BACKEND_REF,
  SRT_TASK_ENVIRONMENT_GUARANTEES,
} from "@himawari-agent/execution-contracts";
import { chatSettingsCatalog } from "@himawari-agent/gateway-contracts";
import { ConversationTurnService, MemoryEpisodeService } from "@himawari-agent/memory-engine";
import {
  inspectDeploymentAuthorityReadOnly,
  SQLITE_PERSISTENCE_ERROR_CODES,
  type SqliteExtraReadThreadBudget,
  SqliteProductStateRepository,
  sqliteLibraryVersion,
} from "@himawari-agent/persistence-sqlite";
import {
  ActionHoldHub,
  APP_CONNECTION_CLIENT_SECRET_PURPOSE,
  APPLE_PUSH_SECRET_PURPOSE,
  agentServiceHandoverStopMarker,
  agentServiceStandbyMarker,
  agentServiceStopPlan,
  assertProductionSecretSource,
  connectOracleCloud,
  createApplePushSender,
  createGmailReader,
  createGmailSender,
  createGoogleOAuth,
  createOracleMail,
  createOracleMailPrice,
  DeviceActionHub,
  DeviceNotificationHub,
  DevicePresence,
  EnvelopePayloadProtector,
  EphemeralSecretPort,
  EXECUTION_UDS_ERROR_CODES,
  ExecutionAdmissionUdsServer,
  ExecutionUdsError,
  failureReason,
  GOOGLE_OAUTH_CLIENT_SECRET_PURPOSE,
  initializeStateRoot,
  JsonFileConfigurationPort,
  LineChatApp,
  type LocalOnnxEmbeddingRuntime,
  LocalSpeech,
  MacOsKeychainProviderSecretSource,
  MacOsKeychainSecretSource,
  NodeVaultCrypto,
  type OracleMail,
  PayloadUdsServer,
  ProductionAppConnections,
  parseServiceArguments,
  portErrorSite,
  RuntimeHealthModel,
  readAuthorityFile,
  readGmailAccount,
  readMigrationRehearsal,
  readRestrictedExecutionTokenFile,
  readRestrictedPrivateKeyPem,
  readWorkerServiceBootBinding,
  SERVICE_RUNTIME_ERROR_CODES,
  SystemdCredentialSecretSource,
  SystemdProviderSecretSource,
  stableErrorCode,
  writeAgentServiceBootBinding,
  writeAuthorityFile,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import {
  admissionCostForConfiguredPiModel,
  approximateTokens,
  createPiFilePreparationPool,
  getPiModelPresentation,
  type ModelResponse,
  type PiModelBindingPort,
} from "@himawari-agent/runtime-pi";
import { UserComputerClient } from "@himawari-agent/runtime-sandbox/computers";
import { redactMachineSecrets } from "@himawari-agent/sensitive-capture";
import { ActionEntryDescriber, runAskReader } from "./action-entry-details.js";
import { BuiltInActionRuleSwitches } from "./action-rule-switches.js";
import { actionThingReaders } from "./action-things.js";
import { ActionUndoService, actionUndoHandlers } from "./action-undo.js";
import { BudgetedModel } from "./budgeted-model.js";
import { monitorFollowUpCacheHits } from "./cache-hit-monitor.js";
import { classifiedThreadTitleReader } from "./classified-thread-title.js";
import { COMMAND_SILENCE_CHECK_INTERVAL_MS, CommandSilenceWatch } from "./command-silence-watch.js";
import { ContextExternalContent } from "./context-external-content.js";
import { readModelExams } from "./developer-screens/eval-rounds.js";
import { startEventLoopStallMonitor } from "./event-loop-stall-monitor.js";
import { examCandidates, writeExamCandidates } from "./exam-candidates.js";
import { JUDGMENT_DEPENDENCY, JudgmentMonitor } from "./judgment-monitor.js";
import { createLocalVectorCatchUp } from "./local-vector-catch-up.js";
import { MAC_PRESENCE_WINDOW_SECONDS, MacPlacement } from "./mac-placement.js";
import { readEveryMailbox, sendFromEveryMailbox } from "./mailboxes.js";
import { MainModel } from "./main-model.js";
import { ModelAvailability } from "./model-availability.js";
import { ModelJobLog } from "./model-job-log.js";
import { ModelJobs } from "./model-jobs.js";
import { ModelRouteMonitor } from "./model-route-monitor.js";
import { readMonthEndSpend } from "./month-end-spend.js";
import { ownMailFilePlacer } from "./own-mail-files.js";
import { OwnerAllowances } from "./owner-allowances.js";
import { OwnerScopeAuthorization, ownerActionHoldSeconds } from "./owner-scope-authorization.js";
import { putPayloadOnce } from "./payload-once.js";
import {
  appAbilitySource,
  builtInAbilitySources,
  ProductionAbilities,
} from "./production-abilities.js";
import { ProductionAcceptance } from "./production-acceptance.js";
import {
  announcingHolds,
  ownerActionHold,
  ProductionActionControl,
  ProductionActionTryUndo,
} from "./production-action-control.js";
import { configuredAppCode, ProductionAppTools } from "./production-app-tools.js";
import { ProductionApplePush } from "./production-apple-push.js";
import { ProductionApprovalBoard } from "./production-approval-board.js";
import { createProductionAuthorityLifecycle } from "./production-authority-lifecycle.js";
import { createProductionAutomaticReview } from "./production-automatic-review.js";
import { backgroundCommandLimits } from "./production-background-commands.js";
import { ProductionBrowserFiles } from "./production-browser-files.js";
import { leftHandOvers } from "./production-browser-hand-overs.js";
import { DurableBrowserMemory } from "./production-browser-memory.js";
import { createConfiguredBrowserTools } from "./production-browser-tools.js";
import { createProductionCapabilityReactivationVerifier } from "./production-capability-reactivation.js";
import { ProductionChatDays } from "./production-chat-days.js";
import { ProductionChatDeletionOffer } from "./production-chat-deletion-offer.js";
import { chatFileInlineTokens } from "./production-chat-files.js";
import { createConfiguredComputerTools } from "./production-computer-tools.js";
import { ProductionConversationRecall } from "./production-conversation-recall.js";
import {
  DEFAULT_TOOL_RESULT_SHARE,
  MEMORY_SNAPSHOT_WINDOW_SHARE,
  ProductionConversationTools,
  toolResultCharacters,
} from "./production-conversation-tools.js";
import { ProductionDecisionEmail } from "./production-decision-email.js";
import { retrievalDegradeRecorder } from "./production-decision-ledger.js";
import { productionDeviceActionAuthorization } from "./production-device-action-authorization.js";
import { createProductionDeviceActions } from "./production-device-actions.js";
import { ProductionDeviceLateReads } from "./production-device-late-reads.js";
import { agreedOrReviewed, productionEgressReview } from "./production-egress-review.js";
import { ProductionExecutionAdmissionHandler } from "./production-execution-admission-handler.js";
import { AgentServiceExecutionClient } from "./production-execution-client.js";
import { strictModeUnavailableTools } from "./production-execution-environment.js";
import { FailureIsolation } from "./production-failure-isolation.js";
import { productionFileChangeAsker } from "./production-file-change-approvals.js";
import { ProductionFileChangeNotes } from "./production-file-change-notes.js";
import {
  FILE_APPLY_CAPABILITY_REF,
  type FileChangeAsker,
  ProductionFileChangeUndo,
} from "./production-file-changes.js";
import { createProductionFileReadServices } from "./production-file-read-services.js";
import { createConfiguredHostWeb } from "./production-host-web.js";
import {
  createProductionHttpComposition,
  type ProductionHttpComposition,
} from "./production-http-composition.js";
import { inboxRetrySettings } from "./production-inbox-composition.js";
import { InboxRunRegistry } from "./production-inbox-delivery.js";
import { ProductionInboxUnhandledBoard } from "./production-inbox-unhandled-board.js";
import { ProjectLineFiles } from "./production-line-files.js";
import { MacChromeBridge } from "./production-mac-chrome.js";
import { ProductionMachineSampler, readMachine } from "./production-machine-sampler.js";
import {
  expandConfigurationWithMagpieModels,
  type MagpieModelExpansion,
  type ModelListPrice,
  priceTiers,
} from "./production-magpie-models.js";
import { productionMailAttachmentFiles } from "./production-mail-attachments.js";
import { ProductionMailRead } from "./production-mail-read.js";
import { ProductionMailSend } from "./production-mail-send.js";
import {
  acceptableRedirectUri,
  ProductionMcpAuthorization,
} from "./production-mcp-authorization.js";
import {
  McpClientMetadataCache,
  nodeClientMetadataFetch,
} from "./production-mcp-client-metadata.js";
import { ProductionMcpMemoryWriter } from "./production-mcp-memory-writer.js";
import { MCP_READ_PATH, ProductionMcpRead } from "./production-mcp-read.js";
import { ProductionMcpRuleWriter } from "./production-mcp-rule-writer.js";
import { ProductionMcpSync } from "./production-mcp-sync.js";
import { DEFAULT_MEMORY_BACKGROUND_SETTINGS } from "./production-memory-background.js";
import { MEMORY_BACKGROUND_DEPENDENCY } from "./production-memory-background-status.js";
import { DEFAULT_CASCADE_SETTINGS } from "./production-memory-cascade.js";
import {
  MEMORY_CLASSIFICATION_BATCH_CHARACTERS,
  MEMORY_CLASSIFICATION_OUTPUT_TOKENS_PER_ITEM,
  memoryClassificationFailureCode,
  ProductionMemoryClassifier,
} from "./production-memory-classification.js";
import {
  createProductionLocalEmbeddingRuntime,
  createProductionMemoryCompositionFromConfiguration,
  outsideRunQueryPrefetch,
  type ProductionMemoryComposition,
} from "./production-memory-composition.js";
import { expandMemoryReviews, findSourceMessageIds } from "./production-memory-control.js";
import { DEFAULT_DREAM_SETTINGS } from "./production-memory-dream.js";
import {
  importDuplicateFailureCode,
  productionImportDuplicateChecker,
} from "./production-memory-import-duplicates.js";
import { ProductionMemoryOpen } from "./production-memory-open.js";
import { ProductionMemoryRecall } from "./production-memory-recall.js";
import { ProductionMemoryWorker } from "./production-memory-worker.js";
import {
  DEFAULT_MEMORY_WRITE_CHARACTERS,
  DEFAULT_MEMORY_WRITES_PER_RUN,
  ProductionMemoryWriter,
  ProductionMemoryWriteTools,
} from "./production-memory-write.js";
import { ProductionMessageOptions } from "./production-message-options.js";
import { ProductionMissedRecords } from "./production-missed-records.js";
import { ProductionModelCatalog } from "./production-model-catalog.js";
import {
  AGAIN_ON_MAIN_MODEL,
  createProductionModelCompositionFromConfiguration,
  type ProductionConfiguredModelComposition,
  type ProductionGenerationDescriptor,
  resolveConfiguredModelDescriptorSet,
} from "./production-model-composition.js";
import {
  createProductionModelEgress,
  flushSensitiveInterceptions,
  productionEgressThreadOf,
  productionSensitiveInterceptionRecorder,
} from "./production-model-egress.js";
import { ProductionModelRequestTexts } from "./production-model-request-texts.js";
import { ProductionOnlineWork } from "./production-online-work.js";
import { onlineWorkspace } from "./production-online-workspace.js";
import { ProductionOwed } from "./production-owed.js";
import { OWN_MAIL_NAME, ProductionOwnMailSending } from "./production-own-mail-sending.js";
import { ProductionOwnMailbox } from "./production-own-mailbox.js";
import {
  productionOutboundContentGate,
  productionOwnerIntentGate,
  productionSubmissionCheck,
} from "./production-owner-intent.js";
import { ProductionOwnerRuleTools, ProductionOwnerRuleWriter } from "./production-owner-rules.js";
import { ProductionOwnerSteering } from "./production-owner-steering.js";
import { ProductionPayloadBrokerHandler } from "./production-payload-broker-handler.js";
import { ProductionPerceptionExtraction } from "./production-perception-extraction.js";
import { ProductionPerceptionInbox } from "./production-perception-inbox.js";
import { ProductionPerceptionTools } from "./production-perception-tools.js";
import {
  createProactivePushSource,
  PREREVIEW_MAX_OUTPUT_TOKENS,
  PROACTIVE_MAX_OUTPUT_TOKENS,
  ProductionProactive,
  proactiveCostEstimator,
  proactiveRedirectUri,
  RULE_REVIEW_MAX_OUTPUT_TOKENS,
} from "./production-proactive.js";
import { githubAccessOf, productionProjectGithub } from "./production-project-github.js";
import { serveProjectModelRelay } from "./production-project-model-relay.js";
import { ProductionProjectProgram } from "./production-project-program.js";
import { ProjectRepository } from "./production-project-repository.js";
import { ProductionProjectWork } from "./production-project-work.js";
import { ProductionProjects } from "./production-projects.js";
import { ProductionProposals } from "./production-proposals.js";
import {
  createProductionRealEval,
  createRealEvalModel,
  type ProductionRealEval,
  RealEvalSampleExpiry,
} from "./production-real-eval.js";
import { recordReleaseStart, runningRelease } from "./production-release-start.js";
import { ProductionReminderInbox } from "./production-reminder-inbox.js";
import { ProductionReminderTools, ProductionReminderWriter } from "./production-reminder-writer.js";
import { ProductionReviews } from "./production-reviews.js";
import { createProductionRunComposition } from "./production-run-composition.js";
import { ProductionRunDispatchLoop } from "./production-run-dispatch-loop.js";
import { productionRunEndings } from "./production-run-ending.js";
import {
  createProductionRunMemory,
  embeddingAdmissionDescriptor,
} from "./production-run-memory.js";
import {
  configuredWorkspaceGrant,
  configuredWorkspaceRoot,
  createProductionRunPolicy,
  observingRunPolicy,
} from "./production-run-policy.js";
import { recordInCurrentRun } from "./production-run-timing.js";
import { ProductionRuntimeTools, recordedToolOutput } from "./production-runtime-tools.js";
import {
  createProductionSandboxServices,
  type ProductionTaskEnvironments,
  prepareSandboxHost,
} from "./production-sandbox-services.js";
import { ProductionServiceLifecycle } from "./production-service-lifecycle.js";
import {
  ProductionSettingsTools,
  scopedSettingsChangeRecords,
} from "./production-settings-tools.js";
import { createProductionSkills } from "./production-skill-composition.js";
import { skillNoticesReader } from "./production-skill-notices.js";
import { ProductionSubthreads } from "./production-subthreads.js";
import { ProductionTellOwner } from "./production-tell-owner.js";
import { ProductionThreadTasks } from "./production-thread-tasks.js";
import { parseThreadTitle } from "./production-thread-titles.js";
import { followOwnerTimeZone } from "./production-time-zone-inbox.js";
import { productionToolActionRegistry } from "./production-tool-actions.js";
import { toolCallSandboxPrewarm } from "./production-tool-call-prewarm.js";
import { ProductionTrials } from "./production-trials.js";
import { ProductionUnneededBoard } from "./production-unneeded-board.js";
import { ProductionUntoldResults } from "./production-untold-results.js";
import { ProductionVaultTools } from "./production-vault-tools.js";
import {
  type CancelRun,
  type ReplacedCard,
  replaceWaitingCard,
} from "./production-waiting-cards.js";
import { ProductionWebPush, WebPushPresence } from "./production-web-push.js";
import { createProductionWorkerParentBindingRegistry } from "./production-worker-parent-binding-registry.js";
import { retiredMailAddresses } from "./retired-mail-addresses.js";
import { ModelOutageBreaker } from "./retry-backoff.js";
import {
  inspectSandboxCommands,
  type SandboxCommandInventory,
} from "./sandbox-command-inventory.js";
import {
  OFFLINE_CODING_NETWORK,
  WorkspaceAutoAuthorization,
} from "./workspace-auto-authorization.js";

async function stopWithin(stopping: Promise<void> | undefined, ms: number): Promise<void> {
  if (!stopping) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      stopping.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function siteField(error: unknown): { readonly site?: string } {
  const site = portErrorSite(error);
  return site === undefined ? {} : { site };
}

export const AGENT_SERVICE_ERROR_CODES = Object.freeze({
  AUTHORITY_INACTIVE: "AGENT_AUTHORITY_INACTIVE",
  AUTHORITY_MISMATCH: "AGENT_AUTHORITY_MISMATCH",
  AUTHORITY_LOST: "AGENT_AUTHORITY_LOST",
  MODEL_PATH_UNSUPPORTED: "AGENT_MODEL_PATH_UNSUPPORTED",
  PAYLOAD_KEY_REFERENCE_INVALID: "AGENT_PAYLOAD_KEY_REFERENCE_INVALID",
  WORKER_BOOT_BINDING_INVALID: "AGENT_WORKER_BOOT_BINDING_INVALID",
  WORKER_UNAVAILABLE: "AGENT_WORKER_UNAVAILABLE",
} as const);

const AUTHORITY_LEASE_DURATION_MS = 30_000;
const REQUEST_TEXT_SWEEP_INTERVAL_MS = 3_600_000;
const PERCEPTION_PRUNE_INTERVAL_MS = 3_600_000;
const PROJECT_MODEL_REQUEST_BYTES = 64 * 1024 * 1024;
const RUN_LOG_SWEEP_INTERVAL_MS = 86_400_000;
const FREE_PAGES_PER_RECLAIM = 2_048;
const MACHINE_SAMPLE_INTERVAL_MS = 60_000;
const AGENT_SERVICE_STANDBY_VARIABLE = "HIMAWARI_AGENT_STANDBY";
const HANDOVER_STEP_WINDOW_MS = 7 * 86_400_000;
const HANDOVER_STEP_QUANTILE = 0.99;
const MACHINE_SAMPLE_SWEEP_INTERVAL_MS = 3_600_000;
const AUTHORITY_RENEWAL_INTERVAL_MS = 10_000;
const STARTUP_RETRY_DELAY_MS = 50;
const MAXIMUM_BODY_BYTES = 65_536;
const MAXIMUM_PAYLOAD_BYTES = 48 * 1024;
const FILE_CHANGE_UNDO_DEADLINE_MS = 120_000;
const PI_FILE_PREPARATION_MEMORY_BYTES = 256 * 1024 * 1024;

export interface AgentServiceModelCompositionContext {
  readonly configuration: ProductConfiguration;
  readonly repository: SqliteProductStateRepository;
  readonly sources?: ReturnType<typeof hostModelSources>;
  readonly admission?: ModelInvocationAdmissionResolver;
  readonly onModelResponse?: (response: ModelResponse) => void;
}

export type AgentServiceModelCompositionFactory = (
  context: AgentServiceModelCompositionContext,
) => Promise<ProductionConfiguredModelComposition>;

export interface AgentServiceMemoryCompositionContext {
  readonly configuration: ProductConfiguration;
  readonly repository: SqliteProductStateRepository;
  readonly sources?: ReturnType<typeof hostModelSources>;
  readonly localRuntime?: LocalOnnxEmbeddingRuntime;
  readonly diagnostic?: (event: Readonly<Record<string, string | number>>) => void;
}

export type AgentServiceMemoryCompositionFactory = (
  context: AgentServiceMemoryCompositionContext,
) => Promise<ProductionMemoryComposition>;

export interface AgentServiceDependencies {
  readonly secretSources?: ReturnType<typeof hostModelSources>;
  readonly modelCompositionFactory?: AgentServiceModelCompositionFactory;
  readonly memoryCompositionFactory?: AgentServiceMemoryCompositionFactory;
}

let sandboxCommandInventoryOnce: Promise<SandboxCommandInventory> | undefined;
function sandboxCommandInventory(): Promise<SandboxCommandInventory> {
  sandboxCommandInventoryOnce ??= inspectSandboxCommands();
  return sandboxCommandInventoryOnce;
}

function productionClock(): ClockPort {
  return Object.freeze({ now: () => new Date().toISOString() });
}

function productionIds(): IdGeneratorPort {
  return Object.freeze({
    next: (namespace: string) => `${namespace}:${randomUUID()}`,
  });
}

function srtTaskEnvironmentRoute(lifecycle: RemoteExecutionBackend): ProductionTaskEnvironments {
  return {
    backendRef: SRT_TASK_ENVIRONMENT_BACKEND_REF,
    session: "srt",
    guarantees: SRT_TASK_ENVIRONMENT_GUARANTEES,
    inspectBeforeReuse: true,
    lifecycle,
    prewarm: (input) => lifecycle.prewarm(input),
  };
}

function toolCallPrewarm<Route>(
  route: Route | undefined,
  create: (route: Route) => (request: RuntimeRequest, toolName: string) => void,
): {
  readonly onToolCallStarted?: (request: RuntimeRequest, toolName: string) => void;
} {
  return route ? { onToolCallStarted: create(route) } : {};
}

function configuredEmbedding(configuration: ProductConfiguration) {
  const descriptor = configuration.modelDescriptors.find(({ role }) => role === "embedding");
  if (!descriptor || descriptor.role !== "embedding") {
    throw new Error(AGENT_SERVICE_ERROR_CODES.MODEL_PATH_UNSUPPORTED);
  }
  return descriptor;
}

function isDeterministicOnly(configuration: ProductConfiguration): boolean {
  return configuration.modelDescriptors
    .filter(({ role }) => role !== "embedding")
    .every(({ provider }) => provider === "deterministic");
}

function hostModelSources(configuration: ProductConfiguration) {
  if (process.platform === "darwin") {
    return Object.freeze({
      provider: new MacOsKeychainProviderSecretSource({
        servicePrefix: "himawari-provider",
        account: "himawari-agent",
      }),
      keys: new MacOsKeychainSecretSource({
        servicePrefix: "himawari-payload",
        account: "himawari-agent",
      }),
    });
  }
  const directory = path.join(configuration.stateRoot, "secrets");
  return Object.freeze({
    provider: new SystemdProviderSecretSource(directory),
    keys: new SystemdCredentialSecretSource(directory),
  });
}

function configuredPayloadProtector(
  configuration: ProductConfiguration,
  sources = hostModelSources(configuration),
): EnvelopePayloadProtector {
  const payloadKeys = configuration.secretReferences.filter(
    ({ purpose }) => purpose === "payload-encryption",
  );
  if (payloadKeys.length !== 1 || !payloadKeys[0]) {
    throw new Error(AGENT_SERVICE_ERROR_CODES.PAYLOAD_KEY_REFERENCE_INVALID);
  }
  const payloadKey = payloadKeys[0];
  assertProductionSecretSource(sources.keys);
  return new EnvelopePayloadProtector({
    keys: sources.keys,
    activeKey: {
      keyRef: payloadKey.ref,
      kekVersion: payloadKey.version,
      dekVersion: "dek-v1",
    },
  });
}

async function createDefaultModelComposition(
  context: AgentServiceModelCompositionContext,
): Promise<ProductionConfiguredModelComposition> {
  const { configuration, repository } = context;
  const sources = context.sources ?? hostModelSources(configuration);
  const clock = productionClock();
  const ids = productionIds();
  const handles = new EphemeralSecretPort({ ids, clock });
  const protector = configuredPayloadProtector(configuration, sources);
  try {
    const created = await createProductionModelCompositionFromConfiguration({
      egress: createProductionModelEgress(
        configuration,
        sources,
        productionSensitiveInterceptionRecorder(repository),
      ),
      egressThreadOf: productionEgressThreadOf(repository, configuration),
      configuration,
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      handles,
      secretSource: sources.provider,
      payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
      protector,
      ids,
      clock,
      requestTimeoutMs: configuration.deadlines.providerRequestMs,
      ...(context.admission === undefined ? {} : { admission: context.admission }),
      ...(context.onModelResponse === undefined
        ? {}
        : { onModelResponse: context.onModelResponse }),
      onUnpricedAnswer: (answeredBy) =>
        writeServiceDiagnostic(process.stderr, {
          component: "agent-service",
          event: "model-price.answer_not_listed",
          model: answeredBy,
        }),
      usage: {
        store: repository.modelUsage(),
        onFailure: (error) =>
          writeServiceDiagnostic(process.stderr, {
            component: "agent-service",
            event: "model-usage.record_failed",
            code: stableErrorCode(error),
          }),
      },
    });
    return Object.freeze({
      descriptors: created.descriptors,
      handles,
      secretSource: sources.provider,
      composition: Object.freeze({
        ...created.composition,
        close: async () => {
          try {
            await created.composition.close();
          } finally {
            handles.clear();
          }
        },
      }),
    });
  } catch (error) {
    handles.clear();
    throw error;
  }
}

async function createDefaultMemoryComposition(
  context: AgentServiceMemoryCompositionContext,
): Promise<ProductionMemoryComposition> {
  const sources = context.sources ?? hostModelSources(context.configuration);
  return createProductionMemoryCompositionFromConfiguration({
    egress: createProductionModelEgress(
      context.configuration,
      sources,
      productionSensitiveInterceptionRecorder(context.repository),
    ),
    configuration: context.configuration,
    index: context.repository.memoryIndex(),
    ...(context.localRuntime ? { localRuntime: context.localRuntime } : {}),
    onVectorFailure: retrievalDegradeRecorder({
      ledger: context.repository.decisionLedger(),
      now: () => new Date().toISOString(),
      onFailure: () => {},
    }),
    onRelevanceUnknown: (count) =>
      context.diagnostic?.({
        component: "agent-service",
        event: "memory.relevance_unknown",
        candidates: count,
      }),
  });
}

type AgentAuthorityRecord = Awaited<ReturnType<typeof readAuthorityFile>>;

function sameConfiguredAuthority(
  authority: AgentAuthorityRecord,
  configuration: ProductConfiguration,
): boolean {
  return (
    authority.status === "active" &&
    authority.id === configuration.deploymentId &&
    authority.ownerId === configuration.ownerId &&
    authority.agentId === configuration.agentId
  );
}

async function waitForWorkerBootBinding(input: {
  readonly layout: Awaited<ReturnType<typeof initializeStateRoot>>;
  readonly configuration: ProductConfiguration;
  readonly authority: AgentAuthorityRecord;
  readonly isAuthorityActive?: () => boolean;
}): Promise<Awaited<ReturnType<typeof readWorkerServiceBootBinding>>> {
  const deadline = Date.now() + input.configuration.deadlines.workerRequestMs;
  for (;;) {
    if (input.isAuthorityActive && !input.isAuthorityActive()) {
      throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
    }
    const binding = await readWorkerServiceBootBinding(input.layout).catch(() => undefined);
    if (
      binding &&
      binding.workerInstanceId === `execution-worker:${input.configuration.deploymentId}` &&
      binding.deploymentId === input.configuration.deploymentId &&
      binding.ownerId === input.configuration.ownerId &&
      binding.agentId === input.configuration.agentId &&
      binding.authorityEpoch === input.authority.authorityEpoch &&
      binding.fencingToken === input.authority.fencingToken
    ) {
      return binding;
    }
    if (Date.now() >= deadline) {
      throw new Error(AGENT_SERVICE_ERROR_CODES.WORKER_BOOT_BINDING_INVALID);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, STARTUP_RETRY_DELAY_MS));
  }
}

async function warmUpLocalEmbedding(
  runtime: LocalOnnxEmbeddingRuntime | null,
  output: NodeJS.WritableStream,
  errorOutput: NodeJS.WritableStream,
): Promise<void> {
  try {
    await runtime?.warmUp();
    writeStartupStep(output, "memory-embedding-warm");
  } catch (error) {
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "memory.embedding_warm_up_failed",
      code: stableErrorCode(error),
      ...failureReasonField(error),
    });
  }
}

async function takeOverStateRoot(input: {
  readonly repository: SqliteProductStateRepository;
  readonly marker: string;
  readonly output: NodeJS.WritableStream;
}): Promise<void> {
  let standing = false;
  try {
    for (;;) {
      try {
        await input.repository.promote();
        return;
      } catch (error) {
        if (stableErrorCode(error) !== SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCKED)
          throw error;
      }
      if (!standing) {
        standing = true;
        await writeFile(input.marker, `${process.pid}\n`, { mode: 0o600 });
        writeStartupStep(input.output, "standby");
      }
      await new Promise<void>((resolve) => setTimeout(resolve, STARTUP_RETRY_DELAY_MS));
    }
  } finally {
    if (standing) await rm(input.marker, { force: true });
  }
}

async function claimAuthorityWhenFree(
  lifecycle: ReturnType<typeof createProductionAuthorityLifecycle>,
): Promise<void> {
  const deadline = Date.now() + AUTHORITY_LEASE_DURATION_MS + AUTHORITY_RENEWAL_INTERVAL_MS;
  for (;;) {
    try {
      await lifecycle.start();
      return;
    } catch (error) {
      if (stableErrorCode(error) !== "PORT_CONFLICT" || Date.now() >= deadline) throw error;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, STARTUP_RETRY_DELAY_MS));
  }
}

function lossCode(error: unknown): string {
  const code = stableErrorCode(error);
  return code === SERVICE_RUNTIME_ERROR_CODES.STARTUP_FAILED ? "AUTHORITY_LOSS_CODE_UNKNOWN" : code;
}

function failureReasonField(error: unknown): { reason?: string } {
  const reason = failureReason(error);
  return reason === undefined ? {} : { reason };
}

function writeStartupStep(output: NodeJS.WritableStream, step: string): void {
  writeServiceDiagnostic(output, {
    component: "agent-service",
    event: "startup.step",
    step,
    elapsedMs: Math.round(performance.now()),
  });
}

function retryableWorkerStartupError(error: unknown): boolean {
  return (
    error instanceof ExecutionUdsError &&
    (error.code === EXECUTION_UDS_ERROR_CODES.TRANSPORT_UNAVAILABLE ||
      error.code === EXECUTION_UDS_ERROR_CODES.DEADLINE_EXCEEDED ||
      error.code === EXECUTION_UDS_ERROR_CODES.REQUEST_FAILED)
  );
}

async function connectWorkerWithRetry(
  client: AgentServiceExecutionClient,
  timeoutMs: number,
  isAuthorityActive?: () => boolean,
): Promise<Awaited<ReturnType<AgentServiceExecutionClient["start"]>>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (isAuthorityActive && !isAuthorityActive()) {
      throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
    }
    try {
      const handshake = await client.start();
      if (handshake.payload.ready) return handshake;
      if (Date.now() >= deadline) {
        throw new Error(AGENT_SERVICE_ERROR_CODES.WORKER_UNAVAILABLE);
      }
    } catch (error) {
      if (!retryableWorkerStartupError(error) || Date.now() >= deadline) throw error;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, STARTUP_RETRY_DELAY_MS));
  }
}

function waitForTerminationOrAuthorityLoss(
  authorityLoss: Promise<void>,
): Promise<
  | { readonly kind: "signal"; readonly signal: "SIGINT" | "SIGTERM" }
  | { readonly kind: "authority-loss" }
> {
  return new Promise((resolve) => {
    const keepAlive = setInterval(() => undefined, 60_000);
    let settled = false;
    const settle = (
      result:
        | { readonly kind: "signal"; readonly signal: "SIGINT" | "SIGTERM" }
        | { readonly kind: "authority-loss" },
    ) => {
      if (settled) return;
      settled = true;
      clearInterval(keepAlive);
      process.off("SIGINT", onInterrupt);
      process.off("SIGTERM", onTerminate);
      resolve(result);
    };
    const onInterrupt = () => settle({ kind: "signal", signal: "SIGINT" });
    const onTerminate = () => settle({ kind: "signal", signal: "SIGTERM" });
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onTerminate);
    void authorityLoss.then(() => settle({ kind: "authority-loss" }));
  });
}

export interface TenantRuntimeShared {
  readonly piFilePreparationPool?: ReturnType<typeof createPiFilePreparationPool>;
  readonly extraReadThreadBudget?: SqliteExtraReadThreadBudget;
}

export interface TenantExecutionWorkerLauncher {
  ensureStarted(): Promise<void>;
}

export type TenantListenTarget =
  | { readonly kind: "tcp" }
  | { readonly kind: "unix"; readonly path: string };

export interface StartTenantRuntimeInput {
  readonly tenantId: string;
  readonly configuration: ProductConfiguration;
  readonly magpieModels: Awaited<ReturnType<typeof expandConfigurationWithMagpieModels>>;
  readonly sources: ReturnType<typeof hostModelSources>;
  readonly workerTokenPath: string;
  readonly output: NodeJS.WritableStream;
  readonly errorOutput: NodeJS.WritableStream;
  readonly dependencies?: AgentServiceDependencies;
  readonly listen?: TenantListenTarget;
  readonly shared?: TenantRuntimeShared;
  readonly executionWorker?: TenantExecutionWorkerLauncher;
  readonly standby?: boolean;
}

export interface TenantRuntimeHandle {
  readonly tenantId: string;
  readonly listenPath: string | undefined;
  readonly listenPort: number | undefined;
  readonly health: RuntimeHealthModel | undefined;
  stop(timeoutMs?: number): Promise<void>;
  onAuthorityLost(handler: (error: unknown) => void): void;
}

export const TENANT_RUNTIME_ERROR_CODES = Object.freeze({
  STOP_TIMEOUT: "TENANT_RUNTIME_STOP_TIMEOUT",
} as const);

export async function runAgentService(
  arguments_: readonly string[],
  output: NodeJS.WritableStream = process.stdout,
  errorOutput: NodeJS.WritableStream = process.stderr,
  dependencies: AgentServiceDependencies = {},
): Promise<number> {
  let handle: TenantRuntimeHandle | undefined;
  try {
    const args = parseServiceArguments(arguments_);
    const loadedConfiguration = await new JsonFileConfigurationPort(args.configurationPath).load();
    const sources = dependencies.secretSources ?? hostModelSources(loadedConfiguration);
    const magpieModels = await expandConfigurationWithMagpieModels(loadedConfiguration, {
      resolveSecret: (secretRef, secretVersion) =>
        sources.provider.resolve(secretRef, secretVersion),
      onDiagnostic: (event) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          ...event,
        }),
    });
    const started = await startTenantRuntime({
      tenantId: magpieModels.configuration.ownerId,
      configuration: magpieModels.configuration,
      magpieModels,
      sources,
      workerTokenPath: args.workerTokenPath,
      output,
      errorOutput,
      dependencies,
      standby: process.env[AGENT_SERVICE_STANDBY_VARIABLE] === "1",
    });
    handle = started;
    let lossError: unknown;
    const authorityLoss = new Promise<void>((resolve) =>
      started.onAuthorityLost((error) => {
        lossError = error;
        resolve();
      }),
    );
    const termination = await waitForTerminationOrAuthorityLoss(authorityLoss);
    const signal = termination.kind === "signal" ? termination.signal : "AUTHORITY_LOST";
    writeServiceDiagnostic(output, {
      component: "agent-service",
      event: "service.draining",
      signal,
      ...(termination.kind === "signal" ? {} : { code: lossCode(lossError) }),
    });
    await started.stop();
    writeServiceDiagnostic(output, {
      component: "agent-service",
      event: "service.stopped",
    });
    return termination.kind === "signal" ? 0 : 1;
  } catch (error) {
    await handle?.stop().catch(() => undefined);
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "service.failed",
      code: stableErrorCode(error),
      ...failureReasonField(error),
    });
    return 1;
  }
}

type ModelCatalogEntry = ReturnType<typeof getPiModelPresentation> & {
  readonly automatic?: true;
  readonly price?: ModelListPrice;
  readonly priceTier?: "low" | "mid" | "high";
};

async function modelCatalogFor(
  models: PiModelBindingPort,
  generation: readonly ProductionGenerationDescriptor[],
  expansion: MagpieModelExpansion,
): Promise<ModelCatalogEntry[]> {
  const tiers = priceTiers(expansion.prices);
  return Promise.all(
    generation
      .filter((descriptor) => descriptor.api === "openai-completions")
      .map(async (descriptor) => {
        const price = expansion.prices.get(descriptor.ref);
        const tier = tiers.get(descriptor.ref);
        return {
          ...getPiModelPresentation(await models.resolve(descriptor.ref)),
          ...(expansion.automaticRefs.has(descriptor.ref) ? { automatic: true as const } : {}),
          ...(price && tier ? { price, priceTier: tier } : {}),
        };
      }),
  );
}

export async function startTenantRuntime(
  input: StartTenantRuntimeInput,
): Promise<TenantRuntimeHandle> {
  const { output, errorOutput, sources } = input;
  let modelCatalogEntries: ModelCatalogEntry[] = [];
  let generationDescriptors: readonly ProductionGenerationDescriptor[] = [];
  let modelComposition: ProductionConfiguredModelComposition | undefined;
  const modelCatalog = new ProductionModelCatalog({
    initial: { ...input.magpieModels, configuration: input.configuration },
    apply: async (next) => {
      const composition = modelComposition;
      if (composition === undefined) return;
      const generation = resolveConfiguredModelDescriptorSet(next.configuration).generation;
      await composition.composition.replaceDescriptors(generation);
      generationDescriptors = generation;
      modelCatalogEntries = await modelCatalogFor(
        composition.composition.piModels,
        generation,
        next,
      );
    },
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "magpie-models.refresh_failed",
        code: stableErrorCode(error),
      }),
  });
  const configuration = modelCatalog.configuration;
  const dependencies = input.dependencies ?? {};
  const lifecycle = new ProductionServiceLifecycle({
    onStuck: (step) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "service.stop_step_stuck",
        ...step,
      }),
    onFailed: ({ resource, phase, error }) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "service.stop_step_failed",
        resource,
        phase,
        code: stableErrorCode(error),
        ...failureReasonField(error),
      }),
  });
  let repository: SqliteProductStateRepository | undefined;
  let authorityLifecycle: ReturnType<typeof createProductionAuthorityLifecycle> | undefined;
  let worker: AgentServiceExecutionClient | undefined;
  let admissionServer: ExecutionAdmissionUdsServer | undefined;
  let payloadServer: PayloadUdsServer | undefined;
  let memoryComposition: ProductionMemoryComposition | undefined;
  let standbyEmbedding: LocalOnnxEmbeddingRuntime | null = null;
  let memoryWorker: ProductionMemoryWorker | undefined;
  let piFilePreparationPool: ReturnType<typeof createPiFilePreparationPool> | undefined;
  let http: ProductionHttpComposition | undefined;
  const actionHoldHub = new ActionHoldHub();
  const deviceActionHub = new DeviceActionHub();
  const deviceNotificationHub = new DeviceNotificationHub();
  const devicePresence = new DevicePresence();
  const macPlacement = new MacPlacement({
    hub: deviceNotificationHub,
    presence: devicePresence,
    windowMilliseconds: () => MAC_PRESENCE_WINDOW_SECONDS * 1000,
    nowMilliseconds: () => Date.parse(productionClock().now()),
  });
  let deviceActions: ReturnType<typeof createProductionDeviceActions> | undefined;
  let deviceLateReads: ProductionDeviceLateReads | undefined;
  let vault: VaultService | undefined;
  let runs: ReturnType<typeof createProductionRunComposition> | undefined;
  let runDrain: ReturnType<ProductionRunDispatchLoop["stop"]> | undefined;
  let resourceOnlyLoop: ProductionRunDispatchLoop | undefined;
  let resourceRecoveryDrain: ReturnType<ProductionRunDispatchLoop["stop"]> | undefined;
  let health: RuntimeHealthModel | undefined;
  let modelRoute: ModelRouteMonitor | undefined;
  let modelOutage: ModelOutageBreaker | undefined;
  let runStopTimeoutMs = 30_000;
  let readHandoverWaitMs: () => Promise<number> = async () => 0;
  let announceHandoverWait: (waitMs: number) => Promise<void> = async () => {};
  let runInterruption: Promise<void> | undefined;
  let httpClosing: Promise<void> | undefined;
  let governedMemory: ReturnType<typeof createProductionRunMemory> | undefined;
  let runMemoryEpisodes: MemoryEpisodeService | undefined;
  let memoryBackgroundEmbed:
    | (<T>(
        dataClassification: RuntimeRequest["dataClassification"],
        operation: () => Promise<T>,
      ) => Promise<T>)
    | undefined;
  let requeueStaleMemoryVectors: () => Promise<void> = async () => {};
  let webPush: ProductionWebPush | undefined;
  let reminderInbox: ProductionReminderInbox | undefined;
  let reviews: ProductionReviews | undefined;
  let owedThings: ProductionOwed | undefined;
  let trials: ProductionTrials | undefined;
  let timerSubthreads: ProductionSubthreads | undefined;
  let applePush: ProductionApplePush | undefined;
  let applePushSender: ReturnType<typeof createApplePushSender> | undefined;
  let proactive: ProductionProactive | undefined;
  let appConnections: ProductionAppConnections | undefined;
  const ownerAddresses = async () => (await proactive?.connectedMailAddresses()) ?? [];
  let ownMailbox: ProductionOwnMailbox | undefined;
  let ownMailSending: ProductionOwnMailSending | undefined;
  let memoryClassifier: ProductionMemoryClassifier | undefined;
  let backgroundModel: BudgetedModel | undefined;
  let mentionedTurns: ConversationTurnService | undefined;
  let memoryImportDuplicates: ReturnType<typeof productionImportDuplicateChecker>;
  let mcpRead: ProductionMcpRead | undefined;
  let mcpAuthorization: ProductionMcpAuthorization | undefined;
  let decisionEmail: ProductionDecisionEmail | undefined;
  let realEval: ProductionRealEval | RealEvalSampleExpiry | undefined;
  let perceptionExtraction: ProductionPerceptionExtraction | undefined;
  let perceptionInbox: ProductionPerceptionInbox | undefined;
  const webPushPresence = new WebPushPresence();
  let durableMemory: DurableMemoryService | undefined;
  let protector: PayloadProtectorPort | undefined;
  let authorityLost = false;
  let authorityLossError: unknown;
  let resolveAuthorityLoss: (() => void) | undefined;
  const authorityLoss = new Promise<void>((resolve) => {
    resolveAuthorityLoss = resolve;
  });
  const failRuntime = (error: unknown, phase?: string) => {
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "runtime.failed",
      code: stableErrorCode(error),
      ...(phase === undefined ? {} : { phase }),
    });
    health?.setAuthorityActive(false);
    authorityLost = true;
    authorityLossError = error;
    resolveAuthorityLoss?.();
  };
  let reverseStop: Promise<void> | undefined;
  const stopReverseServices = (): Promise<void> => {
    if (reverseStop) return reverseStop;
    reverseStop = (async () => {
      await Promise.allSettled(
        [admissionServer?.stop(), payloadServer?.stop()].filter(
          (promise): promise is Promise<void> => promise !== undefined,
        ),
      );
      admissionServer = undefined;
      payloadServer = undefined;
      worker?.stop();
    })();
    return reverseStop;
  };
  const runtimeTimers = new Set<NodeJS.Timeout>();
  let projectModelRelay: Awaited<ReturnType<typeof serveProjectModelRelay>> | undefined;
  lifecycle.register({ name: "repository", close: () => repository?.close() });
  lifecycle.register({
    name: "runtime-timers",
    stopAccepting: () => {
      for (const timer of runtimeTimers) {
        clearTimeout(timer);
        clearInterval(timer);
      }
      runtimeTimers.clear();
    },
    close: () => undefined,
  });
  const egressReviewing = new AbortController();
  lifecycle.register({
    name: "egress-review",
    close: () => egressReviewing.abort(),
  });
  lifecycle.register({
    name: "reminder-inbox",
    stopAccepting: () => reminderInbox?.stop(),
    close: () => undefined,
  });
  lifecycle.register({
    name: "reviews",
    stopAccepting: () => reviews?.stop(),
    close: () => undefined,
  });
  lifecycle.register({
    name: "owed-things",
    stopAccepting: () => owedThings?.stop(),
    close: () => undefined,
  });
  lifecycle.register({
    name: "subthread-timers",
    stopAccepting: () => timerSubthreads?.stopTimers(),
    close: () => undefined,
  });
  lifecycle.register({
    name: "trials",
    stopAccepting: () => trials?.stopAccepting(),
    close: () => trials?.close(),
  });
  lifecycle.register({
    name: "sensitive-interceptions",
    close: () => (repository === undefined ? undefined : flushSensitiveInterceptions(repository)),
  });
  lifecycle.register({
    name: "authority",
    close: () => authorityLifecycle?.stop(),
  });
  lifecycle.register({
    name: "model",
    close: () => modelComposition?.composition.close(),
  });
  lifecycle.register({
    name: "memory",
    close: () => (memoryComposition ?? standbyEmbedding)?.close(),
  });
  lifecycle.register({
    name: "memory-worker",
    stopAccepting: () => memoryWorker?.stopAccepting(),
    drain: () => memoryWorker?.drain(),
    close: () => memoryWorker?.drain(),
  });
  lifecycle.register({
    name: "pi-file-preparation",
    close: () => piFilePreparationPool?.close(),
  });
  lifecycle.register({
    name: "worker-channels",
    close: stopReverseServices,
  });
  lifecycle.register({
    name: "project-model-relay",
    close: () => projectModelRelay?.close(),
  });
  lifecycle.register({
    name: "runs",
    settle: async () => {
      const coordinator = runs?.coordinator;
      const waitMs = coordinator ? await readHandoverWaitMs().catch(() => 0) : 0;
      if (!coordinator || waitMs <= 0) return;
      await announceHandoverWait(waitMs).catch(() => undefined);
      runs?.dispatcher.stopAccepting();
      const [, , { paused, unsettled }] = await Promise.all([
        vault?.handOver().catch(() => undefined),
        stopWithin(http?.stopInbox(), waitMs),
        coordinator.pauseAllForHandover(waitMs),
      ]);
      if (paused + unsettled > 0)
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "runs.handover_pause",
          waitMs,
          paused,
          unsettled,
        });
    },
    stopAccepting: () => {
      runs?.dispatcher.stopAccepting();
      runs?.memoryBackgroundStatus?.close();
      void runs?.memoryBackground?.stop().catch(() => undefined);
      void runs?.roundTitleBackground?.stop().catch(() => undefined);
      void runs?.cacheKeepalive.stop().catch(() => undefined);
      runDrain = runs?.loop?.stop(runStopTimeoutMs);
      void runDrain?.catch(() => undefined);
      runInterruption = runs?.coordinator?.interruptAllExecutions("SERVICE_STOPPING");
      void runInterruption?.catch(() => undefined);
    },
    drain: async () => {
      if (!runs) return;
      await runInterruption;
      const drained = await runDrain;
      if (!drained?.drained) throw new Error("RUN_DRAIN_DEADLINE_EXCEEDED");
    },
    close: async () => {
      try {
        await runDrain;
      } finally {
        await runs?.titles?.stop();
        runs?.memoryBackgroundStatus?.close();
        await stopWithin(runs?.memoryBackground?.stop(), runStopTimeoutMs);
        await stopWithin(runs?.roundTitleBackground?.stop(), runStopTimeoutMs);
        await stopWithin(runs?.cacheKeepalive.stop(), runStopTimeoutMs);
        await webPush?.stop();
        modelRoute?.close();
        applePushSender?.close();
        await proactive?.stop();
        ownMailSending?.stop();
        await realEval?.stop();
        await perceptionExtraction?.stop();
      }
    },
  });
  lifecycle.register({
    name: "resource-recovery",
    stopAccepting: () => {
      resourceRecoveryDrain = resourceOnlyLoop?.stop(runStopTimeoutMs);
      void resourceRecoveryDrain?.catch(() => undefined);
    },
    drain: async () => {
      const drained = await resourceRecoveryDrain;
      if (drained && !drained.drained) throw new Error("RESOURCE_RECOVERY_DRAIN_DEADLINE_EXCEEDED");
    },
    close: async () => {
      await resourceRecoveryDrain;
    },
  });
  lifecycle.register({
    name: "http",
    stopAccepting: () => {
      httpClosing = http?.close();
      void httpClosing?.catch(() => undefined);
    },
    drain: async () => {
      try {
        await httpClosing;
      } finally {
        health?.setAuthorityActive(false);
      }
    },
    close: () => undefined,
  });
  try {
    const webEnabled =
      configuration.publicMode ||
      (configuration.identity?.kind === "built-in" && Boolean(configuration.http));
    if (
      webEnabled &&
      (!configuration.runPolicy ||
        !configuration.http ||
        !configuration.identity ||
        isDeterministicOnly(configuration))
    )
      throw new Error(SERVICE_RUNTIME_ERROR_CODES.PUBLIC_MODE_INCOMPLETE);
    runStopTimeoutMs = configuration.deadlines.providerRequestMs + 30_000;
    protector = configuredPayloadProtector(configuration, sources);
    const layout = await initializeStateRoot(
      configuration.stateRoot,
      configuration.runtimeDirectory,
    );
    const authorityFile = await readAuthorityFile(layout);
    if (authorityFile.status !== "active") {
      throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_INACTIVE);
    }
    if (
      authorityFile.id !== configuration.deploymentId ||
      authorityFile.ownerId !== configuration.ownerId ||
      authorityFile.agentId !== configuration.agentId
    ) {
      throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_MISMATCH);
    }
    const persistedAuthority = inspectDeploymentAuthorityReadOnly(
      path.join(layout.data, "product.sqlite"),
      configuration.deploymentId,
    );
    if (
      persistedAuthority.ownerId !== authorityFile.ownerId ||
      persistedAuthority.agentId !== authorityFile.agentId ||
      persistedAuthority.status !== authorityFile.status ||
      persistedAuthority.transferId !== authorityFile.transferId
    ) {
      throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_MISMATCH);
    }
    const sandboxHost = prepareSandboxHost(configuration, productionClock());
    void sandboxHost.then(
      () => writeStartupStep(output, "sandbox-host-prepared"),
      () => undefined,
    );
    repository = await SqliteProductStateRepository.open({
      standby: input.standby === true,
      stateRoot: configuration.stateRoot,
      databasePath: path.join(layout.data, "product.sqlite"),
      migrationRehearsal: () => readMigrationRehearsal(layout),
      onMigrated: (applied) =>
        writeServiceDiagnostic(output, {
          component: "agent-service",
          event: "startup.migrated",
          migrations: applied.map(({ id }) => id),
          runMs: Math.round(applied.reduce((sum, { milliseconds }) => sum + milliseconds, 0)),
        }),
      ...(input.shared?.extraReadThreadBudget
        ? { extraReadThreadBudget: input.shared.extraReadThreadBudget }
        : {}),
      onSlowOperation: (operation) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "sqlite.slow_operation",
          ...operation,
        }),
      onOperation: ({ operation, queueWaitMs, runMs }) => {
        recordInCurrentRun("db.queue", queueWaitMs);
        recordInCurrentRun("db.run", runMs);
        if (operation === "authority.renew")
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "sqlite.authority_renew",
            queueWaitMs: Math.round(queueWaitMs),
            runMs: Math.round(runMs),
          });
      },
      onCheckpoint: (checkpoint) => {
        if (checkpoint.checkpointed > 0 || checkpoint.busy > 0)
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "sqlite.checkpoint",
            ...checkpoint,
          });
      },
      onCheckpointFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "sqlite.checkpoint_failed",
          code: String((error as { code?: unknown })?.code ?? "UNKNOWN"),
        }),
    });
    if (input.standby === true) {
      if (!isDeterministicOnly(configuration))
        standbyEmbedding = createProductionLocalEmbeddingRuntime(configuration);
      void warmUpLocalEmbedding(standbyEmbedding, output, errorOutput);
      await takeOverStateRoot({
        repository,
        marker: agentServiceStandbyMarker(layout),
        output,
      });
    }
    writeStartupStep(output, "state-opened");
    const activeRepository = repository;
    const clock = productionClock();
    const ids = productionIds();
    authorityLifecycle = createProductionAuthorityLifecycle({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      deploymentId: configuration.deploymentId,
      deployment: repository.deploymentAuthorityPort(),
      leases: repository.authorityLeasePort(clock),
      clock,
      leaseDurationMs: AUTHORITY_LEASE_DURATION_MS,
      mirror: {
        read: () => readAuthorityFile(layout),
        write: (deployment) => writeAuthorityFile(layout, deployment),
      },
      onLost: (error, details) => {
        health?.setAuthorityActive(false);
        authorityLost = true;
        authorityLossError = error;
        resolveAuthorityLoss?.();
        void stopReverseServices();
        try {
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "authority.lost",
            code: lossCode(error),
            ...(details?.msSinceLastRenewal == null
              ? {}
              : { msSinceLastRenewal: details.msSinceLastRenewal }),
            leaseDurationMs: AUTHORITY_LEASE_DURATION_MS,
            renewalIntervalMs: AUTHORITY_RENEWAL_INTERVAL_MS,
          });
        } catch {}
      },
    });
    await claimAuthorityWhenFree(authorityLifecycle);
    writeStartupStep(output, "authority-claimed");
    const handoverStopMarker = agentServiceHandoverStopMarker(layout);
    const stopPlan = agentServiceStopPlan(layout);
    rmSync(stopPlan, { force: true });
    rmSync(handoverStopMarker, { force: true });
    announceHandoverWait = (waitMs) =>
      writeFile(stopPlan, `${JSON.stringify({ waitMs, announcedAt: clock.now() })}\n`, {
        mode: 0o600,
      });
    readHandoverWaitMs = async () => {
      if (!existsSync(handoverStopMarker)) return 0;
      const until = clock.now();
      const step = await activeRepository.developerMetrics().readStepDuration({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        since: new Date(Date.parse(until) - HANDOVER_STEP_WINDOW_MS).toISOString(),
        until,
        quantile: HANDOVER_STEP_QUANTILE,
      });
      const waitMs = Math.min(step.quantileMs ?? runStopTimeoutMs, runStopTimeoutMs);
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "runs.handover_settling",
        waitMs,
      });
      return waitMs;
    };
    await recordReleaseStart({
      metrics: activeRepository.developerMetrics(),
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      startedAt: clock.now(),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "release-start.record_failed",
          code: stableErrorCode(error),
        }),
    });
    if (configuration.runPolicy?.operator === true) {
      const machineFailure = (event: string) => (error: unknown) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event,
          code: stableErrorCode(error),
        });
      const machine = new ProductionMachineSampler({
        metrics: activeRepository.developerMetrics(),
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        now: () => Date.parse(clock.now()),
        processStartedAt: new Date(
          Date.parse(clock.now()) - Math.round(process.uptime() * 1_000),
        ).toISOString(),
        release: runningRelease(),
        retentionDays:
          configuration.runPolicy.machineSampleRetentionDays ?? MACHINE_SAMPLE_RETENTION_DAYS,
        read: () =>
          readMachine({
            stateRoot: configuration.stateRoot,
            databasePath: path.join(layout.data, "product.sqlite"),
          }),
      });
      const sampleMachine = () =>
        void machine.sample().catch(machineFailure("machine-sample.record_failed"));
      const forgetMachine = () =>
        void machine.forgetExpired().catch(machineFailure("machine-sample.sweep_failed"));
      sampleMachine();
      forgetMachine();
      const firstMinute = setTimeout(
        () => {
          sampleMachine();
          const everyMinute = setInterval(sampleMachine, MACHINE_SAMPLE_INTERVAL_MS);
          everyMinute.unref();
          runtimeTimers.add(everyMinute);
        },
        ProductionMachineSampler.msUntilNextMinute(Date.parse(clock.now())),
      );
      firstMinute.unref();
      runtimeTimers.add(firstMinute);
      const machineSweep = setInterval(forgetMachine, MACHINE_SAMPLE_SWEEP_INTERVAL_MS);
      machineSweep.unref();
      runtimeTimers.add(machineSweep);
      lifecycle.register({
        name: "machine-sampler",
        stopAccepting: () => machine.stop().catch(machineFailure("machine-sample.stop_failed")),
        close: () => undefined,
      });
    }
    const activeAuthorityLifecycle = authorityLifecycle;
    const failureBudget = isolatedFailureBudget(configuration);
    const failureIsolation = new FailureIsolation({
      sharedResourcesHealthy: async () => {
        if (authorityLost) throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
        await activeAuthorityLifecycle.assertActive();
        if (authorityLost) throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
        if (worker && !(await worker.checkReadiness()))
          throw new Error(AGENT_SERVICE_ERROR_CODES.WORKER_UNAVAILABLE);
      },
      ...failureBudget,
      mostRunsAtOnce: () => runs?.room.mostAtOnce() ?? 0,
      nowMs: () => Date.parse(productionClock().now()),
      onIsolated: (failure) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "failure.isolated",
          ...failure,
        }),
      onRecentChanged: (recent) =>
        health?.observe({
          name: "isolated-failures",
          required: false,
          status: recent > 0 ? "degraded" : "healthy",
          reasonCode: recent > 0 ? "RECENT_ISOLATED_FAILURES" : null,
        }),
    });
    lifecycle.register({
      name: "failure-isolation",
      stopAccepting: () => failureIsolation.stop(),
      close: () => undefined,
    });
    authorityLifecycle.startAutomaticRenewal(AUTHORITY_RENEWAL_INTERVAL_MS);
    const stallMonitor = startEventLoopStallMonitor({
      thresholdMs: Math.floor(AUTHORITY_RENEWAL_INTERVAL_MS / 10),
      report: ({ stalledMs, thresholdMs }) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "event_loop.stalled",
          stalledMs,
          thresholdMs,
          leaseDurationMs: AUTHORITY_LEASE_DURATION_MS,
        }),
    });
    lifecycle.register({
      name: "event-loop-stall-monitor",
      stopAccepting: () => stallMonitor.stop(),
      close: () => undefined,
    });
    const claimedAuthority = await readAuthorityFile(layout);
    const authority = authorityLifecycle.authorityFence();
    const authorityLease = authorityLifecycle.authorityLease();
    if (
      !sameConfiguredAuthority(claimedAuthority, configuration) ||
      claimedAuthority.authorityEpoch !== authority.authorityEpoch ||
      claimedAuthority.fencingToken !== authority.fencingToken
    ) {
      throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_MISMATCH);
    }
    const ownerScreens = new OwnerScreenBook();
    const ownerTimeZone = await OwnerTimeZoneBook.open({
      store: activeRepository.ownerTimeZones(),
      scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
    });
    const agentServiceInstanceId = `agent-service:${configuration.deploymentId}`;
    const agentServiceBootId = `agent-service-boot:${randomUUID()}`;
    const recovery = await repository.startupRecovery({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      authority: {
        deploymentId: configuration.deploymentId,
        authorityEpoch: authority.authorityEpoch,
        fencingToken: authority.fencingToken,
      },
      authorityLease: {
        leaseId: authorityLease.leaseId,
        fencingToken: authorityLease.fencingToken,
      },
    });
    const embedding = configuredEmbedding(configuration);
    const currentRunExecutionLease = async (
      runId: Parameters<ModelInvocationAdmissionResolver>[0]["runId"],
    ) => {
      const lease = await activeRepository
        .runDispatch(
          configuration.ownerId,
          configuration.agentId,
          authority,
          {
            leaseId: authorityLease.leaseId,
            fencingToken: authorityLease.fencingToken,
          },
          agentServiceBootId,
        )
        .currentExecutionLease?.({ runId });
      if (!lease) throw new Error("AUTOMATIC_REVIEW_LEASE_UNAVAILABLE");
      return claimFromRunExecutionLease(lease);
    };
    const availability = new ModelAvailability({
      scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
      store: activeRepository.modelAvailability(),
      catalog: () =>
        configuration.modelDescriptors.flatMap((descriptor) =>
          descriptor.role === "embedding"
            ? []
            : [
                {
                  ref: descriptor.ref,
                  provider: modelCatalog.current.owners.get(descriptor.ref) ?? null,
                },
              ],
        ),
      probe: async (modelRef) => {
        await modelComposition?.composition.checkModel(modelRef);
      },
      now: () => clock.now(),
      redact: (text) => redactMachineSecrets(text),
      onChanged: () => void modelRoute?.refresh(),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "model_availability.failed",
          code: stableErrorCode(error),
        }),
    });
    await availability.load();
    const modelJobsFailed = (error: unknown) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "model_jobs.failed",
        code: stableErrorCode(error),
      });
    const conversationModels = () =>
      configuration.modelDescriptors.filter((descriptor) => descriptor.role === "primary");
    const examinable = ({ ref, model }: { readonly ref: string; readonly model: string }) => ({
      ref,
      model,
      usable: availability.unavailable(ref) === undefined,
    });
    const examined = {
      log: new ModelJobLog({
        scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
        events: activeRepository.modelJobEvents(),
        now: () => clock.now(),
        onFailure: modelJobsFailed,
      }),
      rounds: () => readModelExams(path.join(configuration.stateRoot, "evals", "rounds.jsonl")),
      catalog: () =>
        conversationModels().map((descriptor) => ({
          ...examinable(descriptor),
          usesTools: true,
          contextTokens: descriptor.contextWindow,
        })),
      onFailure: modelJobsFailed,
    };
    const modelJobs = new ModelJobs(examined);
    const automaticModelRef =
      configuration.modelDescriptors.find(({ role }) => role === "primary")?.ref ?? "";
    const monthEndSpend = () =>
      readMonthEndSpend({
        metrics: activeRepository.developerMetrics(),
        configuration,
        now: Date.parse(clock.now()),
        timeZone: ownerTimeZone.current(),
      });
    const mainModel = new MainModel({
      ...examined,
      automaticRef: () => automaticModelRef,
      spend: monthEndSpend,
      historyStillCached: async () => (await runs?.cacheKeepalive.historyStillCached()) ?? true,
    });
    const considerModels = async () => {
      await mainModel.consider();
      try {
        await writeExamCandidates(
          path.join(configuration.stateRoot, "evals"),
          examCandidates({
            now: clock.now(),
            main: await mainModel.state(),
            models: conversationModels().map((descriptor) => ({
              ...examinable(descriptor),
              cost: descriptor.cost,
              thinkingLevels: descriptor.thinkingLevels ?? [],
            })),
            spend: await monthEndSpend(),
          }),
        );
      } catch (error) {
        modelJobsFailed(error);
      }
    };
    void considerModels();
    const observeModelResponse = (response: ModelResponse) => {
      void availability.observe(response);
      mainModel.answered(response.modelRef, response.model);
    };
    const modelAdmission: ModelInvocationAdmissionResolver = async (scope) => {
      if (scope.ownerId !== configuration.ownerId || scope.agentId !== configuration.agentId)
        return undefined;
      try {
        return runs?.admission({
          ...scope,
          executionLease: await currentRunExecutionLease(scope.runId),
        });
      } catch {
        return undefined;
      }
    };
    if (!isDeterministicOnly(configuration)) {
      const factory = dependencies.modelCompositionFactory ?? createDefaultModelComposition;
      modelComposition = await factory({
        configuration,
        repository,
        sources,
        admission: modelAdmission,
        onModelResponse: observeModelResponse,
      });
      const memoryFactory = dependencies.memoryCompositionFactory ?? createDefaultMemoryComposition;
      memoryComposition = await memoryFactory({
        configuration,
        repository,
        sources,
        ...(standbyEmbedding ? { localRuntime: standbyEmbedding } : {}),
        diagnostic: (event) => writeServiceDiagnostic(errorOutput, event),
      });
    }
    let automaticReview: ReturnType<typeof createProductionAutomaticReview>;
    if (configuration.runPolicy?.automaticReview !== undefined) {
      if (!modelComposition || !protector) throw new Error("AUTOMATIC_REVIEW_RUNTIME_UNAVAILABLE");
      automaticReview = createProductionAutomaticReview({
        configuration,
        model: modelComposition.composition.model,
        descriptors: modelComposition.descriptors.generation,
        handles: modelComposition.handles,
        payloads: activeRepository.payloadStore(configuration.ownerId, configuration.agentId),
        protector,
        store: activeRepository.automaticReviewStore(),
        executionLease: currentRunExecutionLease,
        clock,
        ids,
      });
    }
    await input.executionWorker?.ensureStarted();
    const credential = await readRestrictedExecutionTokenFile(input.workerTokenPath);
    const workerBinding = await waitForWorkerBootBinding({
      layout,
      configuration,
      authority: claimedAuthority,
      isAuthorityActive: () => authorityLifecycle?.isAccepting() === true && !authorityLost,
    });
    writeStartupStep(output, "worker-binding-read");
    const peerBinding: ExecutionAdmissionPeerBinding = Object.freeze({
      agentServiceInstanceId,
      agentServiceBootId,
      workerInstanceId: workerBinding.workerInstanceId,
      workerBootId: workerBinding.workerBootId,
      deploymentId: configuration.deploymentId,
      authorityEpoch: authority.authorityEpoch,
      fencingToken: authority.fencingToken,
    });
    const parentBindings = createProductionWorkerParentBindingRegistry({
      trustedPeerBinding: () => peerBinding,
    });
    const invocationAuthority = () =>
      Object.freeze({
        product: authorityLifecycle?.authorityFence() ?? authority,
        lease: authorityLifecycle?.authorityLease() ?? authorityLease,
        agentServiceInstanceId,
        agentServiceBootId,
        workerInstanceId: peerBinding.workerInstanceId,
        workerBootId: peerBinding.workerBootId,
      });
    await recoverSandboxJobsAtStartup({
      journal: repository.sandboxJobJournal(configuration.ownerId, configuration.agentId),
      authority: invocationAuthority,
      now: () => clock.now(),
    });
    await recoverSandboxExecutionsAtStartup({
      preparations: repository.sandboxExecutionPreparations(
        configuration.ownerId,
        configuration.agentId,
      ),
      journal: repository.sandboxExecutionJournal(configuration.ownerId, configuration.agentId),
      authority: invocationAuthority,
      now: () => clock.now(),
    });
    writeStartupStep(output, "sandbox-recovered");
    const workspaceNetwork = configuration.runPolicy?.coding ? OFFLINE_CODING_NETWORK : undefined;
    writeStartupStep(output, "coding-network-resolved");
    const workspaceAuto =
      workspaceNetwork && configuration.runPolicy?.coding
        ? new WorkspaceAutoAuthorization({
            configuration,
            repository,
            clock,
            ids,
            network: workspaceNetwork,
          })
        : undefined;
    if (workspaceAuto) await workspaceAuto.sync(invocationAuthority().lease);
    const trialDrafts =
      workspaceNetwork && configuration.runPolicy?.coding
        ? new WorkspaceAutoAuthorization({
            configuration,
            repository,
            clock,
            ids,
            network: workspaceNetwork,
            use: "trial_draft",
          })
        : undefined;
    if (trialDrafts) await trialDrafts.sync(invocationAuthority().lease);
    writeStartupStep(output, "workspace-synced");
    const hostWeb = createConfiguredHostWeb({
      runPolicy: configuration.runPolicy,
      secrets: sources.provider,
      onReadFailed: (failure) =>
        writeServiceDiagnostic(errorOutput, { component: "agent-service", ...failure }),
    });
    const computer = createConfiguredComputerTools(configuration, {
      draftOf: async (runId) => (await trials?.of(runId))?.draft ?? runId,
    });
    let externalEgress: ReturnType<typeof createProductionModelEgress> | undefined;
    let approvalThreadTitle: ((threadId: string) => Promise<string | null>) | undefined;
    let fileChangeAsker: FileChangeAsker | undefined;
    let fileChangeNotes: ProductionFileChangeNotes | undefined;
    const fileReadServices = createProductionFileReadServices({
      configuration,
      fileChangeAsker: () => fileChangeAsker,
      fileChangeNotes: () => fileChangeNotes,
      threadTitle: async (threadId) => (approvalThreadTitle ? approvalThreadTitle(threadId) : null),
      repository,
      authority: invocationAuthority,
      clock,
      ids,
      ...(hostWeb ? { hostWeb } : {}),
      ...(computer ? { computer } : {}),
      externalTag: async () => {
        externalEgress ??= createProductionModelEgress(configuration, sources);
        try {
          return await externalEgress.externalTag();
        } catch (error) {
          externalEgress = undefined;
          throw error;
        }
      },
      ...(automaticReview ? { automaticReview } : {}),
      ...(workspaceAuto ? { workspaceAuto } : {}),
      ...(trialDrafts ? { trialDrafts } : {}),
      inTrial: async (runId) => (await trials?.of(runId)) !== undefined,
    });
    let workerSandboxSupport: SandboxExecutionSupport | undefined;
    const taskEnvironmentConfiguration = configuration.taskEnvironments;
    const sandboxServices = await createProductionSandboxServices({
      diagnosticOutput: errorOutput,
      isolateFailure: (error) => failureIsolation.isolate(error, "sandbox_resource_recovery"),
      backgroundCommandMs: backgroundCommandLimits(configuration.deadlines).maximumMs,
      createPiFilePreparation: () => {
        const sharedPool = input.shared?.piFilePreparationPool;
        if (sharedPool) return sharedPool.prepare;
        piFilePreparationPool = createPiFilePreparationPool({
          maxMemoryBytes: PI_FILE_PREPARATION_MEMORY_BYTES,
          onWarmupFailure: (error) => {
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "pi.preparation.warmup_failed",
              code: stableErrorCode(error),
            });
          },
          onWarmupRecovered: () => {
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "pi.preparation.warmup_recovered",
            });
          },
        });
        return piFilePreparationPool.prepare;
      },
      workerSupport: () => workerSandboxSupport,
      ...(taskEnvironmentConfiguration
        ? {
            taskEnvironments: {
              backendRef: taskEnvironmentConfiguration.backendRef,
              imageDigest: taskEnvironmentConfiguration.image.digest,
              lifecycle: new RemoteExecutionBackend({
                backendRef: taskEnvironmentConfiguration.backendRef,
                transport: {
                  request: (message) => {
                    if (!worker) throw new Error("SANDBOX_TASK_ENVIRONMENT_UNAVAILABLE");
                    return worker.request(message);
                  },
                  events: (afterCursor) => {
                    if (!worker) throw new Error("SANDBOX_TASK_ENVIRONMENT_UNAVAILABLE");
                    return worker.events(afterCursor);
                  },
                },
                ownerId: configuration.ownerId,
                agentId: configuration.agentId,
                authority: () => invocationAuthority().product,
                nextId: (scope) => `${scope}:${randomUUID()}`,
                now: () => clock.now(),
                requestTimeoutMs: configuration.deadlines.workerRequestMs,
                resultTimeoutMs: configuration.deadlines.runMs,
                pollIntervalMs: 100,
              }),
            },
          }
        : {
            srtTaskEnvironments: srtTaskEnvironmentRoute(
              new RemoteExecutionBackend({
                backendRef: SRT_TASK_ENVIRONMENT_BACKEND_REF,
                transport: {
                  request: (message) => {
                    if (!worker) throw new Error("SANDBOX_TASK_ENVIRONMENT_UNAVAILABLE");
                    return worker.request(message);
                  },
                  events: (afterCursor) => {
                    if (!worker) throw new Error("SANDBOX_TASK_ENVIRONMENT_UNAVAILABLE");
                    return worker.events(afterCursor);
                  },
                },
                ownerId: configuration.ownerId,
                agentId: configuration.agentId,
                authority: () => invocationAuthority().product,
                nextId: (scope) => `${scope}:${randomUUID()}`,
                now: () => clock.now(),
                requestTimeoutMs: configuration.deadlines.workerRequestMs,
                resultTimeoutMs: configuration.deadlines.runMs,
                pollIntervalMs: 100,
              }),
            ),
          }),
      configuration,
      repository,
      protector,
      authority: invocationAuthority,
      fileRead: fileReadServices,
      clock,
      ids,
      host: sandboxHost,
    });
    writeStartupStep(output, "sandbox-services-created");
    const admission = new WorkerDelegationAdmissionService({
      ...(sandboxServices ? { sandbox: sandboxServices.child } : {}),
      invocations: repository.capabilityInvocationReceiptPort(
        configuration.ownerId,
        configuration.agentId,
      ),
      invocationAuthority,
      now: () => clock.now(),
      nextId: (scope) => ids.next(scope),
    });
    const admissionHandler = new ProductionExecutionAdmissionHandler({
      admission,
      parentBindings: parentBindings.reader,
      trustedPeerBinding: () => peerBinding,
    });
    const silenceWatch = new CommandSilenceWatch({
      onSilent: (detail) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "sandbox.command.silent",
          runId: detail.runId,
          silentMs: detail.silentMs,
        }),
      onResumed: (detail) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "sandbox.command.silence_ended",
          runId: detail.runId,
          silentMs: detail.silentMs,
        }),
    });
    const silenceTimer = setInterval(
      () => silenceWatch.check(Date.now()),
      COMMAND_SILENCE_CHECK_INTERVAL_MS,
    );
    silenceTimer.unref();
    runtimeTimers.add(silenceTimer);
    const payloadHandler = new ProductionPayloadBrokerHandler({
      silenceWatch,
      onSandboxExecutionRejected: (detail) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "sandbox.broker_command.rejected",
          command: detail.command,
          reason: detail.reason,
        }),
      ...(sandboxServices
        ? {
            sandboxJobs: sandboxServices.broker,
            sandboxExecutions: sandboxServices.brokerV2,
          }
        : {}),
      receipts: repository.capabilityInvocationReceiptPort(
        configuration.ownerId,
        configuration.agentId,
      ),
      results: repository.capabilityInvocationResultPort(
        configuration.ownerId,
        configuration.agentId,
      ),
      payloadsFor: (ownerId, agentId) => activeRepository.payloadStore(ownerId, agentId),
      protector,
      currentAuthority: () => ({
        product: authorityLifecycle?.authorityFence() ?? authority,
        lease: authorityLifecycle?.authorityLease() ?? authorityLease,
      }),
      clock,
      ids,
      agentServiceInstanceId,
      agentServiceBootId,
      maximumPayloadBytes: MAXIMUM_PAYLOAD_BYTES,
      allowedContentTypes: [
        "application/json",
        "text/plain",
        "text/markdown",
        "application/octet-stream",
      ],
    });
    admissionServer = new ExecutionAdmissionUdsServer({
      runtimeDirectory: configuration.runtimeDirectory,
      credential,
      trustedPeerBinding: () => peerBinding,
      maximumBodyBytes: MAXIMUM_BODY_BYTES,
      requestTimeoutMs: configuration.deadlines.workerRequestMs,
      now: () => clock.now(),
      nextId: (scope) => ids.next(scope),
      handler: admissionHandler,
    });
    payloadServer = new PayloadUdsServer({
      runtimeDirectory: configuration.runtimeDirectory,
      credential,
      agentServiceInstanceId,
      agentServiceBootId,
      allowedWorkerIdentities: [
        {
          workerInstanceId: peerBinding.workerInstanceId,
          workerBootId: peerBinding.workerBootId,
        },
      ],
      authorityEpoch: authority.authorityEpoch,
      fencingToken: authority.fencingToken,
      maximumBodyBytes: payloadBrokerV1BodyBytes(MAXIMUM_PAYLOAD_BYTES),
      maximumPayloadBytes: MAXIMUM_PAYLOAD_BYTES,
      requestTimeoutMs: configuration.deadlines.workerRequestMs,
      handler: payloadHandler,
    });
    if (authorityLost || !authorityLifecycle.isAccepting()) {
      throw authorityLossError ?? new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
    }
    await admissionServer.start();
    try {
      await payloadServer.start();
    } catch (error) {
      await admissionServer.stop().catch(() => undefined);
      admissionServer = undefined;
      throw error;
    }
    if (authorityLost || !authorityLifecycle.isAccepting()) {
      throw authorityLossError ?? new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
    }
    await writeAgentServiceBootBinding(layout, {
      workerInstanceId: peerBinding.workerInstanceId,
      workerBootId: peerBinding.workerBootId,
      agentServiceInstanceId,
      agentServiceBootId,
      authorityLeaseId: authorityLease.leaseId,
      authority: claimedAuthority,
    });
    writeStartupStep(output, "agent-binding-written");
    let idSequence = 0;
    worker = new AgentServiceExecutionClient({
      socketPath: path.join(configuration.runtimeDirectory, "execution.sock"),
      credential,
      agentServiceInstanceId,
      maximumBodyBytes: MAXIMUM_BODY_BYTES,
      requestTimeoutMs: configuration.deadlines.workerRequestMs,
      deploymentId: configuration.deploymentId,
      authorityEpoch: authority.authorityEpoch,
      fencingToken: authority.fencingToken,
      now: () => clock.now(),
      nextId: (scope) => {
        idSequence += 1;
        return `${scope}:${idSequence}:${randomUUID()}`;
      },
    });
    const handshake = await connectWorkerWithRetry(
      worker,
      configuration.deadlines.workerRequestMs,
      () => authorityLifecycle?.isAccepting() === true && !authorityLost,
    );
    writeStartupStep(output, "worker-connected");
    workerSandboxSupport = handshake.payload.supportedExecutions;
    if (authorityLost || !authorityLifecycle.isAccepting()) {
      throw authorityLossError ?? new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
    }
    if (memoryComposition) {
      const payloads = repository.payloadStore(configuration.ownerId, configuration.agentId);
      const activeProtector = protector;
      const memory = new DurableMemoryService({
        state: repository.productMemoryState(),
        jobs: repository.memoryProjectionJobs(),
        provider: memoryComposition.projection,
        dedupeSameSource: memoryComposition.dedupeSameSource,
        ...(webEnabled
          ? ({
              project: (job, memory, operation) => {
                if (!governedMemory) throw new Error("MEMORY_ADMISSION_NOT_READY");
                return governedMemory.project(job, memory, operation);
              },
            } satisfies Partial<ConstructorParameters<typeof DurableMemoryService>[0]>)
          : {}),
        content: {
          readText: async (ref) => {
            const payload = await payloads.get(ref);
            if (!payload) throw new Error("MEMORY_PAYLOAD_MISSING");
            return new TextDecoder("utf-8", { fatal: true }).decode(
              await activeProtector.unprotect({
                ownerId: configuration.ownerId,
                agentId: configuration.agentId,
                payload,
              }),
            );
          },
        },
        projectionLeaseMs: configuration.deadlines.providerRequestMs + 30_000,
        workerId: `${agentServiceBootId}:memory`,
        now: () => clock.now(),
      });
      durableMemory = memory;
      const memoryIndex = repository.memoryIndex();
      const embedder = memoryComposition.projection.embedder;
      const embeddableClassifications = memoryComposition.projection.embeddableClassifications;
      requeueStaleMemoryVectors = async () => {
        let afterMemoryId: Parameters<typeof memoryIndex.listUnindexed>[0]["afterMemoryId"] = null;
        while (embedder) {
          const unindexed = await memoryIndex.listUnindexed({
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            model: embedder.model,
            dimensions: embedder.dimensions,
            embeddableClassifications,
            afterMemoryId,
            limit: 500,
          });
          if (unindexed.length === 0) break;
          await memory.requeueProjection(unindexed);
          afterMemoryId = unindexed.at(-1) ?? null;
        }
      };
      memoryWorker = new ProductionMemoryWorker({
        service: memory,
        isolateFailure: (error) => failureIsolation.isolate(error, "memory_projection"),
        assertActive: async () => {
          if (!authorityLifecycle) throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
          await authorityLifecycle.assertActive();
          if (authorityLost) throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
        },
        onFailure: (error) => {
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "memory-consumer.failed",
            code: stableErrorCode(error),
          });
          health?.setAuthorityActive(false);
          authorityLost = true;
          authorityLossError = error;
          resolveAuthorityLoss?.();
        },
      });
      if (!webEnabled) await memoryWorker.start();
    }
    let boundListenPort: number | undefined;
    let boundListenPath: string | undefined;
    if (webEnabled) {
      if (!modelComposition || !memoryComposition || !durableMemory || !protector || !worker)
        throw new Error("PUBLIC_RUNTIME_DEPENDENCY_MISSING");
      const activeAuthority = authorityLifecycle;
      const stopRun: CancelRun = async (input) => {
        if (!runs) throw new Error("RUN_COORDINATOR_UNAVAILABLE");
        if (await runs.background?.cancel(input.runId)) return;
        await runs.coordinator.cancel({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          runId: input.runId,
          authority: activeAuthority.authorityLease(),
          command: input.command,
          reasonCode: "OWNER_REQUESTED_STOP",
        });
      };
      const payloads = repository.payloadStore(configuration.ownerId, configuration.agentId);
      const artifacts = repository.runPayloadArtifactPort(
        configuration.ownerId,
        configuration.agentId,
        { product: authority, lease: authorityLease },
      );
      const capabilities = repository.capabilityStore(configuration.ownerId, configuration.agentId);
      const judgments = configuration.runPolicy?.judgments;
      health = new RuntimeHealthModel({
        publicMode: true,
        additionalRequired: ["run-dispatch", "memory-consumer"],
        additionalOptional: [
          MEMORY_BACKGROUND_DEPENDENCY,
          ...(judgments ? [JUDGMENT_DEPENDENCY] : []),
        ],
      });
      const judgmentMonitor = judgments
        ? new JudgmentMonitor((observed) => health?.observe(observed))
        : undefined;
      const judge = judgments
        ? modelComposition.composition.judge?.(judgments, (kind, failure) => {
            judgmentMonitor?.record(kind, failure);
            if (failure)
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "judgment.unanswered",
                kind,
                code: failure.message,
              });
          })
        : undefined;
      const conversationTurnFailure = (error: unknown) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "conversation-turn.failed",
          code: stableErrorCode(error),
          ...siteField(error),
        });
      const conversationEmbeddingSkipped = (error: unknown) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "conversation-embedding.skipped",
          code: stableErrorCode(error),
          ...siteField(error),
        });
      const turnProtector = protector;
      const conversationTurns = turnProtector
        ? new ConversationTurnService({
            store: repository.conversationTurns(),
            threads: repository.threadRepository(),
            readText: async ({ ownerId, agentId, ref }) => {
              const payload = await payloads.get(ref);
              if (!payload || payload.contentType !== "text/plain") return undefined;
              return new TextDecoder("utf-8", { fatal: true }).decode(
                await turnProtector.unprotect({ ownerId, agentId, payload }),
              );
            },
            embedder: memoryComposition.conversationEmbedder,
            embeddableClassifications: memoryComposition.projection.embeddableClassifications,
            minimumSimilarity: memoryComposition.projection.minimumSimilarity,
            queryChunkChars: memoryComposition.profile.queryChunkChars,
            onEmbeddingFailure: conversationEmbeddingSkipped,
            onIndexFailure: conversationTurnFailure,
            timeZone: ownerTimeZone,
            now: () => clock.now(),
          })
        : undefined;
      mentionedTurns = conversationTurns;
      const recallEmbedWithin = <T>(
        invocation: RuntimeToolInvocation,
        slot: string,
        operation: () => Promise<T>,
      ): Promise<T> => {
        const memory = governedMemory;
        const executionLease = invocation.context?.executionLease;
        if (!memory || !executionLease) throw new Error("MEMORY_RECALL_NOT_READY");
        return memory.embedWithin(
          {
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            runId: invocation.runId,
            executionLease,
            deadlineAt:
              invocation.executionDeadlineAt ??
              new Date(
                Date.parse(clock.now()) + configuration.deadlines.providerRequestMs,
              ).toISOString(),
            dataClassification: invocation.dataClassification,
            slot: `${slot}:${invocation.toolCallId}`,
          },
          operation,
        );
      };
      const primaryModel = configuration.modelDescriptors.find(
        (descriptor) => descriptor.role === "primary",
      );
      const toolPageCharacters = toolResultCharacters(
        primaryModel && "contextWindow" in primaryModel ? primaryModel.contextWindow : undefined,
        configuration.memory.toolResultShare ?? DEFAULT_TOOL_RESULT_SHARE,
      );
      const memorySnapshotCharacters = toolResultCharacters(
        primaryModel && "contextWindow" in primaryModel ? primaryModel.contextWindow : undefined,
        MEMORY_SNAPSHOT_WINDOW_SHARE,
      );
      const conversationTools = conversationTurns
        ? new ProductionConversationTools({
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            turns: conversationTurns,
            pageCharacters: toolPageCharacters,
            embedWithin: (invocation, slot, operation) =>
              recallEmbedWithin(invocation, slot, operation),
            timeZone: ownerTimeZone,
          })
        : undefined;
      const recallProjection = memoryComposition.projection;
      const recallProtector = protector;
      const readMemoryPayloadText = async (ref: PayloadRef) => {
        const payload = await payloads.get(ref);
        if (!payload || payload.contentType !== "text/plain") return undefined;
        return {
          text: new TextDecoder("utf-8", { fatal: true }).decode(
            await recallProtector.unprotect({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              payload,
            }),
          ),
          dataClassification: storedClassification(payload.dataClassification),
        };
      };
      const readMemoryText = async (ref: PayloadRef) => (await readMemoryPayloadText(ref))?.text;
      const memoryOpen = new ProductionMemoryOpen({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        state: repository.productMemoryState(),
        readText: (ref) => readMemoryPayloadText(ref),
        pageCharacters: toolPageCharacters,
        now: () => clock.now(),
      });
      const memoryRecall = new ProductionMemoryRecall({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        provider: { search: (input) => recallProjection.search(input) },
        dedupeSameSource: memoryComposition.dedupeSameSource,
        state: repository.productMemoryState(),
        episodes: {
          search: (input) =>
            runMemoryEpisodes ? runMemoryEpisodes.search(input) : Promise.resolve([]),
        },
        readText: (record) => readMemoryText(record.contentRef),
        embedWithin: recallEmbedWithin,
        now: () => clock.now(),
        timeZone: ownerTimeZone,
      });
      const reminderWriter = new ProductionReminderWriter({
        configuration,
        memory: durableMemory,
        state: repository.productMemoryState(),
        book: repository.memoryBook(),
        reminders: repository.memoryReminders(),
        payloads,
        protector: recallProtector,
        clock: { now: () => clock.now() },
        timeZone: ownerTimeZone,
      });
      const reminderTools = new ProductionReminderTools({
        writer: reminderWriter,
        timeZone: ownerTimeZone,
        runSources: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
      });
      const memoryWriteSettings = configuration.memory.write;
      const memoryWriteLimits = {
        maximumCharacters:
          memoryWriteSettings?.maximumCharacters ?? DEFAULT_MEMORY_WRITE_CHARACTERS,
        maximumWritesPerRun:
          memoryWriteSettings?.maximumWritesPerRun ?? DEFAULT_MEMORY_WRITES_PER_RUN,
      };
      const memoryWriter = new ProductionMemoryWriter({
        configuration,
        memory: durableMemory,
        state: repository.productMemoryState(),
        book: repository.memoryBook(),
        threads: repository.threadRepository(),
        payloads,
        protector: recallProtector,
        clock: { now: () => clock.now() },
        limits: memoryWriteLimits,
        ledger: repository.decisionLedger(),
      });
      const memoryWrite = {
        limits: memoryWriteLimits,
        tools: new ProductionMemoryWriteTools({
          writer: memoryWriter,
          onAudit: (record) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "memory-write.audit",
              action: record.action,
              outcome: record.outcome,
              code: record.code ?? "none",
              runId: record.runId,
            }),
        }),
      };
      const skills = createProductionSkills({
        configuration,
        repository,
        threads: repository.threadRepository(),
        payloads,
        protector: recallProtector,
        clock: { now: () => clock.now() },
        computer,
        trials: {
          skillIn: async (runId) => trials?.skillIn(runId),
          noteSkillRead: async (runId) => trials?.noteSkillRead(runId),
        },
        diagnostic: (event) =>
          writeServiceDiagnostic(errorOutput, { component: "agent-service", ...event }),
      });
      const ownerRuleWriter = new ProductionOwnerRuleWriter({
        configuration,
        rules: repository.ownerRules(),
        reviews: repository.ruleReviews(),
        memory: durableMemory,
        memories: repository.productMemoryState(),
        book: repository.memoryBook(),
        threads: repository.threadRepository(),
        payloads,
        protector: recallProtector,
        clock: { now: () => clock.now() },
        replay: (rule) =>
          proactive ? proactive.replayRule(rule) : Promise.reject(new Error("no mail check")),
      });
      const ownerRuleTools = new ProductionOwnerRuleTools(ownerRuleWriter, (invocation) =>
        messageOptions.ownerChose(invocation, "rule_create"),
      );
      const perceptionScope = {
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
      };
      const externalContent = new ContextExternalContent({
        configuration,
        state: repository,
        source: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
        authority: () => invocationAuthority().lease,
        clock,
      });
      const toolActions = productionToolActionRegistry();
      const installedCapabilities = repository.capabilityStore(
        configuration.ownerId,
        configuration.agentId,
      );
      const ownerIntent = productionOwnerIntentGate({
        configuration,
        judge,
        now: () => judgmentMoment(clock.now(), ownerTimeZone.current()),
        state: repository,
        audit: repository.auditLedger(),
        authority: () => invocationAuthority().lease,
        clock,
        threads: repository.threadRepository(),
        payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
        protector: recallProtector,
      });
      const unhandledBoard = new ProductionInboxUnhandledBoard({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        store: { unhandled: (input) => requireValue(repository).inbox().unhandled(input) },
        mainThread: {
          read: () =>
            requireValue(repository)
              .threadRepository()
              .readMain(configuration.ownerId, configuration.agentId),
        },
      });
      const approvalBoard = new ProductionApprovalBoard({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        store: repository.authorizationStore(),
        clock,
      });
      const unneededBoard = new ProductionUnneededBoard({
        timeZone: ownerTimeZone,
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        ledger: repository.decisionLedger(),
        mainThread: {
          read: () =>
            requireValue(repository)
              .threadRepository()
              .readMain(configuration.ownerId, configuration.agentId),
        },
        threads: repository.threadRepository(),
        payloads,
        protector,
        clock: { now: () => clock.now() },
      });
      const chatDeletions = repository.chatDeletions();
      const chatDays = new ProductionChatDays({
        configuration: { ownerId: configuration.ownerId, agentId: configuration.agentId },
        store: chatDeletions,
        timeZone: ownerTimeZone,
        clock,
      });
      const messageOptions = new ProductionMessageOptions({
        chats: chatDays,
        timeZone: ownerTimeZone,
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        state: repository,
        authority: () => invocationAuthority().lease,
        registry: toolActions,
        threads: repository.threadRepository(),
        commands: new ThreadCommandService({
          repository: repository.threadRepository(),
          clock: { now: () => clock.now() },
          authority: () => activeAuthority.authorityFence(),
        }),
        payloads,
        protector,
        clock: { now: () => clock.now() },
        mainThread: {
          read: () =>
            requireValue(repository)
              .threadRepository()
              .readMain(configuration.ownerId, configuration.agentId),
        },
        owed: () => owedThings,
      });
      const ownerScope = new OwnerScopeAuthorization({
        configuration,
        externalContent,
        optionGrants: messageOptions,
        ...(ownerIntent ? { ownerIntent } : {}),
        store: repository.authorizationStore(),
        audit: repository.auditLedger(),
        state: repository,
        authority: () => invocationAuthority().lease,
        source: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
        installedCapabilities: {
          inspect: async (ref) => {
            const record = await installedCapabilities.get(ref);
            const manifest = record?.declaration as CapabilityManifest | undefined;
            return record && manifest?.manifestVersion === "capability.v2"
              ? { lifecycle: record.lifecycle, manifest }
              : undefined;
          },
        },
        registry: toolActions,
        ledger: announcingHolds(repository.actionLedger(), (threadId) =>
          actionHoldHub.held(threadId),
        ),
        hold: { seconds: ownerActionHoldSeconds(repository, configuration) },
        clock,
        ids,
        intentLifetimeMs: configuration.deadlines.approvalWaitMs ?? APPROVAL_WAIT_DEFAULT_MS,
        allowances: new OwnerAllowances({
          configuration,
          state: repository,
          store: repository.authorizationStore(),
          authority: () => invocationAuthority().lease,
          clock,
        }),
      });
      fileChangeAsker = productionFileChangeAsker({ ownerScope, registry: toolActions });
      vault = new VaultService({
        store: repository.vault(),
        crypto: new NodeVaultCrypto(),
        notifier: {
          approvalNeeded: async (input) => {
            await applePush?.requestVaultApproval(input);
          },
          codeNeeded: async (input) => {
            if (!applePush) throw new Error("VAULT_CODE_NO_PUSH");
            await applePush.requestVaultCode(input);
          },
        },
        now: () => new Date(clock.now()),
      });
      const activeVault = vault;
      deviceLateReads = new ProductionDeviceLateReads({
        runs: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
        timeZone: ownerTimeZone,
        onFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "device_action.late_read_failed",
            error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
          }),
      });
      deviceActions = createProductionDeviceActions({
        lateReads: deviceLateReads,
        scope: perceptionScope,
        store: repository.deviceActions(),
        perception: repository.perception(),
        devices: repository.pairedDevices().listDevices,
        ledger: repository.decisionLedger(),
        payloads,
        protector: recallProtector,
        delivery: deviceActionHub,
        configuration: () =>
          configuration.runPolicy?.perception ?? PERCEPTION_CONFIGURATION_DEFAULTS,
        timeZone: ownerTimeZone,
        now: () => clock.now(),
        authorization: productionDeviceActionAuthorization({ ownerScope, registry: toolActions }),
        openRequests: deviceLateReads.opening({
          requestOpen: async (input) => {
            await applePush?.requestOpen(input);
          },
        }),
        onReadFailed: (failure) =>
          writeServiceDiagnostic(errorOutput, { component: "agent-service", ...failure }),
      });
      const perceptionStore = repository.perception();
      const perceptionTools = new ProductionPerceptionTools({
        scope: perceptionScope,
        store: perceptionStore,
        devices: repository.pairedDevices().listDevices,
        ...deviceActions.tools,
        readText: async (contentRef) => {
          const payload = await payloads.get(contentRef);
          if (!payload || payload.contentType !== "text/plain") return undefined;
          return new TextDecoder("utf-8", { fatal: true }).decode(
            await recallProtector.unprotect({ ...perceptionScope, payload }),
          );
        },
        configuration: () =>
          configuration.runPolicy?.perception ?? PERCEPTION_CONFIGURATION_DEFAULTS,
        now: () => clock.now(),
        recordUse: (use) =>
          perceptionStore.recordUse({
            ...perceptionScope,
            ...use,
            usedAtMs: Date.parse(clock.now()),
          }),
        timeZone: ownerTimeZone,
      });
      const runSources = repository.runExecutionSource(
        configuration.ownerId,
        configuration.agentId,
      );
      const inboxRuns = new InboxRunRegistry();
      const inboxSearchTexts = new Map<string, string>();
      const mainMessageExists = async (threadId: string, messageId: string) =>
        (
          await requireValue(repository)
            .threadRepository()
            .readCommittedMessagesByIds({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              threadId: threadId as never,
              messageIds: [messageId as never],
            })
        ).length > 0;
      const reminderDueFormat = () =>
        new Intl.DateTimeFormat("zh-CN", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: ownerTimeZone.current(),
        });
      fileChangeNotes = new ProductionFileChangeNotes({
        scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
        store: repository.threadArtifacts(),
        threads: repository.threadRepository(),
        commands: new ThreadCommandService({
          repository: repository.threadRepository(),
          clock: { now: () => clock.now() },
          authority: () => activeAuthority.authorityFence(),
        }),
        payloads,
        protector,
        now: () => clock.now(),
      });
      reminderInbox = new ProductionReminderInbox({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        reminders: repository.memoryReminders(),
        reminderText: async (reminder) => {
          const [memory] = await requireValue(repository)
            .productMemoryState()
            .readMany({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              memoryIds: [reminder.memoryId],
            });
          if (!memory || memory.status !== "active") return undefined;
          const payload = await payloads.get(memory.contentRef);
          if (!payload || payload.contentType !== "text/plain") return undefined;
          const text = new TextDecoder()
            .decode(
              await recallProtector.unprotect({
                ownerId: configuration.ownerId,
                agentId: configuration.agentId,
                payload,
              }),
            )
            .replace(/\s+/gu, " ")
            .trim();
          return text.length > 0 ? text : undefined;
        },
        formatDue: (dueAt) => reminderDueFormat().format(new Date(dueAt)),
        messageExists: mainMessageExists,
        commands: new ThreadCommandService({
          repository: repository.threadRepository(),
          clock: { now: () => clock.now() },
          authority: () => activeAuthority.authorityFence(),
        }),
        ledger: repository.decisionLedger(),
        push: { enqueue: (input) => requireValue(repository).webPush().enqueue(input) },
        payloads,
        protector,
        clock: { now: () => clock.now() },
        onFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "reminder_inbox.failed",
            code: stableErrorCode(error),
          }),
      });
      const mainThreadOf = {
        read: () =>
          requireValue(repository)
            .threadRepository()
            .readMain(configuration.ownerId, configuration.agentId),
      };
      const pairedDevices = repository.pairedDevices();
      const deviceActionTools = deviceActions.tools;
      let mainConversationModel: string | undefined;
      const owed: ProductionOwed = new ProductionOwed({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        store: repository.owed(),
        abilities: new ProductionAbilities({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          store: repository.owed(),
          sources: [
            ...builtInAbilitySources({
              tools: () => tools.mainConversationTools(),
              skills: () => skills.book.usable(),
              devices: () => pairedDevices.listDevices(perceptionScope),
              deviceActions: () => deviceActionTools.actions(),
              offered: (device) => deviceActionTools.offered(device),
              mailAccounts: async () => (await proactive?.mailAccounts()) ?? [],
              ownMailbox: () =>
                ownMailbox && {
                  address: ownMailbox.address,
                  sends: configuration.runPolicy?.mailbox?.sendingService !== undefined,
                },
              settings: chatSettingsCatalog,
              commands: async () =>
                configuration.runPolicy?.coding ? (await sandboxCommandInventory()).available : [],
              networkDomains: () => workspaceNetwork?.allowedDomains ?? [],
              browserOnMac: () => macChrome?.connected() === true,
              model: () => mainConversationModel,
            }),
            appAbilitySource({
              connections: {
                list: async () => (await appConnections?.list()) ?? [],
                tools: async (name) => appConnections?.tools(name),
              },
              now: () => Date.parse(clock.now()),
              onToolsFailure: (error) =>
                writeServiceDiagnostic(errorOutput, {
                  component: "agent-service",
                  event: "abilities.app_tools_failed",
                  code: stableErrorCode(error),
                }),
            }),
          ],
          clock: { now: () => clock.now() },
          onSourceFailure: (source, error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "abilities.source_failed",
              source,
              code: stableErrorCode(error),
            }),
        }),
        payloads,
        protector,
        clock: { now: () => clock.now() },
        timeZone: ownerTimeZone,
        mainThread: mainThreadOf,
        onFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "owed.failed",
            code: stableErrorCode(error),
          }),
      });
      owedThings = owed;
      reviews = new ProductionReviews({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        store: {
          create: (input) => requireValue(repository).mainThreadReviews().create(input),
          listDue: (input) => requireValue(repository).mainThreadReviews().listDue(input),
          listOpen: (input) => requireValue(repository).mainThreadReviews().listOpen(input),
          readLapsed: (input) => requireValue(repository).mainThreadReviews().readLapsed(input),
          read: (input) => requireValue(repository).mainThreadReviews().read(input),
          change: (input) => requireValue(repository).mainThreadReviews().change(input),
        },
        payloads,
        protector,
        clock: { now: () => clock.now() },
        timeZone: ownerTimeZone,
        mainThread: mainThreadOf,
        rules: async () =>
          (await ownerRuleWriter.list())
            .filter((rule) => rule.status === "active")
            .map((rule) => rule.summary),
        owed,
        onFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "reviews.failed",
            code: stableErrorCode(error),
          }),
      });
      const missedRecords = new ProductionMissedRecords({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        store: {
          create: (input) => requireValue(repository).missedRecords().create(input),
          latest: (input) => requireValue(repository).missedRecords().latest(input),
        },
        mainThread: mainThreadOf,
        threads: repository.threadRepository(),
        memories: {
          byNumber: (input) => requireValue(repository).productMemoryState().byNumber(input),
        },
        payloads,
        protector,
        clock: { now: () => clock.now() },
        timeZone: ownerTimeZone,
      });
      const tellOwner = new ProductionTellOwner({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        registry: inboxRuns,
        commands: new ThreadCommandService({
          repository: repository.threadRepository(),
          clock: { now: () => clock.now() },
          authority: () => activeAuthority.authorityFence(),
        }),
        ledger: repository.decisionLedger(),
        proposals: new ProductionProposals({
          timeZone: ownerTimeZone,
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          state: repository,
          authority: () => invocationAuthority().lease,
          clock: { now: () => clock.now() },
        }),
        push: { enqueue: (input) => requireValue(repository).webPush().enqueue(input) },
        urgency: {
          recordUrgency: (input) => requireValue(repository).inbox().recordUrgency(input),
        },
        payloads,
        protector,
        clock: { now: () => clock.now() },
        owed,
        messageExists: mainMessageExists,
        answersInChatApp: async (runId) =>
          (await requireValue(repository).chatApps().appOfRun({
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            runId,
          })) !== null,
      });
      const subthreadStore = repository.subthreads();
      const threadTasks: ProductionThreadTasks = new ProductionThreadTasks({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        store: subthreadStore,
        payloads,
        protector,
        clock: { now: () => clock.now() },
        conversation: async (runId) => subthreads.conversation(runId),
      });
      const settingsTools = new ProductionSettingsTools({
        gateway: () => http?.ownerSettings,
        records: scopedSettingsChangeRecords({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          state: repository,
          authority: () => invocationAuthority().lease,
          now: () => clock.now(),
        }),
      });
      const accounts = new RunAccountReader({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        trace: repository.traceStore(),
        payloads,
        protector,
      });
      const untoldResults = new ProductionUntoldResults({
        runs: runSources,
        account: (runId) => accounts.read(runId),
        onFailure: (runId, error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "untold_results.failed",
            runId,
            code: stableErrorCode(error),
          }),
      });
      const steering = new ProductionOwnerSteering({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        threads: repository.threadRepository(),
        payloads,
        protector,
        readCarried: (input) =>
          requireValue(repository).threadRepository().readCarriedOwnerWords(input),
        skills: skills.tools,
      });
      const subthreadCommands = new ThreadCommandService({
        repository: repository.threadRepository(),
        clock: { now: () => clock.now() },
        authority: () => activeAuthority.authorityFence(),
      });
      const threadOfRun = async (runId: string) =>
        (await runSources.read(runId as never))?.threadId;
      const subthreads: ProductionSubthreads = new ProductionSubthreads({
        account: (runId) => accounts.read(runId as never),
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        mainThread: {
          read: () =>
            requireValue(repository)
              .threadRepository()
              .readMain(configuration.ownerId, configuration.agentId),
        },
        threads: repository.threadRepository(),
        commands: subthreadCommands,
        store: subthreadStore,
        tasks: threadTasks,
        externalContent,
        ownerWords: {
          passOn: (runId, words) => steering.passOn(runId, words),
          wakeRuns: () => runs?.loop.wakeup(),
        },
        threadOf: threadOfRun,
        payloads,
        protector,
        clock: { now: () => clock.now() },
        layers: async () => configuration.runPolicy?.inbox?.subthreadLayers,
        treeBudgetDollars: async () => configuration.runPolicy?.inbox?.subthreadTreeBudgetDollars,
        onOrphans: (threadIds) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "subthread_orphans.stopped",
            code: "SUBTHREAD_ORPHANS",
            count: threadIds.length,
          }),
        approvals: repository.authorizationStore(),
        traces: repository.traceStore(),
        ledger: repository.actionLedger(),
        toolActions,
        ...(configuration.runPolicy?.userComputers?.projectModelSocketPath
          ? { projects: repository.projects() }
          : {}),
        timeZone: ownerTimeZone,
        onTimerFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "subthread_timers.failed",
            code: stableErrorCode(error),
          }),
      });
      timerSubthreads = subthreads;
      const projectComputers = configuration.runPolicy?.userComputers;
      const projectParts = projectComputers?.projectModelSocketPath
        ? {
            computers: new UserComputerClient(projectComputers.socketPath),
            acceptance: new ProductionAcceptance({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              store: repository.acceptance(),
              payloads,
              protector,
              clock: { now: () => clock.now() },
            }),
          }
        : undefined;
      const projectGithub = projectParts
        ? await productionProjectGithub({
            configuration,
            store: repository.projectGithub(),
            payloads,
            protector,
            clock: { now: () => clock.now() },
            onFailure: (code, error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "project.github_failed",
                code: error === undefined ? code : stableErrorCode(error),
              }),
          })
        : undefined;
      const projectWork = projectParts
        ? new ProductionProjectWork({
            ...(projectGithub ? { github: projectGithub } : {}),
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            store: repository.projects(),
            desk: subthreads.projectDesk,
            acceptance: projectParts.acceptance,
            repository: new ProjectRepository({
              ownerId: configuration.ownerId,
              computers: projectParts.computers,
              now: () => clock.now(),
            }),
            ledger: repository.actionLedger(),
            payloads,
            protector,
            clock: { now: () => clock.now() },
            onFailure: (event, error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: `project.${event.toLowerCase()}`,
                code: stableErrorCode(error),
              }),
          })
        : undefined;
      if (projectWork) subthreads.attachProjects(projectWork);
      trials = new ProductionTrials({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        store: repository.trials(),
        subthreads,
        subthreadStore,
        commands: subthreadCommands,
        threadOf: threadOfRun,
        externalOrigins: async (threadId) =>
          (await externalContent.readThread(threadId)).map(({ origin }) => origin),
        payloads,
        protector,
        clock: { now: () => clock.now() },
        ...(computer?.files ? { files: computer.files.trials } : {}),
        onFailure: (step, error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "trial.failed",
            step,
            code: stableErrorCode(error),
          }),
      });
      void followOwnerTimeZone(
        ownerTimeZone,
        [() => reminderWriter.followOwnerTimeZone(), () => subthreads.followOwnerTimeZone()],
        (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "owner_time_zone.follow_failed",
            code: stableErrorCode(error),
          }),
      )();
      const appCode = configuredAppCode(configuration);
      const macChrome = configuration.runPolicy?.browser
        ? new MacChromeBridge({
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            now: () => clock.now(),
          })
        : undefined;
      const readLocale = async () =>
        (
          await requireValue(repository)
            .ownerPreferences()
            .read({ ownerId: configuration.ownerId, agentId: configuration.agentId })
        ).locale;
      const submissionCheck = productionSubmissionCheck(judge);
      const replaceBrowserCard = (replaced: ReplacedCard) =>
        replaceWaitingCard(
          {
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            approvals: requireValue(repository).authorizationStore(),
            sources: requireValue(repository).runExecutionSource(
              configuration.ownerId,
              configuration.agentId,
            ),
            clock,
            cancelRun: stopRun,
          },
          replaced,
        );
      const browser = createConfiguredBrowserTools(configuration, {
        replaceWaitingCard: replaceBrowserCard,
        ...(submissionCheck ? { submissionCheck } : {}),
        runFinished: async (runId) => {
          const stored = await requireValue(repository)
            .runLifecycle(configuration.ownerId, configuration.agentId, authority)
            .readRun(runId as RuntimeToolInvocation["runId"]);
          return !stored || ["completed", "failed", "cancelled"].includes(stored.run.status);
        },
        memory: new DurableBrowserMemory({
          configuration,
          state: repository,
          authority: () => invocationAuthority().lease,
          clock,
        }),
        ...(vault ? { vault: { scope: perceptionScope, service: vault } } : {}),
        ...(macChrome ? { macChrome } : {}),
        leftHandOvers: leftHandOvers({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          store: requireValue(repository).authorizationStore(),
        }),
        onTrouble: (trouble) =>
          writeServiceDiagnostic(errorOutput, { component: "agent-service", ...trouble }),
        now: () => Date.parse(clock.now()),
        screen: ownerScreens,
        timeZone: ownerTimeZone,
        acceptsImages: async (modelRef) => {
          const models = modelComposition?.composition.piModels;
          if (!models || modelRef.length === 0) return false;
          return (await models.resolve(modelRef)).model.input.includes("image");
        },
        readLocale,
      });
      await browser?.restore().catch(() => undefined);
      const computers = configuration.runPolicy?.userComputers;
      let online: ProductionOnlineWork | undefined;
      if (computers)
        new UserComputerClient(computers.socketPath).reviewEgress(
          configuration.ownerId,
          agreedOrReviewed(
            async (line, url) => (await online?.maySubmit(line, url)) === true,
            productionEgressReview(judge),
          ),
          egressReviewing.signal,
          ...(projectGithub ? [githubAccessOf(projectGithub)] : []),
        );
      const workspaceFiles =
        computer?.placeFile && fileReadServices.fileChanges
          ? new ProductionBrowserFiles({
              ownerId: configuration.ownerId,
              computer,
              fileChanges: fileReadServices.fileChanges,
              grant: configuredWorkspaceGrant(configuration, requireValue(repository), clock),
              inlineTokens: async (modelRef) => {
                const models = modelComposition?.composition.piModels;
                return chatFileInlineTokens(
                  models && modelRef.length > 0
                    ? (await models.resolve(modelRef)).model.contextWindow
                    : undefined,
                );
              },
              now: () => Date.parse(clock.now()),
            })
          : undefined;
      const onlineWork =
        projectParts && workspaceFiles
          ? new ProductionOnlineWork({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              store: repository.projects(),
              desk: subthreads.projectDesk,
              computers: projectParts.computers,
              files: new ProjectLineFiles({
                ownerId: configuration.ownerId,
                computers: projectParts.computers,
                now: () => clock.now(),
              }),
              workspace: onlineWorkspace({
                files: workspaceFiles,
                scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
                payloads,
                protector,
                now: () => clock.now(),
              }),
              artifacts: repository.threadArtifacts(),
              payloads,
              protector,
              clock: { now: () => clock.now() },
              onFailure: (event, error) =>
                writeServiceDiagnostic(errorOutput, {
                  component: "agent-service",
                  event: `online-computer.${event.toLowerCase()}`,
                  code: stableErrorCode(error),
                }),
            })
          : undefined;
      online = onlineWork;
      if (onlineWork) subthreads.attachProjects(onlineWork);
      const tools = new ProductionRuntimeTools({
        timeZone: ownerTimeZone,
        ...(browser ? { browser } : {}),
        outboundContent: productionOutboundContentGate({
          configuration,
          judge,
          source: runSources,
          threads: repository.threadRepository(),
          payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
          protector: recallProtector,
          readLocale,
        }),
        ...(workspaceFiles ? { workspaceFiles } : {}),
        ...(browser && workspaceFiles ? { browserFiles: workspaceFiles } : {}),
        markToolPlace: async (mark) => requireValue(runs).markToolPlace(mark),
        steering,
        memoryRecall,
        tellOwner,
        quietRun: (runId) => inboxRuns.quiet(runId),
        talkOnlyRun: (runId) => inboxRuns.talkOnly(runId),
        reviews: { schedule: reviews, missed: missedRecords },
        owed,
        subthreads,
        ...(projectWork ? { projects: projectWork } : {}),
        ...(onlineWork ? { online: onlineWork } : {}),
        ...(configuration.deadlines.approvalWaitMs
          ? { approvalWaitMs: configuration.deadlines.approvalWaitMs }
          : {}),
        threadTasks,
        mailRead: new ProductionMailRead(
          () => readEveryMailbox(proactive, ownMailbox),
          ownerTimeZone,
          async (runId, mailIds) => ownMailbox?.opened(runId, mailIds),
        ),
        mailSend: new ProductionMailSend(
          () => sendFromEveryMailbox(proactive, ownMailSending),
          productionMailAttachmentFiles({
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            artifacts: requireValue(repository).threadArtifacts(),
            payloads,
            protector,
          }),
          ownerAddresses,
        ),
        messageOptions,
        chatDeletionOffer: new ProductionChatDeletionOffer({
          configuration: { ownerId: configuration.ownerId, agentId: configuration.agentId },
          threads: repository.threadRepository(),
          store: chatDeletions,
          days: chatDays,
          buttons: messageOptions,
          timeZone: ownerTimeZone,
          clock,
        }),
        ...(conversationTools ? { conversations: conversationTools } : {}),
        memoryOpen,
        reminders: reminderTools,
        memoryWrite,
        ownerRules: ownerRuleTools,
        toolActions,
        ownerScope,
        ledger: repository.actionLedger(),
        externalContent,
        perception: perceptionTools,
        apps: new ProductionAppTools({
          connections: {
            list: async () => (await appConnections?.list()) ?? [],
            definition: async (name) => appConnections?.definition(name),
            tools: async (name) => appConnections?.tools(name),
            call: async (name, tool, input) => appConnections?.call(name, tool, input),
          },
          ...(appCode === undefined ? {} : { code: appCode }),
        }),
        skills: skills.tools,
        skillWriter: skills.writer,
        trials,
        vault: new ProductionVaultTools({
          scope: perceptionScope,
          list: (scope) => activeVault.listForModel(scope),
        }),
        settings: settingsTools,
        runSessionId: async (runId) => {
          const source = await runSources.read(runId);
          return source?.sourceType === "user_message" ? source.sessionId : undefined;
        },
        fileReadEnabled: configuration.runPolicy?.fileRead !== undefined,
        readOnlyRun: async (runId) => {
          const source = await runSources.read(runId);
          return source === undefined;
        },
        ...(configuration.runPolicy?.publicSearch
          ? { publicSearch: configuration.runPolicy.publicSearch }
          : {}),
        ...(configuration.runPolicy?.publicFetch
          ? { publicFetch: configuration.runPolicy.publicFetch }
          : {}),
        ...(configuration.runPolicy?.coding ? { coding: configuration.runPolicy.coding } : {}),
        ...(workspaceNetwork ? { codingNetwork: workspaceNetwork } : {}),
        backgroundCommands: backgroundCommandLimits(configuration.deadlines),
        fileRead: fileReadServices,
        ...(sandboxServices
          ? {
              sandbox: sandboxServices.runtime,
              completeSandboxToolResult: sandboxServices.completeToolResult,
              maximumResourceCeiling: sandboxServices.maximumResourceCeiling,
              managedTasks: sandboxServices.managedTasks,
              taskHandle: sandboxServices.taskHandle,
            }
          : {}),
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        capabilities,
        invocations: repository.capabilityInvocationReceiptPort(
          configuration.ownerId,
          configuration.agentId,
        ),
        transport: worker,
        parents: parentBindings.writer,
        peer: () => peerBinding,
        authority: invocationAuthority,
        assertAuthority: () => activeAuthority.assertActive(),
        assertRunActive: async (runId) => {
          await activeAuthority.assertActive();
          const run = await activeRepository
            .runLifecycle(configuration.ownerId, configuration.agentId, authority)
            .readRun(runId);
          if (!run || !["accepted", "building_context", "running"].includes(run.run.status))
            throw new Error("RUN_NOT_ACTIVE");
        },
        results: repository.capabilityInvocationResultPort(
          configuration.ownerId,
          configuration.agentId,
        ),
        artifacts,
        payloads,
        protector,
        ceiling: {
          maxWallTimeMs: configuration.deadlines.workerRequestMs,
          maxCpuTimeMs: configuration.deadlines.workerRequestMs,
          maxMemoryBytes: SANDBOX_TOOL_MEMORY_LIMIT_BYTES,
          maxOutputBytes: MAXIMUM_PAYLOAD_BYTES,
          maxProgressEvents: 100,
        },
        clock,
        ids,
      });
      const admission: ModelInvocationAdmissionResolver = (scope) => runs?.admission(scope);
      const memory = createProductionRunMemory({
        configuration,
        memory: durableMemory,
        projection: memoryComposition,
        budget: repository.modelBudgetPort(
          configuration.ownerId,
          configuration.agentId,
          authority,
          authorityLease,
        ),
        assertActive: () => activeAuthority.assertActive(),
        now: () => clock.now(),
        payloads,
        admission,
        diagnostic: (event) => writeServiceDiagnostic(errorOutput, event),
      });
      governedMemory = memory;
      const episodePayloads = repository.payloadStore(configuration.ownerId, configuration.agentId);
      const episodeProtector = protector;
      if (episodeProtector) {
        approvalThreadTitle = classifiedThreadTitleReader({
          configuration,
          threads: repository.threadRepository(),
          payloads: episodePayloads,
          protector: episodeProtector,
        });
      }
      const memoryEpisodes =
        memoryComposition && episodeProtector
          ? new MemoryEpisodeService({
              store: repository.memoryEpisodes(),
              threads: repository.threadRepository(),
              readText: async ({ ownerId, agentId, ref }) => {
                const payload = await episodePayloads.get(ref);
                if (!payload || payload.contentType !== "text/plain") return undefined;
                return new TextDecoder("utf-8", { fatal: true }).decode(
                  await episodeProtector.unprotect({
                    ownerId,
                    agentId,
                    payload,
                  }),
                );
              },
              storeText: (input) =>
                putPayloadOnce(episodePayloads, input.ref, () =>
                  episodeProtector.protect({
                    ownerId: input.ownerId,
                    agentId: input.agentId,
                    ref: input.ref,
                    contentType: "text/plain",
                    dataClassification: input.dataClassification,
                    plaintext: new TextEncoder().encode(input.text),
                    createdAt: input.createdAt,
                  }),
                ),
              embedder: memoryComposition.projection.embedder,
              timeZone: ownerTimeZone,
              now: () => clock.now(),
            })
          : undefined;
      const backgroundEmbed = <T>(
        dataClassification: RuntimeRequest["dataClassification"],
        operation: () => Promise<T>,
      ) =>
        memory.embedForMaintenance(
          {
            deadlineAt: new Date(
              Date.parse(clock.now()) + configuration.deadlines.providerRequestMs,
            ).toISOString(),
            dataClassification,
          },
          operation,
        );
      memoryBackgroundEmbed = backgroundEmbed;
      const memoryPayloads = repository.payloadStore(configuration.ownerId, configuration.agentId);
      const memoryProjection = memoryComposition.projection;
      runMemoryEpisodes = memoryEpisodes;
      const localEmbedding = memoryComposition.localRuntime;
      const catchUpLocalVectors = async () => {
        await requeueStaleMemoryVectors();
        const maintenanceWithin = <T>(
          dataClassification: RuntimeRequest["dataClassification"],
          operation: () => Promise<T>,
        ) =>
          memory.embedForMaintenance(
            {
              deadlineAt: new Date(
                Date.parse(clock.now()) + configuration.deadlines.providerRequestMs,
              ).toISOString(),
              dataClassification,
            },
            operation,
          );
        if (conversationTurns) {
          for (;;) {
            const embedded = await conversationTurns.backfillEmbeddings({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              limit: 100,
              within: maintenanceWithin,
            });
            if (embedded === 0) break;
          }
        }
        if (!memoryEpisodes) return;
        for (;;) {
          const embedded = await memoryEpisodes.backfillEmbeddings({
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            limit: 100,
            within: ({ dataClassification }, operation) =>
              memory.embedForMaintenance(
                {
                  deadlineAt: new Date(
                    Date.parse(clock.now()) + configuration.deadlines.providerRequestMs,
                  ).toISOString(),
                  dataClassification,
                },
                operation,
              ),
          });
          if (embedded === 0) break;
        }
      };
      const catchUp = createLocalVectorCatchUp({
        run: catchUpLocalVectors,
        failed: (error, retryInMs) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "memory.embedding_catch_up_failed",
            code: stableErrorCode(error),
            retryInMs: String(retryInMs),
          }),
      });
      localEmbedding.observe((state, reasonCode) => {
        const ready = state === "ready";
        health?.observe({
          name: "memory-embedding",
          required: false,
          status: ready ? "healthy" : "unavailable",
          reasonCode: ready ? null : (reasonCode ?? `EMBEDDING_LOCAL_${state.toUpperCase()}`),
        });
        writeServiceDiagnostic(output, {
          component: "agent-service",
          event: "memory.embedding_local_state",
          state,
          ...(reasonCode === null ? {} : { code: reasonCode }),
        });
        catchUp.observe(ready);
      });
      void localEmbedding.start();
      const proactiveConfiguration = configuration.runPolicy?.proactive;
      const proactiveGmail = proactiveConfiguration?.gmail;
      const proactiveSecret = proactiveGmail
        ? configuration.secretReferences.find(
            ({ ref, purpose }) =>
              ref === proactiveGmail.clientSecretRef &&
              purpose === GOOGLE_OAUTH_CLIENT_SECRET_PURPOSE,
          )
        : undefined;
      const proactiveDescriptor = proactiveConfiguration
        ? modelComposition.descriptors.generation.find(
            ({ ref }) => ref === proactiveConfiguration.modelRef,
          )
        : undefined;
      const proactiveScope = {
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
      };
      const proactiveStore =
        proactiveConfiguration && proactiveSecret && proactiveDescriptor
          ? repository.proactive()
          : undefined;
      const proactiveSeal =
        proactiveStore && protector
          ? createProactiveSeal({
              payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
              protector,
              ids,
            })
          : undefined;
      const mailboxConfiguration = configuration.runPolicy?.mailbox;
      if (mailboxConfiguration && protector) {
        const mailboxFailed = (step: string, error: unknown) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "own_mailbox.failed",
            step,
            code: stableErrorCode(error),
          });
        try {
          const mailbox = new ProductionOwnMailbox({
            scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
            address: mailboxConfiguration,
            store: repository.ownMailbox(),
            payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
            protector,
            clock,
            newId: () => randomUUID(),
            randomName: () => `h${randomBytes(6).toString("hex")}`,
            timeZone: ownerTimeZone,
            ownerAddresses,
            placeFiles: ownMailFilePlacer({
              ownerId: configuration.ownerId,
              computer,
              grant: configuredWorkspaceGrant(configuration, repository, clock),
              inlineTokens: chatFileInlineTokens(
                primaryModel && "contextWindow" in primaryModel
                  ? primaryModel.contextWindow
                  : undefined,
              ),
              now: () => new Date(clock.now()),
              onFailure: (error) => mailboxFailed("place_file", error),
            }),
            onFailure: mailboxFailed,
            retired: await retiredMailAddresses(configuration.stateRoot),
          });
          await mailbox.prepare();
          ownMailbox = mailbox;
          const mailScope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
          const preferences = repository.ownerPreferences();
          let oracle: Promise<OracleMail> | undefined;
          ownMailSending = new ProductionOwnMailSending({
            scope: mailScope,
            name: OWN_MAIL_NAME,
            mailbox,
            allowance: new MailAllowance({
              store: repository.mailAllowance(),
              clock,
              readFreeMails: createOracleMailPrice().freeMails,
            }),
            service:
              mailboxConfiguration.sendingService === "oracle"
                ? () => {
                    const connecting = oracle ?? connectOracleCloud().then(createOracleMail);
                    oracle = connecting;
                    connecting.catch(() => {
                      if (oracle === connecting) oracle = undefined;
                    });
                    return connecting;
                  }
                : undefined,
            ownerName: async () => (await preferences.read(mailScope)).name,
            clock,
            newId: () => randomUUID(),
            onFailure: mailboxFailed,
          });
        } catch (error) {
          mailboxFailed("prepare", error);
        }
      }
      const appConnectionConfigurations = configuration.runPolicy?.appConnections ?? [];
      if (protector) {
        const definitions = [];
        for (const entry of appConnectionConfigurations) {
          const secret =
            entry.clientSecretRef === undefined
              ? undefined
              : configuration.secretReferences.find(
                  ({ ref, purpose }) =>
                    ref === entry.clientSecretRef &&
                    purpose === APP_CONNECTION_CLIENT_SECRET_PURPOSE,
                );
          if (entry.clientSecretRef !== undefined && !secret) continue;
          definitions.push({
            name: entry.name,
            title: entry.title,
            serverUrl: entry.serverUrl,
            ...(entry.clientId === undefined ? {} : { clientId: entry.clientId }),
            ...(secret === undefined
              ? {}
              : {
                  clientSecret: await hostModelSources(configuration).provider.resolve(
                    secret.ref,
                    secret.version,
                  ),
                }),
            trustsReadOnlyLabels: entry.trustsReadOnlyLabels,
          });
        }
        appConnections = new ProductionAppConnections({
          scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
          store: repository.appConnections(),
          pending: repository.pendingAuthorizations(),
          seal: createProactiveSeal({
            payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
            protector,
            ids,
          }),
          definitions,
          publicOrigin: configuration.publicOrigin,
          now: () => clock.now(),
          onFailure: (failure) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "connection.failed",
              app: failure.app ?? "unknown",
              reason: failure.reason,
            }),
        });
        await appConnections.restore();
      }
      memoryImportDuplicates = productionImportDuplicateChecker(
        configuration,
        judge,
        (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "memory.import_duplicates_failed",
            code: importDuplicateFailureCode(error),
          }),
        () => clock.now(),
      );
      const classifierModels = modelComposition;
      if (proactiveConfiguration && proactiveDescriptor && classifierModels)
        backgroundModel = new BudgetedModel({
          model: createRealEvalModel({
            modelRef: proactiveConfiguration.modelRef,
            invoker: (maxOutputTokens) =>
              classifierModels.composition.proactiveModel(proactiveConfiguration.modelRef, {
                maxOutputTokens,
                requestTimeoutMs: proactiveConfiguration.perCheckMs,
                purpose: "memory-capture",
              }),
            cost: proactiveDescriptor.cost,
            requestTimeoutMs: proactiveConfiguration.perCheckMs,
            now: () => clock.now(),
          }),
          dailyLimitMicros: proactiveConfiguration.dailyCostMicros,
          timeZone: ownerTimeZone,
          now: () => clock.now(),
        });
      if (backgroundModel)
        memoryClassifier = new ProductionMemoryClassifier({
          model: backgroundModel,
          batchCharacters: MEMORY_CLASSIFICATION_BATCH_CHARACTERS,
          outputTokensPerItem: MEMORY_CLASSIFICATION_OUTPUT_TOKENS_PER_ITEM,
          newId: () => ids.next("memory-classify"),
          onFailure: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "memory.classify_failed",
              code: memoryClassificationFailureCode(error),
            }),
        });
      if (
        proactiveConfiguration &&
        proactiveSecret &&
        proactiveDescriptor &&
        proactiveStore &&
        proactiveSeal
      ) {
        const oauth = createGoogleOAuth({
          clientId: proactiveConfiguration.gmail.clientId,
          clientSecret: await hostModelSources(configuration).provider.resolve(
            proactiveSecret.ref,
            proactiveSecret.version,
          ),
          redirectUri: proactiveRedirectUri(configuration.publicOrigin),
        });
        const reviewPayloads = repository.payloadStore(
          configuration.ownerId,
          configuration.agentId,
        );
        const proactiveMemoryState = repository.productMemoryState();
        const readReviewText = async (ref: string) => {
          const payload = await reviewPayloads.get(ref);
          if (!payload || payload.contentType !== "text/plain" || !protector) return undefined;
          return new TextDecoder("utf-8", { fatal: true }).decode(
            await protector.unprotect({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              payload,
            }),
          );
        };
        const checkupScope = {
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
        };
        const checkupJobs = repository.memoryProjectionJobs();
        const checkupBook = repository.memoryBook();
        const checkupBasis = repository.memoryBasis();
        const checkup = durableMemory
          ? new MemoryCheckupService({
              scope: checkupScope,
              store: repository.memoryCheckup(),
              state: proactiveMemoryState,
              memory: durableMemory,
              generationFor: async (memoryId) => {
                return (
                  (await checkupJobs.listByMemory(memoryId)).at(-1)?.generationId ??
                  (await checkupBook.directGeneration(checkupScope))
                );
              },
              sourceMessageIds: (records) =>
                findSourceMessageIds(checkupBook, checkupScope, records),
              pairs: async () =>
                (await checkupBasis.listHeldPairs(checkupScope)).map(
                  ([memoryId, relatedMemoryId]) => ({ memoryId, relatedMemoryId }),
                ),
              unusedDays: proactiveConfiguration.reviewMemoryUnusedDays,
              lowConfidenceThreshold: (category) => autoCommitThreshold(category),
              capacity: () =>
                reviewCapacity(
                  proactiveConfiguration.reviewBudgetSeconds,
                  proactiveConfiguration.reviewSecondsPerItem,
                ),
              timeZone: ownerTimeZone,
              now: () => clock.now(),
              id: () => ids.next("memory-checkup"),
            })
          : undefined;
        proactive = new ProductionProactive({
          ...(checkup ? { checkup } : {}),
          onLimit: (hit) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "proactive.source_limit_reached",
              ...hit,
            }),
          scope: proactiveScope,
          configuration: proactiveConfiguration,
          timeZone: ownerTimeZone,
          store: proactiveStore,
          ownerRules: repository.ownerRules(),
          seal: proactiveSeal,
          pending: repository.pendingAuthorizations(),
          oauth,
          reader: createGmailReader({ oauth }),
          sender: createGmailSender({ oauth }),
          readAccount: (accessToken) => readGmailAccount({ accessToken }),
          ledger: repository.decisionLedger(),
          readMemoryText: readReviewText,
          readMemory: async (memoryId) => {
            const record = await proactiveMemoryState.read(memoryId as ProductMemoryRecord["id"]);
            if (
              !record ||
              record.ownerId !== configuration.ownerId ||
              record.agentId !== configuration.agentId ||
              record.status === "deleted_verified" ||
              record.status === "deletion_pending"
            )
              return undefined;
            if (!reviewMemoryVisible(record.dataClassification)) return { text: "", hidden: true };
            const text = await readReviewText(record.contentRef);
            return text === undefined
              ? undefined
              : { text, hidden: false, dataClassification: record.dataClassification };
          },
          model: modelComposition.composition.proactiveModel(proactiveConfiguration.modelRef, {
            maxOutputTokens: PROACTIVE_MAX_OUTPUT_TOKENS,
            requestTimeoutMs: proactiveConfiguration.perCheckMs,
          }),
          estimateCostMicros: proactiveCostEstimator(
            proactiveDescriptor.cost,
            PROACTIVE_MAX_OUTPUT_TOKENS,
          ),
          readMemoryClassification: async (ref) => {
            const payload = await reviewPayloads.get(ref).catch(() => undefined);
            return payload ? storedClassification(payload.dataClassification) : undefined;
          },
          prereview: {
            store: repository.reviewPrereview(),
            model: modelComposition.composition.proactiveModel(proactiveConfiguration.modelRef, {
              maxOutputTokens: PREREVIEW_MAX_OUTPUT_TOKENS,
              requestTimeoutMs: proactiveConfiguration.reviewPrereview.requestTimeoutMs,
              purpose: "review-prereview",
            }),
            digest: (text) => createHash("sha256").update(text, "utf8").digest("hex"),
            estimateCostMicros: proactiveCostEstimator(
              proactiveDescriptor.cost,
              PREREVIEW_MAX_OUTPUT_TOKENS,
            ),
          },
          ruleReview: ((service, reviews) => ({
            run: async () => {
              await expandMemoryReviews(reviews, proactiveScope, () => clock.now());
              return service.run();
            },
          }))(
            new RuleReviewService({
              scope: proactiveScope,
              clock,
              store: repository.ruleReviews(),
              memories: proactiveMemoryState,
              readMemoryText: async (record) => {
                const text = await readReviewText(record.contentRef);
                if (text === undefined) throw new Error("RULE_REVIEW_MEMORY_UNREADABLE");
                return text;
              },
              model: modelComposition.composition.proactiveModel(proactiveConfiguration.modelRef, {
                maxOutputTokens: RULE_REVIEW_MAX_OUTPUT_TOKENS,
                requestTimeoutMs: proactiveConfiguration.perCheckMs,
                purpose: "rule-review",
              }),
              nextInvocationId: () => ids.next("rule-review"),
            }),
            repository.memoryReviews(),
          ),
          onRuleReview: (reports) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "rule.reviewed",
              reviewed: reports.length,
              suspended: reports.filter(({ outcome }) => outcome === "suspended").length,
              cleared: reports.filter(({ outcome }) => outcome === "cleared").length,
            }),
          onPrereview: (result) => {
            if (
              result.attempted > 0 ||
              result.failures.length > 0 ||
              result.skippedClassification > 0
            )
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "proactive.prereviewed",
                skippedClassification: result.skippedClassification,
                attempted: result.attempted,
                recorded: result.recorded,
                failed: result.failures.length,
                stoppedBy: result.stoppedBy,
                ...(result.failures[0] ? { code: result.failures[0].slice(0, 120) } : {}),
              });
          },
          clock,
          ids,
          onDecision: (decision) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "proactive.checked",
              verdict: decision.verdict,
              code: decision.reasonCode,
              fetched: decision.counts.fetched,
              pushed: decision.counts.pushed,
              costMicros: decision.costMicros,
            }),
          onFailure: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "proactive.failed",
              code: stableErrorCode(error),
            }),
          onAuthorizationFailed: (reason) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "proactive.authorization_failed",
              reason,
            }),
          onReadFailed: ({ source, operation, attempts, error }) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "proactive.read_failed",
              source,
              operation,
              attempts,
              code: stableErrorCode(error),
            }),
        });
        await proactive.restore();
      }
      const realEvalConfiguration = configuration.runPolicy?.realEval;
      const realEvalDescriptor = realEvalConfiguration
        ? modelComposition.descriptors.generation.find(
            ({ ref }) => ref === realEvalConfiguration.modelRef,
          )
        : undefined;
      if (realEvalConfiguration && realEvalConfiguration.mode !== "off") {
        if (!realEvalDescriptor || !protector || !durableMemory)
          throw new Error("REAL_EVAL_RUNTIME_UNAVAILABLE");
        const realEvalProtector = protector;
        const realEvalRepository = repository;
        const realEvalModels = modelComposition;
        const realEvalPayloads = repository.payloadStore(
          configuration.ownerId,
          configuration.agentId,
        );
        realEval = createProductionRealEval({
          configuration: realEvalConfiguration,
          scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
          memoryLimit: configuration.runPolicy?.memoryLimit ?? 1,
          recallEstimateMicros: configuration.modelDescriptors.some(
            ({ role }) => role === "embedding",
          )
            ? embeddingAdmissionDescriptor(configuration).estimatedCostMicros
            : 0,
          store: repository.realEval(),
          state: repository.productMemoryState(),
          payloads: realEvalPayloads,
          protector: realEvalProtector,
          memory: durableMemory,
          embed: memory.embedForMailCheck,
          profile: (keep) =>
            new OwnerProfileService({
              state: realEvalRepository.productMemoryState(),
              pins: realEvalRepository.memoryBook(),
              readText: async (record) => {
                const payload = await realEvalPayloads.get(record.contentRef);
                if (!payload || payload.contentType !== "text/plain") return undefined;
                try {
                  return new TextDecoder("utf-8", { fatal: true }).decode(
                    await realEvalProtector.unprotect({
                      ownerId: configuration.ownerId,
                      agentId: configuration.agentId,
                      payload,
                    }),
                  );
                } catch {
                  return undefined;
                }
              },
              storeText: async ({ ref, text }) => keep(ref, text),
              digest: (text) => createHash("sha256").update(text).digest("hex"),
              timeZone: ownerTimeZone,
            }),
          model: createRealEvalModel({
            modelRef: realEvalConfiguration.modelRef,
            invoker: (maxOutputTokens) =>
              realEvalModels.composition.proactiveModel(realEvalConfiguration.modelRef, {
                maxOutputTokens,
                requestTimeoutMs: realEvalConfiguration.requestTimeoutMs,
                purpose: "other",
              }),
            cost: realEvalDescriptor.cost,
            requestTimeoutMs: realEvalConfiguration.requestTimeoutMs,
            now: () => clock.now(),
          }),
          ledger: realEvalRepository.decisionLedger(),
          sampleDirectory: path.join(configuration.stateRoot, "real-eval"),
          now: () => clock.now(),
          newId: () => ids.next("real-eval"),
          onRun: (report, trigger) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "real-eval.completed",
              trigger,
              outcome: report.outcome,
              costMicros: report.costMicros,
            }),
          onFailure: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "real-eval.failed",
              code: stableErrorCode(error),
            }),
        });
      } else
        realEval = new RealEvalSampleExpiry({
          directory: path.join(configuration.stateRoot, "real-eval"),
          now: () => clock.now(),
          onFailure: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "real-eval.failed",
              code: stableErrorCode(error),
            }),
        });
      if (proactiveConfiguration && proactiveDescriptor && protector && durableMemory) {
        const extractionScope = {
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
        };
        const extractionPayloads = repository.payloadStore(
          configuration.ownerId,
          configuration.agentId,
        );
        const extractionModels = modelComposition;
        const extractionModelRef = proactiveConfiguration.modelRef;
        const extractionConfiguration = () =>
          configuration.runPolicy?.perception ?? PERCEPTION_CONFIGURATION_DEFAULTS;
        let extractionEgress: ReturnType<typeof createProductionModelEgress> | undefined;
        const episodeInbox = new ProductionPerceptionInbox({
          scope: extractionScope,
          store: repository.perception(),
          timeZone: ownerTimeZone,
          clock: { now: () => clock.now() },
        });
        perceptionInbox = episodeInbox;
        perceptionExtraction = new ProductionPerceptionExtraction({
          scope: extractionScope,
          store: repository.perception(),
          onEpisode: (input) => episodeInbox.episode(input),
          model: createRealEvalModel({
            modelRef: extractionModelRef,
            invoker: (maxOutputTokens) =>
              extractionModels.composition.proactiveModel(extractionModelRef, {
                maxOutputTokens,
                requestTimeoutMs: extractionConfiguration().extractRequestTimeoutSeconds * 1000,
                purpose: "other",
              }),
            cost: proactiveDescriptor.cost,
            requestTimeoutMs: extractionConfiguration().extractRequestTimeoutSeconds * 1000,
            now: () => clock.now(),
          }),
          memory: durableMemory,
          memories: repository.productMemoryState(),
          book: repository.memoryBook(),
          reminders: new ProductionReminderWriter({
            configuration,
            memory: durableMemory,
            state: repository.productMemoryState(),
            book: repository.memoryBook(),
            reminders: repository.memoryReminders(),
            payloads: extractionPayloads,
            protector,
            clock: { now: () => clock.now() },
            timeZone: ownerTimeZone,
          }),
          payloads: extractionPayloads,
          protector,
          tag: async () => {
            extractionEgress ??= createProductionModelEgress(
              configuration,
              hostModelSources(configuration),
            );
            return extractionEgress.externalTag();
          },
          configuration: extractionConfiguration,
          deviceConfiguration: () =>
            configuration.runPolicy?.device ?? {
              ...DEVICE_CONFIGURATION_DEFAULTS,
              limits: defaultDeviceHardLimits(),
            },
          timeZone: ownerTimeZone,
          clock: { now: () => clock.now() },
          onReport: (report) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "perception.extracted",
              ...report,
            }),
          onFailure: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "perception.extract_failed",
              code: stableErrorCode(error),
            }),
        });
      }
      const mcpSyncStore = repository.mcpMemorySync();
      const externalProposals = new ProductionMcpMemoryWriter({
        configuration,
        memory: durableMemory,
        state: repository.productMemoryState(),
        book: repository.memoryBook(),
        ledger: repository.decisionLedger(),
        proposals: repository.externalMemoryProposals(),
        replaced: (proposalId) =>
          mcpSyncStore.replacedMemory({
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            proposalId,
          }),
        payloads,
        protector: recallProtector,
        clock: { now: () => clock.now() },
      });
      const mcpSync = new ProductionMcpSync({
        configuration,
        store: mcpSyncStore,
        payloads,
        protector: recallProtector,
        clock: { now: () => clock.now() },
        timeZone: ownerTimeZone,
      });
      {
        const mcpScope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
        const mcpFailure = (event: string) => (error: unknown) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event,
            code: stableErrorCode(error),
          });
        mcpAuthorization = new ProductionMcpAuthorization({
          scope: mcpScope,
          clock,
          publicOrigin: configuration.publicOrigin,
          resourcePath: MCP_READ_PATH,
          store: repository.mcpOAuth(),
          connections: repository.mcpConnections(),
          metadata: new McpClientMetadataCache({
            fetch: nodeClientMetadataFetch,
            now: () => Date.parse(clock.now()),
            ownOrigin: configuration.publicOrigin,
            acceptRedirect: acceptableRedirectUri,
          }),
          notify: async (grant) => {
            await applePush?.requestMcpGrant(grant);
          },
          onFailure: mcpFailure("mcp-authorization.failed"),
        });
        const settingsStore = repository.proactive();
        const ownerRuleStore = repository.ownerRules();
        const profileState = repository.productMemoryState();
        const profilePins = repository.memoryBook();
        mcpRead = new ProductionMcpRead({
          scope: {
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
          },
          clock,
          tokens: mcpAuthorization,
          write: {
            proposals: externalProposals,
            sync: mcpSync,
            rules: new ProductionMcpRuleWriter({
              configuration,
              rules: ownerRuleWriter,
              payloads,
              protector: recallProtector,
              clock: { now: () => clock.now() },
              onFailure: (error) =>
                writeServiceDiagnostic(errorOutput, {
                  component: "agent-service",
                  event: "mcp-rule.marker-failed",
                  code: stableErrorCode(error),
                }),
            }),
          },
          timeZone: ownerTimeZone,
          connections: repository.mcpConnections(),
          requestTimeoutMs: configuration.deadlines.providerRequestMs,
          sources: {
            recall: (args, within, ceiling) => memoryRecall.recallOutsideRun(args, within, ceiling),
            embedOutsideRun: (context, operation) =>
              memory.embedForExternalRead(context, operation),
            reminders: (windowMs, ceiling) => reminderWriter.list(windowMs, ceiling),
            settings: () =>
              settingsStore.readSettings({
                ownerId: configuration.ownerId,
                agentId: configuration.agentId,
              }),
            profile: (maxClassification) =>
              new OwnerProfileService({
                state: profileState,
                pins: profilePins,
                readText: async (record) => {
                  const payload = await payloads.get(record.contentRef);
                  if (!payload || payload.contentType !== "text/plain") return undefined;
                  try {
                    return new TextDecoder("utf-8", { fatal: true }).decode(
                      await recallProtector.unprotect({
                        ownerId: configuration.ownerId,
                        agentId: configuration.agentId,
                        payload,
                      }),
                    );
                  } catch {
                    return undefined;
                  }
                },
                storeText: async () => undefined,
                digest: (text) => createHash("sha256").update(text).digest("hex"),
                timeZone: ownerTimeZone,
              }).outline({
                ownerId: configuration.ownerId,
                agentId: configuration.agentId,
                maxClassification,
                now: clock.now(),
              }),
            ownerRules: () =>
              ownerRuleStore.list({
                ownerId: configuration.ownerId,
                agentId: configuration.agentId,
                includeRetired: false,
              }),
            memoryClassifications: async (memoryIds) =>
              new Map(
                (
                  await profileState.readMany({
                    ownerId: configuration.ownerId,
                    agentId: configuration.agentId,
                    memoryIds: memoryIds as Parameters<
                      typeof profileState.readMany
                    >[0]["memoryIds"],
                  })
                ).map((record) => [record.id as string, record.dataClassification]),
              ),
            ...(memoryEpisodes
              ? {
                  summaries: async ({
                    days,
                    limit,
                    maxClassification,
                  }: {
                    days: number;
                    limit: number;
                    maxClassification?: DataClassification;
                  }) => {
                    const found = await memoryEpisodes.recent({
                      ownerId: configuration.ownerId,
                      agentId: configuration.agentId,
                      days,
                      limit,
                      allowedClassifications: modelVisibleClassifications().filter(
                        (classification) =>
                          maxClassification === undefined ||
                          classificationRank(classification) <=
                            classificationRank(maxClassification),
                      ),
                    });
                    return {
                      partial: found.partial,
                      summaries: found.summaries.map(({ episode, text }) => ({
                        id: episode.id,
                        day: episode.day,
                        text,
                      })),
                    };
                  },
                }
              : {}),
          },
          ledger: repository.decisionLedger(),
          onFailure: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "mcp-read.failed",
              code: stableErrorCode(error),
            }),
          onSummariesFailed: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "mcp-read.summaries-failed",
              code: stableErrorCode(error),
            }),
        });
      }
      if (configuration.runPolicy?.applePush && episodeProtector) {
        const pushRepository = repository;
        const messageUrgency = async (messageId: string) =>
          (
            await pushRepository.inbox().readUrgency({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              messageIds: [messageId],
            })
          )[messageId];
        const pushSources = hostModelSources(configuration);
        const readPlain = async (ref: string) => {
          const payload = await memoryPayloads.get(ref);
          if (!payload || payload.contentType !== "text/plain") return undefined;
          return new TextDecoder("utf-8", { fatal: true }).decode(
            await episodeProtector.unprotect({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              payload,
            }),
          );
        };
        const threadTitle = async (threadId: string) => {
          const thread = await pushRepository
            .threadRepository()
            .read(
              configuration.ownerId,
              configuration.agentId,
              threadId as Parameters<ReturnType<typeof pushRepository.threadRepository>["read"]>[2],
            );
          if (!thread || thread.status !== "active") return null;
          const title = thread.titleRef ? await readPlain(thread.titleRef) : undefined;
          return { title: title?.trim() || null };
        };
        const applePushConfiguration = configuration.runPolicy?.applePush;
        const applePushSecret = applePushConfiguration
          ? configuration.secretReferences.find(
              ({ ref, purpose }) =>
                ref === applePushConfiguration.secretRef && purpose === APPLE_PUSH_SECRET_PURPOSE,
            )
          : undefined;
        if (applePushConfiguration && applePushSecret) {
          applePushSender = createApplePushSender({
            teamId: applePushConfiguration.teamId,
            keyId: applePushConfiguration.keyId,
            signingKey:
              process.platform === "darwin"
                ? await pushSources.keys.resolve(applePushSecret.ref, applePushSecret.version)
                : await readRestrictedPrivateKeyPem(
                    path.join(configuration.stateRoot, "secrets"),
                    applePushSecret.ref,
                    applePushSecret.version,
                  ),
            requestTimeoutSeconds: applePushConfiguration.requestTimeoutSeconds,
          });
          applePush = new ProductionApplePush({
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            messageUrgency,
            store: pushRepository.applePush(),
            sender: applePushSender,
            configuration: () => applePushConfiguration,
            threadTitle,
            backgroundWork: async () => {
              if (!timerSubthreads) return { matters: [] };
              return timerSubthreads.backgroundWork();
            },
            publicOrigin: configuration.publicOrigin,
            now: () => clock.now(),
            onDelivery: (outcome) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "apple-push.delivery",
                pushType: outcome.pushType,
                outcome: outcome.kind,
                ...(outcome.code ? { code: outcome.code } : {}),
              }),
            onFailure: (error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "apple-push.failed",
                code: stableErrorCode(error),
              }),
          });
        }
        webPush = new ProductionWebPush({
          placement: macPlacement,
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          messageUrgency,
          store: pushRepository.webPush(),
          presence: webPushPresence,
          readLocale: async () =>
            (
              await pushRepository.ownerPreferences().read({
                ownerId: configuration.ownerId,
                agentId: configuration.agentId,
              })
            ).locale,
          reminders: pushRepository.memoryReminders(),
          ...(reminderInbox ? { remindersViaInbox: true } : {}),
          memories: pushRepository.productMemoryState(),
          readMemoryText: (record) => readPlain(record.contentRef),
          listApprovals: () =>
            pushRepository
              .authorizationStore()
              .listApprovals(configuration.ownerId, configuration.agentId, {
                status: "pending",
              }),
          awaitingCount: async () => http?.home.awaitingCount(),
          ...(proactive && proactiveStore && proactiveSeal
            ? {
                proactive: createProactivePushSource({
                  scope: proactiveScope,
                  store: proactiveStore,
                  seal: proactiveSeal,
                }),
              }
            : {}),
          runThread: async (runId) =>
            (
              await pushRepository
                .runLifecycle(configuration.ownerId, configuration.agentId, authority)
                .readRun(
                  runId as Parameters<ReturnType<typeof pushRepository.runLifecycle>["readRun"]>[0],
                )
            )?.run.threadId ?? null,
          threadTitle,
          readMessage: async (threadId, messageId) => {
            const [message] = await pushRepository.threadRepository().readCommittedMessagesByIds({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              threadId: threadId as Parameters<
                ReturnType<typeof pushRepository.threadRepository>["read"]
              >[2],
              messageIds: [
                messageId as Parameters<
                  ReturnType<typeof pushRepository.threadRepository>["readCommittedMessagesByIds"]
                >[0]["messageIds"][number],
              ],
            });
            return message?.role === "agent"
              ? {
                  dataClassification: message.dataClassification,
                  ...(message.internal === true ? { internal: true as const } : {}),
                  readText: () => readPlain(message.contentRef),
                }
              : undefined;
          },
          ...(applePush ? { companion: applePush } : {}),
          publicOrigin: configuration.publicOrigin,
          timeZone: ownerTimeZone,
          readPushRules: async () =>
            (
              await pushRepository.ownerRules().list({
                ownerId: configuration.ownerId,
                agentId: configuration.agentId,
                includeRetired: false,
              })
            ).flatMap((row) => {
              if (unreadablePushRule(row)) throw new Error("PUSH_RULE_UNREADABLE");
              const rule = enforceableOwnerRule(row);
              return rule?.gate === "push_delivery" ? [rule] : [];
            }),
          onGateFailure: ({ sourceKey }) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "web-push.gate-failed",
              code: "WEB_PUSH_RULE_GATE_FAILED",
              sourceKey,
            }),
          now: () => clock.now(),
          onDelivery: (outcome) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "web-push.delivery",
              outcome: outcome.kind,
              ...(outcome.code ? { code: outcome.code } : {}),
            }),
          onFailure: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "web-push.failed",
              code: stableErrorCode(error),
            }),
        });
      }
      proactive?.start();
      ownMailSending?.start();
      realEval?.start();
      perceptionExtraction?.start();
      decisionEmail = new ProductionDecisionEmail({
        scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
        ledger: repository.decisionLedger(),
      });
      const live = new ExecutionLiveFeed();
      const requestTexts =
        configuration.runPolicy?.operator === true
          ? new ProductionModelRequestTexts({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              index: activeRepository.modelRequestTexts(),
              payloads: activeRepository.payloadStore(configuration.ownerId, configuration.agentId),
              protector,
              clock: productionClock(),
              retentionDays:
                configuration.runPolicy.requestTextRetentionDays ??
                MODEL_REQUEST_TEXT_RETENTION_DAYS,
            })
          : undefined;
      if (requestTexts !== undefined) {
        const sweepTexts = () =>
          void requestTexts.sweep().catch((error: unknown) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "model-request-text.sweep_failed",
              code: stableErrorCode(error),
            }),
          );
        sweepTexts();
        const textSweepTimer = setInterval(sweepTexts, REQUEST_TEXT_SWEEP_INTERVAL_MS);
        textSweepTimer.unref();
        runtimeTimers.add(textSweepTimer);
      }
      const routeHealth = health;
      const announceModelRoute = applePush;
      modelRoute = new ModelRouteMonitor({
        scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
        store: activeRepository.modelRouteAlerts(),
        observe: (dependency) => routeHealth?.observe(dependency),
        ...(announceModelRoute
          ? { announce: (announcement) => announceModelRoute.announceModelRoute(announcement) }
          : {}),
        now: () => clock.now(),
        onFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "model_route.monitor_failed",
            code: stableErrorCode(error),
          }),
      });
      const monitor = modelRoute;
      modelOutage = new ModelOutageBreaker({
        settings: () => inboxRetrySettings(configuration),
        refresh: () => monitor.refresh(),
      });
      const outage = modelOutage;
      modelRoute.subscribe((reading) => outage.observe(reading));
      void modelRoute.refresh();
      const converted = await new LegacyRunStorageConversion({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        legacy: activeRepository.legacyRunStorage(),
        artifacts,
        payloads,
        protector: turnProtector,
        ids,
      }).convert();
      if (Object.values(converted).some((count) => count > 0))
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "legacy-run-storage.converted",
          ...converted,
        });
      const runLogs = new RunLogRetentionService({
        port: activeRepository.runLogRetention(),
        clock: productionClock(),
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        authority: () => activeAuthority.authorityFence(),
      });
      let legacyPurged = false;
      const sweepRunLogs = () =>
        void (async () => {
          if (!legacyPurged) {
            const purged = await runLogs.purgeLegacy();
            legacyPurged = true;
            if (purged.artifacts > 0)
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "run-log-retention.legacy_purged",
                ...purged,
              });
          }
          const swept = await runLogs.sweep();
          await trials?.expire(
            new Date(
              Date.parse(clock.now()) - RUN_LOG_RETENTION_DAYS.normal * 86_400_000,
            ).toISOString(),
          );
          let reclaimedPages = 0;
          for (;;) {
            const reclaim = await activeRepository.reclaimFreePages(FREE_PAGES_PER_RECLAIM);
            reclaimedPages += reclaim.reclaimed;
            if (reclaim.remaining === 0 || reclaim.reclaimed === 0) break;
            await new Promise((resolve) => setImmediate(resolve));
          }
          if (swept.runs === 0 && reclaimedPages === 0) return;
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "run-log-retention.swept",
            ...swept,
            reclaimedPages,
          });
        })().catch((error: unknown) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "run-log-retention.sweep_failed",
            code: stableErrorCode(error),
          }),
        );
      sweepRunLogs();
      const runLogSweepTimer = setInterval(sweepRunLogs, RUN_LOG_SWEEP_INTERVAL_MS);
      runLogSweepTimer.unref();
      runtimeTimers.add(runLogSweepTimer);
      const modelEgress = createProductionModelEgress(
        configuration,
        sources,
        productionSensitiveInterceptionRecorder(activeRepository),
      );
      const userComputers = configuration.runPolicy?.userComputers;
      const projectModelSocketPath = userComputers?.projectModelSocketPath;
      const reportModelResponse = (
        request: { readonly runId: string },
        response: ModelResponse,
      ) => {
        observeModelResponse(response);
        if (response.status >= 200 && response.status < 300) return;
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "model.request_rejected",
          runId: request.runId,
          status: response.status,
          ...(response.retryAfter === null ? {} : { retryAfter: response.retryAfter }),
          ...(response.shouldRetry === null ? {} : { shouldRetry: response.shouldRetry }),
          ...(response.host === null ? {} : { host: response.host }),
          ...(response.provider === null ? {} : { provider: response.provider }),
        });
      };
      const { generateTitle } = modelComposition.composition;
      const projects =
        projectParts && projectModelSocketPath
          ? new ProductionProjects({
              ownerId: configuration.ownerId,
              agentId: configuration.agentId,
              store: activeRepository.projects(),
              computers: projectParts.computers,
              acceptance: projectParts.acceptance,
              onReportRefused: (threadId, code) =>
                writeServiceDiagnostic(errorOutput, {
                  component: "agent-service",
                  event: "project-check.report_refused",
                  threadId,
                  code,
                }),
              models: modelComposition.composition.piModels,
              egress: modelEgress,
              remainingMicros: (threadId) => subthreads.remainingMicros(threadId),
              onRunEnded: () => subthreads.projectRunEnded(),
              ...(onlineWork ? { online: onlineWork } : {}),
              usage: {
                store: activeRepository.modelUsage(),
                onFailure: (error) =>
                  writeServiceDiagnostic(errorOutput, {
                    component: "agent-service",
                    event: "model-usage.record_failed",
                    code: stableErrorCode(error),
                  }),
              },
              onWaiting: (threadId, code) =>
                writeServiceDiagnostic(errorOutput, {
                  component: "agent-service",
                  event: "project-line.waiting",
                  threadId,
                  code,
                }),
              onModelResponse: reportModelResponse,
              now: () => clock.now(),
            })
          : undefined;
      const endings = productionRunEndings({
        configuration,
        judge,
        threads: repository.threadRepository(),
        runs: repository.threadRepository(),
        payloads,
        protector: recallProtector,
        source: runSources,
        inboxRuns,
        subthreads,
        account: (runId) => accounts.read(runId),
        reminders: async () => (await reminderWriter.list()).reminders,
        commands: (threadId) => tools.background?.waitingFor(threadId) ?? [],
        store: repository.runObservations(),
        now: () => clock.now(),
        onFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "run_ending.review_failed",
            code: stableErrorCode(error),
          }),
      });
      runs = createProductionRunComposition({
        ...(endings ? { endings } : {}),
        searchText: ({ runId }) => inboxSearchTexts.get(runId),
        ...(projects
          ? {
              projects,
              onProjectPiFailure: (request, code) =>
                writeServiceDiagnostic(errorOutput, {
                  component: "agent-service",
                  event: "project-line.failed",
                  runId: request.runId,
                  code,
                }),
            }
          : {}),
        modelRoute,
        ...(modelOutage ? { modelOutage } : {}),
        memorySnapshotCharacters,
        externalContent,
        ...(configuration.runPolicy?.toolRefusals
          ? { toolRefusalLimits: configuration.runPolicy.toolRefusals }
          : {}),
        egress: modelEgress,
        live,
        ...(tools.background
          ? {
              backgroundCommands: tools.background,
              resumeBackgroundCommands: (runId, taskRefs) =>
                tools.resumeBackground(runId, taskRefs),
            }
          : {}),
        nextRound: (finished) =>
          subthreads.nextRound(finished).catch((error: unknown) => {
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "run_round.check_failed",
              code: stableErrorCode(error),
            });
            return undefined;
          }),
        modelUsage: {
          store: monitorFollowUpCacheHits(activeRepository.modelUsage(), (hit) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "cache.follow_up_low_hit",
              ...hit,
            }),
          ),
          ...(requestTexts === undefined ? {} : { texts: requestTexts }),
          onFailure: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "model-usage.record_failed",
              code: stableErrorCode(error),
            }),
        },
        runObservations: {
          store: activeRepository.runObservations(),
          onFailure: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "run-observation.record_failed",
              code: stableErrorCode(error),
            }),
        },
        onModelAdmissionFailed: (request, failure) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "model.admission_failed",
            runId: request.runId,
            code: failure.code,
            ...(failure.reason === null ? {} : { reason: failure.reason }),
          }),
        modelFallback: {
          fallbackRef: () =>
            configuration.modelDescriptors.find(({ role }) => role === "primary")?.ref,
          unavailable: async (modelRef) => {
            const known = await availability.settled(modelRef);
            return known === undefined
              ? undefined
              : {
                  provider: known.provider,
                  reason: known.reason,
                  httpStatus: known.httpStatus,
                  detail: known.detail,
                };
          },
          recheck: (modelRef) => availability.recheck([modelRef]),
        },
        onModelResponse: reportModelResponse,
        ...(computer?.roomForMore ? { computerRoom: computer.roomForMore } : {}),
        failureWindowMs: failureBudget.windowMs,
        onBackgroundRoomNotice: ({ reason, ...counts }) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: reason === null ? "runs.room_available" : "runs.waiting_for_room",
            ...(reason === null ? {} : { reason }),
            ...counts,
          }),
        onBackgroundRoomFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "runs.room_unknown",
            code: stableErrorCode(error),
          }),
        onCompactionSummaryRequest: (request, summary) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "compaction.summary_request",
            runId: request.runId,
            sharedHead: summary.sharedHead,
          }),
        onModelStreamFailed: (request, failure) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "model.stream_failed",
            runId: request.runId,
            code: failure.code,
            message: failure.message,
          }),
        onRunFailed: (runId) => void untoldResults.failed(runId),
        onEndingWordsFailure: (runId, error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "run.ending_words_failed",
            runId,
            code: stableErrorCode(error),
          }),
        onBackgroundFailure: (runId, error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "background-command.finish_failed",
            runId,
            code: stableErrorCode(error),
          }),
        onRunSettled: (runId, status) => {
          browser?.settled(runId, status);
          const files = computer?.files;
          const changes = fileReadServices.fileChanges;
          if (files && changes)
            void changes.closeRun(runId, files).catch((error: unknown) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "computer.draft_close_failed",
                runId,
                code: stableErrorCode(error),
              }),
            );
        },
        onRunAbandoned: (runId) =>
          void computer
            ?.stopRun?.({ ownerId: configuration.ownerId, runId })
            .catch((error: unknown) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "computer.commands_stop_failed",
                runId,
                code: stableErrorCode(error),
              }),
            ),
        onRunTiming: (diagnostic) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "run.timing",
            ...diagnostic,
          }),
        onHandleTools: (request, observation) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "prompt.bundle.handle_tools",
            runId: request.runId,
            generation: observation.generation ?? -1,
            handleTools: observation.handleTools,
          }),
        ...(generateTitle
          ? {
              generateTitle: (request, prompt, gate) =>
                modelJobs.run({
                  job: "thread-title",
                  mainModelRef: request.modelRef,
                  materialTokens: approximateTokens(prompt),
                  ask: (modelRef, again) =>
                    generateTitle({ ...request, modelRef }, prompt, gate, again),
                  check: (answer) => {
                    parseThreadTitle(answer);
                  },
                }),
            }
          : {}),
        onIdleCompaction: (observation) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "compaction.idle",
            ...observation,
          }),
        onCacheKeepaliveFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "cache-keepalive.failed",
            code: stableErrorCode(error),
            ...siteField(error),
          }),
        onTitleFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "thread-title.failed",
            code: stableErrorCode(error),
            ...siteField(error),
          }),
        ...(modelComposition.composition.generateText
          ? {
              memoryCapture: {
                product: durableMemory,
                timeZone: ownerTimeZone,
                ...(memoryEpisodes
                  ? {
                      episodes: {
                        service: memoryEpisodes,
                        ...(conversationTurns ? { turns: conversationTurns } : {}),
                        embedWithin: (request, _slot, operation) =>
                          requireValue(memoryBackgroundEmbed)(
                            request.dataClassification,
                            operation,
                          ),
                        onFailure: (error) =>
                          writeServiceDiagnostic(errorOutput, {
                            component: "agent-service",
                            event: "memory-episode.failed",
                            code: stableErrorCode(error),
                            ...siteField(error),
                          }),
                      },
                    }
                  : {}),
                ...(configuration.memory.dream?.enabled !== false
                  ? {
                      dream: {
                        settings: () => ({
                          ...DEFAULT_DREAM_SETTINGS,
                          ...configuration.memory.dream,
                        }),
                        contextWindow:
                          primaryModel && "contextWindow" in primaryModel
                            ? primaryModel.contextWindow
                            : undefined,
                        writer: memoryWriter,
                        memory: durableMemory,
                        search: (request, query, limit) =>
                          requireValue(memoryBackgroundEmbed)(request.dataClassification, () =>
                            memoryProjection.search({
                              ownerId: request.ownerId,
                              agentId: request.agentId,
                              query,
                              limit,
                              relevanceCutoff: true,
                              includeTentative: true,
                            }),
                          ),
                        onResult: (result) =>
                          writeServiceDiagnostic(errorOutput, {
                            component: "agent-service",
                            event: "memory-dream.completed",
                            batchId: result.batchId,
                            created: result.written.created,
                            updated: result.written.updated,
                            trashed: result.written.trashed,
                            confirmed: result.checked.confirmed,
                            doubted: result.checked.doubted,
                            ...Object.fromEntries(
                              Object.entries(result.skipped).map(([code, count]) => [
                                `skipped_${code}`,
                                count,
                              ]),
                            ),
                          }),
                        onFailure: (error) =>
                          writeServiceDiagnostic(errorOutput, {
                            component: "agent-service",
                            event: "memory-dream.failed",
                            code: stableErrorCode(error),
                            ...siteField(error),
                          }),
                      },
                    }
                  : {}),
                ...(configuration.memory.cascade?.enabled !== false
                  ? {
                      cascade: {
                        settings: () => ({
                          ...DEFAULT_CASCADE_SETTINGS,
                          ...configuration.memory.cascade,
                        }),
                        writer: memoryWriter,
                        search: (request, query, limit) =>
                          requireValue(memoryBackgroundEmbed)(request.dataClassification, () =>
                            memoryProjection.search({
                              ownerId: request.ownerId,
                              agentId: request.agentId,
                              query,
                              limit,
                              relevanceCutoff: true,
                              includeTentative: true,
                            }),
                          ),
                        onResult: (result) =>
                          writeServiceDiagnostic(errorOutput, {
                            component: "agent-service",
                            event: "memory-cascade.completed",
                            batchId: result.batchId,
                            updated: result.updated,
                            stale: result.stale,
                            unsure: result.unsure,
                            ...Object.fromEntries(
                              Object.entries(result.skipped).map(([code, count]) => [
                                `skipped_${code}`,
                                count,
                              ]),
                            ),
                          }),
                        onFailure: (error) =>
                          writeServiceDiagnostic(errorOutput, {
                            component: "agent-service",
                            event: "memory-cascade.failed",
                            code: stableErrorCode(error),
                            ...siteField(error),
                          }),
                      },
                    }
                  : {}),
                background: {
                  settings: () => ({
                    ...DEFAULT_MEMORY_BACKGROUND_SETTINGS,
                    ...configuration.memory.background,
                  }),
                  fallbackModelRef: async () => {
                    const saved = await requireValue(repository)
                      .ownerPreferences()
                      .read({ ownerId: configuration.ownerId, agentId: configuration.agentId });
                    const generation = configuration.modelDescriptors.filter(
                      (descriptor) => descriptor.role !== "embedding",
                    );
                    const chosen =
                      generation.find((descriptor) => descriptor.ref === saved.modelRef) ??
                      generation.find((descriptor) => descriptor.role === "primary");
                    return chosen?.ref === automaticModelRef
                      ? (await mainModel.current()).modelRef
                      : chosen?.ref;
                  },
                  observe: (dependency) => health?.observe(dependency),
                  ...(applePush
                    ? {
                        announce: (announcement) =>
                          requireValue(applePush).announceMemoryBackground(
                            announcement,
                            ownerTimeZone.current(),
                          ),
                      }
                    : {}),
                  onStatusFailure: (error) =>
                    writeServiceDiagnostic(errorOutput, {
                      component: "agent-service",
                      event: "memory-background.status_failed",
                      code: stableErrorCode(error),
                    }),
                },
                onBackgroundFailure: (work, error) =>
                  writeServiceDiagnostic(errorOutput, {
                    component: "agent-service",
                    event: "memory-background.failed",
                    work,
                    code: stableErrorCode(error),
                    ...siteField(error),
                  }),
                generate: (request, prompt, gate, purpose, call) => {
                  const generateText = modelComposition?.composition.generateText;
                  if (!generateText) throw new Error("MEMORY_CAPTURE_MODEL_UNAVAILABLE");
                  return modelJobs.run({
                    job: call.job,
                    mainModelRef: request.modelRef,
                    materialTokens: approximateTokens(prompt),
                    check: call.check,
                    ask: (modelRef, again) =>
                      generateText({ ...request, modelRef }, prompt, gate, {
                        purpose: modelUsagePurpose(purpose),
                        invocationId: `${call.invocationId}${again ? AGAIN_ON_MAIN_MODEL : ""}`,
                        retryToolCall: call.retryToolCall,
                        maxOutputTokens: call.maxOutputTokens ?? 1024,
                        reasoningOutputTokens: 4096,
                        disableThinking: true,
                        requestTimeoutMs: call.requestTimeoutMs ?? 45000,
                        errorPrefix: "MEMORY_CAPTURE",
                      }),
                  });
                },
              },
            }
          : {}),
        ...(sandboxServices
          ? {
              resources: sandboxServices.resources,
              recoverMissingToolResult: sandboxServices.recoverMissingToolResult,
              sandboxResultUnrecoverable: sandboxServices.sandboxResultUnrecoverable,
              prepareQueuedSandboxExecutions: sandboxServices.rebindQueuedRun,
              ...toolCallPrewarm(configuration.runPolicy?.coding, (route) =>
                toolCallSandboxPrewarm({
                  enabledTools: route.enabledTools,
                  prewarm: (request) => sandboxServices.prewarmEnvironment(request, route),
                  report: (event) =>
                    writeServiceDiagnostic(errorOutput, {
                      component: "agent-service",
                      ...event,
                    }),
                }),
              ),
            }
          : {}),
        configuration,
        repository,
        authority: activeAuthority,
        models: modelComposition.composition.piModels,
        get modelRegistry() {
          return [
            ...generationDescriptors.map((descriptor) => ({
              ...descriptor,
              ...admissionCostForConfiguredPiModel(descriptor),
            })),
            embeddingAdmissionDescriptor(configuration),
          ];
        },
        protector,
        memory,
        ...(conversationTurns
          ? {
              conversationRecall: new ProductionConversationRecall({
                turns: conversationTurns,
                payloads,
                protector,
                embedWithin: (context, operation) => memory.embedWithin(context, operation),
                maximumCharacters: toolPageCharacters,
                providerRequestMs: configuration.deadlines.providerRequestMs,
                relevance: memoryComposition.projection.relevance,
                timeZone: ownerTimeZone,
                now: () => clock.now(),
                onFailure: (error) =>
                  writeServiceDiagnostic(errorOutput, {
                    component: "agent-service",
                    event: "conversation-recall.failed",
                    code: stableErrorCode(error),
                  }),
              }),
            }
          : {}),
        tools,
        namedSkills: skills.tools,
        policy: observingRunPolicy(
          createProductionRunPolicy({
            configuration,
            mainModel,
            thinkingLevelsOf: (modelRef) =>
              modelCatalogEntries.find(({ ref }) => ref === modelRef)?.thinkingLevels ?? [],
            artifacts,
            protector,
            handles: capabilities,
            clock,
            ids,
            workspaceRoot: configuredWorkspaceRoot(configuration, repository, clock),
            sandboxCommands: sandboxCommandInventory,
            onlineComputers: onlineWork !== undefined,
            statusBoard: ({ threadId, dataClassification }) =>
              subthreads.statusBoard(threadId, dataClassification),
            proposalBoard: (threadId) => messageOptions.proposalBoard(threadId),
            unneededBoard: (threadId) => unneededBoard.board(threadId),
            conditionBoard: (threadId, wokenByEvent) =>
              subthreads.conditionBoard(threadId, wokenByEvent),
            approvalBoard: (threadId) => approvalBoard.board(threadId),
            unhandledBoard: (threadId) => unhandledBoard.board(threadId),
            missedBoard: (threadId) => missedRecords.board(threadId),
            reviewBoard: (threadId) => requireValue(reviews).board(threadId),
            owedBoard: (threadId) => owed.board(threadId),
            skillIndex: async (contextWindow, runId) =>
              skills.book.indexText(contextWindow, await trials?.skillIn(runId)),
            runsInSubthread: async (runId) =>
              (await subthreads.conversation(runId))?.kind === "subthread",
          }),
          async (source, { modelRef }) => {
            if (source.threadId && source.threadId === (await mainThreadOf.read()))
              mainConversationModel = modelRef;
          },
        ),
        clock,
        ids,
        instanceId: agentServiceBootId,
        mainModel: {
          consider: considerModels,
          afterCompaction: (compactedOn) => mainModel.afterCompaction(compactedOn),
        },
        cwd: configuration.stateRoot,
        agentDir: path.join(configuration.cacheDirectory, "pi-agent"),
        timeZone: ownerTimeZone,
        onFailure: ({ phase, error }) => failRuntime(error, phase),
        isolateFailure: (error, source) => failureIsolation.isolate(error, source),
      });
      generationDescriptors = modelComposition.descriptors.generation;
      modelCatalogEntries = await modelCatalogFor(
        modelComposition.composition.piModels,
        generationDescriptors,
        modelCatalog.current,
      );
      if (projects && projectModelSocketPath)
        projectModelRelay = await serveProjectModelRelay(
          {
            ...projects.relay(runs.admission),
            maximumRequestBytes: PROJECT_MODEL_REQUEST_BYTES,
            onFailure: (error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "project-model-relay.failed",
                code: stableErrorCode(error),
              }),
          },
          projectModelSocketPath,
        );
      const activeDurableMemory = durableMemory;
      const capabilityReactivation = createProductionCapabilityReactivationVerifier({
        configuration,
        layout,
        trustedPeerBinding: () => peerBinding,
      });
      const actionLedger = requireValue(repository).actionLedger();
      const actionTryUndo = new ProductionActionTryUndo();
      const actionOutput = (runId: string, toolCallId: string) =>
        recordedToolOutput({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          artifacts,
          payloads,
          protector: requireValue(protector),
        })(runId as RuntimeToolInvocation["runId"], toolCallId);
      const actionRunSources = requireValue(repository).runExecutionSource(
        configuration.ownerId,
        configuration.agentId,
      );
      const actionThings = actionThingReaders({
        memory: memoryWriter,
        reminders: reminderWriter,
        rules: ownerRuleWriter,
        tasks: subthreads,
        settings: settingsTools,
        skills: skills.writer,
        owed,
      });
      const actionControl = new ProductionActionControl({
        scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
        ledger: actionLedger,
        undo: new ActionUndoService({
          scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
          ledger: actionLedger,
          handlers: actionUndoHandlers({
            memory: memoryWriter,
            reminders: reminderWriter,
            rules: ownerRuleWriter,
            tasks: subthreads,
            owed,
            ...(deviceActions ? { devices: deviceActions.service } : {}),
            settings: settingsTools,
            skills: skills.writer,
            ...(computer?.files
              ? {
                  files: new ProductionFileChangeUndo({
                    scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
                    store: requireValue(repository).threadArtifacts(),
                    payloads,
                    protector: requireValue(protector),
                    writer: (deadlineAt) =>
                      requireValue(computer.files).writer(configuration.ownerId, deadlineAt),
                    ids,
                    now: () => clock.now(),
                    deadlineMs: FILE_CHANGE_UNDO_DEADLINE_MS,
                  }),
                }
              : {}),
          }),
          output: actionOutput,
          clock,
        }),
        hold: ownerActionHold({
          state: requireValue(repository),
          configuration,
          authority: () => invocationAuthority().lease,
          clock,
        }),
        tryUndo: actionTryUndo,
        describer: () =>
          new ActionEntryDescriber({
            things: actionThings,
            output: actionOutput,
            ask: runAskReader({
              scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
              sources: actionRunSources,
              payloads,
              protector: requireValue(protector),
            }),
            source: (runId) => actionRunSources.read(runId as never),
            sourceLabel: (kind) => actionTryUndo.sourceLabel(kind),
            ruleSummary: async (ruleId) =>
              (await ownerRuleWriter.list()).find((rule) => rule.ruleId === ruleId)?.summary ??
              null,
            files: {
              scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
              store: requireValue(repository).threadArtifacts(),
            },
          }),
        threadTitle: async (threadId) => {
          const subthread = await requireValue(repository)
            .subthreads()
            .read({ ownerId: configuration.ownerId, agentId: configuration.agentId, threadId });
          return subthread ? (subthread.title ?? subthread.matter) : null;
        },
        clock,
      });
      const speech = new LocalSpeech({ stateRoot: configuration.stateRoot });
      http = await createProductionHttpComposition({
        ownerScreens,
        ownerTimeZone,
        actionControl,
        skillControl: skills.control,
        skillNotices: skillNoticesReader(skills.book),
        ...(computer?.placeFile ? { computer } : {}),
        actionHolds: actionHoldHub,
        actionTryUndo,
        ...(capabilityReactivation ? { capabilityReactivation } : {}),
        ...(input.listen?.kind === "unix" ? { listenUnixSocketPath: input.listen.path } : {}),
        live,
        untoldResults,
        webPush: {
          presence: webPushPresence,
          ...(applePush ? { applePush } : {}),
        },
        ...(deviceActions
          ? {
              deviceActions: {
                service: deviceActions.service,
                hub: deviceActionHub,
                ...(deviceLateReads ? { lateReads: deviceLateReads } : {}),
              },
            }
          : {}),
        ...(computer?.files && fileReadServices.fileChanges
          ? {
              heldFiles: async (approval: ApprovalRequest) => {
                const files = computer.files;
                const changes = fileReadServices.fileChanges;
                if (
                  !files ||
                  !changes ||
                  approval.intentSnapshot.capabilityRef !== FILE_APPLY_CAPABILITY_REF ||
                  approval.status === "pending"
                )
                  return;
                await changes.answered(approval.id, approval.status, files);
              },
            }
          : {}),
        ...(vault ? { vault } : {}),
        ...(browser ? { browserTools: browser } : {}),
        ...(browser && macChrome ? { macChrome } : {}),
        ...(projects && projectParts
          ? {
              ...(projectGithub ? { projectGithub } : {}),
              projectProgram: new ProductionProjectProgram({
                ownerId: configuration.ownerId,
                projects,
                computers: projectParts.computers,
                now: () => Date.parse(clock.now()),
              }),
            }
          : {}),
        deviceNotifications: {
          hub: deviceNotificationHub,
          presence: devicePresence,
          settled: async (ids) => (await webPush?.settled(ids)) ?? [],
        },
        ...(proactive ? { proactive } : {}),
        ...(appConnections ? { appConnections } : {}),
        ...(protector
          ? {
              chatApps: {
                adapters: [new LineChatApp()],
                transcribe: (recording) => speech.transcribe(recording),
                seal: createProactiveSeal({
                  payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
                  protector,
                  ids,
                }),
                onDiagnostic: (event: Record<string, string>) =>
                  writeServiceDiagnostic(errorOutput, { component: "agent-service", ...event }),
              },
            }
          : {}),
        ...(ownMailbox && configuration.runPolicy?.mailbox
          ? {
              ownMailbox: {
                mailbox: ownMailbox,
                ...(ownMailSending ? { sending: ownMailSending } : {}),
                incomingTokenSha256: configuration.runPolicy.mailbox.incomingTokenSha256,
              },
            }
          : {}),
        threadDeletionDiagnostic: (event: Record<string, string>) =>
          writeServiceDiagnostic(errorOutput, { component: "agent-service", ...event }),
        messageOptions,
        inbox: {
          mainThread: {
            registry: inboxRuns,
            searchTexts: inboxSearchTexts,
            externalContent,
            subthreads,
            ...(reminderInbox ? { reminders: reminderInbox } : {}),
            ...(reviews ? { reviews } : {}),
            owed,
            ...(trials ? { trials } : {}),
            ...(perceptionInbox ? { perception: perceptionInbox } : {}),
            timerReminders: {
              writer: reminderWriter,
              read: (id: string) => requireValue(repository).memoryReminders().read(id),
            },
            steering,
            wakeRuns: () => runs?.loop.wakeup(),
          },
          onDiagnostic: (event: Record<string, string>) =>
            writeServiceDiagnostic(errorOutput, { component: "agent-service", ...event }),
        },
        ...(memoryComposition?.queryPrefetch
          ? {
              queryPrefetch: outsideRunQueryPrefetch(
                memoryComposition.queryPrefetch,
                (context, operation) => memory.embedForExternalRead(context, operation),
                () => clock.now(),
                configuration.deadlines.providerRequestMs,
              ),
            }
          : {}),
        ...(mcpRead && mcpAuthorization
          ? {
              mcpRead: {
                read: mcpRead,
                authorization: mcpAuthorization,
                onAuthorizationFailure: (error: unknown) =>
                  writeServiceDiagnostic(errorOutput, {
                    component: "agent-service",
                    event: "mcp-authorization.failed",
                    code: stableErrorCode(error),
                  }),
              },
            }
          : {}),
        ...(decisionEmail ? { decisionEmail } : {}),
        memory: {
          ...(memoryComposition
            ? {
                search: {
                  provider: {
                    search: (input) =>
                      (memoryComposition as ProductionMemoryComposition).projection.search(input),
                  },
                  episodes: {
                    search: (input) =>
                      runMemoryEpisodes ? runMemoryEpisodes.search(input) : Promise.resolve([]),
                  },
                  embedOutsideRun: (context, operation) =>
                    memory.embedForExternalRead(context, operation),
                },
              }
            : {}),
          service: activeDurableMemory,
          externalProposals,
          mcpSync: mcpSyncStore,
          actionRules: new BuiltInActionRuleSwitches({
            configuration,
            state: repository,
            authority: () => invocationAuthority().lease,
            clock,
          }),
          allowances: new OwnerAllowances({
            configuration,
            state: repository,
            store: repository.authorizationStore(),
            authority: () => invocationAuthority().lease,
            clock,
            threadTitle: async (threadId) =>
              approvalThreadTitle ? approvalThreadTitle(threadId) : null,
          }),
          ...(memoryClassifier ? { classifier: memoryClassifier } : {}),
          ...(mentionedTurns && backgroundModel
            ? { mentions: { turns: mentionedTurns, model: backgroundModel } }
            : {}),
          ...(memoryImportDuplicates ? { importDuplicates: memoryImportDuplicates } : {}),
          onAudit: (record) => {
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "memory-capture.audit",
              outcome: record.outcome,
              candidateOrdinal: record.candidateOrdinal ?? -1,
              classification: record.classification,
            });
          },
        },
        modelAvailability: availability,
        modelJobs: {
          hardMessagesThinkMore: false,
          main: () => mainModel.state(),
          overview: (mainModelRef) => modelJobs.overview(mainModelRef),
        },
        modelCatalog: {
          entries: () => modelCatalogEntries,
          refresh: () => modelCatalog.refresh(),
        },
        onCommandAccepted: () => {
          runs?.loop.wakeup();
        },
        onSlowRequest: (request) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "http.slow_request",
            ...request,
          }),
        onClosed: (closed) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "http.closed",
            ...closed,
          }),
        onDeviceAuditFailed: ({ action, targetRef, outcome, error }) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "device.audit_failed",
            action,
            targetRef,
            outcome,
            code: stableErrorCode(error),
          }),
        onSearchIndexDiagnostic: (diagnostic) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            ...diagnostic,
          }),
        onDevicePushFailed: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "device-push.failed",
            code: stableErrorCode(error),
          }),
        onDeviceWarning: (warning) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            ...warning,
          }),
        onHomeDiagnostic: (diagnostic) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            ...diagnostic,
          }),
        onPerceptionLimitWarning: (warning) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            ...warning,
          }),
        pauseCompaction: () =>
          runs?.cacheKeepalive.pauseCompaction() ?? {
            stillWriting: () => false,
            end: () => undefined,
          },
        cancelRun: stopRun,
        configuration,
        repository,
        authority: () => activeAuthority.authorityFence(),
        executionAuthority: () => activeAuthority.authorityLease(),
        secretSources: sources,
        executionEnvironment: {
          mode:
            sandboxServices?.executionMode ?? (configuration.taskEnvironments ? "strict" : "srt"),
          unavailableTools: async () =>
            sandboxServices?.executionMode === "strict"
              ? strictModeUnavailableTools({
                  runPolicy: configuration.runPolicy,
                  refusal: sandboxServices.strictModeRefusal,
                })
              : [],
        },
        health,
        ...(modelRoute ? { modelRoute } : {}),
        ...(modelOutage ? { modelOutage } : {}),
        ...(runs?.memoryBackgroundStatus
          ? { memoryBackgroundStatus: runs.memoryBackgroundStatus }
          : {}),
      });
      const { perception: prunedPerception } = http;
      const prunePerception = () =>
        void prunedPerception
          .prune({ ownerId: configuration.ownerId, agentId: configuration.agentId })
          .catch((error: unknown) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "perception.prune_failed",
              code: stableErrorCode(error),
            }),
          );
      prunePerception();
      const perceptionPruneTimer = setInterval(prunePerception, PERCEPTION_PRUNE_INTERVAL_MS);
      perceptionPruneTimer.unref();
      runtimeTimers.add(perceptionPruneTimer);
      http.app.addHook("onRequest", async (request, reply) => {
        const requestPath = request.url.split("?", 1)[0] ?? "";
        if (requestPath === "/health/ready") {
          try {
            await activeAuthority.assertActive();
            if (!(await worker?.checkReadiness())) throw new Error("WORKER_NOT_READY");
            health?.observe({
              name: "worker",
              required: true,
              status: "healthy",
              reasonCode: null,
            });
          } catch {
            health?.observe({
              name: "worker",
              required: true,
              status: "unavailable",
              reasonCode: "WORKER_OR_AUTHORITY_UNAVAILABLE",
            });
          }
          return;
        }
        if (request.url.startsWith("/health/")) return;
        if (
          !lifecycle.serving ||
          !activeAuthority.isAccepting() ||
          !worker?.isReady() ||
          runs?.loop.state !== "running"
        )
          return reply.code(503).send({ error: "SERVICE_NOT_READY" });
        try {
          await activeAuthority.assertActive();
        } catch {
          return reply.code(503).send({ error: "AUTHORITY_UNAVAILABLE" });
        }
      });
      webPush?.start();
      const probe = await protector.protect({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        ref: ids.next("startup-key-probe"),
        plaintext: new TextEncoder().encode("payload-key-probe"),
        dataClassification: "private",
        contentType: "text/plain",
        createdAt: clock.now(),
      });
      const restoredProbe = await protector.unprotect({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        payload: probe,
      });
      if (new TextDecoder().decode(restoredProbe) !== "payload-key-probe")
        throw new Error("PAYLOAD_KEY_PROBE_FAILED");
      await memoryWorker?.start();
      await runs.loop.start();
      runs.memoryBackground?.start();
      runs.roundTitleBackground?.start();
      runs.memoryBackgroundStatus?.start();
      void runs.cacheKeepalive.start().catch((error: unknown) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "cache-keepalive.failed",
          code: stableErrorCode(error),
          ...siteField(error),
        }),
      );
      if (authorityLost) throw authorityLossError;
      await http.listen();
      const listenSocketPath =
        input.listen?.kind === "unix" ? input.listen.path : configuration.http?.listenSocketPath;
      if (listenSocketPath !== undefined) {
        boundListenPath = listenSocketPath;
      } else {
        const listenAddress = http.app.server.address();
        if (listenAddress === null || typeof listenAddress === "string")
          throw new Error("HTTP_LISTENER_ADDRESS_UNAVAILABLE");
        boundListenPort = listenAddress.port;
      }
      health.setLive(true);
      for (const name of [
        "authority",
        "schema",
        "sqlite",
        "payload-keyring",
        "worker",
        "memory-persistence",
        "recovery",
        "identity-trust",
        "run-dispatch",
        "memory-consumer",
      ])
        health.observe({
          name,
          required: true,
          status: "healthy",
          reasonCode: null,
        });
      health.setAuthorityActive(true);
    }
    if (!webEnabled && sandboxServices) {
      const activeAuthority = authorityLifecycle;
      resourceOnlyLoop = new ProductionRunDispatchLoop({
        dispatcher: {
          pump: async () => {},
          drain: async () => ({ drained: true, inFlight: 0 }),
        },
        fallbackScanIntervalMs: 1000,
        recoverResources: async (signal) => {
          await activeAuthority.assertActive();
          if (authorityLost) throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
          await sandboxServices.resources.recoverPending(
            signal,
            configuration.concurrency.totalRuns,
          );
        },
        onFailure: ({ phase, error }) => failRuntime(error, phase),
      });
      await resourceOnlyLoop.start();
      if (authorityLost) throw authorityLossError;
    }
    lifecycle.ready();
    writeServiceDiagnostic(output, {
      component: "agent-service",
      event: "service.ready",
      deploymentId: configuration.deploymentId,
      authorityEpoch: authority.authorityEpoch,
      fencingToken: authority.fencingToken,
      sqliteVersion: sqliteLibraryVersion(),
      workerSchemaVersion: handshake.payload.selectedSchemaVersion,
      publicMode: configuration.publicMode,
      ...(boundListenPort === undefined ? {} : { listenPort: boundListenPort }),
      ...(boundListenPath === undefined ? {} : { listenPath: boundListenPath }),
      unfinishedRuns: recovery.unfinishedRunKeys.length,
      pendingApprovals: recovery.pendingApprovalRequestIds.length,
      recoverableOccurrences: recovery.retryableJobOccurrenceIds.length,
      expiredWorkLeases: recovery.expiredWorkLeaseOccurrenceIds.length,
      blockedOccurrences: recovery.blockedOccurrenceIds.length,
      pendingDeliveries: recovery.pendingDeliveryRequestIds.length,
      modelPath: modelComposition === undefined ? "deterministic-descriptor-only" : "pi-production",
      memoryPath:
        memoryComposition === undefined
          ? "deterministic-descriptor-only"
          : "memory-engine-production",
      embeddingDescriptorRef: modelComposition?.descriptors.embedding.ref ?? embedding.ref,
      embeddingProvider:
        memoryComposition?.descriptor.provider ??
        modelComposition?.descriptors.embedding.provider ??
        embedding.provider,
      embeddingModel:
        memoryComposition?.descriptor.model ??
        modelComposition?.descriptors.embedding.model ??
        embedding.model,
      embeddingVersion:
        memoryComposition?.descriptor.version ??
        modelComposition?.descriptors.embedding.version ??
        embedding.version,
      embeddingDimensions:
        memoryComposition?.descriptor.dimensions ??
        modelComposition?.descriptors.embedding.dimensions ??
        embedding.dimensions,
    });
    let stopping: Promise<void> | undefined;
    return Object.freeze({
      tenantId: input.tenantId,
      listenPath: boundListenPath,
      listenPort: boundListenPort,
      health,
      stop: (timeoutMs?: number): Promise<void> => {
        stopping ??= lifecycle.shutdown();
        const shutdown = stopping;
        if (timeoutMs === undefined) return shutdown;
        let timer: NodeJS.Timeout | undefined;
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                Object.assign(new Error(TENANT_RUNTIME_ERROR_CODES.STOP_TIMEOUT), {
                  code: TENANT_RUNTIME_ERROR_CODES.STOP_TIMEOUT,
                }),
              ),
            timeoutMs,
          );
        });
        return Promise.race([shutdown, deadline]).finally(() => clearTimeout(timer));
      },
      onAuthorityLost: (handler: (error: unknown) => void) => {
        void authorityLoss.then(() => {
          try {
            handler(authorityLossError);
          } catch (error) {
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "authority.lost_handler_failed",
              code: stableErrorCode(error),
            });
          }
        });
      },
    } satisfies TenantRuntimeHandle);
  } catch (error) {
    await lifecycle.shutdown().catch(() => undefined);
    throw error;
  }
}

export function isolatedFailureBudget(
  configuration: Pick<ProductConfiguration, "concurrency" | "deadlines">,
): { readonly maximumFailures: number; readonly windowMs: number } {
  const configured = configuration.concurrency.isolatedFailures;
  return {
    maximumFailures: configured?.maximum ?? configuration.concurrency.totalRuns + 1,
    windowMs: configured?.windowMs ?? configuration.deadlines.runMs,
  };
}

function requireValue<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("PROACTIVE_CONFIGURATION_INCOMPLETE");
  return value;
}
