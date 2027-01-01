import {
  type RecentAuthenticationGuard,
  RunAccountReader,
  type RunModelSelection,
  ThreadCommandService,
  ThreadDeletionCoordinationService,
  ThreadExecutionProjection,
} from "@himawari-agent/application";
import type { DeviceChatModelPort } from "@himawari-agent/platform-node";
import type { HttpContext, InboxWakes } from "./http-context.js";
import { authorityForConfiguration } from "./production-http-composition.js";
import { ProductionMainThread } from "./production-main-thread.js";
import { threadMessageFilesReader } from "./production-message-files.js";
import { ProductionRoundRetry } from "./production-round-retry.js";
import { cancellingWithCards } from "./production-waiting-cards.js";
import { ProductionWordsPlacement } from "./production-words-placement.js";

export interface ThreadServicesNeeds {
  readonly deviceModels: DeviceChatModelPort | undefined;
  readonly recentAuthentication: RecentAuthenticationGuard;
}

export function createThreadServices(
  http: HttpContext,
  { deviceModels, recentAuthentication }: ThreadServicesNeeds,
) {
  const {
    options,
    ownerId,
    agentId,
    repository,
    clock,
    threads,
    configuration,
    payloadProtector,
    authority,
  } = http;
  const cancelWithCards = options.cancelRun
    ? cancellingWithCards(
        { ownerId, agentId, approvals: repository.authorizationStore(), clock: { now: clock } },
        options.cancelRun,
      )
    : undefined;
  const wakes: InboxWakes = { inbox: () => undefined, ownerSpoke: () => undefined };
  const threadCommands = new ThreadCommandService({
    repository: threads,
    clock: { now: clock },
    authority: () => authorityForConfiguration(configuration, options.authority()),
    ...(options.inbox?.mainThread ? { ownerInbox: { queued: () => wakes.inbox() } } : {}),
  });
  const answeringAgain = {
    ownerId,
    agentId,
    threads,
    commands: threadCommands,
    modelSelection: async () =>
      ((await deviceModels?.ownerChoice({ ownerId, agentId })) as RunModelSelection | null) ?? null,
    wakeRuns: () => options.inbox?.mainThread?.wakeRuns(),
    clock: { now: clock },
  };
  const roundRetry = new ProductionRoundRetry(answeringAgain);
  const wordsPlacement = new ProductionWordsPlacement({
    ...answeringAgain,
    ...(options.inbox?.mainThread?.steering ? { steering: options.inbox.mainThread.steering } : {}),
    ...(cancelWithCards ? { cancelRun: cancelWithCards } : {}),
  });
  const threadDeletion = new ThreadDeletionCoordinationService({
    repository: threads,
    clock: { now: clock },
    authority: () => authorityForConfiguration(configuration, options.authority()),
    recentAuthentication,
  });
  const mainThread = new ProductionMainThread({
    ownerId,
    agentId,
    threads,
    commands: threadCommands,
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    clock: { now: clock },
  });
  const backgroundWork = options.inbox?.mainThread?.subthreads;
  const execution = new ThreadExecutionProjection({
    threads,
    checkpoints: repository.runCheckpointStore(ownerId, agentId, authority),
    memories: repository.productMemoryState(),
    trace: repository.traceStore(),
    payloads: () => repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    ...(options.live ? { live: options.live } : {}),
    ...(options.appFieldTitles ? { appFieldTitles: options.appFieldTitles } : {}),
  });
  const messageFiles = threadMessageFilesReader(repository.threadArtifacts(), threads);
  const chatAppTitle = (app: string) =>
    options.chatApps?.adapters.find(({ name }) => name === app)?.title ?? app;
  const accounts = new RunAccountReader({
    ownerId,
    agentId,
    trace: repository.traceStore(),
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
  });
  return {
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
  };
}
