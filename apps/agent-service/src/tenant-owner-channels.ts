import type {
  AuthorityFence,
  DurableMemoryService,
  ProductAuthorityFence,
} from "@himawari-agent/application";
import type { MacPlacement } from "./mac-placement.js";
import type { ProductionMemoryComposition } from "./production-memory-composition.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import type { PushPresence } from "./production-push-outbox.js";
import type { startDurableMemory } from "./tenant-durable-memory.js";
import { startEvalsAndPerception } from "./tenant-evals-and-perception.js";
import { startMailAndApps } from "./tenant-mail-and-apps.js";
import { startMcp } from "./tenant-mcp.js";
import type { OwnerTools } from "./tenant-owner-tools.js";
import { startProactiveWork } from "./tenant-proactive-work.js";
import { startPush } from "./tenant-push.js";
import { startRunMemory } from "./tenant-run-memory.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import type { startWorkspace } from "./tenant-workspace.js";

export interface OwnerChannelsNeeds {
  readonly ownerMemory: Awaited<ReturnType<typeof startDurableMemory>>;
  readonly durableMemory: DurableMemoryService;
  readonly authority: ProductAuthorityFence;
  readonly authorityLease: AuthorityFence;
  readonly memoryComposition: ProductionMemoryComposition;
  readonly toolbox: OwnerTools["toolbox"];
  readonly conversationSearch: OwnerTools["conversationSearch"];
  readonly judging: OwnerTools["judging"];
  readonly ownerAddresses: () => Promise<readonly string[]>;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly workspace: Awaited<ReturnType<typeof startWorkspace>>;
  readonly memoryTools: OwnerTools["memoryTools"];
  readonly macPlacement: MacPlacement;
  readonly pushPresence: PushPresence;
  readonly projectLines: OwnerTools["projectLines"];
  readonly browserAndComputer: OwnerTools["browserAndComputer"];
  readonly remindersAndOwed: OwnerTools["remindersAndOwed"];
}

export async function startOwnerChannels(
  tenant: TenantContext,
  {
    ownerMemory,
    durableMemory,
    authority,
    authorityLease,
    memoryComposition,
    toolbox,
    conversationSearch,
    judging,
    ownerAddresses,
    modelComposition,
    workspace,
    memoryTools,
    macPlacement,
    pushPresence,
    projectLines,
    browserAndComputer,
    remindersAndOwed,
  }: OwnerChannelsNeeds,
) {
  const runMemory = startRunMemory(tenant, {
    ...ownerMemory,
    durableMemory,
    authority,
    authorityLease,
    memoryComposition,
    admission: toolbox.admission,
    conversationTurns: conversationSearch.conversationTurns,
    health: judging.health,
  });
  const mailAndApps = await startMailAndApps(tenant, {
    ownerAddresses,
    modelComposition,
    computer: workspace.computer,
    primaryModel: conversationSearch.primaryModel,
  });
  const proactiveWork = await startProactiveWork(tenant, {
    ...mailAndApps,
    judge: judging.judge,
    modelComposition,
    durableMemory,
    quietHours: memoryTools.quietHours,
  });
  const evalsAndPerception = startEvalsAndPerception(tenant, {
    ...mailAndApps,
    modelComposition,
    durableMemory,
    memory: runMemory.memory,
  });
  const mcp = startMcp(tenant, {
    ...memoryTools,
    ...runMemory,
    durableMemory,
  });
  const pushing = await startPush(tenant, {
    ...mailAndApps,
    ...evalsAndPerception,
    macPlacement,
    pushPresence,
    authority,
    subthreads: projectLines.subthreads,
    phone: browserAndComputer.phone,
    reminderInbox: remindersAndOwed.reminderInbox,
    proactive: proactiveWork.proactive,
  });
  return { pushing, runMemory, mailAndApps, proactiveWork, mcp, evalsAndPerception };
}
