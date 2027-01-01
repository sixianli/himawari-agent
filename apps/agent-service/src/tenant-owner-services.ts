import type {
  AuthorityFence,
  DurableMemoryService,
  OwnerScreenBook,
  ProductAuthorityFence,
} from "@himawari-agent/application";
import type {
  DeviceActionHub,
  DeviceNotificationHub,
  DevicePresence,
  ThreadSignalHub,
} from "@himawari-agent/platform-node";
import type { LiveCalls } from "./live-calls.js";
import type { MacPlacement } from "./mac-placement.js";
import type { ProductionMemoryComposition } from "./production-memory-composition.js";
import type { ProductionModelCatalog } from "./production-model-catalog.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import type { PushPresence } from "./production-push-outbox.js";
import type { ServiceSpeedBook } from "./service-speed.js";
import type { startCompositions } from "./tenant-compositions.js";
import type { startDurableMemory } from "./tenant-durable-memory.js";
import type { startFailureIsolation } from "./tenant-failure-isolation.js";
import type { startHandover } from "./tenant-handover.js";
import { startHttp } from "./tenant-http.js";
import type { startModelChoice } from "./tenant-model-choice.js";
import { startModelRoute } from "./tenant-model-route.js";
import { startOwnerChannels } from "./tenant-owner-channels.js";
import { startOwnerTools } from "./tenant-owner-tools.js";
import { startProjectModels } from "./tenant-project-models.js";
import { startRunLogs } from "./tenant-run-logs.js";
import { startRunWords } from "./tenant-run-words.js";
import { startRuns } from "./tenant-runs.js";
import type { StartTenantRuntimeInput } from "./tenant-runtime-input.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { startServing } from "./tenant-serving.js";
import type { startState } from "./tenant-state.js";
import { startUpkeep } from "./tenant-upkeep.js";
import type { startWorkspace } from "./tenant-workspace.js";

export interface OwnerServicesNeeds {
  readonly authority: ProductAuthorityFence;
  readonly liveCalls: LiveCalls;
  readonly authorityLease: AuthorityFence;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly memoryComposition: ProductionMemoryComposition;
  readonly workspace: Awaited<ReturnType<typeof startWorkspace>>;
  readonly durableMemory: DurableMemoryService;
  readonly modelChoice: Awaited<ReturnType<typeof startModelChoice>>;
  readonly threadSignals: ThreadSignalHub;
  readonly deviceActionHub: DeviceActionHub;
  readonly pushPresence: PushPresence;
  readonly ownerScreens: OwnerScreenBook;
  readonly egressReviewing: AbortController;
  readonly ownerAddresses: () => Promise<readonly string[]>;
  readonly ownerMemory: Awaited<ReturnType<typeof startDurableMemory>>;
  readonly macPlacement: MacPlacement;
  readonly modelCatalog: ProductionModelCatalog;
  readonly isolation: ReturnType<typeof startFailureIsolation>;
  readonly handover: Awaited<ReturnType<typeof startHandover>>;
  readonly agentServiceBootId: string;
  readonly failRuntime: (error: unknown, phase?: string) => void;
  readonly opened: Awaited<ReturnType<typeof startState>>;
  readonly composed: Awaited<ReturnType<typeof startCompositions>>;
  readonly input: StartTenantRuntimeInput;
  readonly deviceNotificationHub: DeviceNotificationHub;
  readonly devicePresence: DevicePresence;
  readonly speed: ServiceSpeedBook;
}

export async function startOwnerServices(tenant: TenantContext, needs: OwnerServicesNeeds) {
  const {
    liveCalls,
    modelComposition,
    memoryComposition,
    durableMemory,
    modelChoice,
    threadSignals,
    deviceActionHub,
    pushPresence,
    ownerScreens,
    modelCatalog,
    agentServiceBootId,
    failRuntime,
    opened,
    input,
    deviceNotificationHub,
    devicePresence,
    speed,
    workspace,
    isolation,
    handover,
    composed,
    ownerMemory,
  } = needs;
  const { projection } = memoryComposition;
  const tools = await startOwnerTools(tenant, needs);
  const {
    judging,
    conversationSearch,
    memoryTools,
    ownerChoices,
    deviceWork,
    remindersAndOwed,
    reviewsAndMessages,
    projectLines,
    trialRuns,
    browserAndComputer,
    toolbox,
  } = tools;
  const channels = await startOwnerChannels(tenant, { ...needs, ...tools });
  const { pushing, runMemory, mailAndApps, proactiveWork, mcp, evalsAndPerception } = channels;
  const modelRouting = startModelRoute(tenant, {
    health: judging.health,
    applePush: pushing.applePush,
  });
  await startRunLogs(tenant, { artifacts: judging.artifacts, trials: trialRuns.trials });
  const projectModels = startProjectModels(tenant, {
    ...modelChoice,
    ...projectLines,
    modelCatalog,
    modelComposition,
    onlineWork: browserAndComputer.onlineWork,
  });
  const runWords = startRunWords(tenant, {
    ...remindersAndOwed,
    judge: judging.judge,
    subthreads: projectLines.subthreads,
    accounts: reviewsAndMessages.accounts,
    reminderWriter: memoryTools.reminderWriter,
    tools: toolbox.tools,
    modelComposition,
    conversationModels: modelChoice.conversationModels,
  });
  const runs = await startRuns(tenant, {
    ...runWords,
    ...projectModels,
    ...remindersAndOwed,
    ...reviewsAndMessages,
    ...modelRouting,
    ...conversationSearch,
    ...memoryTools,
    ...projectLines,
    ...modelChoice,
    ...judging,
    ...workspace,
    ...isolation,
    ...browserAndComputer,
    ...runMemory,
    ...ownerChoices,
    ...handover,
    liveCalls,
    generateTitle: modelComposition.composition.generateTitle,
    generateStepResults: modelComposition.composition.generateStepResults,
    projection,
    agentServiceBootId,
    failRuntime,
    modelCatalog,
    tools: toolbox.tools,
    modelComposition,
    applePush: pushing.applePush,
    trials: trialRuns.trials,
    vault: deviceWork.vault,
    runStopTimeoutMs: opened.runStopTimeoutMs,
  });
  const http = await startHttp(tenant, {
    ...judging,
    ...memoryTools,
    ...projectLines,
    ...reviewsAndMessages,
    ...ownerChoices,
    ...remindersAndOwed,
    ...deviceWork,
    ...workspace,
    ...modelRouting,
    ...mailAndApps,
    ...pushing,
    ...composed,
    ...modelChoice,
    ...browserAndComputer,
    ...proactiveWork,
    ...trialRuns,
    ...runMemory,
    ...mcp,
    ...projectModels,
    modelComposition,
    memoryComposition,
    ownerScreens,
    liveCalls,
    runs,
    threadSignals,
    input,
    pushPresence,
    deviceActionHub,
    deviceNotificationHub,
    devicePresence,
    modelCatalog,
    speed,
    perceptionInbox: evalsAndPerception.perceptionInbox,
    durableMemory,
    conversationTurns: conversationSearch.conversationTurns,
  });
  startUpkeep(tenant, { http, runs, health: judging.health });
  await startServing(tenant, {
    ...ownerMemory,
    durableMemory,
    runs,
    http,
    pushOutbox: pushing.pushOutbox,
    ownerNotices: pushing.ownerNotices,
    health: judging.health,
  });
  return http;
}
