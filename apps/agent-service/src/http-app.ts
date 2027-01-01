import {
  type AgentGatewayV2Service,
  type AgentId,
  type AgentThreadGatewayService,
  ApplicationPortError,
  DEFAULT_VOICE_GATES,
  type DeviceConfiguration,
  type DeviceVoiceTimingInput,
  type DeviceVoiceTimingItem,
  GMAIL_SOURCE,
  type OwnerId,
  PORT_ERROR_CODES,
  type ProductAuthorityFence,
  type ProductConfiguration,
  type ThreadExecutionProjection,
} from "@himawari-agent/application";
import {
  APP_CONNECTIONS_CALLBACK_PATH,
  APP_CONNECTIONS_CLIENT_METADATA_PATH,
  type AppConnectionProfiles,
  type BrowserTextPayloadReader,
  type BrowserThreadFiles,
  buildHttpGatewayServer,
  connectionMark,
  type DeviceChatModelPort,
  type DeviceConnectionsPort,
  type DevicePasswordsPort,
  type DevicePushService,
  DeviceSignInService,
  FileSetupCodeSource,
  GMAIL_WEB_MANIFEST,
  type HttpGatewayServerOptions,
  type PairedDeviceService,
  type PerceptionService,
  type ProductionAppConnections,
  type RuntimeHealthModel,
  readWebManifestIcons,
  type SpeechSynthesisPort,
  type UtterancePrefetchPort,
} from "@himawari-agent/platform-node";
import type { FastifyInstance } from "fastify";
import type { DataExportJobs } from "./data-pack/data-export-jobs.js";
import { compositionError } from "./http-composition-error.js";
import type { HttpContext } from "./http-context.js";
import { deviceWorkPorts } from "./http-device-ports.js";
import { PRODUCTION_ACTION_OPERATIONS } from "./production-action-control.js";
import { PRODUCTION_APP_REPORT_OPERATIONS } from "./production-app-report-control.js";
import type { ProductionApplePush } from "./production-apple-push.js";
import { PRODUCTION_APPROVAL_OPERATIONS } from "./production-approval-gateway.js";
import type { ProductionChatApps } from "./production-chat-apps.js";
import { PRODUCTION_CHAT_DELETION_OPERATIONS } from "./production-chat-deletion-control.js";
import type { ProductionChatFiles } from "./production-chat-files.js";
import {
  deviceExportArchive,
  PRODUCTION_DATA_EXPORT_OPERATIONS,
} from "./production-data-export.js";
import { PRODUCTION_DECISION_EMAIL_OPERATIONS } from "./production-decision-email.js";
import { PRODUCTION_DEVELOPER_OPERATIONS } from "./production-developer-control.js";
import { PRODUCTION_DEVICE_OPERATIONS } from "./production-device-control.js";
import { PRODUCTION_FILES_OPERATIONS } from "./production-files-control.js";
import { PRODUCTION_HOME_OPERATIONS, type ProductionHomeControl } from "./production-home.js";
import {
  PRODUCTION_HTTP_COMPOSITION_ERROR_CODES,
  type ProductionHttpPayloadAdmission,
} from "./production-http-composition.js";
import { registerIncomingMailRoute } from "./production-incoming-mail-route.js";
import { PRODUCTION_LOGIN_DEVICE_OPERATIONS } from "./production-login-devices-control.js";
import { PRODUCTION_MAILBOX_OPERATIONS } from "./production-mailbox-control.js";
import { registerMcpAuthorizationRoutes } from "./production-mcp-authorization-routes.js";
import { PRODUCTION_MCP_CONNECTION_OPERATIONS } from "./production-mcp-connections-control.js";
import { registerMcpReadRoute } from "./production-mcp-read.js";
import type { ProductionQueryPrefetch } from "./production-memory-composition.js";
import {
  PRODUCTION_MEMORY_OPERATIONS,
  type ProductionMemoryControl,
} from "./production-memory-control.js";
import { PRODUCTION_MEMORY_SEARCH_OPERATIONS } from "./production-memory-search.js";
import { PRODUCTION_OWED_OPERATIONS } from "./production-owed-control.js";
import type { ProductionOwnMailbox } from "./production-own-mailbox.js";
import { PRODUCTION_OWNER_PREFERENCE_OPERATIONS } from "./production-owner-preferences-control.js";
import { PRODUCTION_PERCEPTION_OPERATIONS } from "./production-perception-control.js";
import { PRODUCTION_PHONE_OPERATIONS } from "./production-phone-control.js";
import {
  PROACTIVE_GOOGLE_CALLBACK_PATH,
  PRODUCTION_PROACTIVE_OPERATIONS,
  type ProductionProactive,
} from "./production-proactive.js";
import { PRODUCTION_PROJECT_OPERATIONS } from "./production-projects-control.js";
import { PRODUCTION_PUSH_OPERATIONS } from "./production-push-control.js";
import { PRODUCTION_QUIET_HOURS_OPERATIONS } from "./production-quiet-hours-control.js";
import { PRODUCTION_SEARCH_OPERATIONS, type ProductionSearchControl } from "./production-search.js";
import { PRODUCTION_SENSITIVE_INTERCEPTION_OPERATIONS } from "./production-sensitive-interceptions-control.js";
import { PRODUCTION_SERVER_STATUS_OPERATIONS } from "./production-server-status-control.js";
import { PRODUCTION_SKILL_OPERATIONS } from "./production-skill-control.js";
import { PRODUCTION_SOUL_OPERATIONS } from "./production-soul-control.js";
import type { SecretReader } from "./production-speech.js";
import { PRODUCTION_SPOKEN_DECISION_OPERATIONS } from "./production-spoken-decisions.js";
import { PRODUCTION_TIMER_OPERATIONS } from "./production-timer-control.js";
import type { ProductionVoice } from "./production-voice.js";
import { PRODUCTION_WAITING_OPERATIONS } from "./production-waiting.js";

const DEVICE_COMMAND_PATHS: ReadonlySet<string> = new Set(
  ["messages", "shares", "threads", "gateway", "approvals/respond", "home/act"].map(
    (route) => `/api/device/v1/${route}`,
  ),
);

export function deviceConnections(
  proactive: ProductionProactive | undefined,
  apps: ProductionAppConnections | undefined,
  profiles: AppConnectionProfiles | undefined,
): DeviceConnectionsPort {
  const gmail = async (source: ProductionProactive) => {
    const [connection, known] = await Promise.all([source.connection(), profiles?.known()]);
    const profile = known?.get(GMAIL_SOURCE.name);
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
        ...PRODUCTION_PUSH_OPERATIONS,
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

export interface HttpAppNeeds {
  readonly threadGateway: AgentThreadGatewayService;
  readonly payloadAdmission: ProductionHttpPayloadAdmission;
  readonly payloadRead: BrowserTextPayloadReader;
  readonly health: RuntimeHealthModel;
  readonly memoryControl: ProductionMemoryControl | undefined;
  readonly searchControl: ProductionSearchControl | undefined;
  readonly ownMailbox: ProductionOwnMailbox | undefined;
  readonly gatewayV2: AgentGatewayV2Service;
  readonly files: BrowserThreadFiles;
  readonly pairedDevices: PairedDeviceService;
  readonly home: ProductionHomeControl;
  readonly deviceConfiguration: DeviceConfiguration;
  readonly chatAttachments: Readonly<{ images: boolean }>;
  readonly chatFiles: ProductionChatFiles;
  readonly deviceModels: DeviceChatModelPort | undefined;
  readonly recordVoiceTiming: (
    input: DeviceVoiceTimingInput,
  ) => Promise<"recorded" | "unknown_run">;
  readonly listVoiceTiming: (limit: number) => Promise<readonly DeviceVoiceTimingItem[]>;
  readonly devicePush: DevicePushService;
  readonly applePush: ProductionApplePush | undefined;
  readonly dataExportJobs: DataExportJobs;
  readonly execution: ThreadExecutionProjection;
  readonly perception: PerceptionService;
  readonly passwords: DevicePasswordsPort;
  readonly chatApps: ProductionChatApps | undefined;
  readonly speech: SpeechSynthesisPort | undefined;
  readonly secrets: SecretReader;
  readonly voice: ProductionVoice | null;
}

export function buildHttpApp(
  http: HttpContext,
  {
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
    secrets,
    voice,
  }: HttpAppNeeds,
) {
  const { configuration, authority, options, repository, ownerId, agentId, now, clock } = http;
  const deviceWork = deviceWorkPorts(http, { execution, passwords, chatApps, voice, secrets });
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
      ...(options.deviceActions?.phoneErrands
        ? { phoneErrands: options.deviceActions.phoneErrands }
        : {}),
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
        ...(options.account ? { account: options.account } : {}),
      }),
      ...(options.account ? { account: options.account } : {}),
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
      ...deviceWork,
      perception,
      timeZones: options.ownerTimeZone,
      ...(options.ownerScreens ? { screens: options.ownerScreens } : {}),

      ...(options.threadSignals ? { threadSignals: options.threadSignals } : {}),

      ...(options.projectProgram ? { program: options.projectProgram } : {}),

      voiceGates: () => DEFAULT_VOICE_GATES,
      ...(speech ? { speech } : {}),

      ...(options.voiceFrontLines ? { voiceFronts: options.voiceFrontLines } : {}),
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
  return app;
}
