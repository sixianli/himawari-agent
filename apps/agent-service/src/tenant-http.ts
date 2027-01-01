import {
  type AuthorityFence,
  type DeviceActionService,
  type DurableMemoryService,
  type ExecutionLiveFeed,
  type JudgmentPort,
  type McpMemorySyncStorePort,
  type MessageEffortPort,
  type ModelEgress,
  type OpeningLine,
  type OwnerScreenBook,
  ownerMessagesPrompt,
  type ProductAuthorityFence,
  type RunPayloadArtifactPort,
  type VaultService,
} from "@himawari-agent/application";
import type { ConversationTurnService, MemoryEpisodeService } from "@himawari-agent/memory-engine";
import type { ServiceLogos } from "@himawari-agent/platform-node";
import {
  AccountDeletion,
  type AppConnectionProfiles,
  type DeviceActionHub,
  type DeviceNotificationHub,
  type DevicePresence,
  LocalSpeech,
  type ProductionAppConnections,
  type RuntimeHealthModel,
  type ThreadSignalHub,
  type VoiceFrontLines,
} from "@himawari-agent/platform-node";
import type { ContextExternalContent } from "./context-external-content.js";
import type { LiveCalls } from "./live-calls.js";
import type { MainModel } from "./main-model.js";
import type { ModelAvailability } from "./model-availability.js";
import type { ModelJobs } from "./model-jobs.js";
import type { ModelRouteMonitor } from "./model-route-monitor.js";
import type { PlanProviders } from "./plan-providers.js";
import type { ProductionApplePush } from "./production-apple-push.js";
import type { ProductionBrowserTools } from "./production-browser-tools.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { ProductionDecisionEmail } from "./production-decision-email.js";
import type { ProductionDeviceActionFiles } from "./production-device-action-files.js";
import type { ProductionDeviceLateReads } from "./production-device-late-reads.js";
import type { ProductionFileReadServices } from "./production-file-read-workflow.js";
import { createProductionHttpComposition } from "./production-http-composition.js";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import type { MacChromeBridge } from "./production-mac-chrome.js";
import type { MacChromeCards } from "./production-mac-chrome-cards.js";
import type { ProductionMcpAuthorization } from "./production-mcp-authorization.js";
import type { ProductionMcpMemoryWriter } from "./production-mcp-memory-writer.js";
import type { ProductionMcpRead } from "./production-mcp-read.js";
import type { ProductionMemoryClassifier } from "./production-memory-classification.js";
import type { ProductionMemoryComposition } from "./production-memory-composition.js";
import type { ProductionMemoryFileImport } from "./production-memory-file-import.js";
import type { ProductionImportDuplicateChecker } from "./production-memory-import-duplicates.js";
import type { ProductionMemoryWriter } from "./production-memory-write.js";
import type { ProductionMessageOptions } from "./production-message-options.js";
import type { ProductionModelCatalog } from "./production-model-catalog.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import type { ProductionOvertakenWords } from "./production-overtaken-words.js";
import type { ProductionOwed } from "./production-owed.js";
import type { ProductionOwnMailSending } from "./production-own-mail-sending.js";
import type { ProductionOwnMailbox } from "./production-own-mailbox.js";
import type { ProductionOwnerSteering } from "./production-owner-steering.js";
import type { ProductionPasswordAsks } from "./production-password-asks.js";
import type { ProductionPerceptionInbox } from "./production-perception-inbox.js";
import type { ProductionPerceptionToolsOptions } from "./production-perception-tools.js";
import type { ProductionPhone } from "./production-phone.js";
import type { ProductionProactive } from "./production-proactive.js";
import type { ProductionProjectFiles } from "./production-project-files.js";
import type { ProjectGithub } from "./production-project-github.js";
import type { ProductionProjectWork } from "./production-project-work.js";
import type { ProductionProjects } from "./production-projects.js";
import type { ProductionPushOutbox, PushPresence } from "./production-push-outbox.js";
import type { ProductionRealJobs } from "./production-real-jobs.js";
import type { ProductionReminderInbox } from "./production-reminder-inbox.js";
import type { ProductionReminderWriter } from "./production-reminder-writer.js";
import type { ProductionReviews } from "./production-reviews.js";
import type { createProductionRunComposition } from "./production-run-composition.js";
import type { createProductionRunMemory } from "./production-run-memory.js";
import type { ProductionSettingsTools } from "./production-settings-tools.js";
import type { ProductionSkills, SkillTrialServices } from "./production-skill-composition.js";
import { skillNoticesReader } from "./production-skill-notices.js";
import type { SoulServices } from "./production-soul-composition.js";
import { soulNoticesReader } from "./production-soul-notices.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import type { ProductionTrials } from "./production-trials.js";
import type { ProductionUntoldResults } from "./production-untold-results.js";
import type { CancelRun } from "./production-waiting-cards.js";
import type { ModelOutageBreaker } from "./retry-backoff.js";
import type { ServiceSpeedBook } from "./service-speed.js";
import { createActionControl } from "./tenant-http-actions.js";
import { httpInboxAndMemoryOptions } from "./tenant-http-inbox-and-memory.js";
import { httpReportOptions } from "./tenant-http-reports.js";
import { httpWorkOptions } from "./tenant-http-work.js";
import type { ProjectParts } from "./tenant-projects.js";
import type { StartTenantRuntimeInput } from "./tenant-runtime-input.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export const FILE_CHANGE_UNDO_DEADLINE_MS = 120_000;

export interface HttpNeeds {
  readonly artifacts: RunPayloadArtifactPort;
  readonly memoryWriter: ProductionMemoryWriter;
  readonly memoryFileImport: ProductionMemoryFileImport;
  readonly reminderWriter: ProductionReminderWriter;
  readonly subthreads: ProductionSubthreads;
  readonly settingsTools: ProductionSettingsTools;
  readonly skills: ProductionSkills;
  readonly soul: SoulServices;
  readonly owed: ProductionOwed;
  readonly deviceActions: {
    readonly service: DeviceActionService;
    readonly tools: Required<
      Pick<ProductionPerceptionToolsOptions, "actions" | "offered" | "turnedOff" | "perform">
    > &
      Pick<ProductionPerceptionToolsOptions, "handOver">;
  };
  readonly computer: ProductionComputerTools | undefined;
  readonly invocationAuthority: () => Readonly<{
    product: ProductAuthorityFence;
    lease: AuthorityFence;
  }>;
  readonly ownerScreens: OwnerScreenBook;
  readonly judge: JudgmentPort | undefined;
  readonly liveCalls: LiveCalls;
  readonly overtakenWords: ProductionOvertakenWords;
  readonly runs: ReturnType<typeof createProductionRunComposition>;
  readonly recovery: ProductionToolRecovery;
  readonly messageOptions: ProductionMessageOptions;
  readonly threadSignals: ThreadSignalHub;
  readonly input: StartTenantRuntimeInput;
  readonly live: ExecutionLiveFeed;
  readonly openingLine: OpeningLine;
  readonly appConnections: ProductionAppConnections;
  readonly modelEgress: ModelEgress;
  readonly untoldResults: ProductionUntoldResults;
  readonly pushPresence: PushPresence;
  readonly applePush: ProductionApplePush | undefined;
  readonly deviceActionHub: DeviceActionHub;
  readonly deviceActionFiles: ProductionDeviceActionFiles;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly availability: ModelAvailability;
  readonly deviceLateReads: ProductionDeviceLateReads;
  readonly fileReadServices: ProductionFileReadServices;
  readonly vault: VaultService;
  readonly phone: ProductionPhone | null;
  readonly voiceFrontLines: VoiceFrontLines;
  readonly browser: ProductionBrowserTools | undefined;
  readonly macChrome: MacChromeBridge | undefined;
  readonly macChromeCards: MacChromeCards;
  readonly passwordAsks: ProductionPasswordAsks;
  readonly projects: ProductionProjects | undefined;
  readonly projectParts: ProjectParts | undefined;
  readonly projectWork: ProductionProjectWork | undefined;
  readonly projectGithub: ProjectGithub | undefined;
  readonly projectFiles: ProductionProjectFiles | undefined;
  readonly deviceNotificationHub: DeviceNotificationHub;
  readonly devicePresence: DevicePresence;
  readonly pushOutbox: ProductionPushOutbox | undefined;
  readonly proactive: ProductionProactive | undefined;
  readonly appProfiles: AppConnectionProfiles;
  readonly serviceLogos: ServiceLogos;
  readonly ownMailbox: ProductionOwnMailbox | undefined;
  readonly ownMailSending: ProductionOwnMailSending | undefined;
  readonly inboxRuns: InboxRunRegistry;
  readonly inboxSearchTexts: Map<string, string>;
  readonly externalContent: ContextExternalContent;
  readonly reminderInbox: ProductionReminderInbox;
  readonly reviews: ProductionReviews;
  readonly trials: ProductionTrials;
  readonly skillTrials: SkillTrialServices;
  readonly realJobs: ProductionRealJobs;
  readonly perceptionInbox: ProductionPerceptionInbox | undefined;
  readonly steering: ProductionOwnerSteering;
  readonly memoryComposition: ProductionMemoryComposition;
  readonly memory: ReturnType<typeof createProductionRunMemory>;
  readonly mcpRead: ProductionMcpRead;
  readonly mcpAuthorization: ProductionMcpAuthorization;
  readonly decisionEmail: ProductionDecisionEmail;
  readonly memoryEpisodes: MemoryEpisodeService;
  readonly durableMemory: DurableMemoryService;
  readonly externalProposals: ProductionMcpMemoryWriter;
  readonly mcpSyncStore: McpMemorySyncStorePort;
  readonly approvalThreadTitle: (threadId: string) => Promise<string | null>;
  readonly memoryClassifier: ProductionMemoryClassifier | undefined;
  readonly conversationTurns: ConversationTurnService | undefined;
  readonly memoryImportDuplicates: ProductionImportDuplicateChecker | undefined;
  readonly messageEffort: MessageEffortPort | undefined;
  readonly mainModel: MainModel;
  readonly modelJobs: ModelJobs;
  readonly modelCatalog: ProductionModelCatalog;
  readonly planProviders: PlanProviders;
  readonly speed: ServiceSpeedBook;
  readonly stopRun: CancelRun;
  readonly health: RuntimeHealthModel;
  readonly modelRoute: ModelRouteMonitor;
  readonly modelOutage: ModelOutageBreaker;
}

export async function startHttp(tenant: TenantContext, needs: HttpNeeds) {
  const {
    skills,
    soul,
    computer,
    ownerScreens,
    judge,
    liveCalls,
    overtakenWords,
    runs,
    recovery,
    messageOptions,
    threadSignals,
    input,
    live,
    openingLine,
    appConnections,
    untoldResults,
    pushPresence,
    applePush,
    availability,
    vault,
    phone,
    voiceFrontLines,
    browser,
    macChrome,
    macChromeCards,
    passwordAsks,
    deviceNotificationHub,
    devicePresence,
    pushOutbox,
    proactive,
    appProfiles,
    serviceLogos,
    decisionEmail,
    messageEffort,
    mainModel,
    modelJobs,
    modelCatalog,
    planProviders,
    stopRun,
    health,
    modelRoute,
    modelOutage,
  } = needs;
  const {
    repository,
    configuration,
    ownerTimeZone,
    parts,
    authorityLifecycle,
    sources,
    lifecycle,
  } = tenant;
  const { actionControl, actionTryUndo } = createActionControl(tenant, needs);
  const speech = new LocalSpeech({ stateRoot: configuration.stateRoot });
  const httpReports = httpReportOptions(tenant, needs);
  const inboxAndMemory = httpInboxAndMemoryOptions(tenant, { ...needs, speech });
  const workOptions = httpWorkOptions(tenant, needs);
  const http = await createProductionHttpComposition({
    ownerScreens,
    ownerTimeZone,
    judge,
    liveCalls,
    overtakenWords,
    askAhead: {
      begin: (sentence) =>
        runs?.askAhead({
          ...sentence,
          words: ownerMessagesPrompt([
            {
              id: sentence.messageId,
              text: sentence.text,
              viaCall: true,
              ...(sentence.aloud ? { aloud: sentence.aloud } : {}),
            },
          ]),
        }),
      drop: () => runs?.dropAhead(),
    },
    actionControl,
    skillControl: skills.control,
    skillNotices: skillNoticesReader(skills.book),
    waitNotices: recovery,
    ...workOptions,
    soul,
    soulNotices: soulNoticesReader(soul.book, soul.writer),
    ...(computer?.placeFile ? { computer } : {}),
    threadSignals,
    actionTryUndo,
    ...(input.listen?.kind === "unix" ? { listenUnixSocketPath: input.listen.path } : {}),
    live,
    openingLine,
    appFieldTitles: (app, tool) => appConnections?.fieldTitles(app, tool) ?? {},
    untoldResults,
    pushOutbox: {
      presence: pushPresence,
      ...(applePush ? { applePush } : {}),
    },
    ...(vault ? { vault } : {}),
    ...(phone ? { phone, voiceFrontLines } : {}),
    ...(browser ? { browserTools: browser } : {}),
    ...(browser && macChrome ? { macChrome, macChromeCards } : {}),
    passwordAsks,
    deviceNotifications: {
      hub: deviceNotificationHub,
      presence: devicePresence,
      settled: async (ids) => (await pushOutbox?.settled(ids)) ?? [],
    },
    ...(proactive ? { proactive } : {}),
    ...(appConnections ? { appConnections } : {}),
    ...(appProfiles ? { appProfiles } : {}),
    serviceLogos,
    ...inboxAndMemory,
    ...httpReports,
    messageOptions,
    ...(decisionEmail ? { decisionEmail } : {}),
    modelAvailability: availability,
    modelJobs: {
      hardMessagesJudged: messageEffort !== undefined,
      main: () => mainModel.state(),
      overview: (mainModelRef) => modelJobs.overview(mainModelRef),
    },
    modelCatalog: {
      entries: () => parts.modelCatalogEntries,
      refresh: async () => {
        await modelCatalog.refresh();
        void planProviders.refresh().then(() => availability.checkUnseen());
      },
    },
    onCommandAccepted: () => {
      runs?.loop.wakeup();
    },
    voiceEar: { open: () => speech.listen() },
    pauseCompaction: () =>
      runs?.cacheKeepalive.pauseCompaction() ?? {
        stillWriting: () => false,
        end: () => undefined,
      },
    cancelRun: stopRun,
    configuration,
    repository,
    account: new AccountDeletion({
      stateRoot: configuration.stateRoot,
      ...(input.onAccountClosed ? { onClosed: input.onAccountClosed } : {}),
    }),
    authority: () => authorityLifecycle.authorityFence(),
    executionAuthority: () => authorityLifecycle.authorityLease(),
    secretSources: sources,
    health,
    ...(modelRoute ? { modelRoute } : {}),
    ...(modelOutage ? { modelOutage } : {}),
    ...(runs?.memoryBackgroundStatus
      ? { memoryBackgroundStatus: runs.memoryBackgroundStatus }
      : {}),
  });
  parts.http = http;
  let httpClosing: Promise<void> | undefined;
  lifecycle.register({
    name: "http",
    stopAccepting: () => {
      httpClosing = http.close();
      void httpClosing.catch(() => undefined);
    },
    drain: async () => {
      try {
        await httpClosing;
      } finally {
        health.setAuthorityActive(false);
      }
    },
    close: () => undefined,
  });
  return http;
}
