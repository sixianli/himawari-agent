import {
  type AgentId,
  type DeviceActionService,
  type JudgmentPort,
  type OwnerId,
  type PerceptionConfiguration,
  ThreadCommandService,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import {
  stableErrorCode,
  type ThreadSignalHub,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ComputerCommands } from "./computer-commands.js";
import { ProductionFileChangeNotes } from "./production-file-change-notes.js";
import { inboxRetrySettings } from "./production-inbox-composition.js";
import { InboxRunRegistry } from "./production-inbox-delivery.js";
import { MacChromeCards, macChromeWaits } from "./production-mac-chrome-cards.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import type { ProductionOwed } from "./production-owed.js";
import {
  ProductionPerceptionTools,
  type ProductionPerceptionToolsOptions,
} from "./production-perception-tools.js";
import type { ProductionSkills } from "./production-skill-composition.js";
import { ProductionToolRecovery } from "./production-tool-recovery.js";
import { startOwed } from "./tenant-owed.js";
import { startReminderInbox } from "./tenant-reminder-inbox.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import type { CodingNetworkFacts } from "./workspace-auto-authorization.js";

export interface RemindersAndOwedNeeds {
  readonly perceptionScope: { ownerId: OwnerId; agentId: AgentId };
  readonly deviceActions: {
    readonly service: DeviceActionService;
    readonly tools: Required<
      Pick<ProductionPerceptionToolsOptions, "actions" | "offered" | "turnedOff" | "perform">
    > &
      Pick<ProductionPerceptionToolsOptions, "handOver">;
  };
  readonly perceptionConfiguration: () => PerceptionConfiguration;
  readonly modelAcceptsImages: (modelRef: string) => Promise<boolean>;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly judge: JudgmentPort | undefined;
  readonly skills: ProductionSkills;
  readonly computerCommands: (() => ComputerCommands | undefined) | undefined;
  readonly workspaceNetwork: CodingNetworkFacts | undefined;
  readonly toolActions: ToolActionRegistry;
  readonly threadSignals: ThreadSignalHub;
}

export function startRemindersAndOwed(
  tenant: TenantContext,
  {
    perceptionScope,
    deviceActions,
    perceptionConfiguration,
    modelAcceptsImages,
    modelComposition,
    judge,
    skills,
    computerCommands,
    workspaceNetwork,
    toolActions,
    threadSignals,
  }: RemindersAndOwedNeeds,
) {
  const {
    repository,
    payloads,
    protector,
    clock,
    ownerTimeZone,
    configuration,
    authorityLifecycle,
    errorOutput,
    parts,
    lifecycle,
  } = tenant;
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
        await protector.unprotect({ ...perceptionScope, payload }),
      );
    },
    configuration: perceptionConfiguration,
    acceptsImages: modelAcceptsImages,
    lookAtPhotos: async (request) =>
      (await modelComposition?.composition.lookAtPhotos?.(request)) ?? null,
    now: () => clock.now(),
    recordUse: (use) =>
      perceptionStore.recordUse({
        ...perceptionScope,
        ...use,
        usedAtMs: Date.parse(clock.now()),
      }),
    timeZone: ownerTimeZone,
  });
  const runSources = repository.runExecutionSource(configuration.ownerId, configuration.agentId);
  const inboxRuns = new InboxRunRegistry();
  const inboxSearchTexts = new Map<string, string>();
  const mainMessageExists = async (threadId: string, messageId: string) =>
    (
      await repository.threadRepository().readCommittedMessagesByIds({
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
  const fileChangeNotes = new ProductionFileChangeNotes({
    scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
    store: repository.threadArtifacts(),
    threads: repository.threadRepository(),
    commands: new ThreadCommandService({
      repository: repository.threadRepository(),
      clock: { now: () => clock.now() },
      authority: () => authorityLifecycle.authorityFence(),
    }),
    payloads,
    protector,
    now: () => clock.now(),
    ...(judge
      ? {
          ownRecords: {
            judge,
            source: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
            protector,
            onFailure: (error: unknown) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "own-record.not_judged",
                code: stableErrorCode(error),
              }),
          },
        }
      : {}),
  });
  parts.fileChangeNotes = fileChangeNotes;
  const reminderInbox = startReminderInbox(tenant, { reminderDueFormat, mainMessageExists });
  const mainThreadOf = {
    read: () =>
      repository.threadRepository().readMain(configuration.ownerId, configuration.agentId),
  };
  const pairedDevices = repository.pairedDevices();
  const deviceActionTools = deviceActions.tools;
  const owed: ProductionOwed = startOwed(tenant, {
    skills,
    pairedDevices,
    perceptionScope,
    deviceActionTools,
    computerCommands,
    workspaceNetwork,
    mainThreadOf,
    inboxRuns,
  });
  const recovery = new ProductionToolRecovery({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    store: repository.toolRecovery(),
    actions: toolActions,
    payloads,
    protector,
    clock: { now: () => clock.now() },
    timeZone: ownerTimeZone,
    mainThread: mainThreadOf,
    backoff: inboxRetrySettings(configuration),
    onChanged: (threadId) => threadSignals.noticesChanged(threadId),
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "tool_recovery.failed",
        code: stableErrorCode(error),
      }),
  });
  lifecycle.register({
    name: "tool-recovery",
    stopAccepting: () => recovery.stop(),
    close: () => undefined,
  });
  const macWaits = macChromeWaits(owed);
  const macChromeCards = new MacChromeCards({
    store: {
      getApproval: (id) => repository.authorizationStore().getApproval(id),
    },
    waits: macWaits,
  });
  owed.attachResume((back) => macChromeCards.back(back));
  return {
    mainThreadOf,
    owed,
    inboxRuns,
    mainMessageExists,
    runSources,
    recovery,
    macWaits,
    perceptionTools,
    reminderInbox,
    inboxSearchTexts,
    macChromeCards,
  };
}
