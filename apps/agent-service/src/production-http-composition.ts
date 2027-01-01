import { createHash } from "node:crypto";
import path from "node:path";
import type {
  CancelCoordinatedRunInput,
  ChatAppAdapter,
  DurableMemoryService,
  OwnerScreenBook,
  OwnerTimeZoneBook,
  PayloadProtectionRequest,
  ProactiveSealPort,
  ThreadCreateInput,
  ThreadGatewayInboundMessage,
  ThreadSkillNoticesPort,
  ThreadSoulNoticesPort,
  ThreadWaitNoticesPort,
} from "@himawari-agent/application";
import {
  type AgentThreadGatewayService,
  type AppFieldTitles,
  ApplicationPortError,
  type ApprovalRequest,
  DEVICE_CONFIGURATION_DEFAULTS,
  type DeviceActionService,
  defaultDeviceHardLimits,
  deviceVoiceTimingLister,
  deviceVoiceTimingRecorder,
  type ExecutionLiveFeed,
  type GatewayAccessDecision,
  type GatewayAuthenticationContext,
  type GatewayV2InboundMessage,
  type JudgmentPort,
  type McpMemorySyncStorePort,
  type OpeningLine,
  type OwnerIdentityStatePort,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  RecentAuthenticationGuard,
  type SessionDeviceStatePort,
  type ThreadGatewayAccessPolicyPort,
  type ThreadMessageOptionsPort,
  type VaultService,
} from "@himawari-agent/application";
import { sameClassification } from "@himawari-agent/application/runtime-port";
import {
  SqliteGovernedDeletionAdapter,
  type SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import type { ServiceLogos } from "@himawari-agent/platform-node";
import {
  type AccountDeletion,
  type AppConnectionProfiles,
  assertProductionSecretSource,
  assertUnixSocketPathLength,
  type DeviceActionHub,
  type DeviceGatewayAuditFailure,
  type DeviceNotificationHub,
  type DevicePasswordsPort,
  type DevicePhoneErrands,
  type DevicePresence,
  type DeviceProgramPort,
  EnvelopePayloadProtector,
  type HostProviderSecretSource,
  type HostSecretMaterialSource,
  type HttpGatewayClosedConnections,
  type HttpGatewayFinishedRequest,
  type HttpGatewayPayloadAdmissionPort,
  type HttpGatewayPayloadContentType,
  type PairedDeviceWarning,
  type PerceptionLimitWarning,
  type PerceptionService,
  type ProductionAppConnections,
  type RuntimeHealthModel,
  type ThreadSignalHub,
  type VoiceFrontLines,
} from "@himawari-agent/platform-node";
import type { FastifyInstance } from "fastify";
import type { ContextExternalContent } from "./context-external-content.js";
import { buildHttpApp } from "./http-app.js";
import { createChatApps } from "./http-chat-apps.js";
import { createChatDataJobs } from "./http-chat-data.js";
import {
  compositionError,
  PRODUCTION_HTTP_COMPOSITION_ERROR_CODES,
} from "./http-composition-error.js";
import type { HttpContext } from "./http-context.js";
import { openDevices } from "./http-devices.js";
import { createGatewayV2 } from "./http-gateway-v2.js";
import { createHome } from "./http-home.js";
import { startInbox } from "./http-inbox.js";
import {
  attachAnswerSources,
  attachTimedSources,
  attachWorkSources,
} from "./http-inbox-sources.js";
import { httpListener } from "./http-listener.js";
import { createMemoryPages } from "./http-memory-pages.js";
import { createPasswordsPort } from "./http-passwords.js";
import { openPerception } from "./http-perception.js";
import { createSearches } from "./http-search.js";
import { openThreadFiles } from "./http-thread-files.js";
import { createThreadGateway } from "./http-thread-gateway.js";
import { createThreadServices } from "./http-thread-services.js";
import type { ModelRouteMonitor } from "./model-route-monitor.js";
import type { OwnerAllowances } from "./owner-allowances.js";
import type {
  ProductionActionControl,
  ProductionActionTryUndo,
} from "./production-action-control.js";
import type { ProductionApplePush } from "./production-apple-push.js";
import type { ProductionBrowserTools } from "./production-browser-tools.js";
import type { CompactionPause } from "./production-cache-keepalive.js";
import type { ProductionChatAppsOptions } from "./production-chat-apps.js";
import type { ProductionChatMentionsOptions } from "./production-chat-mentions.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { ProductionDecisionEmail } from "./production-decision-email.js";
import type { ProductionDeviceActionFiles } from "./production-device-action-files.js";
import {
  type DeviceChatCatalog,
  type DeviceChatModelAvailability,
  type DeviceChatModelJobs,
  deviceChatModels,
} from "./production-device-chat-models.js";
import type { ProductionDeviceLateReads } from "./production-device-late-reads.js";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import type { InboxDelivery } from "./production-inbox-worker.js";
import type { MacChromeBridge } from "./production-mac-chrome.js";
import type { MacChromeCards } from "./production-mac-chrome-cards.js";
import type { ProductionMcpAuthorization } from "./production-mcp-authorization.js";
import type { ProductionMcpMemoryWriter } from "./production-mcp-memory-writer.js";
import type { ProductionMcpRead } from "./production-mcp-read.js";
import type { MemoryBackgroundMonitor } from "./production-memory-background-status.js";
import type { ProductionMemoryClassifier } from "./production-memory-classification.js";
import type { ProductionQueryPrefetch } from "./production-memory-composition.js";
import type { ProductionMemoryControl } from "./production-memory-control.js";
import type { ProductionMemorySearchOptions } from "./production-memory-search.js";
import type { ProductionOvertakenWords } from "./production-overtaken-words.js";
import type { ProductionOwed } from "./production-owed.js";
import type { ProductionOwedControl } from "./production-owed-control.js";
import type { ProductionOwnMailSending } from "./production-own-mail-sending.js";
import type { ProductionOwnMailbox } from "./production-own-mailbox.js";
import type { ProductionOwnerSteering } from "./production-owner-steering.js";
import type { ProductionPasswordAsks } from "./production-password-asks.js";
import type { ProductionPerceptionInbox } from "./production-perception-inbox.js";
import type { ProductionPhone } from "./production-phone.js";
import type { ProductionProactive } from "./production-proactive.js";
import type { ProjectGithub } from "./production-project-github.js";
import type { ProductionProjectsControlOptions } from "./production-projects-control.js";
import type { PushPresence } from "./production-push-outbox.js";
import type { ProductionRealJobs } from "./production-real-jobs.js";
import type { ProductionReminderInbox } from "./production-reminder-inbox.js";
import type { ProductionReviews } from "./production-reviews.js";
import type { ProductionSearchOptions } from "./production-search.js";
import {
  type OwnerSettingsGatewayPort,
  ProductionOwnerSettingsGateway,
} from "./production-settings-gateway.js";
import type { SkillTrialServices } from "./production-skill-composition.js";
import type { ProductionSkillControl } from "./production-skill-control.js";
import type { SoulServices } from "./production-soul-composition.js";
import { createProductionSpeech } from "./production-speech.js";
import type { ProductionStepResultsOptions } from "./production-step-results.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import { ThreadDeletionRetry } from "./production-thread-deletion-retry.js";
import type { TimerReminders } from "./production-timer-control.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import type { ProductionTrials } from "./production-trials.js";
import type { ProductionUntoldResults } from "./production-untold-results.js";
import type { ProductionVoiceOptions } from "./production-voice.js";
import type { ProductionWaitingControl } from "./production-waiting.js";
import type { ModelOutageBreaker } from "./retry-backoff.js";

export {
  PRODUCTION_HTTP_COMPOSITION_ERROR_CODES,
  ProductionHttpCompositionError,
  type ProductionHttpCompositionErrorCode,
} from "./http-composition-error.js";

type OwnerId = PayloadProtectionRequest["ownerId"];
type AgentId = PayloadProtectionRequest["agentId"];
type ProductAuthorityFence = ThreadCreateInput["authority"];

export interface ProductionHttpCompositionSecretSources {
  readonly provider: HostProviderSecretSource;
  readonly keys: HostSecretMaterialSource;
}

export interface ProductionHttpCompositionOptions {
  readonly account?: AccountDeletion;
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
    | "isWithdrawn"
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
  readonly judge?: JudgmentPort | undefined;
  readonly liveCalls?: ProductionVoiceOptions["calls"];
  readonly askAhead?: ProductionVoiceOptions["ahead"];
  readonly overtakenWords?: Pick<ProductionOvertakenWords, "urged">;
  readonly onWordsNotJudged?: (error: unknown) => void;
  readonly voiceFrontLines?: VoiceFrontLines;
  readonly onVoiceFailure?: ProductionVoiceOptions["onFailure"];
  readonly onVoiceReport?: ProductionVoiceOptions["onReport"];
  readonly onVoicePhoneCondition?: ProductionVoiceOptions["onPhoneCondition"];
  readonly onVoiceSight?: ProductionVoiceOptions["onSight"];
  readonly voiceEar?: ProductionVoiceOptions["ear"];
  readonly onRequestFinished?: (request: HttpGatewayFinishedRequest) => void;
  readonly onClosed?: (closed: HttpGatewayClosedConnections) => void;
  readonly onDeviceAuditFailed?: (failure: DeviceGatewayAuditFailure) => void;
  readonly deviceActions?: {
    readonly service: DeviceActionService;
    readonly hub: DeviceActionHub;
    readonly files?: ProductionDeviceActionFiles;
    readonly phoneErrands?: DevicePhoneErrands;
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
    "registerSource" | "attach" | "answered" | "open" | "askSaved" | "openSaved"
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
  readonly pushOutbox?: {
    readonly presence: PushPresence;
    readonly applePush?: ProductionApplePush;
  };
  readonly proactive?: ProductionProactive;
  readonly appConnections?: ProductionAppConnections;
  readonly appProfiles?: AppConnectionProfiles;
  readonly serviceLogos?: ServiceLogos;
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

export function authorityForConfiguration(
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

export async function createProductionHttpComposition(
  options: ProductionHttpCompositionOptions,
): Promise<ProductionHttpComposition> {
  const { configuration, repository, secretSources } = options;
  const unixSocketPath = options.listenUnixSocketPath ?? configuration.http?.listenSocketPath;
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
  const takesPictures = (modelRef: string | undefined) =>
    options.modelCatalog?.entries().find(({ ref }) => ref === modelRef)?.images ??
    configuration.modelDescriptors.some(
      (descriptor) =>
        descriptor.ref === modelRef &&
        descriptor.role === "primary" &&
        descriptor.input.includes("image"),
    );
  const chatAttachments = Object.freeze({ images: takesPictures(chatModel?.ref) });
  const deviceModels = deviceChatModels({
    catalog: options.modelCatalog,
    configuration,
    preferences: repository.ownerPreferences(),
    ...(options.modelAvailability ? { availability: options.modelAvailability } : {}),
    ...(options.modelJobs ? { modelJobs: options.modelJobs } : {}),
  });
  const speech = createProductionSpeech(
    configuration,
    (ref, version) => secretSources.provider.resolve(ref, version),
    { store: repository.speechAllowance(), clock: { now: clock } },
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
  const http: HttpContext = {
    options,
    configuration,
    repository,
    ownerId,
    agentId,
    clock,
    now,
    payloadProtector,
    authority,
    threads,
  };
  const {
    execution,
    backgroundWork,
    mainThread,
    chatAppTitle,
    messageFiles,
    cancelWithCards,
    accounts,
    roundRetry,
    wordsPlacement,
    threadCommands,
    threadDeletion,
    wakes,
  } = createThreadServices(http, { deviceModels, recentAuthentication });
  const { threadGateway, threadAccess } = createThreadGateway(http, {
    execution,
    backgroundWork,
    mainThread,
    chatAppTitle,
    messageFiles,
    cancelWithCards,
    accounts,
    roundRetry,
    wordsPlacement,
    threadCommands,
    threadDeletion,
    sessionsState,
  });
  const {
    memoryPayloads,
    chatFiles,
    payloadAdmission,
    searchTokenizer,
    health,
    payloadRead,
    files,
  } = openThreadFiles(http, { sessionsState, chatModel, searchKeyMaterial });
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
  const { mainThreadInbox, inbox, subthreads } = startInbox(http, {
    memoryPayloads,
    execution,
    wakes,
    mainThread,
    threadCommands,
    cancelWithCards,
  });
  attachTimedSources({ mainThreadInbox, inbox });
  const chatApps = createChatApps(http, {
    mainThreadInbox,
    chatFiles,
    deviceConfiguration,
    mainThread,
    threadCommands,
    deviceModels,
    messageFiles,
  });
  const {
    approvalRuns,
    approvalAnswers,
    browserHandOvers,
    macChromeCards,
    passwordAsks,
    memoryInbox,
  } = await attachAnswerSources(http, { mainThreadInbox, mainThread, inbox, subthreads });
  const { skillTrials, soul, ownMailbox } = await attachWorkSources(http, {
    mainThreadInbox,
    inbox,
    subthreads,
  });
  const { agentNames, memoryControl, quietHours } = createMemoryPages(http, { memoryPayloads });
  const { pairedDevices, devicePush, applePush, voice } = openDevices(http, {
    deviceConfiguration,
    identityState,
    approvalRuns,
    threadCommands,
    threadGateway,
    takesPictures,
    deviceModels,
    chatModel,
  });
  const { home, waiting } = createHome(http, { agentNames, memoryControl, memoryPayloads });
  const { perception, readTextPayload, perceptionConfiguration } = await openPerception(http, {
    deviceConfiguration,
    payloadAdmission,
    searchTokenizer,
  });
  const { searchControl, memorySearchControl } = createSearches(http, {
    perception,
    readTextPayload,
    memoryPayloads,
  });
  const { dataExportJobs, chatDeletion, chatMentions } = createChatDataJobs(http, {
    chatFiles,
    subthreads,
    skillTrials,
    readTextPayload,
  });
  const gatewayV2 = createGatewayV2(http, {
    memoryPayloads,
    threadAccess,
    home,
    waiting,
    searchControl,
    memorySearchControl,
    recentAuthentication,
    approvalAnswers,
    browserHandOvers,
    macChromeCards,
    passwordAsks,
    soul,
    skillTrials,
    subthreads,
    chatAppTitle,
    memoryControl,
    quietHours,
    pairedDevices,
    deviceConfiguration,
    ownMailbox,
    perception,
    perceptionConfiguration,
    health,
    secretSources,
    operatorInstance,
    dataExportJobs,
    chatDeletion,
    chatMentions,
  });
  const passwords: DevicePasswordsPort = createPasswordsPort(http, {
    execution,
    threadCommands,
    passwordAsks,
  });
  const app = buildHttpApp(http, {
    threadGateway,
    payloadAdmission,
    payloadRead,
    health,
    memoryControl,
    searchControl,
    ownMailbox,
    gatewayV2,
    files,
    pairedDevices,
    home,
    deviceConfiguration,
    chatAttachments,
    chatFiles,
    deviceModels,
    recordVoiceTiming,
    listVoiceTiming,
    devicePush,
    applePush,
    dataExportJobs,
    execution,
    perception,
    passwords,
    chatApps,
    speech,
    voice,
  });
  const listener = httpListener(
    app,
    unixSocketPath === undefined
      ? { host: httpConfiguration.listenHost, port: httpConfiguration.listenPort }
      : { path: unixSocketPath },
  );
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
      if (unixSocketPath === undefined && httpConfiguration.listenSocketPath !== undefined)
        compositionError(PRODUCTION_HTTP_COMPOSITION_ERROR_CODES.CONFIGURATION_INCOMPLETE);
      await prepareToServe();
      opening?.();
      const address = await listener.listen();
      await options.phone?.open();
      inbox.loop?.start();
      memoryInbox?.start();
      chatApps?.start();
      threadDeletionRetry.start();
      dataExportJobs.resume();
      chatDeletion?.start();
      return address;
    },
    stopInbox,
    close: async () => {
      app.server.close();
      const stopped = await Promise.allSettled([
        listener.close(),
        Promise.resolve(chatApps?.stop()).finally(stopInbox),
        threadDeletionRetry.stop(),
        dataExportJobs.close(),
        ...(chatDeletion ? [chatDeletion.stop()] : []),
      ]);
      await pairedDevices.settled();
      const failed = stopped.find((part) => part.status === "rejected");
      if (failed) throw failed.reason;
    },
  });
}
