import {
  AgentThreadGatewayService,
  ApplicationPortError,
  isModelVisible,
  PORT_ERROR_CODES,
  ProductThreadGatewayAdapter,
  type RunAccountReader,
  type SessionDeviceStatePort,
  type ThreadCommandService,
  type ThreadDeletionCoordinationService,
  type ThreadExecutionProjection,
  type ThreadMessageFilesPort,
  ThreadQueryService,
} from "@himawari-agent/application";
import type { HttpContext } from "./http-context.js";
import { ProductionThreadGatewayAccessPolicy } from "./production-http-composition.js";
import { ownerHeardWithinMs } from "./production-inbox-composition.js";
import { lettersInChatReader } from "./production-letters-in-chat.js";
import type { ProductionMainThread } from "./production-main-thread.js";
import { memoryNoticesReader } from "./production-memory-notices.js";
import { messageProjectsReader } from "./production-message-projects.js";
import { movedWordsReader } from "./production-moved-words.js";
import { recordingOwnerStops } from "./production-owner-stops.js";
import type { ProductionRoundRetry } from "./production-round-retry.js";
import { spokenMessagesReader } from "./production-spoken-decisions.js";
import { ProductionStepResults } from "./production-step-results.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { CancelRun } from "./production-waiting-cards.js";
import type { ProductionWordsPlacement } from "./production-words-placement.js";

export interface ThreadGatewayNeeds {
  readonly execution: ThreadExecutionProjection;
  readonly backgroundWork: ProductionSubthreads | undefined;
  readonly mainThread: ProductionMainThread;
  readonly chatAppTitle: (app: string) => string;
  readonly messageFiles: ThreadMessageFilesPort;
  readonly cancelWithCards: CancelRun | undefined;
  readonly accounts: RunAccountReader;
  readonly roundRetry: ProductionRoundRetry;
  readonly wordsPlacement: ProductionWordsPlacement;
  readonly threadCommands: ThreadCommandService;
  readonly threadDeletion: ThreadDeletionCoordinationService;
  readonly sessionsState: SessionDeviceStatePort;
}

export function createThreadGateway(
  http: HttpContext,
  {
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
    sessionsState,
  }: ThreadGatewayNeeds,
) {
  const { options, ownerId, agentId, repository, payloadProtector, clock, threads, configuration } =
    http;
  const threadAdapter = new ProductThreadGatewayAdapter({
    ...(options.stepResults
      ? {
          stepResults: new ProductionStepResults({
            ...options.stepResults,
            ownerId,
            agentId,
            store: repository.stepResults(),
            execution,
            payloads: repository.payloadStore(ownerId, agentId),
            protector: payloadProtector,
            clock: { now: clock },
          }),
        }
      : {}),
    ...(backgroundWork
      ? {
          backgroundWork: {
            read: () => backgroundWork.backgroundWork(),
            roundsInBackground: () => backgroundWork.roundsInBackground(),
            taskTree: (runId: string) => backgroundWork.taskTree(runId),
            onlineComputer: (subthreadId: string) => backgroundWork.onlineComputer(subthreadId),
            rounds: (runIds: readonly string[]) => backgroundWork.rounds(runIds),
            stop: (input: { readonly threadId: string; readonly matter: string | null }) =>
              backgroundWork.stopByOwner(input),
          },
        }
      : {}),
    ...(options.messageOptions ? { messageOptions: options.messageOptions } : {}),
    spokenMessages: spokenMessagesReader(repository.decisionLedger()),
    memoryNotices: memoryNoticesReader(repository.memoryChangeBatches(), repository.memoryBook()),
    ...(options.ownMailbox ? { letters: lettersInChatReader(options.ownMailbox.mailbox) } : {}),
    messageProjects: messageProjectsReader(repository.projects()),
    movedWords: movedWordsReader({
      store: repository.projects(),
      threads,
      mainThread: () => mainThread.read(),
    }),
    ...(options.skillNotices ? { skillNotices: options.skillNotices } : {}),
    ...(options.owedControl ? { owedNotices: options.owedControl } : {}),
    ...(options.waitNotices ? { waitNotices: options.waitNotices } : {}),
    ...(options.soulNotices ? { soulNotices: options.soulNotices } : {}),
    chatAppTitle,
    messageFiles,
    validateModelSelection: (selection, classification) => {
      const model = options.modelCatalog
        ?.entries()
        .find((entry) => entry.ref === selection.modelRef);
      const descriptor = configuration.modelDescriptors.find(
        (entry) => entry.ref === selection.modelRef && entry.role !== "embedding",
      );
      if (
        !model ||
        (selection.thinkingLevel !== null &&
          !model.thinkingLevels.includes(selection.thinkingLevel)) ||
        !descriptor ||
        !isModelVisible(classification)
      )
        throw new ApplicationPortError(
          PORT_ERROR_CODES.NOT_AUTHORITATIVE,
          "MODEL_SELECTION_NOT_ALLOWED",
        );
    },
    ...(cancelWithCards
      ? {
          cancelRun: recordingOwnerStops({
            cancelRun: cancelWithCards,
            metrics: repository.developerMetrics(),
            ownerId,
            agentId,
            clock,
            onFailure: (error) =>
              options.inbox?.onDiagnostic?.({
                event: "owner-stop.record_failed",
                code: error instanceof Error ? error.name : "unknown",
              }),
          }),
        }
      : {}),
    ...(options.live ? { live: options.live } : {}),
    saidWords: async (runId) => {
      try {
        return (await accounts.read(runId)).answered;
      } catch (error) {
        options.inbox?.onDiagnostic?.({
          event: "said-words.read_failed",
          code: error instanceof Error ? error.name : "unknown",
        });
        return [];
      }
    },
    execution,
    retryRun: (input) => roundRetry.retry(input),
    ...(ownerHeardWithinMs(configuration) === undefined
      ? {}
      : { placeWords: (input) => wordsPlacement.place(input) }),
    repository: threads,
    commands: threadCommands,
    queries: new ThreadQueryService(threads),
    deletion: threadDeletion,
    mainThread,
    clock: { now: clock },
    changes: repository.storedChanges(),
  });
  const threadAccess = new ProductionThreadGatewayAccessPolicy({
    ownerId,
    agentId,
    sessions: sessionsState,
  });
  const threadGateway = new AgentThreadGatewayService({
    access: threadAccess,
    changes: repository.storedChanges(),
    controlPlane: threadAdapter,
    reads: threadAdapter,
  });
  return { threadGateway, threadAccess };
}
