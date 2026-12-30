import { createHash, createHmac, randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CancelCoordinatedRunInput,
  ChatAppAdapter,
  DurableMemoryService,
  OwnerScreenBook,
  OwnerTimeZoneBook,
  PayloadProtectionRequest,
  ProactiveSealPort,
  RunModelSelection,
  ThreadCreateInput,
  ThreadGatewayInboundMessage,
  ThreadSkillNoticesPort,
  ThreadSoulNoticesPort,
  ThreadWaitNoticesPort,
} from "@himawari-agent/application";
import {
  AgentThreadGatewayService,
  type AppFieldTitles,
  ApplicationPortError,
  type ApprovalRequest,
  approvalBodyPreview,
  DEFAULT_HOME_FEED,
  DEFAULT_SEARCH_ASK,
  DEFAULT_VOICE_GATES,
  DEVICE_CONFIGURATION_DEFAULTS,
  type DeviceActionService,
  defaultDeviceHardLimits,
  deviceVoiceTimingLister,
  deviceVoiceTimingRecorder,
  type ExecutionLiveFeed,
  type GatewayAccessDecision,
  type GatewayAuthenticationContext,
  type GatewayV2InboundMessage,
  GMAIL_SOURCE,
  INBOX_LOOP_DEFAULTS,
  isModelVisible,
  MAIL_INBOX_SOURCE_KIND,
  type McpMemorySyncStorePort,
  type OpeningLine,
  type OwnerIdentityStatePort,
  OwnerProfileService,
  type PairedDeviceScope,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  PERCEPTION_SEARCH_INDEX_RULES,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  ProductThreadGatewayAdapter,
  perceptionSearchEvidenceText,
  RecentAuthenticationGuard,
  RUN_THINKING_LEVELS,
  RunAccountReader,
  type RunLifecyclePort,
  type SessionDeviceStatePort,
  ThreadCommandService,
  ThreadDeletionCoordinationService,
  ThreadExecutionProjection,
  ThreadForkService,
  type ThreadGatewayAccessPolicyPort,
  type ThreadMessageOptionsPort,
  ThreadQueryService,
  type VaultService,
} from "@himawari-agent/application";
import { sameClassification, storedClassification } from "@himawari-agent/application/runtime-port";
import {
  SqliteGovernedDeletionAdapter,
  type SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  APP_CONNECTIONS_CALLBACK_PATH,
  APP_CONNECTIONS_CLIENT_METADATA_PATH,
  type AppConnectionProfiles,
  assertProductionSecretSource,
  assertUnixSocketPathLength,
  BrowserTextPayloadReader,
  BrowserThreadFiles,
  buildHttpGatewayServer,
  connectionMark,
  type DeviceActionHub,
  type DeviceConnectionsPort,
  type DeviceGatewayAuditFailure,
  type DeviceNotificationHub,
  type DevicePasswordsPort,
  type DevicePresence,
  type DeviceProgramPort,
  DevicePushService,
  DeviceSignInService,
  EnvelopePayloadProtector,
  FileSetupCodeSource,
  GMAIL_WEB_MANIFEST,
  type HostProviderSecretSource,
  type HostSecretMaterialSource,
  type HttpGatewayClosedConnections,
  type HttpGatewayFinishedRequest,
  type HttpGatewayPayloadAdmissionPort,
  type HttpGatewayPayloadContentType,
  type HttpGatewayServerOptions,
  PairedDeviceService,
  type PairedDeviceWarning,
  type PerceptionLimitWarning,
  PerceptionService,
  type ProductionAppConnections,
  prepareUnixSocketPath,
  RuntimeHealthModel,
  readWebManifestIcons,
  removeUnixSocketFile,
  ScopedThreadSearchTokenizer,
  sealUnixSocket,
  ThreadSearchBackgroundIndexer,
  ThreadSearchProjector,
  type ThreadSignalHub,
  type UnixSocketIdentity,
  type UtterancePrefetchPort,
  type VoiceFrontLines,
} from "@himawari-agent/platform-node";
import { UserComputerClient } from "@himawari-agent/runtime-sandbox/computers";
import type { FastifyInstance } from "fastify";
import { chatDeletionListFile } from "./chat-deletion-list-file.js";
import { classifiedThreadTitleReader } from "./classified-thread-title.js";
import type { ContextExternalContent } from "./context-external-content.js";
import { DomainExpiry } from "./domain-expiry.js";
import type { ModelRouteMonitor } from "./model-route-monitor.js";
import { probeModelRoute } from "./model-route-probe.js";
import type { OwnerAllowances } from "./owner-allowances.js";
import {
  PRODUCTION_ACTION_OPERATIONS,
  type ProductionActionControl,
  type ProductionActionTryUndo,
} from "./production-action-control.js";
import {
  PRODUCTION_APP_REPORT_OPERATIONS,
  ProductionAppReportControl,
} from "./production-app-report-control.js";
import type { ProductionApplePush } from "./production-apple-push.js";
import { ProductionApprovalAnswers } from "./production-approval-answers.js";
import {
  createProductionApprovalGateway,
  PRODUCTION_APPROVAL_OPERATIONS,
} from "./production-approval-gateway.js";
import {
  handedBackTo,
  leftHandOvers,
  ProductionBrowserHandOvers,
} from "./production-browser-hand-overs.js";
import {
  deviceBrowser,
  deviceBrowserLive,
  type ProductionBrowserTools,
} from "./production-browser-tools.js";
import type { CompactionPause } from "./production-cache-keepalive.js";
import { ProductionChatApps, type ProductionChatAppsOptions } from "./production-chat-apps.js";
import { ProductionChatDays } from "./production-chat-days.js";
import { ProductionChatDeletion } from "./production-chat-deletion.js";
import {
  PRODUCTION_CHAT_DELETION_OPERATIONS,
  ProductionChatDeletionControl,
} from "./production-chat-deletion-control.js";
import { productionChatFiles } from "./production-chat-files.js";
import {
  ProductionChatMentions,
  type ProductionChatMentionsOptions,
} from "./production-chat-mentions.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import {
  deviceExportArchive,
  PRODUCTION_DATA_EXPORT_OPERATIONS,
  ProductionDataExportControl,
  productionDataExportJobs,
} from "./production-data-export.js";
import {
  PRODUCTION_DECISION_EMAIL_OPERATIONS,
  type ProductionDecisionEmail,
} from "./production-decision-email.js";
import {
  appSymbolsReader,
  contextLimitsOf,
  evalRoundsReader,
  PRODUCTION_DEVELOPER_OPERATIONS,
  ProductionDeveloperControl,
  payloadTextReader,
  releaseHistoryReader,
} from "./production-developer-control.js";
import type { ProductionDeviceActionFiles } from "./production-device-action-files.js";
import {
  type DeviceChatCatalog,
  type DeviceChatModelAvailability,
  type DeviceChatModelJobs,
  deviceChatModels,
} from "./production-device-chat-models.js";
import {
  PRODUCTION_DEVICE_OPERATIONS,
  ProductionDeviceControl,
} from "./production-device-control.js";
import type { ProductionDeviceLateReads } from "./production-device-late-reads.js";
import { PRODUCTION_FILES_OPERATIONS, ProductionFilesControl } from "./production-files-control.js";
import { PRODUCTION_HOME_OPERATIONS, ProductionHomeControl } from "./production-home.js";
import {
  inboxApprovalWaitMs,
  makeWayAfter,
  ownerHeardWithinMs,
  productionInbox,
} from "./production-inbox-composition.js";
import { type InboxRunRegistry, ProductionInboxDelivery } from "./production-inbox-delivery.js";
import type { InboxDelivery } from "./production-inbox-worker.js";
import { registerIncomingMailRoute } from "./production-incoming-mail-route.js";
import { lettersInChatReader } from "./production-letters-in-chat.js";
import {
  PRODUCTION_LOGIN_DEVICE_OPERATIONS,
  ProductionLoginDevicesControl,
} from "./production-login-devices-control.js";
import type { MacChromeBridge, MacChromeIdentity } from "./production-mac-chrome.js";
import { type MacChromeCards, macBackTo } from "./production-mac-chrome-cards.js";
import {
  PRODUCTION_MAILBOX_OPERATIONS,
  ProductionMailboxControl,
} from "./production-mailbox-control.js";
import { ProductionMainThread } from "./production-main-thread.js";
import type { ProductionMcpAuthorization } from "./production-mcp-authorization.js";
import { registerMcpAuthorizationRoutes } from "./production-mcp-authorization-routes.js";
import { mcpAgentNames } from "./production-mcp-connections.js";
import {
  PRODUCTION_MCP_CONNECTION_OPERATIONS,
  ProductionMcpConnectionsControl,
} from "./production-mcp-connections-control.js";
import type { ProductionMcpMemoryWriter } from "./production-mcp-memory-writer.js";
import { type ProductionMcpRead, registerMcpReadRoute } from "./production-mcp-read.js";
import type { MemoryBackgroundMonitor } from "./production-memory-background-status.js";
import type { ProductionMemoryClassifier } from "./production-memory-classification.js";
import type { ProductionQueryPrefetch } from "./production-memory-composition.js";
import {
  PRODUCTION_MEMORY_OPERATIONS,
  ProductionMemoryControl,
} from "./production-memory-control.js";
import { undoMemoryChangeBatch } from "./production-memory-dream.js";
import { ProductionMemoryInbox } from "./production-memory-inbox.js";
import { memoryNoticesReader } from "./production-memory-notices.js";
import {
  PRODUCTION_MEMORY_SEARCH_OPERATIONS,
  ProductionMemorySearch,
  type ProductionMemorySearchOptions,
} from "./production-memory-search.js";
import { threadMessageFilesReader } from "./production-message-files.js";
import { messageProjectsReader } from "./production-message-projects.js";
import { flushSensitiveInterceptions } from "./production-model-egress.js";
import { modelRequestTextReader } from "./production-model-request-texts.js";
import { movedWordsReader } from "./production-moved-words.js";
import type { ProductionOwed } from "./production-owed.js";
import {
  PRODUCTION_OWED_OPERATIONS,
  type ProductionOwedControl,
} from "./production-owed-control.js";
import type { ProductionOwnMailSending } from "./production-own-mail-sending.js";
import type { ProductionOwnMailbox } from "./production-own-mailbox.js";
import { ProductionOwnerLetters } from "./production-owner-letters.js";
import {
  ProductionOwnerMessages,
  registerOwnerMessageSource,
} from "./production-owner-messages.js";
import {
  PRODUCTION_OWNER_PREFERENCE_OPERATIONS,
  ProductionOwnerPreferencesControl,
} from "./production-owner-preferences-control.js";
import type { ProductionOwnerSteering } from "./production-owner-steering.js";
import { recordingOwnerStops } from "./production-owner-stops.js";
import { asksForPassword, type ProductionPasswordAsks } from "./production-password-asks.js";
import { passwordLines } from "./production-password-lines.js";
import {
  PRODUCTION_PERCEPTION_OPERATIONS,
  ProductionPerceptionControl,
} from "./production-perception-control.js";
import type { ProductionPerceptionInbox } from "./production-perception-inbox.js";
import type { ProductionPhone } from "./production-phone.js";
import { PRODUCTION_PHONE_OPERATIONS } from "./production-phone-control.js";
import {
  PROACTIVE_GOOGLE_CALLBACK_PATH,
  PRODUCTION_PROACTIVE_OPERATIONS,
  type ProductionProactive,
} from "./production-proactive.js";
import type { ProjectGithub } from "./production-project-github.js";
import {
  PRODUCTION_PROJECT_OPERATIONS,
  ProductionProjectsControl,
  type ProductionProjectsControlOptions,
} from "./production-projects-control.js";
import { ProductionQuietHours } from "./production-quiet-hours.js";
import {
  PRODUCTION_QUIET_HOURS_OPERATIONS,
  ProductionQuietHoursControl,
} from "./production-quiet-hours-control.js";
import type { ProductionRealJobs } from "./production-real-jobs.js";
import type { ProductionReminderInbox } from "./production-reminder-inbox.js";
import type { ProductionReviews } from "./production-reviews.js";
import { ProductionRoundRetry } from "./production-round-retry.js";
import { configuredWorkspaceGrant } from "./production-run-policy.js";
import { ProductionSaidWhileWorking } from "./production-said-while-working.js";
import {
  PRODUCTION_SEARCH_OPERATIONS,
  ProductionSearchControl,
  type ProductionSearchOptions,
} from "./production-search.js";
import {
  PRODUCTION_SENSITIVE_INTERCEPTION_OPERATIONS,
  ProductionSensitiveInterceptionsControl,
} from "./production-sensitive-interceptions-control.js";
import {
  PRODUCTION_SERVER_STATUS_OPERATIONS,
  ProductionServerStatusControl,
  readServerDeployment,
  readServerDisk,
  readServerHost,
} from "./production-server-status-control.js";
import {
  type OwnerSettingsGatewayPort,
  ProductionOwnerSettingsGateway,
} from "./production-settings-gateway.js";
import type { SkillTrialServices } from "./production-skill-composition.js";
import {
  PRODUCTION_SKILL_OPERATIONS,
  type ProductionSkillControl,
} from "./production-skill-control.js";
import { skillTrialAnswered, withdrawSkillTrialCards } from "./production-skill-trial-reports.js";
import type { SoulServices } from "./production-soul-composition.js";
import { PRODUCTION_SOUL_OPERATIONS } from "./production-soul-control.js";
import { createProductionSpeech } from "./production-speech.js";
import {
  PRODUCTION_SPOKEN_DECISION_OPERATIONS,
  ProductionSpokenDecisions,
  spokenMessagesReader,
} from "./production-spoken-decisions.js";
import {
  ProductionStepResults,
  type ProductionStepResultsOptions,
} from "./production-step-results.js";
import {
  cancelSubthreadRuns,
  localTime,
  type ProductionSubthreads,
} from "./production-subthreads.js";
import { ThreadDeletionRetry } from "./production-thread-deletion-retry.js";
import { ProductionTimeZoneInbox } from "./production-time-zone-inbox.js";
import {
  PRODUCTION_TIMER_OPERATIONS,
  ProductionTimerControl,
  type TimerReminders,
} from "./production-timer-control.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import type { ProductionTrials } from "./production-trials.js";
import type { ProductionUntoldResults } from "./production-untold-results.js";
import { createProductionVoice, type ProductionVoiceOptions } from "./production-voice.js";
import { PRODUCTION_WAITING_OPERATIONS, ProductionWaitingControl } from "./production-waiting.js";
import { cancellingWithCards } from "./production-waiting-cards.js";
import { WebPushPresence } from "./production-web-push.js";
import {
  PRODUCTION_WEB_PUSH_OPERATIONS,
  ProductionWebPushControl,
} from "./production-web-push-control.js";
import { ProductionWordsPlacement } from "./production-words-placement.js";
import type { ModelOutageBreaker } from "./retry-backoff.js";

type OwnerId = PayloadProtectionRequest["ownerId"];
type AgentId = PayloadProtectionRequest["agentId"];
type ProductAuthorityFence = ThreadCreateInput["authority"];

export const PRODUCTION_HTTP_COMPOSITION_ERROR_CODES = Object.freeze({
  CONFIGURATION_INCOMPLETE: "PRODUCTION_HTTP_CONFIGURATION_INCOMPLETE",
  AUTHORITY_INVALID: "PRODUCTION_HTTP_AUTHORITY_INVALID",
  SECRET_REFERENCE_INVALID: "PRODUCTION_HTTP_SECRET_REFERENCE_INVALID",
  SECRET_MATERIAL_INVALID: "PRODUCTION_HTTP_SECRET_MATERIAL_INVALID",
  SESSION_INVALID: "PRODUCTION_HTTP_SESSION_INVALID",
} as const);

export type ProductionHttpCompositionErrorCode =
  (typeof PRODUCTION_HTTP_COMPOSITION_ERROR_CODES)[keyof typeof PRODUCTION_HTTP_COMPOSITION_ERROR_CODES];

export class ProductionHttpCompositionError extends Error {
  readonly code: ProductionHttpCompositionErrorCode;

  constructor(code: ProductionHttpCompositionErrorCode) {
    super(code);
    this.name = "ProductionHttpCompositionError";
    this.code = code;
  }
}

const DEVICE_COMMAND_PATHS: ReadonlySet<string> = new Set(
  ["messages", "shares", "threads", "gateway", "approvals/respond", "home/act"].map(
    (route) => `/api/device/v1/${route}`,
  ),
);

const VOICE_COMMAND_PATH = "/api/device/v1/voice";

export interface ProductionHttpCompositionSecretSources {
  readonly provider: HostProviderSecretSource;
  readonly keys: HostSecretMaterialSource;
}

export interface ProductionHttpCompositionOptions {
  readonly ownerTimeZone: OwnerTimeZoneBook;
  readonly ownerScreens?: OwnerScreenBook;
  readonly messageOptions?: ThreadMessageOptionsPort;
  readonly listenUnixSocketPath?: string;
  readonly computer?: Pick<ProductionComputerTools, "placeFile" | "dataPack" | "files">;
  readonly modelCatalog?: DeviceChatCatalog;
  readonly modelAvailability?: DeviceChatModelAvailability;
  readonly modelJobs?: DeviceChatModelJobs;
  readonly live?: Pick<
    ExecutionLiveFeed,
    | "subscribe"
    | "current"
    | "firstEmittedAt"
    | "toolProgressOf"
    | "thoughtOf"
    | "openingOf"
    | "routeSwitchedAt"
    | "revisionOf"
    | "toolContents"
    | "withdrawnItem"
  >;
  readonly openingLine?: Pick<OpeningLine, "readAloud">;
  readonly appFieldTitles?: AppFieldTitles;
  readonly stepResults?: Pick<
    ProductionStepResultsOptions,
    "externalTag" | "generate" | "onFailure"
  >;
  readonly cancelRun?: (
    input: Pick<CancelCoordinatedRunInput, "runId" | "command">,
  ) => Promise<void>;
  readonly pauseCompaction?: () => CompactionPause;
  readonly untoldResults?: Pick<ProductionUntoldResults, "registerSources" | "attach">;
  readonly onCommandAccepted?: (path: string) => void;
  readonly judge?: ProductionVoiceOptions["judge"];
  readonly voiceTalk?: ProductionVoiceOptions["voiceTalk"];
  readonly onWordsNotJudged?: (error: unknown) => void;
  readonly voiceFrontHost?: ProductionVoiceOptions["host"];
  readonly voiceFrontLines?: VoiceFrontLines;
  readonly onVoiceFailure?: ProductionVoiceOptions["onFailure"];
  readonly onVoiceReport?: ProductionVoiceOptions["onReport"];
  readonly onVoicePhoneCondition?: ProductionVoiceOptions["onPhoneCondition"];
  readonly voiceEar?: ProductionVoiceOptions["ear"];
  readonly voicePictures?: ProductionVoiceOptions["voicePictures"];
  readonly onRequestFinished?: (request: HttpGatewayFinishedRequest) => void;
  readonly onClosed?: (closed: HttpGatewayClosedConnections) => void;
  readonly onDeviceAuditFailed?: (failure: DeviceGatewayAuditFailure) => void;
  readonly onSearchIndexDiagnostic?: (event: Record<string, string>) => void;
  readonly deviceActions?: {
    readonly service: DeviceActionService;
    readonly hub: DeviceActionHub;
    readonly files?: ProductionDeviceActionFiles;
    readonly lateReads?: Pick<ProductionDeviceLateReads, "registerSources" | "attach">;
  };
  readonly heldFiles?: (approval: ApprovalRequest) => Promise<void>;
  readonly actionControl?: Pick<ProductionActionControl, "query" | "execute">;
  readonly skillControl?: Pick<ProductionSkillControl, "query" | "execute">;
  readonly skillNotices?: ThreadSkillNoticesPort;
  readonly soul?: Pick<SoulServices, "book" | "control" | "proposals" | "reports" | "start">;
  readonly soulNotices?: ThreadSoulNoticesPort;
  readonly threadSignals?: ThreadSignalHub;
  readonly owedControl?: Pick<ProductionOwedControl, "query" | "execute" | "notices">;
  readonly waitNotices?: ThreadWaitNoticesPort;
  readonly actionTryUndo?: Pick<ProductionActionTryUndo, "registerSource" | "attach">;
  readonly macChromeCards?: Pick<MacChromeCards, "registerSource" | "attach" | "answered">;
  readonly passwordAsks?: Pick<
    ProductionPasswordAsks,
    "registerSource" | "attach" | "answered" | "open"
  >;
  readonly vault?: VaultService;
  readonly browserTools?: Pick<
    ProductionBrowserTools,
    | "signedInSites"
    | "signOutSite"
    | "keptSites"
    | "clearKeptSite"
    | "clearAllKeptSites"
    | "signInFromApp"
    | "onMac"
    | "handedBack"
    | "macBack"
    | "noticeTrouble"
    | "openingAgain"
    | "ownerDeclined"
    | "shownSession"
  >;
  readonly macChrome?: Pick<MacChromeBridge, "open" | "status">;
  readonly projects?: Omit<ProductionProjectsControlOptions, "clock" | "configuration">;
  readonly projectGithub?: Pick<ProjectGithub, "onHeard" | "receive">;
  readonly projectProgram?: DeviceProgramPort;
  readonly deviceNotifications?: {
    readonly hub: DeviceNotificationHub;
    readonly presence: DevicePresence;
    readonly settled: (ids: readonly string[]) => Promise<readonly string[]>;
  };
  readonly onDeviceWarning?: (warning: PairedDeviceWarning) => void;
  readonly onDevicePushFailed?: (error: unknown) => void;
  readonly onHomeDiagnostic?: (event: Record<string, string>) => void;
  readonly onPerceptionLimitWarning?: (warning: PerceptionLimitWarning) => void;
  readonly health?: RuntimeHealthModel;
  readonly modelRoute?: Pick<ModelRouteMonitor, "probe">;
  readonly modelOutage?: ModelOutageBreaker;
  readonly memoryBackgroundStatus?: Pick<MemoryBackgroundMonitor, "refresh">;
  readonly memory?: {
    readonly search?: {
      readonly provider: ProductionSearchOptions["provider"];
      readonly episodes?: ProductionSearchOptions["episodes"];
      readonly embedOutsideRun: ProductionMemorySearchOptions["embedOutsideRun"];
    };
    readonly service: Pick<
      DurableMemoryService,
      | "applyProposal"
      | "correct"
      | "delete"
      | "restore"
      | "restoreVersion"
      | "withdrawWording"
      | "confirm"
      | "revise"
      | "trash"
      | "recover"
      | "archive"
    >;
    readonly externalProposals?: ProductionMcpMemoryWriter;
    readonly mcpSync?: McpMemorySyncStorePort;
    readonly allowances?: Pick<OwnerAllowances, "list" | "days">;
    readonly classifier?: Pick<ProductionMemoryClassifier, "classify" | "split">;
    readonly mentions?: Pick<ProductionChatMentionsOptions, "turns" | "model">;
    readonly importDuplicates?: NonNullable<
      ConstructorParameters<typeof ProductionMemoryControl>[0]["importDuplicates"]
    >;
  };
  readonly webPush?: {
    readonly presence: WebPushPresence;
    readonly applePush?: ProductionApplePush;
  };
  readonly proactive?: ProductionProactive;
  readonly appConnections?: ProductionAppConnections;
  readonly appProfiles?: AppConnectionProfiles;
  readonly chatApps?: {
    readonly adapters: readonly ChatAppAdapter[];
    readonly transcribe: ProductionChatAppsOptions["attachments"]["transcribe"];
    readonly seal: ProactiveSealPort;
    readonly onDiagnostic: ProductionChatAppsOptions["onDiagnostic"];
  };
  readonly phone?: Pick<
    ProductionPhone,
    "control" | "results" | "lockScreenArrived" | "open" | "close"
  >;
  readonly ownMailbox?: {
    readonly mailbox: ProductionOwnMailbox;
    readonly sending?: Pick<ProductionOwnMailSending, "signature">;
    readonly incomingTokenSha256: string;
  };
  readonly inbox?: {
    readonly delivery?: InboxDelivery;
    readonly mainThread?: {
      readonly registry: InboxRunRegistry;
      readonly searchTexts: Map<string, string>;
      readonly externalContent: Pick<ContextExternalContent, "mark">;
      readonly subthreads?: ProductionSubthreads;
      readonly reminders?: ProductionReminderInbox;
      readonly reviews?: ProductionReviews;
      readonly owed?: ProductionOwed;
      readonly recovery?: ProductionToolRecovery;
      readonly trials?: Pick<ProductionTrials, "registerSource" | "attach" | "wake">;
      readonly skillTrials?: Pick<SkillTrialServices, "trials" | "reports">;
      readonly realJobs?: Pick<ProductionRealJobs, "wake">;
      readonly perception?: ProductionPerceptionInbox;
      readonly timerReminders?: TimerReminders;
      readonly steering?: Pick<
        ProductionOwnerSteering,
        "listening" | "deliver" | "steer" | "offer" | "finishingAnswer" | "passOn" | "takeBack"
      >;
      readonly ownerSpokeInLine?: (said: {
        readonly threadId: string;
        readonly runId: string;
      }) => Promise<boolean>;
      readonly wakeRuns: () => void;
    };
    readonly onDiagnostic?: (event: Record<string, string>) => void;
  };
  readonly threadDeletionDiagnostic?: (event: Record<string, string>) => void;
  readonly queryPrefetch?: ProductionQueryPrefetch;
  readonly mcpRead?: {
    readonly read: ProductionMcpRead;
    readonly authorization: ProductionMcpAuthorization;
    readonly onAuthorizationFailure: (error: unknown) => void;
  };
  readonly decisionEmail?: ProductionDecisionEmail;
  readonly configuration: ProductConfiguration;
  readonly repository: SqliteProductStateRepository;
  readonly authority: () => ProductAuthorityFence;
  readonly executionAuthority?: () => import("@himawari-agent/application").AuthorityFence;
  readonly secretSources: ProductionHttpCompositionSecretSources;
  readonly now?: () => Date;
}

export interface ProductionHttpComposition {
  readonly app: FastifyInstance;
  readonly recentAuthentication: RecentAuthenticationGuard;
  readonly threadGateway: AgentThreadGatewayService;
  readonly threadAccess: ThreadGatewayAccessPolicyPort;
  readonly payloadProtector: PayloadProtectorPort;
  readonly payloadAdmission: HttpGatewayPayloadAdmissionPort;
  readonly health: RuntimeHealthModel;
  readonly waiting: Pick<ProductionWaitingControl, "count">;
  readonly perception: Pick<PerceptionService, "reserveModelCost" | "prune">;
  readonly ownerSettings: OwnerSettingsGatewayPort;
  listen(opening?: () => void): Promise<string>;
  stopInbox(): Promise<void>;
  close(): Promise<void>;
}

function compositionError(code: ProductionHttpCompositionErrorCode): never {
  throw new ProductionHttpCompositionError(code);
}

function soleSecret(
  configuration: ProductConfiguration,
  purpose: string,
): { readonly ref: string; readonly version: string } {
  const matches = configuration.secretReferences.filter((entry) => entry.purpose === purpose);
  if (matches.length !== 1 || !matches[0]) {
    return compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.SECRET_REFERENCE_INVALID);
  }
  return matches[0];
}

function assertProductionConfiguration(configuration: ProductConfiguration): void {
  const http = configuration.http;
  const identity = configuration.identity;
  if (!http || !identity) {
    compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.CONFIGURATION_INCOMPLETE);
  }
  const tcp = http.listenSocketPath === undefined;
  if (
    (tcp &&
      ((http.listenHost !== "127.0.0.1" && http.listenHost !== "::1") ||
        !Number.isSafeInteger(http.listenPort) ||
        http.listenPort < 0 ||
        http.listenPort > 65_535)) ||
    !Number.isSafeInteger(http.maximumBodyBytes) ||
    http.maximumBodyBytes < 1 ||
    http.maximumBodyBytes > 16 * 1024 * 1024 ||
    !Number.isSafeInteger(http.heartbeatMilliseconds) ||
    http.heartbeatMilliseconds < 10 ||
    http.heartbeatMilliseconds > 300_000
  ) {
    compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.CONFIGURATION_INCOMPLETE);
  }
  const origin = URL.parse(configuration.publicOrigin);
  if (
    origin === null ||
    origin.origin !== configuration.publicOrigin ||
    (origin.protocol !== "https:" &&
      !(
        !configuration.publicMode &&
        origin.protocol === "http:" &&
        ["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname)
      ))
  ) {
    compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.CONFIGURATION_INCOMPLETE);
  }
}

export function threadSearchKeyReference(configuration: ProductConfiguration): {
  readonly ref: string;
  readonly version: string;
} {
  return soleSecret(configuration, "thread-search");
}

function builtInOwnerIdentity(ownerId: OwnerId): OwnerIdentityStatePort {
  const binding = Object.freeze({
    ownerId,
    externalSubjectRef: `built-in:${ownerId}`,
    boundAt: new Date(0).toISOString(),
    status: "active" as const,
  });
  return Object.freeze({
    readBySubject: async (externalSubjectRef: string) =>
      externalSubjectRef === binding.externalSubjectRef ? binding : undefined,
    readByOwner: async (candidate: OwnerId) => (candidate === ownerId ? binding : undefined),
  });
}

function activeSession(
  sessionState: SessionDeviceStatePort,
  authentication: GatewayAuthenticationContext,
  ownerId: OwnerId,
): Promise<Awaited<ReturnType<SessionDeviceStatePort["findSessionByAuthenticationRef"]>>> {
  return sessionState
    .findSessionByAuthenticationRef(authentication.authenticationRef)
    .then((session) => {
      if (
        !session ||
        session.status !== "active" ||
        session.ownerId !== ownerId ||
        session.deviceId !== authentication.deviceId ||
        authentication.subjectId !== ownerId
      ) {
        return undefined;
      }
      return session;
    });
}

export class ProductionThreadGatewayAccessPolicy implements ThreadGatewayAccessPolicyPort {
  readonly #ownerId: OwnerId;
  readonly #agentId: AgentId;
  readonly #sessions: SessionDeviceStatePort;

  constructor(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly sessions: SessionDeviceStatePort;
  }) {
    this.#ownerId = input.ownerId;
    this.#agentId = input.agentId;
    this.#sessions = input.sessions;
  }

  async authorize(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly message: ThreadGatewayInboundMessage | GatewayV2InboundMessage;
  }): Promise<GatewayAccessDecision> {
    if (
      input.message.scope.ownerId !== this.#ownerId ||
      input.message.scope.agentId !== this.#agentId ||
      input.authentication.ownerId !== this.#ownerId ||
      input.authentication.subjectId !== input.message.actor.actorId
    ) {
      return { allowed: false, reasonCode: "THREAD_SCOPE_MISMATCH" };
    }
    const session = await activeSession(this.#sessions, input.authentication, this.#ownerId);
    if (!session) return { allowed: false, reasonCode: "SESSION_INACTIVE" };
    if (
      input.message.kind === "command" &&
      ["thread.message.submit", "thread.message.submit_configured"].includes(input.message.type) &&
      "sessionId" in input.message.payload &&
      input.message.payload.sessionId !== session.id
    ) {
      return { allowed: false, reasonCode: "SESSION_SCOPE_MISMATCH" };
    }
    return { allowed: true, reasonCode: "OWNER_SESSION_AUTHORIZED" };
  }
}

export class ProductionHttpPayloadAdmission implements HttpGatewayPayloadAdmissionPort {
  readonly #ownerId: OwnerId;
  readonly #agentId: AgentId;
  readonly #sessions: SessionDeviceStatePort;
  readonly #payloads: PayloadStorePort;
  readonly #protector: PayloadProtectorPort;
  readonly #clock: () => string;

  constructor(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly sessions: SessionDeviceStatePort;
    readonly payloads: PayloadStorePort;
    readonly protector: PayloadProtectorPort;
    readonly clock: () => string;
  }) {
    this.#ownerId = input.ownerId;
    this.#agentId = input.agentId;
    this.#sessions = input.sessions;
    this.#payloads = input.payloads;
    this.#protector = input.protector;
    this.#clock = input.clock;
  }

  async protect(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly idempotencyKey: string;
    readonly content: string;
    readonly dataClassification: "private" | "restricted";
    readonly contentType: HttpGatewayPayloadContentType;
  }): Promise<{ readonly payloadRef: string }> {
    const session = await activeSession(this.#sessions, input.authentication, this.#ownerId);
    if (!session || input.authentication.ownerId !== this.#ownerId) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Payload admission requires the active scoped session",
      );
    }
    const payloadRef = `payload:http:${sha256(
      `${input.authentication.authenticationRef}\u0000${input.idempotencyKey}`,
    )}`;
    const contentDigest = `sha256:${sha256(new TextEncoder().encode(input.content))}`;
    const existing = await this.#payloads.get(payloadRef);
    if (existing) {
      if (
        existing.contentDigest !== contentDigest ||
        !sameClassification(existing.dataClassification, input.dataClassification) ||
        existing.contentType !== input.contentType
      ) {
        throw new ApplicationPortError(
          PORT_ERROR_CODES.CONFLICT,
          "Payload idempotency key was reused with different content",
        );
      }
      return Object.freeze({ payloadRef });
    }
    const payload = await this.#protector.protect({
      ownerId: this.#ownerId,
      agentId: this.#agentId,
      ref: payloadRef,
      dataClassification: input.dataClassification,
      contentType: input.contentType,
      plaintext: new TextEncoder().encode(input.content),
      createdAt: this.#clock(),
    });
    try {
      await this.#payloads.put(payload);
    } catch (error) {
      if (!(error instanceof ApplicationPortError) || error.code !== PORT_ERROR_CODES.DUPLICATE) {
        throw error;
      }
      const concurrent = await this.#payloads.get(payloadRef);
      if (
        !concurrent ||
        concurrent.contentDigest !== contentDigest ||
        !sameClassification(concurrent.dataClassification, input.dataClassification) ||
        concurrent.contentType !== input.contentType
      ) {
        throw new ApplicationPortError(
          PORT_ERROR_CODES.CONFLICT,
          "Payload idempotency key was reused with different content",
        );
      }
    }
    return Object.freeze({ payloadRef });
  }
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function authorityForConfiguration(
  configuration: ProductConfiguration,
  authority: ProductAuthorityFence,
): ProductAuthorityFence {
  if (
    authority.deploymentId !== configuration.deploymentId ||
    !Number.isSafeInteger(authority.authorityEpoch) ||
    authority.authorityEpoch < 1 ||
    !Number.isSafeInteger(authority.fencingToken) ||
    authority.fencingToken < 1
  ) {
    compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.AUTHORITY_INVALID);
  }
  return authority;
}

function deviceConnections(
  proactive: ProductionProactive | undefined,
  apps: ProductionAppConnections | undefined,
  profiles: AppConnectionProfiles | undefined,
): DeviceConnectionsPort {
  const gmail = async (source: ProductionProactive) => {
    const [connection, known] = await Promise.all([source.connection(), profiles?.known()]);
    const profile = known?.get(GMAIL_SOURCE.name);
    if (connection.status === "connected")
      profiles?.refresh(GMAIL_SOURCE.name, profile, async (fetchIcon) => ({
        icons: await readWebManifestIcons(new URL(GMAIL_WEB_MANIFEST), fetchIcon),
        canChange: null,
      }));
    return { ...connection, mark: connectionMark(profile) };
  };
  return {
    list: async () => [
      ...(proactive ? [await gmail(proactive)] : []),
      ...(apps ? await apps.list() : []),
    ],
    begin: async ({ connection, ...input }) =>
      proactive && connection === GMAIL_SOURCE.name
        ? proactive.beginAppAuthorization(input)
        : apps?.begin({ ...input, connection }),
    complete: (input) =>
      apps?.owns(input.state)
        ? apps.complete(input)
        : proactive
          ? proactive.completeAppAuthorization(input)
          : Promise.resolve("failed"),
    disconnect: async ({ connection }) =>
      apps && (await apps.definition(connection)) ? apps.disconnect(connection) : undefined,
    add: async (input) => apps?.add(input),
    remove: async ({ connection }) => apps?.remove(connection),
  };
}

export function registerAppConnectionRoutes(
  app: FastifyInstance,
  connections: ProductionAppConnections,
): void {
  app.get(APP_CONNECTIONS_CLIENT_METADATA_PATH, async (_request, reply) =>
    reply
      .header("cache-control", "public, max-age=300")
      .type("application/json")
      .send(JSON.stringify(connections.clientMetadataDocument())),
  );
  app.get(APP_CONNECTIONS_CALLBACK_PATH, async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const text = (key: string) =>
      typeof query[key] === "string" && (query[key] as string).length <= 2048
        ? (query[key] as string)
        : null;
    const back = connections.callback({
      state: text("state"),
      code: text("code"),
      error: text("error"),
      iss: text("iss"),
    });
    if (back === undefined) return reply.code(400).header("cache-control", "no-store").send();
    return reply
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .redirect(back, 303);
  });
}

export function registerProactiveRoutes(
  app: FastifyInstance,
  proactive: ProductionProactive,
): void {
  app.get(PROACTIVE_GOOGLE_CALLBACK_PATH, async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const text = (key: string) =>
      typeof query[key] === "string" && (query[key] as string).length <= 2048
        ? (query[key] as string)
        : null;
    const back = proactive.appCallback({
      state: text("state"),
      code: text("code"),
      error: text("error"),
    });
    if (back === undefined) return reply.code(400).header("cache-control", "no-store").send();
    return reply
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .redirect(back, 303);
  });
}

function routeOptions(
  configuration: ProductConfiguration,
  threadGateway: AgentThreadGatewayService,
  payloadAdmission: ProductionHttpPayloadAdmission,
  payloadRead: BrowserTextPayloadReader,
  health: RuntimeHealthModel,
  authority: ProductAuthorityFence,
  memoryAvailable: boolean,
  proactiveAvailable: boolean,
  decisionEmailAvailable: boolean,
  mcpConnectionsAvailable: boolean,
  searchAvailable: boolean,
  timersAvailable: boolean,
  actionsAvailable: boolean,
  skillsAvailable: boolean,
  soulAvailable: boolean,
  mailboxAvailable: boolean,
  owedAvailable: boolean,
  projectsAvailable: boolean,
  phoneAvailable: boolean,
): HttpGatewayServerOptions {
  const http = configuration.http;
  const operatorInstance = configuration.runPolicy?.operator === true;
  if (!http || !configuration.identity) {
    return compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.CONFIGURATION_INCOMPLETE);
  }
  return {
    threadGateway,
    publicOrigin: configuration.publicOrigin,
    maximumBodyBytes: http.maximumBodyBytes,
    heartbeatMilliseconds: http.heartbeatMilliseconds,
    health,
    browserConfiguration: {
      installedGatewayV2Operations: [
        ...PRODUCTION_APPROVAL_OPERATIONS,
        ...(memoryAvailable ? PRODUCTION_MEMORY_OPERATIONS : []),
        ...PRODUCTION_WEB_PUSH_OPERATIONS,
        ...(proactiveAvailable ? PRODUCTION_PROACTIVE_OPERATIONS : []),
        ...(decisionEmailAvailable ? PRODUCTION_DECISION_EMAIL_OPERATIONS : []),
        ...PRODUCTION_OWNER_PREFERENCE_OPERATIONS,
        ...(memoryAvailable ? PRODUCTION_QUIET_HOURS_OPERATIONS : []),
        ...PRODUCTION_SENSITIVE_INTERCEPTION_OPERATIONS,
        ...PRODUCTION_SERVER_STATUS_OPERATIONS,
        ...(operatorInstance ? PRODUCTION_DEVELOPER_OPERATIONS : []),
        ...PRODUCTION_APP_REPORT_OPERATIONS,
        ...PRODUCTION_DEVICE_OPERATIONS,
        ...PRODUCTION_HOME_OPERATIONS,
        ...PRODUCTION_WAITING_OPERATIONS,
        ...(searchAvailable ? PRODUCTION_SEARCH_OPERATIONS : []),
        ...(searchAvailable ? PRODUCTION_MEMORY_SEARCH_OPERATIONS : []),
        ...PRODUCTION_DATA_EXPORT_OPERATIONS,
        ...(memoryAvailable ? PRODUCTION_CHAT_DELETION_OPERATIONS : []),
        ...PRODUCTION_FILES_OPERATIONS,
        ...PRODUCTION_SPOKEN_DECISION_OPERATIONS,
        ...PRODUCTION_LOGIN_DEVICE_OPERATIONS,
        ...(mcpConnectionsAvailable ? PRODUCTION_MCP_CONNECTION_OPERATIONS : []),
        ...PRODUCTION_PERCEPTION_OPERATIONS,
        ...(timersAvailable ? PRODUCTION_TIMER_OPERATIONS : []),
        ...(actionsAvailable ? PRODUCTION_ACTION_OPERATIONS : []),
        ...(skillsAvailable ? PRODUCTION_SKILL_OPERATIONS : []),
        ...(soulAvailable ? PRODUCTION_SOUL_OPERATIONS : []),
        ...(mailboxAvailable ? PRODUCTION_MAILBOX_OPERATIONS : []),
        ...(owedAvailable ? PRODUCTION_OWED_OPERATIONS : []),
        ...(projectsAvailable ? PRODUCTION_PROJECT_OPERATIONS : []),
        ...(phoneAvailable ? PRODUCTION_PHONE_OPERATIONS : []),
      ],
      agentId: configuration.agentId,
      deploymentId: configuration.deploymentId,
      authorityEpoch: authority.authorityEpoch,
      fencingToken: authority.fencingToken,
    },
    payloadAdmission,
    payloadRead,
  };
}

const CHAT_DELETION_COMPUTER_LIMIT_MS = 5 * 60_000;

export async function createProductionHttpComposition(
  options: ProductionHttpCompositionOptions,
): Promise<ProductionHttpComposition> {
  const { configuration, repository, secretSources } = options;
  const unixSocketPath = options.listenUnixSocketPath ?? configuration.http?.listenSocketPath;
  let unixSocketIdentity: UnixSocketIdentity | undefined;
  if (unixSocketPath !== undefined) {
    if (!path.isAbsolute(unixSocketPath) || path.normalize(unixSocketPath) !== unixSocketPath)
      compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.CONFIGURATION_INCOMPLETE);
    assertUnixSocketPathLength(unixSocketPath);
  }
  const httpConfiguration = configuration.http;
  const identityConfiguration = configuration.identity;
  if (!httpConfiguration || !identityConfiguration) {
    compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.CONFIGURATION_INCOMPLETE);
  }
  assertProductionConfiguration(configuration);
  assertProductionSecretSource(secretSources.provider);
  assertProductionSecretSource(secretSources.keys);
  const authority = authorityForConfiguration(configuration, options.authority());
  const now = options.now ?? (() => new Date());
  const clock = () => now().toISOString();
  const ownerId = configuration.ownerId;
  const agentId = configuration.agentId;
  const operatorInstance = configuration.runPolicy?.operator === true;
  const sessionsState = repository.sessionDeviceState();
  const deviceConfiguration = configuration.runPolicy?.device ?? {
    ...DEVICE_CONFIGURATION_DEFAULTS,
    limits: defaultDeviceHardLimits(),
  };
  const chatModel = configuration.modelDescriptors.find(
    (descriptor) => descriptor.role === "primary",
  );
  const chatAttachments = Object.freeze({
    images:
      options.modelCatalog?.entries().find((entry) => entry.ref === chatModel?.ref)?.images ??
      chatModel?.input.includes("image") ??
      false,
  });
  const deviceModels = deviceChatModels({
    catalog: options.modelCatalog,
    configuration,
    preferences: repository.ownerPreferences(),
    ...(options.modelAvailability ? { availability: options.modelAvailability } : {}),
    ...(options.modelJobs ? { modelJobs: options.modelJobs } : {}),
  });
  const speech = createProductionSpeech(configuration, (ref, version) =>
    secretSources.provider.resolve(ref, version),
  );
  const payloadKey = soleSecret(configuration, "payload-encryption");
  const payloadProtector = new EnvelopePayloadProtector({
    keys: secretSources.keys,
    activeKey: { keyRef: payloadKey.ref, kekVersion: payloadKey.version, dekVersion: "dek-v1" },
  });
  const recordVoiceTiming = deviceVoiceTimingRecorder({
    ownerId,
    agentId,
    trace: repository.traceStore(),
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    now: clock,
    ...(options.live
      ? { firstTextEmittedAt: (runId: string) => options.live?.firstEmittedAt(runId) ?? null }
      : {}),
  });
  const listVoiceTiming = deviceVoiceTimingLister({
    ownerId,
    agentId,
    trace: repository.traceStore(),
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
  });
  const strongSecret = async (reference: { readonly ref: string; readonly version: string }) => {
    const material = await secretSources.keys.resolve(reference.ref, reference.version);
    if (material.byteLength < 32)
      compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.SECRET_MATERIAL_INVALID);
    return material;
  };
  const searchKeyMaterial = await strongSecret(threadSearchKeyReference(configuration));
  const identityState = builtInOwnerIdentity(ownerId);
  const recentAuthentication = new RecentAuthenticationGuard({
    identityState,
    sessionState: sessionsState,
    policy: identityConfiguration.recentAuthentication,
    now: clock,
  });
  const threads = repository.threadRepository();
  const cancelWithCards = options.cancelRun
    ? cancellingWithCards(
        { ownerId, agentId, approvals: repository.authorizationStore(), clock: { now: clock } },
        options.cancelRun,
      )
    : undefined;
  let wakeInbox: () => void = () => undefined;
  const threadCommands = new ThreadCommandService({
    repository: threads,
    clock: { now: clock },
    authority: () => authorityForConfiguration(configuration, options.authority()),
    ...(options.inbox?.mainThread ? { ownerInbox: { queued: () => wakeInbox() } } : {}),
  });
  const answeringAgain = {
    ownerId,
    agentId,
    threads,
    commands: threadCommands,
    modelSelection: async () =>
      ((await deviceModels?.ownerChoice({ ownerId, agentId })) as RunModelSelection | null) ?? null,
    wakeRuns: () => options.inbox?.mainThread?.wakeRuns(),
    clock: { now: clock },
  };
  const roundRetry = new ProductionRoundRetry(answeringAgain);
  const wordsPlacement = new ProductionWordsPlacement({
    ...answeringAgain,
    ...(options.inbox?.mainThread?.steering ? { steering: options.inbox.mainThread.steering } : {}),
    ...(cancelWithCards ? { cancelRun: cancelWithCards } : {}),
  });
  const threadDeletion = new ThreadDeletionCoordinationService({
    repository: threads,
    clock: { now: clock },
    authority: () => authorityForConfiguration(configuration, options.authority()),
    recentAuthentication,
  });
  const mainThread = new ProductionMainThread({
    ownerId,
    agentId,
    threads,
    commands: threadCommands,
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    clock: { now: clock },
  });
  const backgroundWork = options.inbox?.mainThread?.subthreads;
  const execution = new ThreadExecutionProjection({
    threads,
    checkpoints: repository.runCheckpointStore(ownerId, agentId, authority),
    memories: repository.productMemoryState(),
    trace: repository.traceStore(),
    payloads: () => repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    ...(options.live ? { live: options.live } : {}),
    ...(options.appFieldTitles ? { appFieldTitles: options.appFieldTitles } : {}),
  });
  const messageFiles = threadMessageFilesReader(repository.threadArtifacts(), threads);
  const chatAppTitle = (app: string) =>
    options.chatApps?.adapters.find(({ name }) => name === app)?.title ?? app;
  const accounts = new RunAccountReader({
    ownerId,
    agentId,
    trace: repository.traceStore(),
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
  });
  const threadAdapter = new ProductThreadGatewayAdapter({
    ...(options.stepResults
      ? {
          stepResults: new ProductionStepResults({
            ...options.stepResults,
            ownerId,
            agentId,
            store: repository.stepResults(),
            execution,
            payloads: repository.payloadStore(ownerId, agentId),
            protector: payloadProtector,
            clock: { now: clock },
          }),
        }
      : {}),
    ...(backgroundWork
      ? {
          backgroundWork: {
            read: () => backgroundWork.backgroundWork(),
            roundsInBackground: () => backgroundWork.roundsInBackground(),
            taskTree: (runId: string) => backgroundWork.taskTree(runId),
            onlineComputer: (subthreadId: string) => backgroundWork.onlineComputer(subthreadId),
            rounds: (runIds: readonly string[]) => backgroundWork.rounds(runIds),
            stop: (input: { readonly threadId: string; readonly matter: string | null }) =>
              backgroundWork.stopByOwner(input),
          },
        }
      : {}),
    ...(options.messageOptions ? { messageOptions: options.messageOptions } : {}),
    spokenMessages: spokenMessagesReader(repository.decisionLedger()),
    memoryNotices: memoryNoticesReader(repository.memoryChangeBatches(), repository.memoryBook()),
    ...(options.ownMailbox ? { letters: lettersInChatReader(options.ownMailbox.mailbox) } : {}),
    messageProjects: messageProjectsReader(repository.projects()),
    movedWords: movedWordsReader({
      store: repository.projects(),
      threads,
      mainThread: () => mainThread.read(),
    }),
    ...(options.skillNotices ? { skillNotices: options.skillNotices } : {}),
    ...(options.owedControl ? { owedNotices: options.owedControl } : {}),
    ...(options.waitNotices ? { waitNotices: options.waitNotices } : {}),
    ...(options.soulNotices ? { soulNotices: options.soulNotices } : {}),
    chatAppTitle,
    messageFiles,
    validateModelSelection: (selection, classification) => {
      const model = options.modelCatalog
        ?.entries()
        .find((entry) => entry.ref === selection.modelRef);
      const descriptor = configuration.modelDescriptors.find(
        (entry) => entry.ref === selection.modelRef && entry.role !== "embedding",
      );
      if (
        !model ||
        (selection.thinkingLevel !== null &&
          !model.thinkingLevels.includes(selection.thinkingLevel)) ||
        !descriptor ||
        !isModelVisible(classification)
      )
        throw new ApplicationPortError(
          PORT_ERROR_CODES.NOT_AUTHORITATIVE,
          "MODEL_SELECTION_NOT_ALLOWED",
        );
    },
    ...(cancelWithCards
      ? {
          cancelRun: recordingOwnerStops({
            cancelRun: cancelWithCards,
            metrics: repository.developerMetrics(),
            ownerId,
            agentId,
            clock,
            onFailure: (error) =>
              options.inbox?.onDiagnostic?.({
                event: "owner-stop.record_failed",
                code: error instanceof Error ? error.name : "unknown",
              }),
          }),
        }
      : {}),
    ...(options.live ? { live: options.live } : {}),
    saidWords: async (runId) => {
      try {
        return (await accounts.read(runId)).answered;
      } catch (error) {
        options.inbox?.onDiagnostic?.({
          event: "said-words.read_failed",
          code: error instanceof Error ? error.name : "unknown",
        });
        return [];
      }
    },
    execution,
    retryRun: (input) => roundRetry.retry(input),
    ...(ownerHeardWithinMs(configuration) === undefined
      ? {}
      : { placeWords: (input) => wordsPlacement.place(input) }),
    repository: threads,
    commands: threadCommands,
    queries: new ThreadQueryService(threads),
    forks: new ThreadForkService({
      repository: threads,
      clock: { now: clock },
      authority: () => authorityForConfiguration(configuration, options.authority()),
    }),
    deletion: threadDeletion,
    mainThread,
    clock: { now: clock },
    changes: repository.storedChanges(),
  });
  const threadAccess = new ProductionThreadGatewayAccessPolicy({
    ownerId,
    agentId,
    sessions: sessionsState,
  });
  const threadGateway = new AgentThreadGatewayService({
    access: threadAccess,
    changes: repository.storedChanges(),
    controlPlane: threadAdapter,
    reads: threadAdapter,
  });
  const payloadAdmission = new ProductionHttpPayloadAdmission({
    ownerId,
    agentId,
    sessions: sessionsState,
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    clock,
  });
  const payloadRead = new BrowserTextPayloadReader({
    payloads: () => repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
  });
  const chatFiles = productionChatFiles({
    stateRoot: configuration.stateRoot,
    ownerId,
    agentId,
    threads: repository.threadRepository(),
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    admission: payloadAdmission,
    ...(options.computer ? { computer: options.computer } : {}),
    grant: configuredWorkspaceGrant(configuration, repository, { now: clock }),
    contextWindow: chatModel && "contextWindow" in chatModel ? chatModel.contextWindow : undefined,
    now,
  });
  const files = new BrowserThreadFiles({
    ownerId,
    agentId,
    store: repository.threadArtifacts(),
    payloads: () => repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
  });
  const searchKey = createHmac("sha256", searchKeyMaterial)
    .update("himawari.search.key.v2")
    .digest();
  const searchTokenizer = new ScopedThreadSearchTokenizer({
    keys: { resolve: async () => searchKey },
    projectionVersion: `thread-search-v2:${createHash("sha256").update(searchKey).digest("hex").slice(0, 24)}`,
  });
  const reportSearchIndex = (event: string, error: unknown, extra: Record<string, string> = {}) =>
    options.onSearchIndexDiagnostic?.({
      event,
      ...extra,
      error: error instanceof Error ? error.message : String(error),
    });
  const searchProjector = new ThreadSearchProjector({
    sources: repository.threadSearchProjectionSource(),
    threads,
    reader: payloadRead,
    tokenizer: searchTokenizer,
    onSourceSkipped: (source, error) =>
      reportSearchIndex("thread_search.source_skipped", error, {
        threadId: source.threadId,
        kind: source.kind,
      }),
  });

  const searchIndexer = new ThreadSearchBackgroundIndexer({
    synchronize: () =>
      searchProjector.synchronize({
        authentication: {
          subjectId: "thread-search-indexer",
          ownerId,
          deviceId: "thread-search-indexer",
          authenticatedAt: clock(),
          authenticationRef: "thread-search-indexer",
        },
        agentId,
      }),
    onError: (error) => reportSearchIndex("thread_search.background_failed", error),
    intervalMs: 5_000,
  });
  const health = options.health ?? new RuntimeHealthModel({ publicMode: true, now: clock });
  const memoryPayloads = repository.payloadStore(ownerId, agentId);
  const retentionDeletion = () =>
    new SqliteGovernedDeletionAdapter({
      stateRoot: configuration.stateRoot,
      databasePath: path.join(configuration.stateRoot, "data", "product.sqlite"),
      ownerId,
      agentId,
      now: clock,
    });
  const ensureMainThread = () =>
    mainThread.ensure().then(
      () => undefined,
      (error: unknown) =>
        options.threadDeletionDiagnostic?.({
          code: "thread.main_ensure_failed",
          error: error instanceof Error ? error.name : "unknown",
        }),
    );
  const threadDeletionRetry = new ThreadDeletionRetry({
    deletion: {
      retryIncompleteThreadDeletions: (input) =>
        retentionDeletion().retryIncompleteThreadDeletions(input),
      deleteLegacyThreads: (input) => retentionDeletion().deleteLegacyThreads(input),
    },
    ...(options.threadDeletionDiagnostic ? { onDiagnostic: options.threadDeletionDiagnostic } : {}),
  });
  const mainThreadInbox = options.inbox?.mainThread;
  let ownerSpoke: () => void = () => undefined;
  const ownerMessages = mainThreadInbox
    ? new ProductionOwnerMessages({
        ownerId,
        agentId,
        threads,
        ...(mainThreadInbox.steering ? { steering: mainThreadInbox.steering } : {}),
        ...(mainThreadInbox.ownerSpokeInLine ? { passOn: mainThreadInbox.ownerSpokeInLine } : {}),
        limit: () =>
          configuration.runPolicy?.inbox?.eventsPerRun ?? INBOX_LOOP_DEFAULTS.eventsPerRun,
        clock: { now: clock },
        waitMs: makeWayAfter(configuration).ownerWaitMs,
        ...(ownerHeardWithinMs(configuration) === undefined
          ? {}
          : {
              whileWorking: new ProductionSaidWhileWorking({
                ownerId,
                agentId,
                threads,
                payloads: memoryPayloads,
                protector: payloadProtector,
                judge: options.judge,
                steps: async (threadId, run) => {
                  const thread = await threads.read(ownerId, agentId, threadId);
                  return thread
                    ? execution.recentSteps({
                        ownerId,
                        agentId,
                        threadId,
                        answerLocale: thread.answerLocale,
                        run,
                      })
                    : [];
                },
                onFailure: (error) => options.onWordsNotJudged?.(error),
              }),
            }),
        released: () => {
          ownerSpoke();
          mainThreadInbox.wakeRuns();
        },
      })
    : undefined;
  const mainInboxDelivery = mainThreadInbox
    ? new ProductionInboxDelivery({
        ownerId,
        agentId,
        mainThread,
        threads,
        changes: repository.storedChanges(),
        commands: threadCommands,
        runs: repository.runLifecycle(ownerId, agentId, authority),
        ledger: repository.decisionLedger(),
        externalContent: mainThreadInbox.externalContent,
        registry: mainThreadInbox.registry,
        searchTexts: mainThreadInbox.searchTexts,
        payloads: repository.payloadStore(ownerId, agentId),
        protector: payloadProtector,
        clock: { now: clock },
        approvalWaitMs: inboxApprovalWaitMs(configuration),
        makeWayAfter: makeWayAfter(configuration),
        eventsHeldBack: () => options.modelOutage?.allows(clock()) === false,
        madeWay: () => mainThreadInbox.wakeRuns(),
        ...(cancelWithCards ? { cancelRun: cancelWithCards } : {}),
        ...(mainThreadInbox.subthreads ? { subthreads: mainThreadInbox.subthreads } : {}),
        ...(mainThreadInbox.steering
          ? {
              steerRun: (runId, ref, text, fromAbove) =>
                mainThreadInbox.steering?.steer(runId, {
                  ref,
                  modelContent: text,
                  ...(fromAbove && ownerHeardWithinMs(configuration) !== undefined
                    ? { cutsIn: true as const }
                    : {}),
                }) ?? false,
            }
          : {}),
        checkpoints: repository.runCheckpointStore(ownerId, agentId, authority),
        ...(mainThreadInbox.reminders ? { reminders: mainThreadInbox.reminders } : {}),
        ...(ownerMessages ? { ownerMessages } : {}),
        ...(options.ownMailbox
          ? {
              ownerLetters: new ProductionOwnerLetters({
                ownerId,
                agentId,
                mailbox: () => options.ownMailbox?.mailbox,
                commands: threadCommands,
                push: repository.webPush(),
                payloads: repository.payloadStore(ownerId, agentId),
                protector: payloadProtector,
                clock: { now: clock },
              }),
            }
          : {}),
        wakeRuns: mainThreadInbox.wakeRuns,
        ...(options.browserTools
          ? {
              handedBack: handedBackTo(repository.authorizationStore(), options.browserTools),
              macBack: macBackTo(repository.authorizationStore(), options.browserTools),
            }
          : {}),
      })
    : undefined;
  if (mainInboxDelivery) ownerSpoke = () => mainInboxDelivery.ownerSpoke();
  const inboxDelivery = options.inbox?.delivery ?? mainInboxDelivery;
  const inbox = productionInbox({
    configuration,
    repository,
    payloads: memoryPayloads,
    protector: payloadProtector,
    clock,
    ...(inboxDelivery ? { delivery: inboxDelivery } : {}),
    ...(options.modelOutage ? { model: options.modelOutage } : {}),
    ...(options.inbox?.onDiagnostic ? { onDiagnostic: options.inbox.onDiagnostic } : {}),
  });
  if (mainThreadInbox) {
    registerOwnerMessageSource(inbox.inbox.sources);
    const loop = inbox.loop;
    if (loop) {
      wakeInbox = () => loop.wake();
      options.projectGithub?.onHeard(wakeInbox);
    }
  }
  const reminderInbox = mainThreadInbox?.reminders;
  if (reminderInbox) {
    reminderInbox.registerSource(inbox.inbox.sources);
    reminderInbox.attach(inbox.inbox);
    reminderInbox.start();
  }
  const reviews = mainThreadInbox?.reviews;
  if (reviews) {
    reviews.registerSource(inbox.inbox.sources);
    reviews.attach(inbox.inbox);
    reviews.start();
  }
  const recovery = mainThreadInbox?.recovery;
  if (recovery) {
    recovery.registerSource(inbox.inbox.sources);
    recovery.attach(inbox.inbox);
    recovery.start();
  }
  const owed = mainThreadInbox?.owed;
  if (owed) {
    owed.registerSource(inbox.inbox.sources);
    owed.attach(inbox.inbox);
    owed.start();
  }
  const chatApps =
    options.chatApps && mainThreadInbox
      ? new ProductionChatApps({
          scope: { ownerId, agentId },
          adapters: options.chatApps.adapters,
          publicOrigin: configuration.publicOrigin,
          store: repository.chatApps(),
          seal: options.chatApps.seal,
          payloads: repository.payloadStore(ownerId, agentId),
          protector: payloadProtector,
          push: repository.webPush(),
          attachments: {
            files: chatFiles,
            fileBytes: () => deviceConfiguration.limits["device.upload.file_bytes"],
            transcribe: options.chatApps.transcribe,
          },
          intake: {
            threads,
            mainThread: () => mainThread.ensure(),
            commands: threadCommands,
            ownerChoice: async () =>
              ((await deviceModels?.ownerChoice?.({ ownerId, agentId })) ??
                null) as RunModelSelection | null,
            admitted: () => searchIndexer.kick(),
          },
          replies: {
            fileNames: async (turn, answer) =>
              (
                (
                  await messageFiles.files({
                    ownerId,
                    agentId,
                    threadId: turn.threadId,
                    messages: await threads.readCommittedMessagesByIds({
                      ownerId,
                      agentId,
                      threadId: turn.threadId as never,
                      messageIds: [answer.messageId as never],
                    }),
                  })
                ).get(answer.messageId) ?? []
              ).map(({ name }) => name),
            approvals: async (runId) =>
              (
                await repository
                  .authorizationStore()
                  .listApprovals(ownerId, agentId, { status: "pending" })
              )
                .filter((approval) => approval.runId === runId)
                .map((approval) => ({
                  id: approval.id,
                  asksForPassword: asksForPassword(approval),
                })),
          },
          now: clock,
          onDiagnostic: options.chatApps.onDiagnostic,
        })
      : undefined;
  const approvalRuns = repository.runLifecycle(ownerId, agentId, authority);
  const approvalAnswers = mainThreadInbox
    ? new ProductionApprovalAnswers({
        threadOf: async (runId) => (await approvalRuns.readRun(runId as never))?.run.threadId,
        mainThread,
      })
    : undefined;
  if (approvalAnswers) {
    approvalAnswers.registerSource(inbox.inbox.sources);
    approvalAnswers.attach(inbox.inbox);
  }
  const ownBrowser = options.browserTools;
  const browserHandOvers =
    mainThreadInbox && ownBrowser
      ? new ProductionBrowserHandOvers({
          mainThread,
          clearSite: (host) => ownBrowser.clearKeptSite(host),
          stopAsking: (left) => ownBrowser.ownerDeclined(left),
          openSubthread: async (threadId) => Boolean(await subthreads?.open(threadId)),
        })
      : undefined;
  if (browserHandOvers) {
    browserHandOvers.registerSource(inbox.inbox.sources);
    browserHandOvers.attach(inbox.inbox);
  }
  if (mainThreadInbox && options.untoldResults) {
    options.untoldResults.registerSources(inbox.inbox.sources);
    await options.untoldResults.attach({ inbox: inbox.inbox, mainThread });
  }
  const lateReads = options.deviceActions?.lateReads;
  if (mainThreadInbox && lateReads) {
    lateReads.registerSources(inbox.inbox.sources);
    const { steering } = mainThreadInbox;
    lateReads.attach({
      inbox: inbox.inbox,
      mainThread,
      ...(steering ? { steerRun: (runId, note) => steering.steer(runId, note) } : {}),
    });
  }
  const macChromeCards = mainThreadInbox && options.macChromeCards;
  if (macChromeCards) {
    macChromeCards.registerSource(inbox.inbox.sources);
    macChromeCards.attach(inbox.inbox, {
      mainThread,
      openSubthread: async (threadId) => Boolean(await subthreads?.open(threadId)),
    });
  }
  const passwordAsks = mainThreadInbox && options.passwordAsks;
  if (passwordAsks) {
    passwordAsks.registerSource(inbox.inbox.sources);
    passwordAsks.attach(inbox.inbox, {
      mainThread,
      openSubthread: async (threadId) => Boolean(await subthreads?.open(threadId)),
    });
  }
  if (mainThreadInbox && options.actionTryUndo) {
    options.actionTryUndo.registerSource(inbox.inbox.sources);
    options.actionTryUndo.attach(inbox.inbox);
  }
  const memoryInbox = mainThreadInbox
    ? new ProductionMemoryInbox({
        ownerId,
        agentId,
        state: repository.productMemoryState(),
        mainThread,
        formatTime: (iso) => localTime(iso, options.ownerTimeZone.current()),
        clock: { now: clock },
        onFailure: (error: unknown) =>
          options.inbox?.onDiagnostic?.({
            event: "inbox.memory_source_failed",
            error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
          }),
      })
    : undefined;
  if (memoryInbox) {
    memoryInbox.registerSource(inbox.inbox.sources);
    memoryInbox.attach(inbox.inbox);
  }
  const perceptionInbox = mainThreadInbox?.perception;
  if (perceptionInbox) {
    perceptionInbox.registerSource(inbox.inbox.sources);
    perceptionInbox.attach(inbox.inbox);
  }
  if (mainThreadInbox) {
    const timerReminders = mainThreadInbox.timerReminders;
    const timeZoneInbox = new ProductionTimeZoneInbox({
      timeZone: options.ownerTimeZone,
      deviceName: async (deviceId) => (await repository.pairedDevices().readDevice(deviceId))?.name,
      ...(timerReminders
        ? { reminders: (windowMs: number) => timerReminders.writer.list(windowMs) }
        : {}),
      onFailure: (error) =>
        options.inbox?.onDiagnostic?.({
          event: "time_zone_inbox.failed",
          error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
        }),
    });
    timeZoneInbox.registerSource(inbox.inbox.sources);
    timeZoneInbox.attach(inbox.inbox);
  }
  const subthreads = mainThreadInbox?.subthreads;
  if (subthreads) {
    subthreads.registerSources(inbox.inbox.sources);
    const cancelRun = options.cancelRun;
    subthreads.attach({
      inbox: inbox.inbox,
      ...(cancelRun
        ? {
            cancelThreadRuns: cancelSubthreadRuns({
              listRuns: (threadId) =>
                threads.listRuns(ownerId, agentId, threadId as never, { unfinished: true }),
              cancelRun,
              onFailure: (runId, error) =>
                options.inbox?.onDiagnostic?.({
                  event: "subthread.run_cancel_failed",
                  runId,
                  code:
                    error instanceof ApplicationPortError
                      ? error.code
                      : error instanceof Error
                        ? error.name
                        : "unknown",
                  error: error instanceof Error ? error.message.slice(0, 160) : "unknown",
                }),
            }),
          }
        : {}),
    });
    subthreads.startTimers();
  }
  const trials = mainThreadInbox?.trials;
  if (trials) {
    trials.registerSource(inbox.inbox.sources);
    trials.attach(inbox.inbox);
    trials.wake();
  }
  const skillTrials = mainThreadInbox?.skillTrials;
  if (skillTrials) {
    skillTrials.reports.registerSource(inbox.inbox.sources);
    skillTrials.reports.attach(inbox.inbox);
    skillTrials.trials.wake();
  }
  const soul = mainThreadInbox ? options.soul : undefined;
  if (soul) {
    soul.reports.registerSource(inbox.inbox.sources);
    soul.reports.attach(inbox.inbox);
    soul.start();
  }
  mainThreadInbox?.realJobs?.wake();
  const proactive = options.proactive;
  if (proactive) {
    inbox.inbox.sources.register({
      kind: MAIL_INBOX_SOURCE_KIND,
      describe: "新邮件",
      label: {
        zh: "收到新邮件后",
        en: "After a new email arrived",
        ja: "新しいメールを受け取って",
      },
      externalContent: true,
      fromOwner: false,
      priority: 5,
      reread: (sourceRef, signal) => proactive.rereadMailForInbox(sourceRef, signal),
    });
    proactive.attachInbox(inbox.inbox);
  }
  const ownMailbox = options.ownMailbox?.mailbox;
  if (ownMailbox) {
    ownMailbox.registerSources(inbox.inbox.sources);
    await ownMailbox.attachInbox(inbox.inbox);
  }
  if (options.phone) {
    options.phone.results.registerSources(inbox.inbox.sources);
    options.phone.results.attach(inbox.inbox);
  }
  const quietHours = options.memory
    ? new ProductionQuietHours({
        configuration,
        rules: repository.ownerRules(),
        clock: { now: clock },
      })
    : undefined;
  const agentNames = () => mcpAgentNames(repository.mcpConnections(), { ownerId, agentId });
  const memoryControl = options.memory
    ? new ProductionMemoryControl({
        configuration,
        state: repository.productMemoryState(),
        jobs: repository.memoryProjectionJobs(),
        unitOfWork: repository.unitOfWork(),
        memory: options.memory.service,
        profile: new OwnerProfileService({
          state: repository.productMemoryState(),
          pins: repository.memoryBook(),
          readText: async (record) => {
            const payload = await memoryPayloads.get(record.contentRef);
            if (!payload || payload.contentType !== "text/plain") return undefined;
            return new TextDecoder("utf-8", { fatal: true }).decode(
              await payloadProtector.unprotect({ ownerId, agentId, payload }),
            );
          },
          storeText: async () => {},
          digest: (text) => createHash("sha256").update(text).digest("hex"),
          timeZone: options.ownerTimeZone,
        }),
        basis: repository.memoryBasis(),
        changeBatches: {
          store: repository.memoryChangeBatches(),
          undo: (batchId) =>
            options.memory
              ? undoMemoryChangeBatch(
                  {
                    store: repository.memoryChangeBatches(),
                    state: repository.productMemoryState(),
                    memory: options.memory.service,
                    book: repository.memoryBook(),
                    clock: { now: clock },
                  },
                  { ownerId, agentId },
                  batchId,
                )
              : Promise.resolve(),
        },
        reminders: repository.memoryReminders(),
        reviews: repository.memoryReviews(),
        book: repository.memoryBook(),
        ledger: repository.decisionLedger(),
        ...(options.memory.allowances ? { allowances: options.memory.allowances } : {}),
        payloads: memoryPayloads,
        protector: payloadProtector,
        clock: { now: clock },
        timeZone: options.ownerTimeZone,
        ...(options.memory.mcpSync ? { mcpSync: options.memory.mcpSync } : {}),
        ...(options.memory.externalProposals
          ? { externalProposals: options.memory.externalProposals, agentNames }
          : {}),
        ...(options.memory.classifier ? { classifier: options.memory.classifier } : {}),
        ...(options.memory.importDuplicates
          ? { importDuplicates: options.memory.importDuplicates }
          : {}),
      })
    : undefined;
  const pairedDevices = new PairedDeviceService({
    store: repository.pairedDevices(),
    configuration: () => deviceConfiguration,
    ownerActive: async (scope) => {
      if (scope.ownerId !== ownerId || scope.agentId !== agentId) return false;
      return (await identityState.readByOwner(ownerId))?.status === "active";
    },
    ownerSubject: async (scope) => {
      if (scope.ownerId !== ownerId || scope.agentId !== agentId) return undefined;
      const binding = await identityState.readByOwner(ownerId);
      return binding?.status === "active" ? binding.externalSubjectRef : undefined;
    },
    now,
    ...(options.onDeviceWarning ? { onWarning: options.onDeviceWarning } : {}),
    prepareRevoke: async (deviceId) => {
      const report = (error: unknown) => options.onDevicePushFailed?.(error);
      const wipe = await options.webPush?.applePush?.prepareWipe(deviceId).catch(report);
      return wipe ? () => wipe().catch(report) : undefined;
    },
  });
  const voice = createProductionVoice({
    configuration,
    judge: options.judge,
    voiceTalk: options.voiceTalk,
    resolveSecret: (ref, version) => secretSources.provider.resolve(ref, version),
    ...(options.soul ? { soul: async () => (await options.soul?.book.current())?.text } : {}),
    store: repository.voiceCalls(),
    threads,
    commands: threadCommands,
    approvals: repository.authorizationStore(),
    gateway: threadGateway,
    authority: () => ({
      deploymentId: configuration.deploymentId,
      authorityEpoch: authority.authorityEpoch,
      fencingToken: authority.fencingToken,
    }),
    modelSelection: async () => {
      const choice = await deviceModels?.ownerChoice({ ownerId, agentId });
      const thinkingLevel = RUN_THINKING_LEVELS.find((level) => level === choice?.thinkingLevel);
      return choice && thinkingLevel ? { modelRef: choice.modelRef, thinkingLevel } : null;
    },
    readAloud: (runId) => options.openingLine?.readAloud(runId),
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    clock: { now: clock },
    wake: () => options.onCommandAccepted?.(VOICE_COMMAND_PATH),
    stillAllowed: (deviceId) => pairedDevices.stillActive(deviceId),
    onFailure: (stage, callId, error) => options.onVoiceFailure?.(stage, callId, error),
    onReport: options.onVoiceReport,
    onPhoneCondition: options.onVoicePhoneCondition,
    ear: options.voiceEar,
    voicePictures: options.voicePictures,
    ...(options.voiceFrontHost ? { host: options.voiceFrontHost } : {}),
    ...(options.voiceFrontLines ? { frontLines: options.voiceFrontLines } : {}),
  });
  const pushPresence = options.webPush?.presence ?? new WebPushPresence();
  const applePush = options.webPush?.applePush;
  const devicePush = new DevicePushService({
    store: repository.applePush(),
    configuration: () => (applePush ? configuration.runPolicy?.applePush : undefined),
    now,
    onPresence: (deviceId, visible, at) => pushPresence.beat(`device:${deviceId}`, visible, at),
    onRegistered: (_deviceId, pushType) => {
      if (pushType === "widgets") applePush?.requestWidgetRefresh();
    },
    onPhoneActivity: (_deviceId, callId) => options.phone?.lockScreenArrived(callId),
  });
  const listApprovals = () =>
    repository.authorizationStore().listApprovals(ownerId, agentId, { status: "pending" });
  const waiting = new ProductionWaitingControl({
    configuration,
    listApprovals,
    ...(options.memory?.externalProposals && options.memory.mcpSync
      ? {
          agents: {
            proposals: options.memory.externalProposals,
            projects: options.memory.mcpSync,
            names: agentNames,
          },
        }
      : {}),
    clock: { now: clock },
  });
  const home = new ProductionHomeControl({
    settings: configuration.runPolicy?.homeFeed ?? DEFAULT_HOME_FEED,
    ...(options.proactive ? { proactive: options.proactive } : {}),
    ...(memoryControl ? { memory: memoryControl } : {}),
    listApprovals,
    waitingCount: () => waiting.count(),
    runThread: async (runId) =>
      (
        await repository
          .runLifecycle(ownerId, agentId, authority)
          .readRun(runId as Parameters<RunLifecyclePort["readRun"]>[0])
      )?.run.threadId ?? null,
    runs: repository.runLifecycle(ownerId, agentId, authority),
    threadTitle: async (threadId) => {
      const thread = await threads.read(
        ownerId,
        agentId,
        threadId as Parameters<typeof threads.read>[2],
      );
      if (!thread || thread.status !== "active") return null;
      const payload = thread.titleRef ? await memoryPayloads.get(thread.titleRef) : undefined;
      if (!payload || payload.contentType !== "text/plain") return { title: null };
      return {
        dataClassification: storedClassification(payload.dataClassification),
        title:
          new TextDecoder("utf-8", { fatal: true })
            .decode(await payloadProtector.unprotect({ ownerId, agentId, payload }))
            .trim() || null,
      };
    },
    clock: { now: clock },
    onSourceFailure: (source, error) =>
      options.onHomeDiagnostic?.({
        event: "home.source_failed",
        source,
        error:
          error instanceof ApplicationPortError
            ? error.code
            : error instanceof Error
              ? error.name
              : "unknown",
      }),
  });
  const searchControl = options.memory?.search
    ? new ProductionSearchControl({
        ownerId,
        agentId,
        settings: configuration.runPolicy?.searchAsk ?? DEFAULT_SEARCH_ASK,
        timeZone: options.ownerTimeZone,
        provider: options.memory.search.provider,
        ...(options.memory.search.episodes ? { episodes: options.memory.search.episodes } : {}),
        perception: {
          search: async ({ query, limit }) => {
            const found = await perception.search({
              scope: { ownerId, agentId },
              query,
              limit,
            });
            const rows = await Promise.all(
              found.map(async (record) => {
                const spoken =
                  record.contentRef === null
                    ? undefined
                    : await readTextPayload(record.contentRef).catch(() => undefined);
                const written = perceptionSearchEvidenceText(record.type, record.evidence);
                const text =
                  [spoken ?? "", written].filter((part) => part !== "").join(" · ") || undefined;
                return text === undefined
                  ? []
                  : [
                      {
                        recordId: record.id,
                        origin: record.origin,
                        occurredAt: new Date(record.occurredAtMs).toISOString(),
                        dataClassification: record.dataClassification,
                        text,
                      },
                    ];
              }),
            );
            return rows.flat();
          },
        },
        state: repository.productMemoryState(),
        readText: async (record) => {
          const payload = await memoryPayloads.get(record.contentRef);
          if (!payload || payload.contentType !== "text/plain") return undefined;
          return new TextDecoder("utf-8", { fatal: true }).decode(
            await payloadProtector.unprotect({ ownerId, agentId, payload }),
          );
        },
        clock: { now: clock },
      })
    : undefined;
  const memorySearchControl = options.memory?.search
    ? new ProductionMemorySearch({
        ownerId,
        agentId,
        provider: options.memory.search.provider,
        state: repository.productMemoryState(),
        readText: async (record) => {
          const payload = await memoryPayloads.get(record.contentRef);
          if (!payload || payload.contentType !== "text/plain") return undefined;
          return new TextDecoder("utf-8", { fatal: true }).decode(
            await payloadProtector.unprotect({ ownerId, agentId, payload }),
          );
        },
        embedOutsideRun: options.memory.search.embedOutsideRun,
        requestTimeoutMs: configuration.deadlines.providerRequestMs,
        clock: { now: clock },
      })
    : undefined;
  const readTextPayload = async (contentRef: string) => {
    const payload = await repository.payloadStore(ownerId, agentId).get(contentRef);
    if (!payload || payload.contentType !== "text/plain") return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await payloadProtector.unprotect({ ownerId, agentId, payload }),
    );
  };
  const perceptionSearchSettings = configuration.runPolicy?.searchAsk ?? DEFAULT_SEARCH_ASK;
  const dataPackComputer = options.computer?.dataPack?.(ownerId);
  const dataExportJobs = productionDataExportJobs({
    ownerId,
    agentId,
    stateRoot: configuration.stateRoot,
    databasePath: repository.databasePath,
    protector: payloadProtector,
    payloads: () => repository.payloadStore(ownerId, agentId),
    ...(dataPackComputer ? { computer: dataPackComputer } : {}),
    now: clock,
    onFinished: (outcome) => {
      void options.webPush?.applePush?.announceDataExport(outcome);
    },
  });
  const computerFiles = options.computer?.files;
  const cancelRun = options.cancelRun;
  const pauseCompaction = options.pauseCompaction;
  const chatDeletion = options.memory
    ? new ProductionChatDeletion({
        configuration,
        store: repository.chatDeletions(),
        payloads: repository.payloadStore(ownerId, agentId),
        protector: payloadProtector,
        memory: options.memory.service,
        state: repository.productMemoryState(),
        book: repository.memoryBook(),
        uploads: chatFiles,
        ...(computerFiles
          ? {
              computer: () =>
                computerFiles.trash(
                  ownerId,
                  new Date(now().getTime() + CHAT_DELETION_COMPUTER_LIMIT_MS).toISOString(),
                ),
            }
          : {}),
        authority: () => authorityForConfiguration(configuration, options.authority()),
        ...(cancelRun && pauseCompaction
          ? {
              stops: {
                pause: pauseCompaction,
                run: (runId: string, reasonRef: string) =>
                  cancelRun({
                    runId: runId as never,
                    command: {
                      idempotencyKey: `chat-deletion-stop:${runId}` as never,
                      commandFingerprint: createHash("sha256")
                        .update(`chat-deletion-stop\0${runId}`)
                        .digest("hex"),
                      payloadRef: reasonRef as never,
                    },
                  }),
                tasks: async (threadId: string) => {
                  await subthreads?.stopTree(threadId);
                },
              },
            }
          : {}),
        ...(skillTrials
          ? {
              skillTrials: {
                holding: (deleted) => skillTrials.trials.holding(deleted),
                letGo: async (ids) => {
                  await skillTrials.trials.letGo(ids);
                  await withdrawSkillTrialCards(
                    {
                      ownerId,
                      agentId,
                      approvals: repository.authorizationStore(),
                      clock: { now: clock },
                    },
                    ids,
                  );
                },
              },
            }
          : {}),
        list: chatDeletionListFile(
          path.join(configuration.stateRoot, "data", "chat-deletions.json"),
        ),
        clock: { now: clock },
      })
    : undefined;
  const chatMentions =
    options.memory?.mentions && options.memory.search
      ? new ProductionChatMentions({
          ...options.memory.mentions,
          configuration,
          store: repository.chatDeletions(),
          threads: repository.threadRepository(),
          readText: readTextPayload,
          embedOutsideRun: options.memory.search.embedOutsideRun,
          requestTimeoutMs: configuration.deadlines.providerRequestMs,
          newId: () => `chat-mentions:${randomUUID()}`,
          clock: { now: clock },
        })
      : undefined;
  const perceptionConfiguration =
    configuration.runPolicy?.perception ?? PERCEPTION_CONFIGURATION_DEFAULTS;
  const proactiveConfiguration = configuration.runPolicy?.proactive;
  const perception = new PerceptionService({
    store: repository.perception(),
    deviceConfiguration: () => deviceConfiguration,
    configuration: () => perceptionConfiguration,
    timeZone: options.ownerTimeZone,
    protectText: async (input) =>
      (await payloadAdmission.protect({ ...input, contentType: "text/plain" })).payloadRef,
    uploadDirectory: path.join(configuration.stateRoot, "data", "device-uploads"),
    searchIndex: {
      version: `${searchTokenizer.projectionVersion}:${PERCEPTION_SEARCH_INDEX_RULES}:${perceptionSearchSettings.indexTermLimit}`,
      rebuildBatch: perceptionSearchSettings.indexRebuildBatch,
      termLimit: perceptionSearchSettings.indexTermLimit,
      readText: readTextPayload,
      document: (scope, text) =>
        searchTokenizer.tokenizeDocument({
          ownerId: scope.ownerId,
          agentId: scope.agentId,
          text,
        }),
      query: (scope, text) =>
        searchTokenizer.tokenize({ ownerId: scope.ownerId, agentId: scope.agentId, text }),
    },
    ...(proactiveConfiguration
      ? {
          proactiveUsage: {
            limit: () => proactiveConfiguration.dailyCostMicros,
            usedSince: (scope, since) => repository.proactive().costSince({ ...scope, since }),
          },
        }
      : {}),
    ...(options.onPerceptionLimitWarning
      ? { onLimitWarning: options.onPerceptionLimitWarning }
      : {}),
    now,
  });
  await perception.prepareDirectories();
  await perception.resumeDeletions({ ownerId, agentId }).catch(() => undefined);
  const approvalThreadTitle = classifiedThreadTitleReader({
    configuration,
    threads,
    payloads: memoryPayloads,
    protector: payloadProtector,
  });
  const gatewayV2 = createProductionApprovalGateway({
    configuration,
    repository,
    access: threadAccess,
    homeControl: home,
    waitingControl: waiting,
    ...(searchControl ? { searchControl } : {}),
    ...(memorySearchControl ? { memorySearchControl } : {}),
    recentAuthentication,
    clock: { now: clock },
    authority: options.authority,
    ...(options.deviceActions ||
    approvalAnswers ||
    browserHandOvers ||
    macChromeCards ||
    passwordAsks ||
    options.heldFiles ||
    soul ||
    skillTrials
      ? {
          onApprovalResolved: async (approval) => {
            if (await browserHandOvers?.answered(approval)) return;
            if (await macChromeCards?.answered(approval)) return;
            if (await passwordAsks?.answered(approval)) return;
            await approvalAnswers?.answered(approval);
            if (await soul?.proposals.answered(approval)) return;
            await options.deviceActions?.service.reconcile(approval.id);
            await options.heldFiles?.(approval);
            if (skillTrials) await skillTrialAnswered(approval, skillTrials.trials);
          },
        }
      : {}),
    ...(subthreads
      ? {
          approvalOrigin: async (threadId: string) => {
            const origin = await subthreads.origin(threadId).catch(() => undefined);
            if (!origin) return null;
            const title = await approvalThreadTitle(origin.mainThreadId).catch(() => null);
            return {
              threadId: origin.mainThreadId,
              threadTitle: title === null ? null : (approvalBodyPreview(title, 120) ?? null),
              task: approvalBodyPreview(origin.matter, 128),
              subthread: origin.title === null ? null : approvalBodyPreview(origin.title, 20),
            };
          },
        }
      : {}),
    approvalChatApp: async (runId) => {
      const app = await repository.chatApps().appOfRun({ ownerId, agentId, runId });
      return app === null ? null : chatAppTitle(app);
    },
    ...(options.executionAuthority ? { executionAuthority: options.executionAuthority } : {}),
    ...(memoryControl ? { memoryControl } : {}),
    webPushControl: new ProductionWebPushControl({
      configuration,
      store: repository.webPush(),
      clock: { now: clock },
    }),
    ...(options.proactive ? { proactiveControl: options.proactive } : {}),
    ...(options.decisionEmail ? { decisionEmailControl: options.decisionEmail } : {}),
    ...(quietHours
      ? {
          quietHoursControl: new ProductionQuietHoursControl({
            configuration,
            quietHours,
            clock: { now: clock },
          }),
        }
      : {}),
    ownerPreferencesControl: new ProductionOwnerPreferencesControl({
      configuration,
      store: repository.ownerPreferences(),
      clock: { now: clock },
    }),
    sensitiveInterceptionsControl: new ProductionSensitiveInterceptionsControl({
      configuration,
      store: repository.sensitiveInterceptions(),
      clock: { now: clock },
      beforeRead: () => flushSensitiveInterceptions(repository),
    }),
    deviceControl: new ProductionDeviceControl({
      configuration,
      devices: pairedDevices,
      deviceConfiguration: () => deviceConfiguration,
      ...(options.deviceActions ? { abilities: options.deviceActions.service } : {}),
      clock: { now: clock },
    }),
    ...(options.actionControl ? { actionControl: options.actionControl } : {}),
    ...(options.skillControl ? { skillControl: options.skillControl } : {}),
    ...(options.soul ? { soulControl: options.soul.control } : {}),
    ...(options.phone ? { phoneControl: options.phone.control } : {}),
    ...(ownMailbox
      ? {
          mailboxControl: new ProductionMailboxControl({
            scope: { ownerId, agentId },
            mailbox: ownMailbox,
            ...(options.vault ? { vault: options.vault } : {}),
            signature: async () => {
              const { locale } = await repository.ownerPreferences().read({ ownerId, agentId });
              return (await options.ownMailbox?.sending?.signature(locale ?? "zh-CN")) ?? null;
            },
            expiry: new DomainExpiry({
              domain: ownMailbox.domain,
              now: () => Date.parse(clock()),
            }),
            clock: { now: clock },
          }),
        }
      : {}),
    ...(options.owedControl ? { owedControl: options.owedControl } : {}),
    ...(options.inbox?.mainThread?.subthreads
      ? {
          timerControl: new ProductionTimerControl({
            subthreads: options.inbox.mainThread.subthreads,
            ...(options.inbox.mainThread.timerReminders
              ? { reminders: options.inbox.mainThread.timerReminders }
              : {}),
            ...(options.inbox.mainThread.reviews
              ? { reviews: options.inbox.mainThread.reviews }
              : {}),
            timeZone: options.ownerTimeZone,
            scope: { ownerId, agentId },
            clock: { now: clock },
          }),
        }
      : {}),
    spokenControl: new ProductionSpokenDecisions({
      scope: { ownerId, agentId },
      ledger: repository.decisionLedger(),
      readText: async (ref) => {
        const payload = await repository.payloadStore(ownerId, agentId).get(ref as never);
        if (!payload || payload.contentType !== "text/plain") return null;
        return new TextDecoder("utf-8", { fatal: true }).decode(
          await payloadProtector.unprotect({ ownerId, agentId, payload }),
        );
      },
      recallRuns: (limit) => repository.realEval().listRuns({ ownerId, agentId, limit }),
      clock: { now: clock },
    }),
    perceptionControl: new ProductionPerceptionControl({
      configuration,
      perception,
      perceptionConfiguration: () => perceptionConfiguration,
      readText: async (contentRef) => {
        const payload = await repository.payloadStore(ownerId, agentId).get(contentRef);
        if (!payload || payload.contentType !== "text/plain") return undefined;
        return new TextDecoder("utf-8", { fatal: true }).decode(
          await payloadProtector.unprotect({ ownerId, agentId, payload }),
        );
      },
      clock: { now: clock },
    }),
    serverStatusControl: new ProductionServerStatusControl({
      configuration,
      health,
      clock: { now: clock },
      deployment: () => readServerDeployment(fileURLToPath(import.meta.url)),
      disk: () => readServerDisk(configuration.stateRoot),
      host: () => readServerHost(),
      checkDependencies: async () => {
        const probed = await probeModelRoute({
          configuration,
          resolveSecret: (ref, version) => secretSources.provider.resolve(ref, version),
        });
        if (options.modelRoute) options.modelRoute.probe(probed);
        else health.observe(probed);
      },
      ...(options.memoryBackgroundStatus
        ? {
            memoryBackground: options.memoryBackgroundStatus.refresh.bind(
              options.memoryBackgroundStatus,
            ),
          }
        : {}),
    }),
    appReportControl: new ProductionAppReportControl({
      ownerId,
      agentId,
      metrics: repository.developerMetrics(),
      clock: { now: clock },
    }),
    ...(operatorInstance
      ? {
          developerControl: new ProductionDeveloperControl({
            ownerId,
            agentId,
            timeZone: options.ownerTimeZone,
            metrics: repository.developerMetrics(),
            releaseHistory: releaseHistoryReader(
              path.join(configuration.stateRoot, "releases"),
              options.ownerTimeZone,
            ),
            evalRounds: evalRoundsReader(
              path.join(configuration.stateRoot, "evals", "rounds.jsonl"),
            ),
            clock: { now: clock },
            ...(configuration.runPolicy?.cacheAlert
              ? { cacheAlert: configuration.runPolicy.cacheAlert }
              : {}),
            ...(configuration.runPolicy?.developerJudgement
              ? { judgement: configuration.runPolicy.developerJudgement }
              : {}),
            endingsGoOn: configuration.runPolicy?.runEndings?.goOn === true,
            ...(configuration.runPolicy?.dailySpendBudgetMicros === undefined
              ? {}
              : { dailySpendBudgetMicros: configuration.runPolicy.dailySpendBudgetMicros }),
            question: payloadTextReader({
              ownerId,
              agentId,
              payloads: memoryPayloads,
              protector: payloadProtector,
            }),
            symbols: appSymbolsReader(path.join(configuration.stateRoot, "app-symbols")),
            requestText: modelRequestTextReader({
              ownerId,
              agentId,
              index: repository.modelRequestTexts(),
              payloads: memoryPayloads,
              protector: payloadProtector,
            }),
            ...(voice ? { voiceUsage: () => voice.calls.month() } : {}),
            models: configuration.modelDescriptors,
            contextLimits: contextLimitsOf(
              configuration.modelDescriptors.map((descriptor) => ({
                provider: descriptor.provider,
                model: descriptor.model,
                ...("contextWindow" in descriptor
                  ? { contextWindow: descriptor.contextWindow }
                  : {}),
              })),
            ),
          }),
        }
      : {}),
    dataExportControl: new ProductionDataExportControl({
      configuration,
      jobs: dataExportJobs,
      clock: { now: clock },
    }),
    ...(chatDeletion
      ? {
          chatDeletionControl: new ProductionChatDeletionControl({
            configuration,
            deletion: chatDeletion,
            days: new ProductionChatDays({
              configuration,
              store: repository.chatDeletions(),
              timeZone: options.ownerTimeZone,
              clock: { now: clock },
            }),
            ...(chatMentions ? { mentions: chatMentions } : {}),
            clock: { now: clock },
          }),
        }
      : {}),
    filesControl: new ProductionFilesControl({
      configuration,
      store: repository.threadArtifacts(),
      labels: repository.fileLabels(),
      contentSearch: {
        payloads: () => repository.payloadStore(ownerId, agentId),
        protector: payloadProtector,
      },
      threadTitle: classifiedThreadTitleReader({
        configuration,
        threads,
        payloads: memoryPayloads,
        protector: payloadProtector,
      }),
      clock: { now: clock },
    }),
    ...(options.projects
      ? {
          projectsControl: new ProductionProjectsControl({
            configuration,
            ...options.projects,
            clock: { now: clock },
          }),
        }
      : {}),
    loginDevicesControl: new ProductionLoginDevicesControl({
      configuration,
      state: repository.sessionDeviceState(),
      recentAuthentication,
      clock: { now: clock },
    }),
    ...(options.mcpRead
      ? {
          mcpConnectionsControl: new ProductionMcpConnectionsControl({
            configuration,
            store: repository.mcpConnections(),
            ...(options.memory?.externalProposals
              ? { proposals: options.memory.externalProposals }
              : {}),
            ...(options.memory?.mcpSync ? { projects: options.memory.mcpSync } : {}),
            authorization: options.mcpRead.authorization,
            minute: (connectionId) =>
              options.mcpRead?.read.minuteUsage(connectionId) ?? {
                reads: 0,
                hookReads: 0,
              },
            hookReadsPerMinute: options.mcpRead.read.hookReadsPerMinute,
            timeZone: options.ownerTimeZone,
            clock: { now: clock },
          }),
        }
      : {}),
  });
  const passwordSaid = passwordLines({
    ownerId,
    agentId,
    threads: {
      threadVisible: execution.threadVisible.bind(execution),
      listRuns: threads.listRuns.bind(threads),
    },
    commands: threadCommands,
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    locale: async () =>
      (await repository.ownerPreferences().read({ ownerId, agentId })).locale ?? "zh-CN",
    now: clock,
  });
  const passwords: DevicePasswordsPort = {
    ...passwordSaid,
    open: async ({ approvalRequestId, password }) =>
      (await passwordAsks?.open(approvalRequestId, password)) ?? "gone",
  };
  const app = buildHttpGatewayServer({
    ...routeOptions(
      configuration,
      threadGateway,
      payloadAdmission,
      payloadRead,
      health,
      authority,
      Boolean(memoryControl),
      Boolean(options.proactive),
      Boolean(options.decisionEmail),
      Boolean(options.mcpRead),
      Boolean(searchControl),
      Boolean(options.inbox?.mainThread?.subthreads),
      Boolean(options.actionControl),
      Boolean(options.skillControl),
      Boolean(options.soul),
      Boolean(ownMailbox),
      Boolean(options.owedControl),
      Boolean(options.projects),
      Boolean(options.phone),
    ),
    gatewayV2,
    files,
    ...(options.projectGithub
      ? { githubEvents: options.projectGithub.receive.bind(options.projectGithub) }
      : {}),
    devices: {
      service: pairedDevices,
      home: { resolveAction: (input) => home.resolveAction(input) },
      configuration: () => deviceConfiguration,
      chatAttachments: () => chatAttachments,
      chatFiles,
      ...(options.deviceActions?.files ? { actionFiles: options.deviceActions.files } : {}),
      ...(deviceModels ? { chatModels: deviceModels } : {}),
      recordVoiceTiming: (input) => recordVoiceTiming(input),
      listVoiceTiming: (limit) => listVoiceTiming(limit),
      audit: repository.auditLedger(),
      push: devicePush,
      ...(options.onDeviceAuditFailed ? { onAuditFailed: options.onDeviceAuditFailed } : {}),
      signIn: new DeviceSignInService({
        scope: { ownerId, agentId },
        store: repository.pairedDevices(),
        publicOrigin: new URL(configuration.publicOrigin),
        setupCodes: new FileSetupCodeSource(configuration.stateRoot),
        now,
        onSignedIn: (device) => {
          void applePush?.announceSignedIn(device);
        },
      }),
      appleAppIds: () => {
        const apple = configuration.runPolicy?.applePush;
        return apple ? apple.topics.map((topic) => `${apple.teamId}.${topic}`) : [];
      },
      exportArchive: deviceExportArchive({ ownerId, jobs: dataExportJobs }),
      readExecutionImage: async ({ authentication, threadId, runId, sequence }) => {
        if (authentication.ownerId !== ownerId)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_EXECUTION_IMAGE_SCOPE_MISMATCH",
          );
        return execution.readToolImage({ ownerId, agentId, threadId, runId, sequence });
      },
      ...(options.phone ? { phone: options.phone.control } : {}),
      ...(configuration.runPolicy?.userComputers &&
      configuration.runPolicy.browser &&
      options.browserTools
        ? {
            ...(options.macChrome
              ? {
                  openBrowserChrome: (identity: MacChromeIdentity) =>
                    (options.macChrome as MacChromeBridge).open(identity),
                }
              : {}),
            openBrowserLive: deviceBrowserLive({
              ownerId,
              agentId,
              threads: execution,
              computers: new UserComputerClient(configuration.runPolicy.userComputers.socketPath),
              leftHandOvers: leftHandOvers({
                ownerId,
                agentId,
                store: repository.authorizationStore(),
              }),
              openingAgain: options.browserTools.openingAgain.bind(options.browserTools),
              control: {
                limitMs: configuration.runPolicy.browser.handOver.controlSeconds * 1000,
                warnMs: configuration.runPolicy.browser.handOver.warnSeconds * 1000,
              },
              onMac: options.browserTools.onMac.bind(options.browserTools),
              noticeTrouble: options.browserTools.noticeTrouble,
              shownSession: options.browserTools.shownSession.bind(options.browserTools),
            }),
          }
        : {}),
      perception,
      timeZones: options.ownerTimeZone,
      ...(options.ownerScreens ? { screens: options.ownerScreens } : {}),
      ...(options.deviceNotifications
        ? {
            notifications: {
              hub: options.deviceNotifications.hub,
              presence: options.deviceNotifications.presence,
              settled: async ({ scope, ids }) =>
                scope.ownerId === ownerId && scope.agentId === agentId
                  ? ((await options.deviceNotifications?.settled(ids)) ?? [])
                  : [],
            },
          }
        : {}),
      ...(options.threadSignals ? { threadSignals: options.threadSignals } : {}),
      ...(options.deviceActions
        ? {
            actions: {
              service: (scope) =>
                scope.ownerId === ownerId && scope.agentId === agentId
                  ? options.deviceActions?.service
                  : undefined,
              hub: options.deviceActions.hub,
            },
          }
        : {}),
      ...(options.vault
        ? {
            vault: (scope: PairedDeviceScope) =>
              scope.ownerId === ownerId && scope.agentId === agentId ? options.vault : undefined,
          }
        : {}),
      ...(options.projectProgram ? { program: options.projectProgram } : {}),
      passwords: (scope: PairedDeviceScope) =>
        scope.ownerId === ownerId && scope.agentId === agentId ? passwords : undefined,
      ...(options.browserTools
        ? (() => {
            const port = deviceBrowser({
              ownerId,
              agentId,
              threads: execution,
              tools: options.browserTools,
              ...(options.macChrome
                ? { chrome: () => (options.macChrome as MacChromeBridge).status() }
                : {}),
            });
            return {
              browser: (scope: PairedDeviceScope) =>
                scope.ownerId === ownerId && scope.agentId === agentId ? port : undefined,
            };
          })()
        : {}),
      ...(options.proactive || options.appConnections
        ? {
            connections: (scope: PairedDeviceScope) =>
              scope.ownerId === ownerId && scope.agentId === agentId
                ? deviceConnections(options.proactive, options.appConnections, options.appProfiles)
                : undefined,
          }
        : {}),
      ...(chatApps
        ? {
            chatApps: (scope: PairedDeviceScope) =>
              scope.ownerId === ownerId && scope.agentId === agentId
                ? chatApps.devicePort()
                : undefined,
          }
        : {}),
      voiceGates: () => DEFAULT_VOICE_GATES,
      ...(speech ? { speech } : {}),
      ...(voice
        ? {
            voice: {
              open: (request) => voice.calls.open(request),
              usage: (authentication) => voice.calls.usage(authentication),
              show: (from, picture) => voice.calls.show(from, picture),
              fronts: voice.fronts,
              close: () => voice.calls.close(),
            },
          }
        : {}),
      ...(options.queryPrefetch
        ? { prefetch: utterancePrefetch(options.queryPrefetch, perception, agentId) }
        : {}),
    },
    ...(options.onRequestFinished ? { onRequestFinished: options.onRequestFinished } : {}),
    ...(options.onClosed ? { onClosed: options.onClosed } : {}),
  });
  if (options.appConnections) registerAppConnectionRoutes(app, options.appConnections);
  if (options.proactive) registerProactiveRoutes(app, options.proactive);
  chatApps?.registerWebhook(app);
  if (options.ownMailbox)
    registerIncomingMailRoute(app, {
      tokenSha256: options.ownMailbox.incomingTokenSha256,
      mailbox: options.ownMailbox.mailbox,
      onFailure: (error) => options.ownMailbox?.mailbox.reportFailure(error),
    });
  if (options.mcpRead) {
    registerMcpReadRoute(app, options.mcpRead.read);
    registerMcpAuthorizationRoutes(app, options.mcpRead.authorization, {
      clock: { now: clock },
      onFailure: options.mcpRead.onAuthorizationFailure,
    });
  }
  const { phone } = options;
  if (phone) app.addHook("preClose", () => phone.close());
  if (voice)
    app.addHook("preClose", async () => {
      await voice.calls.close();
    });
  const onCommandAccepted = options.onCommandAccepted;
  if (onCommandAccepted)
    app.addHook("onResponse", async (request, reply) => {
      const path = request.url.split("?", 1)[0] ?? "";
      if (request.method === "POST" && reply.statusCode < 300 && DEVICE_COMMAND_PATHS.has(path))
        onCommandAccepted(path);
    });
  app.addHook("onResponse", async (request, reply) => {
    const path = request.url.split("?", 1)[0] ?? "";
    if (request.method === "POST" && reply.statusCode < 300 && DEVICE_COMMAND_PATHS.has(path))
      searchIndexer.kick();
  });
  const prepareToServe = async () => {
    await voice?.calls.start();
    await ensureMainThread();
    await app.ready();
  };
  const stopInbox = async () => {
    await memoryInbox?.stop();
    await inbox.loop?.stop();
  };
  return Object.freeze({
    app,
    recentAuthentication,
    threadGateway,
    threadAccess,
    payloadProtector,
    payloadAdmission,
    health,
    waiting,
    perception,
    ownerSettings: new ProductionOwnerSettingsGateway({
      ownerId,
      gateway: gatewayV2,
      sessions: sessionsState,
      authority: () => ({
        agentId,
        deploymentId: configuration.deploymentId,
        authorityEpoch: authority.authorityEpoch,
        fencingToken: authority.fencingToken,
      }),
    }),
    listen: async (opening?: () => void) => {
      await chatDeletion?.redoListed();
      if (unixSocketPath === undefined) {
        if (httpConfiguration.listenSocketPath !== undefined)
          compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.CONFIGURATION_INCOMPLETE);
        await prepareToServe();
        opening?.();
        const address = await app.listen({
          host: httpConfiguration.listenHost,
          port: httpConfiguration.listenPort,
        });
        searchIndexer.start();
        await options.phone?.open();
        inbox.loop?.start();
        memoryInbox?.start();
        chatApps?.start();
        threadDeletionRetry.start();
        dataExportJobs.resume();
        chatDeletion?.start();
        return address;
      }
      await prepareUnixSocketPath(unixSocketPath, { adoptExistingDirectory: false });
      await prepareToServe();
      opening?.();
      await app.listen({ path: unixSocketPath });
      try {
        unixSocketIdentity = await sealUnixSocket(unixSocketPath);
      } catch (error) {
        await app.close().catch(() => undefined);
        await removeUnixSocketFile(unixSocketPath).catch(() => undefined);
        throw error;
      }
      searchIndexer.start();
      await options.phone?.open();
      inbox.loop?.start();
      memoryInbox?.start();
      chatApps?.start();
      threadDeletionRetry.start();
      dataExportJobs.resume();
      chatDeletion?.start();
      return unixSocketPath;
    },
    stopInbox,
    close: async () => {
      searchIndexer.stop();
      app.server.close();
      const stopped = await Promise.allSettled([
        app.close(),
        Promise.resolve(chatApps?.stop()).finally(stopInbox),
        threadDeletionRetry.stop(),
        dataExportJobs.close(),
        ...(chatDeletion ? [chatDeletion.stop()] : []),
      ]);
      await pairedDevices.settled();
      if (unixSocketPath !== undefined && unixSocketIdentity !== undefined) {
        const identity = unixSocketIdentity;
        unixSocketIdentity = undefined;
        const current = await lstat(unixSocketPath).catch(() => undefined);
        if (current && current.dev === identity.dev && current.ino === identity.ino)
          await removeUnixSocketFile(unixSocketPath);
      }
      const failed = stopped.find((part) => part.status === "rejected");
      if (failed) throw failed.reason;
    },
  });
}

export function utterancePrefetch(
  prefetch: ProductionQueryPrefetch,
  perception: PerceptionService,
  agentId: AgentId,
): UtterancePrefetchPort {
  return {
    prepare: async ({ authentication, deviceId, utteranceId, text }) => {
      const scope = { ownerId: authentication.ownerId as OwnerId, agentId };
      if (!(await perception.reserveModelCost(scope, prefetch.estimateMicros(text))))
        return { prepared: false, reason: "limit_reached" };
      const prepared = await prefetch.queue.prepare({ deviceId, utteranceId, text }, (query) =>
        prefetch.embedQuery(query),
      );
      return { prepared, reason: prepared ? null : "nothing_to_search" };
    },
    settle: (input) => {
      prefetch.queue.settle(input);
    },
  };
}
