import type {
  AgentId,
  ChatDeletionStorePort,
  JudgmentPort,
  ModelInvocationAdmissionResolver,
  OwnerId,
  OwnerPreferenceLocale,
  RunExecutionSourcePort,
  RunPayloadArtifactPort,
  ToolActionRegistry,
  VaultService,
} from "@himawari-agent/application";
import type { ContextExternalContent } from "./context-external-content.js";
import type { LiveCalls } from "./live-calls.js";
import { readEveryMailbox } from "./mailboxes.js";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import { type AppCodeComputer, ProductionAppTools } from "./production-app-tools.js";
import { backgroundCommandLimits } from "./production-background-commands.js";
import type { ProductionBrowserFiles } from "./production-browser-files.js";
import type { ProductionBrowserTools } from "./production-browser-tools.js";
import type { ProductionChatDays } from "./production-chat-days.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import { ProductionConnectAsks } from "./production-connect-asks.js";
import type { ProductionConversationTools } from "./production-conversation-tools.js";
import type { ProductionDeviceLateReads } from "./production-device-late-reads.js";
import type { ProductionFileReadServices } from "./production-file-read-workflow.js";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import { ProductionMailRead } from "./production-mail-read.js";
import type { ProductionMemoryOpen } from "./production-memory-open.js";
import type { ProductionMemoryRecall } from "./production-memory-recall.js";
import type { ProductionMessageOptions } from "./production-message-options.js";
import type { ProductionMissedRecords } from "./production-missed-records.js";
import type { ProductionOnlineWork } from "./production-online-work.js";
import type { ProductionOwed } from "./production-owed.js";
import { productionOutboundContentGate } from "./production-owner-intent.js";
import type { ProductionOwnerSteering } from "./production-owner-steering.js";
import type { ProductionPasswordAsks } from "./production-password-asks.js";
import type { ProductionPerceptionTools } from "./production-perception-tools.js";
import type { ProductionPhone } from "./production-phone.js";
import type { ProductionProjectWork } from "./production-project-work.js";
import type { ProductionReminderTools } from "./production-reminder-writer.js";
import type { ProductionReviews } from "./production-reviews.js";
import { ProductionRuntimeTools } from "./production-runtime-tools.js";
import type { ProductionSettingsTools } from "./production-settings-tools.js";
import type { ProductionSkills, SkillTrialServices } from "./production-skill-composition.js";
import type { SoulServices } from "./production-soul-composition.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { ProductionTellOwner } from "./production-tell-owner.js";
import type { ProductionThreadTasks } from "./production-thread-tasks.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import type { ProductionTrials } from "./production-trials.js";
import { ProductionVaultTools } from "./production-vault-tools.js";
import type { ProductionViewLook } from "./production-view-look.js";
import type { CancelRun } from "./production-waiting-cards.js";
import { startAppCallWords } from "./tenant-app-wording.js";
import { outwardToolOptions } from "./tenant-run-outward-tools.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { requireValue } from "./tenant-runtime-support.js";
import type { CodingNetworkFacts } from "./workspace-auto-authorization.js";

export interface RunToolsNeeds {
  readonly phone: ProductionPhone | null;
  readonly browser: ProductionBrowserTools | undefined;
  readonly judge: JudgmentPort | undefined;
  readonly runSources: RunExecutionSourcePort;
  readonly readLocale: () => Promise<OwnerPreferenceLocale | null>;
  readonly workspaceFiles: ProductionBrowserFiles | undefined;
  readonly steering: ProductionOwnerSteering;
  readonly memoryRecall: ProductionMemoryRecall;
  readonly tellOwner: ProductionTellOwner;
  readonly inboxRuns: InboxRunRegistry;
  readonly liveCalls: LiveCalls;
  readonly viewLook: ProductionViewLook | undefined;
  readonly reviews: ProductionReviews;
  readonly missedRecords: ProductionMissedRecords;
  readonly owed: ProductionOwed;
  readonly recovery: ProductionToolRecovery;
  readonly subthreads: ProductionSubthreads;
  readonly projectWork: ProductionProjectWork | undefined;
  readonly onlineWork: ProductionOnlineWork | undefined;
  readonly threadTasks: ProductionThreadTasks;
  readonly trials: ProductionTrials;
  readonly computer: ProductionComputerTools | undefined;
  readonly ownerAddresses: () => Promise<readonly string[]>;
  readonly messageOptions: ProductionMessageOptions;
  readonly deviceLateReads: Pick<ProductionDeviceLateReads, "wantedByOwner">;
  readonly chatDeletions: ChatDeletionStorePort;
  readonly chatDays: ProductionChatDays;
  readonly conversationTools: ProductionConversationTools | undefined;
  readonly memoryOpen: ProductionMemoryOpen;
  readonly reminderTools: ProductionReminderTools;
  readonly memoryWrite: NonNullable<
    ConstructorParameters<typeof ProductionRuntimeTools>[0]["memoryWrite"]
  >;
  readonly toolActions: ToolActionRegistry;
  readonly ownerScope: OwnerScopeAuthorization;
  readonly externalContent: ContextExternalContent;
  readonly perceptionTools: ProductionPerceptionTools;
  readonly appCode: { readonly computer: AppCodeComputer; readonly ownerId: string } | undefined;
  readonly skills: ProductionSkills;
  readonly soul: SoulServices;
  readonly skillTrials: SkillTrialServices;
  readonly perceptionScope: { ownerId: OwnerId; agentId: AgentId };
  readonly vault: VaultService;
  readonly passwordAsks: ProductionPasswordAsks;
  readonly settingsTools: ProductionSettingsTools;
  readonly workspaceNetwork: CodingNetworkFacts | undefined;
  readonly fileReadServices: ProductionFileReadServices;
  readonly artifacts: RunPayloadArtifactPort;
  readonly stopRun: CancelRun;
}

function connectAsksOf(
  { repository, parts }: TenantContext,
  { perceptionScope, deviceLateReads }: Pick<RunToolsNeeds, "perceptionScope" | "deviceLateReads">,
): ProductionConnectAsks {
  return new ProductionConnectAsks({
    wanted: (runId) => deviceLateReads.wantedByOwner(runId),
    devices: () => repository.pairedDevices().listDevices(perceptionScope),
    locale: async () =>
      (await repository.ownerPreferences().read(perceptionScope)).locale ?? "zh-CN",
    gmailStatus: async () => (await parts.proactive?.connection())?.status,
  });
}

export function startRunTools(
  tenant: TenantContext,
  {
    phone,
    browser,
    judge,
    runSources,
    readLocale,
    workspaceFiles,
    steering,
    memoryRecall,
    tellOwner,
    inboxRuns,
    liveCalls,
    viewLook,
    reviews,
    missedRecords,
    owed,
    recovery,
    subthreads,
    projectWork,
    onlineWork,
    threadTasks,
    trials,
    computer,
    ownerAddresses,
    messageOptions,
    deviceLateReads,
    chatDeletions,
    chatDays,
    conversationTools,
    memoryOpen,
    reminderTools,
    memoryWrite,
    toolActions,
    ownerScope,
    externalContent,
    perceptionTools,
    appCode,
    skills,
    soul,
    skillTrials,
    perceptionScope,
    vault,
    passwordAsks,
    settingsTools,
    workspaceNetwork,
    fileReadServices,
    artifacts,
    stopRun,
  }: RunToolsNeeds,
) {
  const {
    ownerTimeZone,
    configuration,
    repository,
    protector,
    parts,
    payloads,
    clock,
    runningService,
    ids,
  } = tenant;
  const outwardTools = outwardToolOptions(tenant, {
    trials,
    computer,
    ownerAddresses,
    chatDeletions,
    chatDays,
    messageOptions,
    stopRun,
  });
  const { appEffects, appWording } = startAppCallWords(tenant, {
    judge,
    readLocale,
  });
  const tools = new ProductionRuntimeTools({
    timeZone: ownerTimeZone,
    ...(phone ? { phoneCalls: phone.tool } : {}),
    ...(browser ? { browser } : {}),
    outboundContent: productionOutboundContentGate({
      configuration,
      judge,
      source: runSources,
      threads: repository.threadRepository(),
      payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
      protector,
      readLocale,
    }),
    ...(workspaceFiles ? { workspaceFiles } : {}),
    ...(parts.pictures ? { pictures: parts.pictures } : {}),
    markToolPlace: async (mark) => requireValue(parts.runs).markToolPlace(mark),
    steering,
    memoryRecall,
    tellOwner,
    quietRun: (runId) => inboxRuns.quiet(runId),
    talkOnlyRun: (runId) => inboxRuns.talkOnly(runId),
    mayStaySilent: async (runId) =>
      inboxRuns.get(runId)
        ? inboxRuns.mayStaySilent(runId)
        : (await runSources.read(runId as never))?.viaCall === true,
    spokenInCall: (runId) => liveCalls.spokenInCall(runId),
    ...(viewLook ? { viewLook } : {}),
    reviews: { schedule: reviews, missed: missedRecords },
    owed,
    recovery,
    subthreads,
    ...(projectWork ? { projects: projectWork } : {}),
    ...(onlineWork ? { online: onlineWork } : {}),
    ...(configuration.deadlines.approvalWaitMs
      ? { approvalWaitMs: configuration.deadlines.approvalWaitMs }
      : {}),
    threadTasks,
    mailRead: new ProductionMailRead(
      () => readEveryMailbox(parts.proactive, parts.ownMailbox),
      ownerTimeZone,
      async (runId, mailIds) => parts.ownMailbox?.opened(runId, mailIds),
    ),
    ...outwardTools,
    connectAsks: connectAsksOf(tenant, { perceptionScope, deviceLateReads }),
    messageOptions,

    ...(conversationTools ? { conversations: conversationTools } : {}),
    memoryOpen,
    reminders: reminderTools,
    memoryWrite,
    toolActions,
    ownerScope,
    ledger: repository.actionLedger(),
    externalContent,
    perception: perceptionTools,
    apps: new ProductionAppTools({
      connections: {
        list: async () => (await parts.appConnections?.list()) ?? [],
        definition: async (name) => parts.appConnections?.definition(name),
        tools: async (name) => parts.appConnections?.tools(name),
        call: async (...input) => parts.appConnections?.call(...input),
      },
      ...(appCode === undefined ? {} : { code: appCode }),
      effects: appEffects,
      wording: appWording,
    }),
    skills: skills.tools,
    skillWriter: skills.writer,
    soul,
    trials,
    trialTools: skillTrials.tools,
    vault: new ProductionVaultTools({
      scope: perceptionScope,
      list: (scope) => vault.listForModel(scope),
    }),
    passwordAsks,
    settings: settingsTools,
    runSessionId: async (runId) => {
      const source = await runSources.read(runId);
      return source?.sourceType === "user_message" ? source.sessionId : undefined;
    },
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
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    assertServing: () => runningService.assertActive(),
    assertRunActive: async (runId) => {
      await runningService.assertActive();
      const run = await repository
        .runLifecycle(configuration.ownerId, configuration.agentId)
        .readRun(runId);
      if (!run || !["accepted", "building_context", "running"].includes(run.run.status))
        throw new Error("RUN_NOT_ACTIVE");
    },
    artifacts,
    payloads,
    protector,
    clock,
    ids,
  });
  parts.tools = tools;
  const admission: ModelInvocationAdmissionResolver = (scope) => parts.runs?.admission(scope);
  return { tools, admission };
}
