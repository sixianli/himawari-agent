import {
  APPROVAL_WAIT_DEFAULT_MS,
  type AuthorityFence,
  type JudgmentPort,
  judgmentMoment,
  type ProductAuthorityFence,
  type StandingRequestConfirmation,
  type StandingRequestQuestion,
  ThreadCommandService,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import {
  stableErrorCode,
  type ThreadSignalHub,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ContextExternalContent } from "./context-external-content.js";
import type { MainModel } from "./main-model.js";
import { OwnerAllowances } from "./owner-allowances.js";
import { OwnerScopeAuthorization, ownerActionHoldSeconds } from "./owner-scope-authorization.js";
import { announcingHolds } from "./production-action-control.js";
import { ProductionApprovalBoard } from "./production-approval-board.js";
import { ownerLocaleReader } from "./production-approval-display.js";
import { ProductionChatDays } from "./production-chat-days.js";
import { productionFileChangeAsker } from "./production-file-change-approvals.js";
import { ProductionInboxUnhandledBoard } from "./production-inbox-unhandled-board.js";
import type { ProductionMemoryWriter } from "./production-memory-write.js";
import { modelMayThinkMore, productionMessageEffort } from "./production-message-effort.js";
import { ProductionMessageOptions } from "./production-message-options.js";
import { productionOwnerIntentGate } from "./production-owner-intent.js";
import { createProductionSoul } from "./production-soul-composition.js";
import { ProductionUnneededBoard } from "./production-unneeded-board.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface OwnerChoicesNeeds {
  readonly judge: JudgmentPort | undefined;
  readonly invocationAuthority: () => Readonly<{
    product: ProductAuthorityFence;
    lease: AuthorityFence;
  }>;
  readonly automaticModelRef: string;
  readonly mainModel: MainModel;
  readonly toolActions: ToolActionRegistry;
  readonly externalContent: ContextExternalContent;
  readonly threadSignals: ThreadSignalHub;
  readonly memoryWriter: ProductionMemoryWriter;
  readonly standingRequest:
    | ((question: StandingRequestQuestion) => Promise<StandingRequestConfirmation>)
    | undefined;
}

export function startOwnerChoices(
  tenant: TenantContext,
  {
    judge,
    invocationAuthority,
    automaticModelRef,
    mainModel,
    toolActions,
    externalContent,
    threadSignals,
    memoryWriter,
    standingRequest,
  }: OwnerChoicesNeeds,
) {
  const {
    configuration,
    clock,
    ownerTimeZone,
    repository,
    protector,
    parts,
    payloads,
    authorityLifecycle,
    ids,
    errorOutput,
  } = tenant;
  const ownerIntent = productionOwnerIntentGate({
    configuration,
    judge,
    now: () => judgmentMoment(clock.now(), ownerTimeZone.current()),
    state: repository,
    audit: repository.auditLedger(),
    authority: () => invocationAuthority().lease,
    clock,
    threads: repository.threadRepository(),
    payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
    protector,
  });
  const messageEffort = productionMessageEffort({
    configuration,
    judge,
    source: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
    threads: repository.threadRepository(),
    payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
    protector,
    mayThinkMore: modelMayThinkMore({
      automaticRef: () => automaticModelRef,
      main: () => mainModel.current(),
      catalog: () => parts.modelCatalogEntries,
    }),
  });
  const unhandledBoard = new ProductionInboxUnhandledBoard({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    store: { unhandled: (input) => repository.inbox().unhandled(input) },
    mainThread: {
      read: () =>
        repository.threadRepository().readMain(configuration.ownerId, configuration.agentId),
    },
  });
  const approvalBoard = new ProductionApprovalBoard({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    store: repository.authorizationStore(),
    clock,
  });
  const unneededBoard = new ProductionUnneededBoard({
    timeZone: ownerTimeZone,
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    ledger: repository.decisionLedger(),
    mainThread: {
      read: () =>
        repository.threadRepository().readMain(configuration.ownerId, configuration.agentId),
    },
    threads: repository.threadRepository(),
    payloads,
    protector,
    clock: { now: () => clock.now() },
  });
  const chatDeletions = repository.chatDeletions();
  const chatDays = new ProductionChatDays({
    configuration: { ownerId: configuration.ownerId, agentId: configuration.agentId },
    store: chatDeletions,
    timeZone: ownerTimeZone,
    clock,
  });
  const messageOptions = new ProductionMessageOptions({
    chats: chatDays,
    timeZone: ownerTimeZone,
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    state: repository,
    authority: () => invocationAuthority().lease,
    registry: toolActions,
    threads: repository.threadRepository(),
    commands: new ThreadCommandService({
      repository: repository.threadRepository(),
      clock: { now: () => clock.now() },
      authority: () => authorityLifecycle.authorityFence(),
    }),
    payloads,
    protector,
    clock: { now: () => clock.now() },
    mainThread: {
      read: () =>
        repository.threadRepository().readMain(configuration.ownerId, configuration.agentId),
    },
    owed: () => parts.owedThings,
    app: async (name, tool, values) => {
      const definition = await parts.appConnections?.definition(name);
      const found = (await parts.appConnections?.tools(name))?.find((entry) => entry.name === tool);
      if (!definition || !found) return undefined;
      const subject = { app: definition.name, title: definition.title, tool: found };
      return (await parts.appWording?.card(subject, values, "outside"))?.line;
    },
  });
  parts.messageOptions = messageOptions;
  const ownerAllowances = new OwnerAllowances({
    configuration,
    state: repository,
    store: repository.authorizationStore(),
    authority: () => invocationAuthority().lease,
    clock,
  });
  const ownerScope = new OwnerScopeAuthorization({
    configuration,
    externalContent,
    optionGrants: messageOptions,
    ...(ownerIntent ? { ownerIntent } : {}),
    store: repository.authorizationStore(),
    audit: repository.auditLedger(),
    state: repository,
    authority: () => invocationAuthority().lease,
    source: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
    registry: toolActions,
    ledger: announcingHolds(repository.actionLedger(), (threadId) => threadSignals.held(threadId)),
    hold: { seconds: ownerActionHoldSeconds(repository, configuration) },
    clock,
    ids,
    intentLifetimeMs: configuration.deadlines.approvalWaitMs ?? APPROVAL_WAIT_DEFAULT_MS,
    allowances: ownerAllowances,
    readLocale: ownerLocaleReader(repository, configuration),
    onCardReworded: ({ problem, capabilityRef }) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "approval-card.reworded",
        code: `${problem}:${capabilityRef}`,
      }),
  });
  const soul = createProductionSoul({
    configuration,
    repository,
    authorization: repository.authorizationStore(),
    threads: repository.threadRepository(),
    payloads,
    protector,
    clock: { now: () => clock.now() },
    ownerScope,
    registry: toolActions,
    memory: memoryWriter,
    ...(standingRequest ? { standingRequest } : {}),
    threadOf: async (runId) =>
      (
        await repository
          .runExecutionSource(configuration.ownerId, configuration.agentId)
          .read(runId as never)
      )?.threadId,
    onFailure: (step, error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "soul.failed",
        step,
        code: stableErrorCode(error),
      }),
  });
  const fileChangeAsker = productionFileChangeAsker({ ownerScope, registry: toolActions });
  parts.fileChangeAsker = fileChangeAsker;
  return {
    messageOptions,
    ownerScope,
    ownerAllowances,
    chatDeletions,
    chatDays,
    soul,
    unneededBoard,
    approvalBoard,
    unhandledBoard,
    messageEffort,
  };
}
