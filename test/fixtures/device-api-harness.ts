import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AgentThreadGatewayService,
  type ApplePushConfiguration,
  DEFAULT_HOME_FEED,
  DEFAULT_VOICE_GATES,
  DEVICE_CONFIGURATION_DEFAULTS,
  type DeviceAbilityStandingPort,
  type DeviceActionAccessPort,
  type DeviceActionAuthorizationPort,
  type DeviceActionLateRead,
  type DeviceActionLateReadPort,
  type DeviceActionOpenRequestPort,
  type DeviceActionReadFailure,
  type DeviceActionRecord,
  type DeviceActionRegistry,
  type DeviceConfiguration,
  defaultDeviceHardLimits,
  deviceVoiceTimingLister,
  deviceVoiceTimingRecorder,
  type ExecutionLiveFeed,
  type GatewayAuthenticationContext,
  type OwnerIdentityStatePort,
  OwnerScreenBook,
  OwnerTimeZoneBook,
  type PayloadProtectorPort,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  type PerceptionConfiguration,
  ProductThreadGatewayAdapter,
  ReadOnlyDeviceActionAuthorization,
  RecentAuthenticationGuard,
  RunAccountReader,
  ThreadCommandService,
  ThreadDeletionCoordinationService,
  ThreadExecutionProjection,
  type ThreadMessageFilesPort,
  ThreadQueryService,
  VaultService,
  type VoiceGates,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createDeviceId,
  createOwnerId,
  createSessionId,
  type ProductAuthorityFence,
} from "@himawari-agent/domain";
import {
  type ThreadGatewayCommand,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import {
  type Embedder,
  prefetchingEmbedder,
  QUERY_PREFETCH_LIMIT_DEFAULTS,
  QueryPrefetch,
  type QueryPrefetchLimits,
} from "@himawari-agent/memory-engine";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  AccountDeletion,
  BrowserTextPayloadReader,
  buildHttpGatewayServer,
  DeviceActionHub,
  type DeviceChatAppsPort,
  type DeviceChatFiles,
  type DeviceConnectionsPort,
  DeviceNotificationHub,
  type DevicePasswordsPort,
  DevicePresence,
  type DeviceProgramPort,
  DevicePushService,
  type DeviceServiceLogosPort,
  DeviceSignInService,
  displaySetupCode,
  EnvelopePayloadProtector,
  FileSetupCodeSource,
  generateSetupCode,
  NodeVaultCrypto,
  PairedDeviceService,
  type PairedDeviceWarning,
  type PerceptionLimitWarning,
  PerceptionService,
  ScopedThreadSearchTokenizer,
  ThreadSignalHub,
  VoiceFrontLines,
  writeSetupCode,
} from "@himawari-agent/platform-node";
import {
  buildDeviceTestRequest,
  type DeviceTestKeyPair,
  type DeviceTestRequestInput,
  generateDeviceTestKeyPair,
  ManualClock,
  SoftwarePasskey,
} from "@himawari-agent/testing";
import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.ts";
import { utterancePrefetch } from "../../apps/agent-service/src/http-app.ts";
import type { MadeLooks } from "../../apps/agent-service/src/made-looks.ts";
import {
  ModelAvailability,
  type ModelProbe,
} from "../../apps/agent-service/src/model-availability.ts";
import { createProductionApprovalGateway } from "../../apps/agent-service/src/production-approval-gateway.ts";
import { leftHandOvers } from "../../apps/agent-service/src/production-browser-hand-overs.js";
import {
  deviceBrowser,
  deviceBrowserLive,
} from "../../apps/agent-service/src/production-browser-tools.js";
import { ProductionDeviceActionFiles } from "../../apps/agent-service/src/production-device-action-files.ts";
import { createProductionDeviceActions } from "../../apps/agent-service/src/production-device-actions.ts";
import {
  type DeviceChatCatalogEntry,
  type DeviceChatModelJobs,
  deviceChatModels,
} from "../../apps/agent-service/src/production-device-chat-models.ts";
import { ProductionDeviceControl } from "../../apps/agent-service/src/production-device-control.ts";
import { ProductionHomeControl } from "../../apps/agent-service/src/production-home.ts";
import {
  ProductionHttpPayloadAdmission,
  ProductionThreadGatewayAccessPolicy,
} from "../../apps/agent-service/src/production-http-composition.ts";
import { type LookShelf, ProductionLooks } from "../../apps/agent-service/src/production-looks.ts";
import type {
  MacChromeBridge,
  MacChromeIdentity,
} from "../../apps/agent-service/src/production-mac-chrome.js";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import { ProductionOwnerPreferencesControl } from "../../apps/agent-service/src/production-owner-preferences-control.ts";
import { passwordLines } from "../../apps/agent-service/src/production-password-lines.ts";
import {
  type PhoneErrandEye,
  ProductionPhoneErrands,
} from "../../apps/agent-service/src/production-phone-errand.ts";
import { ProductionPushControl } from "../../apps/agent-service/src/production-push-control.ts";
import { ProductionSensitiveInterceptionsControl } from "../../apps/agent-service/src/production-sensitive-interceptions-control.ts";
import type { ProductionVoice } from "../../apps/agent-service/src/production-voice.ts";
import { ProductionWaitingControl } from "../../apps/agent-service/src/production-waiting.ts";

export const HARNESS_STARTS_AT = "2026-11-12T00:00:00.000Z";

export const ownerId = createOwnerId("owner-device-api");
export const agentId = createAgentId("agent-device-api");
const deploymentId = createDeploymentId("deployment-device-api");
export const authority: ProductAuthorityFence = {
  deploymentId,
  authorityEpoch: 1,
  fencingToken: 1,
};
export const authorityLease = {
  leaseId: createAuthorityLeaseId("lease-device-api"),
  fencingToken: 1,
};
const origin = "https://himawari.example";
export const webToken = "web-session-token-for-device-api-test";
const temporaryDirectories: string[] = [];
const running: { close(): Promise<unknown> }[] = [];

export async function removeDeviceHarnessDirectories(): Promise<void> {
  for (const part of running.splice(0).reverse()) await part.close();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
}

export function sha256Ref(value: string) {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

export interface Harness {
  readonly origin: string;
  readonly app: FastifyInstance;
  readonly repository: SqliteProductStateRepository;
  readonly clock: ManualClock;
  readonly webHeaders: () => Promise<Record<string, string>>;
  readonly threadGateway: AgentThreadGatewayService;
  readonly gatewayV2: ReturnType<typeof createProductionApprovalGateway>;
  readonly configuration: { current: DeviceConfiguration };
  readonly ownerActive: { current: boolean };
  readonly webAuthentication: GatewayAuthenticationContext;
  readonly ownerIdentity: OwnerIdentityStatePort;
  readonly warnings: PairedDeviceWarning[];
  readonly actionReadFailures: DeviceActionReadFailure[];
  readonly stateRoot: string;
  readonly passkey: SoftwarePasskey;
  readonly signedIn: string[];
  readonly presence: { deviceId: string; visible: boolean }[];
  readonly registered: { deviceId: string; pushType: string }[];
  readonly phoneActivities: string[];
  readonly revoking: string[];
  readonly wiped: string[];
  readonly perception: PerceptionService;
  readonly perceptionConfiguration: { current: PerceptionConfiguration };
  readonly timeZone: OwnerTimeZoneBook;
  readonly screens: OwnerScreenBook;
  readonly voiceGates: { current: VoiceGates };
  readonly prefetch: QueryPrefetch;
  readonly prefetchLimits: { current: QueryPrefetchLimits };
  readonly embeddedQueries: string[];
  readonly queryEmbedder: Embedder;
  readonly limitWarnings: PerceptionLimitWarning[];
  readonly readText: (contentRef: string) => Promise<string | undefined>;
  readonly protector: EnvelopePayloadProtector;
  readonly externalContent: ContextExternalContent;
  readonly notifications: {
    readonly hub: DeviceNotificationHub;
    readonly presence: DevicePresence;
    readonly settledAsked: (readonly string[])[];
    readonly settledAnswer: { current: readonly string[] };
  };
  readonly actions: ReturnType<typeof createProductionDeviceActions> & {
    readonly hub: DeviceActionHub;
    readonly authorization: { current: DeviceActionAuthorizationPort | undefined };
    readonly standing: { current: DeviceAbilityStandingPort | undefined };
    readonly access: { current: DeviceActionAccessPort | undefined };
    readonly openRequests: DeviceActionRecord[];
    readonly lateReads: DeviceActionLateRead[];
    readonly lateReadsGoTo: { current: DeviceActionLateReadPort | undefined };
    readonly files: ProductionDeviceActionFiles;
  };
  readonly vault: VaultService;
  readonly vaultNotified: string[];
  readonly threadSignals: ThreadSignalHub;
  readonly modelAvailability: ModelAvailability | undefined;
}

export async function harness(
  options: {
    readonly origin?: string;
    readonly actionRegistry?: DeviceActionRegistry;
    readonly phoneEye?: PhoneErrandEye;
    readonly applePush?: ApplePushConfiguration;
    readonly revokeHookFails?: "prepare" | "wipe";
    readonly withoutNotifications?: boolean;
    readonly connections?: DeviceConnectionsPort;
    readonly chatApps?: DeviceChatAppsPort;
    readonly looks?: LookShelf;
    readonly madeLooks?: (input: {
      readonly repository: SqliteProductStateRepository;
      readonly protector: EnvelopePayloadProtector;
      readonly clock: ManualClock;
      readonly onPictures: () => void;
    }) => MadeLooks;
    readonly serviceLogos?: DeviceServiceLogosPort;
    readonly indexTermLimit?: number;
    readonly indexReadText?: (
      contentRef: string,
      read: (contentRef: string) => Promise<string | undefined>,
    ) => Promise<string | undefined>;
    readonly searchControl?: Parameters<typeof createProductionApprovalGateway>[0]["searchControl"];
    readonly memorySearch?: (input: {
      readonly repository: SqliteProductStateRepository;
    }) => NonNullable<Parameters<typeof createProductionApprovalGateway>[0]["memorySearchControl"]>;
    readonly memoryControl?: (input: {
      readonly repository: SqliteProductStateRepository;
      readonly clock: ManualClock;
      readonly protector: EnvelopePayloadProtector;
    }) => NonNullable<Parameters<typeof createProductionApprovalGateway>[0]["memoryControl"]>;
    readonly actionControl?: (input: {
      readonly repository: SqliteProductStateRepository;
      readonly clock: ManualClock;
    }) => NonNullable<Parameters<typeof createProductionApprovalGateway>[0]["actionControl"]>;
    readonly chatDeletionControl?: (input: {
      readonly repository: SqliteProductStateRepository;
      readonly protector: EnvelopePayloadProtector;
      readonly clock: ManualClock;
    }) => NonNullable<Parameters<typeof createProductionApprovalGateway>[0]["chatDeletionControl"]>;
    readonly owedControl?: (input: {
      readonly repository: SqliteProductStateRepository;
      readonly clock: ManualClock;
      readonly protector: EnvelopePayloadProtector;
      readonly commands: ThreadCommandService;
    }) => NonNullable<Parameters<typeof createProductionApprovalGateway>[0]["owedControl"]>;
    readonly files?: (input: {
      readonly repository: SqliteProductStateRepository;
      readonly protector: EnvelopePayloadProtector;
    }) => NonNullable<Parameters<typeof buildHttpGatewayServer>[0]["files"]>;
    readonly clock?: ManualClock;
    readonly live?: ExecutionLiveFeed;
    readonly mainThread?: boolean;
    readonly messageFiles?: (input: {
      readonly repository: SqliteProductStateRepository;
    }) => ThreadMessageFilesPort;
    readonly cancelRun?: ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]["cancelRun"];
    readonly onApprovalResolved?: Parameters<
      typeof createProductionApprovalGateway
    >[0]["onApprovalResolved"];
    readonly backgroundWork?: (input: {
      readonly repository: SqliteProductStateRepository;
      readonly protector: PayloadProtectorPort;
      readonly commands: ThreadCommandService;
    }) => NonNullable<
      ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]["backgroundWork"]
    >;
    readonly beforeReady?: (app: FastifyInstance) => void;
    readonly onRequestFinished?: Parameters<typeof buildHttpGatewayServer>[0]["onRequestFinished"];
    readonly exportArchive?: NonNullable<
      Parameters<typeof buildHttpGatewayServer>[0]["devices"]
    >["exportArchive"];
    readonly speech?: NonNullable<
      Parameters<typeof buildHttpGatewayServer>[0]["devices"]
    >["speech"];
    readonly ownerQueued?: () => void;
    readonly voice?: (parts: {
      readonly repository: SqliteProductStateRepository;
      readonly protector: EnvelopePayloadProtector;
      readonly threadGateway: AgentThreadGatewayService;
      readonly commands: ThreadCommandService;
      readonly clock: ManualClock;
      readonly stillAllowed: (deviceId: string) => Promise<boolean>;
    }) => ProductionVoice | null;
    readonly chatAttachments?: { readonly images: boolean };
    readonly chatFiles?: (input: {
      readonly repository: SqliteProductStateRepository;
      readonly protector: EnvelopePayloadProtector;
      readonly admission: ProductionHttpPayloadAdmission;
      readonly stateRoot: string;
      readonly now: () => Date;
    }) => DeviceChatFiles;
    readonly browserComputers?: Parameters<typeof deviceBrowserLive>[0]["computers"];
    readonly browserOpeningAgain?: Parameters<typeof deviceBrowserLive>[0]["openingAgain"];
    readonly browserControl?: Parameters<typeof deviceBrowserLive>[0]["control"];
    readonly browserShownSession?: Parameters<typeof deviceBrowserLive>[0]["shownSession"];
    readonly browserTools?: Parameters<typeof deviceBrowser>[0]["tools"];
    readonly macChrome?: MacChromeBridge;
    readonly openWithPassword?: DevicePasswordsPort["open"];
    readonly savedPasswords?: Pick<DevicePasswordsPort, "askSaved" | "openSaved">;
    readonly program?: (repository: SqliteProductStateRepository) => DeviceProgramPort;
    readonly browserOnMac?: Parameters<typeof deviceBrowserLive>[0]["onMac"];
    readonly onAccountClosed?: () => void;
    readonly chatModels?: {
      readonly primaryRef: string;
      readonly catalog: readonly DeviceChatCatalogEntry[];
      readonly owners?: Readonly<Record<string, string>>;
      readonly probe?: ModelProbe;
      readonly recheckWaitMs?: number;
      readonly catalogWaitMs?: number;
      readonly refreshCatalog?: () => Promise<void>;
      readonly jobs?: DeviceChatModelJobs;
    };
  } = {},
): Promise<Harness> {
  const publicOrigin = options.origin ?? origin;
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-device-api-"));
  temporaryDirectories.push(stateRoot);
  const databasePath = path.join(stateRoot, "product.sqlite");
  const database = await openMigratedDatabase(databasePath);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  database
    .prepare(
      `INSERT INTO deployments (
        id, owner_id, agent_id, revision, status, authority_epoch, fencing_token
      ) VALUES (?, ?, ?, 0, 'active', ?, ?)`,
    )
    .run(deploymentId, ownerId, agentId, authority.authorityEpoch, authority.fencingToken);
  database
    .prepare(
      `INSERT INTO authority_leases (
        id, owner_id, agent_id, deployment_id, holder_id, authority_epoch,
        fencing_token, acquired_at, expires_at
      ) VALUES (?, ?, ?, ?, 'holder-device-api', ?, ?, '2026-11-12T00:00:00.000Z',
        '2999-12-31T23:59:59.999Z')`,
    )
    .run(
      authorityLease.leaseId,
      ownerId,
      agentId,
      deploymentId,
      authority.authorityEpoch,
      authorityLease.fencingToken,
    );
  database
    .prepare(
      `INSERT INTO owner_time_zone_changes
        (owner_id, agent_id, sequence, time_zone, effective_from, device_id, recorded_at)
        VALUES (?, ?, 1, 'Asia/Tokyo', '1970-01-01T00:00:00.000Z', NULL, '2026-11-12T00:00:00.000Z')`,
    )
    .run(ownerId, agentId);
  database.close();
  const clock = options.clock ?? new ManualClock(HARNESS_STARTS_AT);
  const now = () => new Date(clock.now());
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath,
    minimumFreeBytes: 0,
    now: () => clock.now(),
  });
  running.push(repository);
  const account = options.onAccountClosed
    ? new AccountDeletion({ stateRoot, now, onClosed: options.onAccountClosed })
    : undefined;
  const chatModelOptions = options.chatModels;
  const modelAvailability = chatModelOptions
    ? new ModelAvailability({
        coveredByPlan: () => true,
        connection: "magpie",
        scope: { ownerId, agentId },
        store: repository.modelAvailability(),
        catalog: () =>
          chatModelOptions.catalog.map((entry) => ({
            ref: entry.ref,
            provider: chatModelOptions.owners?.[entry.ref] ?? null,
          })),
        probe: chatModelOptions.probe ?? (async () => undefined),
        now: () => clock.now(),
        redact: (text) => text,
        onChanged: () => undefined,
        onFailure: (error) => {
          throw error;
        },
      })
    : undefined;
  await modelAvailability?.load();
  const vaultNotified: string[] = [];
  const vault = new VaultService({
    store: repository.vault(),
    crypto: new NodeVaultCrypto(),
    notifier: {
      approvalNeeded: async (input) => {
        vaultNotified.push(input.requestId);
      },
      codeNeeded: async (input) => {
        vaultNotified.push(input.requestId);
      },
    },
    now,
  });
  const sessions = repository.sessionDeviceState();
  const ownerBinding = {
    ownerId,
    externalSubjectRef: `built-in:${ownerId}`,
    boundAt: clock.now(),
    status: "active" as const,
  };
  const identityState: OwnerIdentityStatePort = {
    readBySubject: async (subject) =>
      subject === ownerBinding.externalSubjectRef ? ownerBinding : undefined,
    readByOwner: async (owner) => (owner === ownerId ? ownerBinding : undefined),
  };
  const recentAuthentication = new RecentAuthenticationGuard({
    identityState,
    sessionState: sessions,
    policy: { maximumAgeMilliseconds: 300_000, clockSkewMilliseconds: 0 },
    now: () => clock.now(),
  });
  const webDevice = await sessions.saveDevice(
    {
      id: createDeviceId("device:web-browser"),
      ownerId,
      label: "Browser",
      status: "active",
      firstSeenAt: clock.now(),
      lastSeenAt: clock.now(),
    },
    null,
  );
  const webSession = await sessions.saveSession(
    {
      id: createSessionId("session:web-browser"),
      ownerId,
      deviceId: webDevice.id,
      authenticationRef: sha256Ref(webToken),
      status: "active",
      firstAuthenticatedAt: clock.now(),
      lastActiveAt: clock.now(),
      recentAuthenticatedAt: clock.now(),
      revokedAt: null,
    },
    null,
  );
  const webAuthentication: GatewayAuthenticationContext = {
    subjectId: ownerId,
    ownerId,
    deviceId: webDevice.id,
    authenticatedAt: clock.now(),
    authenticationRef: webSession.authenticationRef,
    sessionId: webSession.id,
  };
  const protector = new EnvelopePayloadProtector({
    keys: {
      kind: "memory-development",
      productionSuitable: false,
      resolve: async () => new Uint8Array(32).fill(9),
    },
    activeKey: { keyRef: "test-kek", kekVersion: "v1", dekVersion: "v1" },
  });
  const threads = repository.threadRepository();
  const commands = new ThreadCommandService({
    repository: threads,
    clock,
    authority: () => authority,
    ...(options.ownerQueued ? { ownerInbox: { queued: options.ownerQueued } } : {}),
  });
  const execution = new ThreadExecutionProjection({
    threads,
    trace: repository.traceStore(),
    payloads: (owner, agent) => repository.payloadStore(createOwnerId(owner), createAgentId(agent)),
    protector,
    ...(options.live ? { live: options.live } : {}),
  });
  const accounts = new RunAccountReader({
    ownerId,
    agentId,
    trace: repository.traceStore(),
    payloads: repository.payloadStore(ownerId, agentId),
    protector,
  });
  const threadGateway = new AgentThreadGatewayService({
    access: new ProductionThreadGatewayAccessPolicy({ ownerId, agentId, sessions }),
    changes: repository.storedChanges(),
    ...(() => {
      const adapter = new ProductThreadGatewayAdapter({
        repository: threads,
        commands,
        queries: new ThreadQueryService(threads),
        deletion: new ThreadDeletionCoordinationService({
          repository: threads,
          clock,
          authority: () => authority,
          recentAuthentication,
        }),
        execution,
        clock,
        ...(options.chatModels
          ? {
              validateModelSelection: (selection: { readonly modelRef: string }) => {
                if (!options.chatModels?.catalog.some((entry) => entry.ref === selection.modelRef))
                  throw new Error("MODEL_SELECTION_NOT_ALLOWED");
              },
            }
          : {}),
        changes: repository.storedChanges(),
        saidWords: async (runId) => (await accounts.read(runId)).answered,
        ...(options.live ? { live: options.live } : {}),
        ...(options.messageFiles ? { messageFiles: options.messageFiles({ repository }) } : {}),
        ...(options.cancelRun ? { cancelRun: options.cancelRun } : {}),
        ...(options.backgroundWork
          ? { backgroundWork: options.backgroundWork({ repository, protector, commands }) }
          : {}),
        ...(options.mainThread
          ? {
              mainThread: new ProductionMainThread({
                ownerId,
                agentId,
                threads,
                commands,
                payloads: repository.payloadStore(ownerId, agentId),
                protector,
                clock,
              }),
            }
          : {}),
      });
      return { controlPlane: adapter, reads: adapter };
    })(),
  });
  const threadAccess = new ProductionThreadGatewayAccessPolicy({ ownerId, agentId, sessions });
  const listApprovals = () =>
    repository.authorizationStore().listApprovals(ownerId, agentId, { status: "pending" });
  const waiting = new ProductionWaitingControl({
    configuration: { ownerId, agentId },
    listApprovals,
    clock,
  });
  const home = new ProductionHomeControl({
    settings: DEFAULT_HOME_FEED,
    listApprovals,
    waitingCount: () => waiting.count(),
    runThread: async () => null,
    threadTitle: async () => null,
    clock,
    onSourceFailure: () => undefined,
  });
  const approvalResolved: { current: (() => Promise<void>) | undefined } = { current: undefined };
  const gatewayV2 = createProductionApprovalGateway({
    onApprovalResolved: async (approval) => {
      await options.onApprovalResolved?.(approval);
      await approvalResolved.current?.();
    },
    homeControl: home,
    waitingControl: waiting,
    deviceControl: new ProductionDeviceControl({
      configuration: { ownerId, agentId },
      devices: {
        list: (scope) => pairedDevices.list(scope),
        rename: (input) => pairedDevices.rename(input),
        revoke: (input) => pairedDevices.revoke(input),
      },
      deviceConfiguration: () => configuration.current,
      abilities: {
        abilities: () => actions.service.abilities(),
        chooseAbility: (input) => actions.service.chooseAbility(input),
      },
      clock,
    }),
    configuration: { ownerId, agentId },
    repository,
    access: threadAccess,
    recentAuthentication,
    clock,
    authority: () => authority,
    executionAuthority: () => authorityLease,
    ...(options.searchControl ? { searchControl: options.searchControl } : {}),
    ...(options.memorySearch ? { memorySearchControl: options.memorySearch({ repository }) } : {}),
    ...(options.memoryControl
      ? { memoryControl: options.memoryControl({ repository, clock, protector }) }
      : {}),
    ...(options.actionControl
      ? { actionControl: options.actionControl({ repository, clock }) }
      : {}),
    ...(options.chatDeletionControl
      ? { chatDeletionControl: options.chatDeletionControl({ repository, protector, clock }) }
      : {}),
    ownerPreferencesControl: new ProductionOwnerPreferencesControl({
      configuration: { ownerId, agentId },
      store: repository.ownerPreferences(),
      clock,
    }),
    ...(options.owedControl
      ? { owedControl: options.owedControl({ repository, clock, protector, commands }) }
      : {}),
    sensitiveInterceptionsControl: new ProductionSensitiveInterceptionsControl({
      configuration: { ownerId, agentId },
      store: repository.sensitiveInterceptions(),
      clock,
    }),
    pushControl: new ProductionPushControl({
      configuration: { ownerId, agentId },
      store: repository.pushOutbox(),
      clock,
    }),
  });
  const configuration = {
    current: {
      ...DEVICE_CONFIGURATION_DEFAULTS,
      heartbeatSeconds: 1,
      limits: defaultDeviceHardLimits(),
    } as DeviceConfiguration,
  };
  const ownerActive = { current: true };
  const warnings: PairedDeviceWarning[] = [];
  const presence: Harness["presence"] = [];
  const registered: Harness["registered"] = [];
  const phoneActivities: string[] = [];
  const revoking: string[] = [];
  const wiped: string[] = [];
  const signedIn: string[] = [];
  const payloadAdmission = new ProductionHttpPayloadAdmission({
    ownerId,
    agentId,
    sessions,
    payloads: repository.payloadStore(ownerId, agentId),
    protector,
    clock: () => clock.now(),
  });
  const perceptionConfiguration = {
    current: { ...PERCEPTION_CONFIGURATION_DEFAULTS, actionReconnectSeconds: 0 },
  };
  const screens = new OwnerScreenBook();
  const timeZone = await OwnerTimeZoneBook.open({
    store: repository.ownerTimeZones(),
    scope: { ownerId, agentId },
  });
  const voiceGates = { current: DEFAULT_VOICE_GATES };
  const limitWarnings: PerceptionLimitWarning[] = [];
  const searchTokenizer = new ScopedThreadSearchTokenizer({
    keys: { resolve: async () => new Uint8Array(32).fill(9) },
    projectionVersion: "perception-search-test",
  });
  const perception = new PerceptionService({
    store: repository.perception(),
    deviceConfiguration: () => configuration.current,
    configuration: () => perceptionConfiguration.current,
    timeZone,
    protectText: async (input) =>
      (await payloadAdmission.protect({ ...input, contentType: "text/plain" })).payloadRef,
    uploadDirectory: path.join(stateRoot, "device-uploads"),
    voiceGates: () => voiceGates.current,
    searchIndex: {
      version: "perception-search-test:rules:2000",
      rebuildBatch: 2,
      termLimit: options.indexTermLimit ?? 2000,
      readText: async (contentRef) => {
        const read = async (ref: string) => {
          const payload = await repository.payloadStore(ownerId, agentId).get(ref);
          if (!payload) return undefined;
          return new TextDecoder("utf-8", { fatal: true }).decode(
            await protector.unprotect({ ownerId, agentId, payload }),
          );
        };
        return options.indexReadText ? options.indexReadText(contentRef, read) : read(contentRef);
      },
      document: (scope, text) =>
        searchTokenizer.tokenizeDocument({ ownerId: scope.ownerId, agentId: scope.agentId, text }),
      query: (scope, text) =>
        searchTokenizer.tokenize({ ownerId: scope.ownerId, agentId: scope.agentId, text }),
    },
    onLimitWarning: (warning) => limitWarnings.push(warning),
    now,
  });
  await perception.prepareDirectories();
  const hub = new DeviceActionHub();
  const threadSignals = new ThreadSignalHub();
  const looks = new ProductionLooks({
    configuration: { ownerId, agentId },
    store: repository.ownerLooks(),
    clock: { now: () => now().toISOString() },
    onChanged: () => threadSignals.lookChanged(),
    ...(options.looks ? { shelf: options.looks } : {}),
    ...(options.madeLooks
      ? {
          made: options.madeLooks({
            repository,
            protector,
            clock,
            onPictures: () => threadSignals.lookChanged(),
          }),
        }
      : {}),
  });
  const notifications = {
    hub: new DeviceNotificationHub(),
    presence: new DevicePresence(),
    settledAsked: [] as (readonly string[])[],
    settledAnswer: { current: [] as readonly string[] },
  };
  const authorization: { current: DeviceActionAuthorizationPort | undefined } = {
    current: undefined,
  };
  const standing: Harness["actions"]["standing"] = { current: undefined };
  const access: Harness["actions"]["access"] = { current: undefined };
  const openRequests: DeviceActionRecord[] = [];
  const requestOpen: DeviceActionOpenRequestPort = {
    requestOpen: async ({ record }) => {
      openRequests.push(record);
    },
  };
  const externalContent = new ContextExternalContent({
    configuration: { ownerId, agentId },
    state: repository,
    source: repository.runExecutionSource(ownerId, agentId),
    authority: () => authorityLease,
    clock,
  });
  const lateReads: DeviceActionLateRead[] = [];
  const lateReadsGoTo: Harness["actions"]["lateReadsGoTo"] = { current: undefined };
  const actionReadFailures: DeviceActionReadFailure[] = [];
  const actionFiles = new ProductionDeviceActionFiles({
    directory: path.join(stateRoot, "data", "device-action-files"),
    action: (id) => repository.deviceActions().read({ ownerId, agentId, id }),
    handedOver: (deviceId, actionId) => actions.service.sentFile(deviceId, actionId),
    keptMilliseconds: () => perceptionConfiguration.current.actionExpirySeconds * 1000,
    now: () => Date.now(),
  });
  const actions = createProductionDeviceActions({
    files: actionFiles,
    scope: { ownerId, agentId },
    store: repository.deviceActions(),
    perception: repository.perception(),
    devices: (scope) => repository.pairedDevices().listDevices(scope),
    ledger: repository.decisionLedger(),
    payloads: repository.payloadStore(ownerId, agentId),
    protector,
    delivery: hub,
    configuration: () => perceptionConfiguration.current,
    timeZone,
    now: () => clock.now(),
    openRequests: requestOpen,
    standing: {
      active: async (ability) => (await standing.current?.active(ability)) ?? null,
      withdraw: async (ability) => standing.current?.withdraw(ability),
    },
    access: {
      wanted: async (runId) => (await access.current?.wanted(runId)) ?? false,
      ask: async (input) => (await access.current?.ask(input)) ?? null,
      withdraw: async (approvalId) => access.current?.withdraw(approvalId),
    },
    lateReads: {
      arrived: async (late) => {
        lateReads.push(late);
        await lateReadsGoTo.current?.arrived(late);
      },
    },
    authorization: {
      authorize: async (intent) =>
        (authorization.current ?? new ReadOnlyDeviceActionAuthorization()).authorize(intent),
      resolve: async (approvalId) =>
        authorization.current?.resolve?.(approvalId) ?? { decision: "pending" },
    },
    ...(options.actionRegistry ? { registry: options.actionRegistry } : {}),
    onReadFailed: (failure) => actionReadFailures.push(failure),
  });
  approvalResolved.current = () => actions.service.reconcile();
  const prefetchLimits = { current: QUERY_PREFETCH_LIMIT_DEFAULTS };
  const prefetch = new QueryPrefetch({
    limits: () => prefetchLimits.current,
    now: () => Date.parse(clock.now()),
  });
  const embeddedQueries: string[] = [];
  const fixtureEmbedder: Embedder = {
    model: "fixture-embedding",
    dimensions: 2,
    embedQuery: async (query) => {
      embeddedQueries.push(query);
      return new Float32Array([[...query].length, 1]);
    },
    embedDocument: async (text) => new Float32Array([[...text].length, 0]),
  };
  const queryEmbedder = prefetchingEmbedder(fixtureEmbedder, prefetch);
  const pairedDevices = new PairedDeviceService({
    store: repository.pairedDevices(),
    configuration: () => configuration.current,
    ownerActive: async (scope) =>
      ownerActive.current && scope.ownerId === ownerId && scope.agentId === agentId,
    ownerSubject: async (scope) =>
      scope.ownerId === ownerId
        ? (await identityState.readByOwner(ownerId))?.externalSubjectRef
        : undefined,
    now,
    onWarning: (warning) => warnings.push(warning),
    prepareRevoke: async (deviceId) => {
      revoking.push(deviceId);
      if (options.revokeHookFails === "prepare") throw new Error("PREPARE_WIPE_FAILED");
      const left = await actions.service.leaving(deviceId);
      return async () => {
        await left();
        if (options.revokeHookFails === "wipe") throw new Error("WIPE_FAILED");
        wiped.push(deviceId);
      };
    },
  });
  const voice = options.voice?.({
    repository,
    protector,
    threadGateway,
    commands,
    clock,
    stillAllowed: (deviceId) => pairedDevices.stillActive(deviceId),
  });
  const app = buildHttpGatewayServer({
    publicOrigin,
    ...(options.onRequestFinished ? { onRequestFinished: options.onRequestFinished } : {}),
    threadGateway,
    gatewayV2,
    ...(options.files ? { files: options.files({ repository, protector }) } : {}),
    payloadAdmission,
    payloadRead: new BrowserTextPayloadReader({
      payloads: (owner, agent) =>
        repository.payloadStore(createOwnerId(owner), createAgentId(agent)),
      protector,
    }),
    browserConfiguration: {
      agentId,
      deploymentId,
      authorityEpoch: authority.authorityEpoch,
      fencingToken: authority.fencingToken,
    },
    devices: {
      timeZones: timeZone,
      screens,
      home: { resolveAction: (input) => home.resolveAction(input) },
      ...(options.browserComputers
        ? {
            openBrowserLive: deviceBrowserLive({
              ownerId,
              agentId,
              threads: execution,
              computers: options.browserComputers,
              leftHandOvers: leftHandOvers({
                ownerId,
                agentId,
                store: repository.authorizationStore(),
              }),
              openingAgain:
                options.browserOpeningAgain ??
                (async () => {
                  throw new Error("BROWSER_OPENING_AGAIN_NOT_CONFIGURED");
                }),
              control: options.browserControl ?? { limitMs: 600_000, warnMs: 60_000 },
              ...(options.browserOnMac ? { onMac: options.browserOnMac } : {}),
              ...(options.browserShownSession ? { shownSession: options.browserShownSession } : {}),
            }),
          }
        : {}),
      ...(options.macChrome
        ? {
            openBrowserChrome: (identity: MacChromeIdentity) =>
              (options.macChrome as MacChromeBridge).open(identity),
          }
        : {}),
      ...(options.program ? { program: options.program(repository) } : {}),
      readExecutionImage: ({ authentication, threadId, runId, sequence }) => {
        if (authentication.ownerId !== ownerId) throw new Error("EXECUTION_IMAGE_SCOPE_MISMATCH");
        return execution.readToolImage({ ownerId, agentId, threadId, runId, sequence });
      },
      service: pairedDevices,
      ...(voice
        ? {
            voice: {
              open: (request) => voice.calls.open(request),
              show: (from, picture) => voice.calls.show(from, picture),
              read: (from, takenAtMs, words) => voice.calls.read(from, takenAtMs, words),
              close: () => voice.calls.close(),
            },
            voiceFronts: new VoiceFrontLines(),
          }
        : {}),
      configuration: () => configuration.current,
      audit: repository.auditLedger(),
      push: new DevicePushService({
        store: repository.applePush(),
        configuration: () => options.applePush,
        now,
        onPresence: (deviceId, visible) => presence.push({ deviceId, visible }),
        onRegistered: (deviceId, pushType) => registered.push({ deviceId, pushType }),
        onPhoneActivity: (_deviceId, callId) => phoneActivities.push(callId),
      }),
      signIn: new DeviceSignInService({
        scope: { ownerId, agentId },
        store: repository.pairedDevices(),
        publicOrigin: new URL(publicOrigin),
        setupCodes: new FileSetupCodeSource(stateRoot),
        now,
        onSignedIn: (device) => signedIn.push(device.id),
        ...(account ? { account } : {}),
      }),
      ...(account ? { account } : {}),
      appleAppIds: () =>
        options.applePush
          ? options.applePush.topics.map((topic) => `${options.applePush?.teamId}.${topic}`)
          : [],
      perception,
      vault: (scope) =>
        scope.ownerId === ownerId && scope.agentId === agentId ? vault : undefined,
      passwords: (scope) =>
        scope.ownerId === ownerId && scope.agentId === agentId
          ? {
              ...passwordLines({
                ownerId,
                agentId,
                threads: {
                  threadVisible: execution.threadVisible.bind(execution),
                  listRuns: threads.listRuns.bind(threads),
                },
                commands,
                payloads: repository.payloadStore(ownerId, agentId),
                protector,
                locale: async () => "zh-CN",
                now: () => clock.now(),
              }),
              open: options.openWithPassword ?? (async () => "gone" as const),
              askSaved: async () => null,
              openSaved: async () => "gone" as const,
              ...options.savedPasswords,
            }
          : undefined,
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
              browser: (scope: { ownerId: string; agentId: string }) =>
                scope.ownerId === ownerId && scope.agentId === agentId ? port : undefined,
            };
          })()
        : {}),
      ...(options.connections
        ? {
            connections: (scope) =>
              scope.ownerId === ownerId && scope.agentId === agentId
                ? options.connections
                : undefined,
          }
        : {}),
      looks: (scope) =>
        scope.ownerId === ownerId && scope.agentId === agentId ? looks : undefined,
      ...(options.serviceLogos
        ? {
            serviceLogos: (scope) =>
              scope.ownerId === ownerId && scope.agentId === agentId
                ? options.serviceLogos
                : undefined,
          }
        : {}),
      ...(options.chatApps
        ? {
            chatApps: (scope) =>
              scope.ownerId === ownerId && scope.agentId === agentId ? options.chatApps : undefined,
          }
        : {}),
      actions: {
        service: (scope) =>
          scope.ownerId === ownerId && scope.agentId === agentId ? actions.service : undefined,
        hub,
      },
      threadSignals,
      ...(options.withoutNotifications
        ? {}
        : {
            notifications: {
              hub: notifications.hub,
              presence: notifications.presence,
              settled: async ({ ids }: { ids: readonly string[] }) => {
                notifications.settledAsked.push(ids);
                return ids.filter((id) => notifications.settledAnswer.current.includes(id));
              },
            },
          }),
      voiceGates: () => voiceGates.current,
      prefetch: utterancePrefetch(
        {
          queue: prefetch,
          embedQuery: (text) => fixtureEmbedder.embedQuery(text),
          estimateMicros: (text) => [...text].length,
        },
        perception,
        agentId,
      ),
      ...(options.exportArchive ? { exportArchive: options.exportArchive } : {}),
      ...(options.speech ? { speech: options.speech } : {}),
      ...(options.chatAttachments
        ? { chatAttachments: () => options.chatAttachments as { readonly images: boolean } }
        : {}),
      actionFiles,
      ...(options.phoneEye
        ? {
            phoneErrands: new ProductionPhoneErrands({
              actions: actions.service,
              eye: options.phoneEye,
              runs: repository.runExecutionSource(ownerId, agentId),
              configuration: { ownerId, agentId, modelDescriptors: [] },
              usable: () => true,
              state: repository,
              authority: () => authorityLease,
              clock,
              onFailure: () => undefined,
            }),
          }
        : {}),
      ...(options.chatFiles
        ? {
            chatFiles: options.chatFiles({
              repository,
              protector,
              admission: payloadAdmission,
              stateRoot,
              now,
            }),
          }
        : {}),
      ...(() => {
        if (!options.chatModels) return {};
        const models = options.chatModels;
        const port = deviceChatModels({
          ...(modelAvailability ? { availability: modelAvailability } : {}),
          ...(models.recheckWaitMs === undefined ? {} : { recheckWaitMs: models.recheckWaitMs }),
          ...(models.catalogWaitMs === undefined ? {} : { catalogWaitMs: models.catalogWaitMs }),
          catalog: {
            entries: () => models.catalog,
            ...(models.refreshCatalog ? { refresh: models.refreshCatalog } : {}),
          },
          configuration: {
            ownerId,
            agentId,
            get modelDescriptors() {
              return models.catalog
                .toSorted(
                  (one, other) =>
                    Number(other.ref === models.primaryRef) - Number(one.ref === models.primaryRef),
                )
                .map(({ ref }) => ({ ref, model: ref, role: "primary" })) as unknown as Parameters<
                typeof deviceChatModels
              >[0]["configuration"]["modelDescriptors"];
            },
          },
          preferences: repository.ownerPreferences(),
          ...(models.jobs ? { modelJobs: models.jobs } : {}),
        });
        return port ? { chatModels: port } : {};
      })(),
      listVoiceTiming: deviceVoiceTimingLister({
        ownerId,
        agentId,
        trace: repository.traceStore(),
        payloads: repository.payloadStore(ownerId, agentId),
        protector,
      }),
      recordVoiceTiming: deviceVoiceTimingRecorder({
        ownerId,
        agentId,
        trace: repository.traceStore(),
        payloads: repository.payloadStore(ownerId, agentId),
        protector,
        now: () => clock.now(),
      }),
    },
  });
  running.push(app);
  options.beforeReady?.(app);
  await app.ready();
  return {
    modelAvailability,
    origin: publicOrigin,
    app,
    repository,
    clock,
    configuration,
    ownerActive,
    gatewayV2,
    webAuthentication,
    ownerIdentity: identityState,
    warnings,
    actionReadFailures,
    stateRoot,
    passkey: new SoftwarePasskey(publicOrigin),
    signedIn,
    presence,
    registered,
    phoneActivities,
    revoking,
    wiped,
    perception,
    perceptionConfiguration,
    timeZone,
    screens,
    voiceGates,
    prefetch,
    prefetchLimits,
    embeddedQueries,
    queryEmbedder,
    limitWarnings,
    protector,
    externalContent,
    actions: {
      ...actions,
      hub,
      authorization,
      standing,
      access,
      openRequests,
      lateReads,
      lateReadsGoTo,
      files: actionFiles,
    },
    vault,
    vaultNotified,
    notifications,
    threadSignals,
    readText: async (contentRef) => {
      const payload = await repository.payloadStore(ownerId, agentId).get(contentRef);
      if (!payload) return undefined;
      return new TextDecoder("utf-8", { fatal: true }).decode(
        await protector.unprotect({ ownerId, agentId, payload }),
      );
    },
    threadGateway,
    webHeaders: async () => ({
      host: new URL(publicOrigin).host,
      origin: publicOrigin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    }),
  };
}

export async function web(h: Harness, action: string, body: unknown = {}) {
  const response = await h.app.inject({
    method: "POST",
    url: `/api/devices/v1/${action}`,
    headers: await h.webHeaders(),
    payload: JSON.stringify(body),
  });
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
}

export interface PairedClient {
  readonly deviceId: string;
  readonly keys: DeviceTestKeyPair;
  readonly confirmKeys: DeviceTestKeyPair;
  readonly revision: number;
}

export async function manageDevices(
  h: Harness,
  client: PairedClient,
  action: "list" | "rename" | "revoke",
  body: Record<string, unknown> = {},
) {
  const response = await send(
    h,
    action === "list"
      ? signedRequest(h, client, { method: "GET", path: "/api/device/v1/devices" })
      : signedRequest(h, client, {
          method: "POST",
          path: `/api/device/v1/devices/${action}`,
          body: JSON.stringify(body),
        }),
  );
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
}

export function revokeDevice(h: Harness, client: PairedClient, expectedRevision: unknown) {
  return manageDevices(h, client, "revoke", { deviceId: client.deviceId, expectedRevision });
}

export async function issueSetupCode(h: Harness, minutes = 15): Promise<string> {
  const code = generateSetupCode();
  await writeSetupCode({
    stateRoot: h.stateRoot,
    scope: { ownerId, agentId },
    code,
    now: new Date(h.clock.now()),
    minutes,
  });
  return displaySetupCode(code);
}

export async function signInRequest(h: Harness, path: string, body: unknown) {
  return h.app.inject({
    method: "POST",
    url: `/api/device/v1/sign-in/${path}`,
    headers: { host: new URL(h.origin).host, "content-type": "application/json" },
    payload: JSON.stringify(body),
  });
}

export function signInDevice(name = "Andy iPhone", kind: "iphone" | "watch" | "mac" = "iphone") {
  const keys = generateDeviceTestKeyPair();
  const confirmKeys = generateDeviceTestKeyPair();
  return {
    keys,
    confirmKeys,
    device: {
      kind,
      name,
      releaseChannel: "direct",
      devicePublicKey: keys.publicKeySpkiBase64,
      confirmPublicKey: confirmKeys.publicKeySpkiBase64,
    },
  };
}

export async function signInWithPasskey(
  h: Harness,
  device: ReturnType<typeof signInDevice>["device"] | Record<string, unknown>,
) {
  const enrolled =
    (await h.repository.pairedDevices().listPasskeys({ ownerId, agentId })).length > 0;
  if (enrolled) {
    const options = await signInRequest(h, "options", { device });
    expect(options.statusCode, options.body).toBe(200);
    const started = options.json() as {
      flowId: string;
      publicKey: { challenge: string; rpId: string };
    };
    const response = await signInRequest(h, "finish", {
      flowId: started.flowId,
      credential: h.passkey.get(started.publicKey),
    });
    expect(response.statusCode, response.body).toBe(200);
    return (response.json() as { device: { id: string; revision: number } }).device;
  }
  const options = await signInRequest(h, "setup/options", {
    setupCode: await issueSetupCode(h),
    device,
  });
  expect(options.statusCode, options.body).toBe(200);
  const started = options.json() as {
    flowId: string;
    publicKey: { challenge: string; rp: { id: string } };
  };
  const response = await signInRequest(h, "setup/finish", {
    flowId: started.flowId,
    credential: h.passkey.create(started.publicKey),
  });
  expect(response.statusCode, response.body).toBe(201);
  return (response.json() as { device: { id: string; revision: number } }).device;
}

export async function pairAndConfirm(
  h: Harness,
  name?: string,
  kind?: "iphone" | "watch" | "mac",
): Promise<PairedClient> {
  const client = signInDevice(name, kind);
  const device = await signInWithPasskey(h, client.device);
  return {
    deviceId: device.id,
    keys: client.keys,
    confirmKeys: client.confirmKeys,
    revision: device.revision,
  };
}

export function signedRequest(
  h: Harness,
  client: PairedClient,
  input: Partial<DeviceTestRequestInput> & { method: string; path: string },
) {
  return buildDeviceTestRequest({
    origin: h.origin,
    deviceId: client.deviceId,
    deviceKey: client.keys.privateKey,
    createdAtSeconds: Math.floor(Date.parse(h.clock.now()) / 1000),
    ...input,
  });
}

export async function send(h: Harness, request: ReturnType<typeof buildDeviceTestRequest>) {
  const url = new URL(request.url);
  return h.app.inject({
    method: request.method as "GET" | "POST",
    url: url.pathname + url.search,
    headers: request.headers,
    ...(request.body ? { payload: request.body } : {}),
  });
}

export function ownerSpokenAt(threshold: number): VoiceGates {
  return {
    ...DEFAULT_VOICE_GATES,
    ownerSpoken: { ...DEFAULT_VOICE_GATES.ownerSpoken, defaultThreshold: threshold },
  };
}

export async function protectPayload(
  h: Harness,
  idempotencyKey: string,
  content: string,
  contentType: "text/plain" = "text/plain",
): Promise<string> {
  return (
    await new ProductionHttpPayloadAdmission({
      ownerId,
      agentId,
      sessions: h.repository.sessionDeviceState(),
      payloads: h.repository.payloadStore(ownerId, agentId),
      protector: new EnvelopePayloadProtector({
        keys: {
          kind: "memory-development",
          productionSuitable: false,
          resolve: async () => new Uint8Array(32).fill(9),
        },
        activeKey: { keyRef: "test-kek", kekVersion: "v1", dekVersion: "v1" },
      }),
      clock: () => h.clock.now(),
    }).protect({
      authentication: h.webAuthentication,
      idempotencyKey,
      content,
      dataClassification: "private",
      contentType,
    })
  ).payloadRef;
}

export async function threadCommand(
  h: Harness,
  type: string,
  idempotencyKey: string,
  payload: (resultRef: string) => Record<string, unknown>,
) {
  const resultRef = await protectPayload(h, idempotencyKey, `thread-action:${type}`);
  await h.threadGateway.request(
    h.webAuthentication,
    threadGatewayMessageSchema.parse({
      schemaVersion: "gateway.thread.v3",
      kind: "command",
      type,
      messageId: `message:${idempotencyKey}`,
      correlationId: "correlation:device-test",
      causationId: null,
      scope: { ownerId, agentId },
      authority,
      actor: { actorType: "owner", actorId: ownerId },
      idempotencyKey,
      payload: payload(resultRef),
    }) as ThreadGatewayCommand,
  );
}

export async function createThread(h: Harness, threadId: string) {
  await threadCommand(h, "thread.create", `create:${threadId}`, (resultRef) => ({
    threadId,
    answerLocale: "zh-CN",
    resultRef,
  }));
}
