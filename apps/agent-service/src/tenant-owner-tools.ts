import { startBrowserAndComputer } from "./tenant-browser-and-computer.js";
import { startConversationSearch } from "./tenant-conversation-search.js";
import { startDeviceWork } from "./tenant-device-work.js";
import { startJudging } from "./tenant-judging.js";
import { startMemoryTools } from "./tenant-memory-tools.js";
import { startOwnerChoices } from "./tenant-owner-choices.js";
import type { OwnerServicesNeeds } from "./tenant-owner-services.js";
import { startProjectsWork } from "./tenant-projects.js";
import { startRemindersAndOwed } from "./tenant-reminders-and-owed.js";
import { startReviewsAndMessages } from "./tenant-reviews-and-messages.js";
import { startRunTools } from "./tenant-run-tools.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { startTrials } from "./tenant-trials.js";

type OwnerToolsNeeds = Pick<
  OwnerServicesNeeds,
  | "authority"
  | "liveCalls"
  | "authorityLease"
  | "modelComposition"
  | "memoryComposition"
  | "workspace"
  | "durableMemory"
  | "modelChoice"
  | "threadSignals"
  | "deviceActionHub"
  | "pushPresence"
  | "ownerScreens"
  | "egressReviewing"
  | "ownerAddresses"
>;

export type OwnerTools = Awaited<ReturnType<typeof startOwnerTools>>;

export async function startOwnerTools(
  tenant: TenantContext,
  {
    authority,
    liveCalls,
    authorityLease,
    modelComposition,
    memoryComposition,
    workspace,
    durableMemory,
    modelChoice,
    threadSignals,
    deviceActionHub,
    pushPresence,
    ownerScreens,
    egressReviewing,
    ownerAddresses,
  }: OwnerToolsNeeds,
) {
  const judging = startJudging(tenant, {
    authority,
    liveCalls,
    authorityLease,
    modelComposition,
  });
  const { projection } = memoryComposition;
  const conversationSearch = startConversationSearch(tenant, {
    memoryComposition,
  });
  const memoryTools = startMemoryTools(tenant, {
    ...conversationSearch,
    ...workspace,
    projection,
    memoryComposition,
    durableMemory,
    judge: judging.judge,
  });
  const ownerChoices = startOwnerChoices(tenant, {
    ...modelChoice,
    ...memoryTools,
    threadSignals,
    judge: judging.judge,
    invocationAuthority: workspace.invocationAuthority,
  });
  const deviceWork = startDeviceWork(tenant, {
    ...memoryTools,
    ...ownerChoices,
    deviceActionHub,
    computer: workspace.computer,
    modelComposition,
  });
  const remindersAndOwed = startRemindersAndOwed(tenant, {
    ...memoryTools,
    ...deviceWork,
    ...workspace,
    threadSignals,
    modelComposition,
    judge: judging.judge,
  });
  const reviewsAndMessages = startReviewsAndMessages(tenant, {
    ...workspace,
    ...remindersAndOwed,
    ...memoryTools,
    liveCalls,
    vault: deviceWork.vault,
  });
  const projectLines = await startProjectsWork(tenant, {
    ...reviewsAndMessages,
    ...memoryTools,
    pushPresence,
    modelAllowance: modelChoice.modelAllowance,
    messageOptions: ownerChoices.messageOptions,
  });
  const trialRuns = startTrials(tenant, {
    ...reviewsAndMessages,
    ...memoryTools,
    threadSignals,
    pushPresence,
    subthreads: projectLines.subthreads,
    computer: workspace.computer,
    recovery: remindersAndOwed.recovery,
    ownerScope: ownerChoices.ownerScope,
  });
  const browserAndComputer = await startBrowserAndComputer(tenant, {
    ...judging,
    ...workspace,
    ...deviceWork,
    ...projectLines,
    authority,
    ownerScreens,
    egressReviewing,
    liveCalls,
    perceptionScope: memoryTools.perceptionScope,
    macWaits: remindersAndOwed.macWaits,
    modelComposition,
  });
  const toolbox = startRunTools(tenant, {
    ...browserAndComputer,
    ...judging,
    ...remindersAndOwed,
    ...reviewsAndMessages,
    ...memoryTools,
    ...projectLines,
    ...trialRuns,
    ...workspace,
    ...ownerChoices,
    liveCalls,
    ownerAddresses,
    authority,
    conversationTools: conversationSearch.conversationTools,
    vault: deviceWork.vault,
  });
  return {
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
  };
}
