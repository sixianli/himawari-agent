import {
  type AgentId,
  createAgentId,
  createIdempotencyKey,
  createMessageId,
  createOwnerId,
  createRunId,
  createSessionId,
  createThreadId,
  createTurnId,
  type OwnerId,
  type ProductThread,
  type ProductThreadMessage,
} from "@himawari-agent/domain";
import {
  type MessageCallV3,
  type MessageFileV3,
  type MessageLetterV3,
  type MessageMemoryNoticeV3,
  type MessageOptionsV3,
  type MessageOwedNoticeV3,
  type MessageSkillNoticeV3,
  type MessageSoulNoticeV3,
  type MessageWaitNoticeV3,
  type MovedWordsV3,
  type ThreadBackgroundRounds,
  type ThreadExecutionEventsSubscription,
  type ThreadExecutionStreamEvent,
  type ThreadGatewayCommand,
  type ThreadGatewayEvent,
  type ThreadGatewayQuery,
  type ThreadGatewayRequestResult,
  type ThreadGatewaySubscription,
  type ThreadRoundProgress,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import {
  ApplicationPortError,
  type GatewayAuthenticationContext,
  PORT_ERROR_CODES,
  type ThreadGatewayControlPlanePort,
  type ThreadGatewayReadModelPort,
  type ThreadMutationReceipt,
  type ThreadRepositoryPort,
  type ThreadRunSummaryRecord,
} from "../ports/index.js";
import { STEP_RESULTS_PER_QUERY } from "../ports/step-results.js";
import type { StoredChangesPort } from "../ports/stored-changes.js";
import type { ClockPort } from "../ports/system.js";
import type { ExecutionLiveFeed } from "./execution-live-feed.js";
import { splitRecallCitations } from "./recall-citations.js";
import { fallsSilentAt, roundProgress } from "./round-progress.js";
import type { SaidWords } from "./run-account.js";
import type { CancelCoordinatedRunInput } from "./run-coordinator.js";
import { storedChangeAfter } from "./stored-change-after.js";
import { type ThreadCommandService, threadCommandFingerprint } from "./thread-command-service.js";
import type { ThreadDeletionCoordinationService } from "./thread-deletion-coordination-service.js";
import {
  executionMessageItemId,
  executionToolItemId,
  isLiveExecutionRecord,
  type ThreadExecutionObservation,
} from "./thread-execution-projection.js";
import type { ThreadForkService } from "./thread-fork-service.js";
import type { ThreadQueryService } from "./thread-query-service.js";

export interface ThreadMessageOptionsPort {
  decorate(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly threadId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<
    ReadonlyMap<
      string,
      {
        readonly options: MessageOptionsV3 | null;
        readonly chosenFrom: { readonly setId: string; readonly optionId: string } | null;
      }
    >
  >;
  choose(input: {
    readonly ownerId: ReturnType<typeof createOwnerId>;
    readonly agentId: ReturnType<typeof createAgentId>;
    readonly threadId: ReturnType<typeof createThreadId>;
    readonly messageId: string;
    readonly setId: string;
    readonly optionId: string;
    readonly idempotencyKey: string;
    readonly authentication: GatewayAuthenticationContext;
  }): Promise<ThreadCommandOutcome>;
}

export interface ThreadSpokenMessagesPort {
  spoken(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlySet<string>>;
}

export interface ThreadMemoryNoticesPort {
  notices(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, readonly MessageMemoryNoticeV3[]>>;
}

export interface ThreadLettersPort {
  letters(input: {
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, readonly MessageLetterV3[]>>;
}

export interface ThreadMessageProjectsPort {
  projects(input: {
    readonly ownerId: ReturnType<typeof createOwnerId>;
    readonly agentId: ReturnType<typeof createAgentId>;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, readonly string[]>>;
}

export interface ThreadMovedWordsPort {
  moved(input: {
    readonly ownerId: ReturnType<typeof createOwnerId>;
    readonly agentId: ReturnType<typeof createAgentId>;
    readonly threadId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, MovedWordsV3>>;
}

export interface ThreadSkillNoticesPort {
  notices(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, readonly MessageSkillNoticeV3[]>>;
}

export interface ThreadOwedNoticesPort {
  notices(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, readonly MessageOwedNoticeV3[]>>;
}

export interface ThreadWaitNoticesPort {
  notices(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly threadId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, readonly MessageWaitNoticeV3[]>>;
}

export interface ThreadSoulNoticesPort {
  notices(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, readonly MessageSoulNoticeV3[]>>;
}

export interface ThreadMessageFilesPort {
  files(input: {
    readonly ownerId: ReturnType<typeof createOwnerId>;
    readonly agentId: ReturnType<typeof createAgentId>;
    readonly threadId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, readonly MessageFileV3[]>>;
}

export interface ProductThreadGatewayAdapterDependencies {
  readonly messageFiles?: ThreadMessageFilesPort;
  readonly messageOptions?: ThreadMessageOptionsPort;
  readonly spokenMessages?: ThreadSpokenMessagesPort;
  readonly memoryNotices?: ThreadMemoryNoticesPort;
  readonly letters?: ThreadLettersPort;
  readonly messageProjects?: ThreadMessageProjectsPort;
  readonly movedWords?: ThreadMovedWordsPort;
  readonly skillNotices?: ThreadSkillNoticesPort;
  readonly soulNotices?: ThreadSoulNoticesPort;
  readonly chatAppTitle?: (app: string) => string;
  readonly owedNotices?: ThreadOwedNoticesPort;
  readonly waitNotices?: ThreadWaitNoticesPort;
  readonly execution?: {
    readState?(input: {
      ownerId: string;
      agentId: string;
      threadId: string;
      runId: string;
      canCancelRun: boolean;
    }): Promise<import("@himawari-agent/gateway-contracts").ThreadExecutionState>;
    read(input: {
      ownerId: string;
      agentId: string;
      threadId: string;
      runId: string;
      afterSequence: number;
      limit: number;
    }): Promise<{
      records: readonly import("@himawari-agent/gateway-contracts").ThreadExecutionRecord[];
      nextSequence: number | null;
    }>;
    progress?(input: {
      ownerId: string;
      agentId: string;
      threadId: string;
      answerLocale: string;
      now: string;
      runs: readonly Pick<ThreadRunSummaryRecord, "runId" | "revision" | "status" | "background">[];
    }): Promise<ReadonlyMap<string, ThreadRoundProgress>>;
    observeRun?(input: {
      ownerId: string;
      agentId: string;
      threadId: string;
      runId: string;
      afterSequence: number;
      readTrace?: boolean;
    }): Promise<ThreadExecutionObservation>;
  };
  readonly stepResults?: {
    resultsOf(input: {
      readonly threadId: string;
      readonly runId: string;
      readonly locale: string;
      readonly itemIds: readonly string[];
      readonly write: boolean;
    }): Promise<readonly import("@himawari-agent/gateway-contracts").ThreadStepResults[number][]>;
  };
  readonly backgroundWork?: {
    read(): Promise<import("@himawari-agent/gateway-contracts").ThreadBackgroundWork>;
    roundsInBackground(): Promise<BackgroundRounds>;
    taskTree?(runId: string): Promise<{
      readonly work: import("@himawari-agent/gateway-contracts").ThreadBackgroundWork;
      readonly runs: import("@himawari-agent/gateway-contracts").ThreadTaskTreeRuns;
    }>;
    onlineComputer?(
      subthreadId: string,
    ): Promise<import("@himawari-agent/gateway-contracts").ThreadOnlineComputer | undefined>;
    rounds?(
      runIds: readonly string[],
    ): Promise<import("@himawari-agent/gateway-contracts").ThreadRounds>;
    stop?(input: {
      readonly threadId: string;
      readonly matter: string | null;
    }): Promise<readonly string[]>;
  };
  readonly retryRun?: (input: {
    readonly threadId: ReturnType<typeof createThreadId>;
    readonly runId: ReturnType<typeof createRunId>;
    readonly sessionId: ReturnType<typeof createSessionId>;
    readonly resultRef: ThreadMutationReceipt["resultRef"];
  }) => ReturnType<ThreadCommandService["admitOwnerMessage"]>;
  readonly placeWords?: (input: {
    readonly threadId: ReturnType<typeof createThreadId>;
    readonly messageId: ReturnType<typeof createMessageId>;
    readonly jobRunId: ProductThreadRunId | null;
    readonly sessionId: ReturnType<typeof createSessionId>;
    readonly resultRef: ThreadMutationReceipt["resultRef"];
  }) => Promise<{ readonly changed: boolean }>;
  readonly validateModelSelection?: (
    selection: { modelRef: string; thinkingLevel: string | null },
    classification: string,
  ) => void;
  readonly cancelRun?: (
    input: Pick<CancelCoordinatedRunInput, "runId" | "command">,
  ) => Promise<void>;
  readonly repository: ThreadRepositoryPort;
  readonly commands: ThreadCommandService;
  readonly queries: ThreadQueryService;
  readonly forks: ThreadForkService;
  readonly deletion: ThreadDeletionCoordinationService;
  readonly mainThread?: { ensure(): Promise<string> };
  readonly clock: ClockPort;
  readonly changes: StoredChangesPort;
  readonly live?: Pick<
    ExecutionLiveFeed,
    "subscribe" | "current" | "toolContents" | "withdrawnItem"
  >;
  readonly saidWords?: (runId: ProductThreadRunId) => Promise<readonly SaidWords[]>;
}

type ProductThreadRunId = ReturnType<typeof createRunId>;

interface PendingText {
  readonly runId: string;
  readonly itemId: string;
  readonly written?: boolean;
  readonly offset: number;
  text: string;
  emittedAt?: string;
}

export interface BackgroundRounds {
  readonly threadId: string | null;
  readonly rounds: readonly {
    readonly run: ThreadRunSummaryRecord;
    readonly title: string | null;
    readonly startedBy: ThreadBackgroundRounds[number]["startedBy"];
  }[];
}

interface WatchedExecutionRun {
  readonly runRevision: number;
  readonly steps: string;
  readonly observation: ThreadExecutionObservation;
  readonly settled: boolean;
  readonly silentAt: number | null;
  readonly checkedAt: number;
}

const UNSEEN_OBSERVATION: ThreadExecutionObservation = {
  traceSequence: 0,
  checkpointRevision: null,
  liveRevision: null,
};
const UNSEEN_RUN: WatchedExecutionRun = {
  runRevision: -1,
  steps: "",
  observation: UNSEEN_OBSERVATION,
  settled: false,
  silentAt: null,
  checkedAt: 0,
};

const EVENT_PAGE = 1000;
const LOOK_ANYWAY_MILLISECONDS = 30_000;
const LOOK_AGAIN_AT_ENDED_RUN_MILLISECONDS = 5000;
const BETWEEN_LOOKS_MILLISECONDS = 100;
const LATE_STAMP_MILLISECONDS = 60_000;

const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "cancelled"]);

type ExecutionPage = Awaited<
  ReturnType<NonNullable<ProductThreadGatewayAdapterDependencies["execution"]>["read"]>
>;

async function recordsUpTo(
  read: (afterSequence: number) => Promise<ExecutionPage>,
  { afterSequence, through }: { readonly afterSequence: number; readonly through: number },
): Promise<ExecutionPage["records"] | null> {
  const records: ExecutionPage["records"][number][] = [];
  let from = afterSequence;
  for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
    const page = await read(from).catch((error: unknown) => {
      const leftTheChat =
        error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.NOT_FOUND;
      if (!leftTheChat) throw error;
      return null;
    });
    if (!page) return null;
    records.push(
      ...page.records.filter(
        (record) => isLiveExecutionRecord(record) || record.sequence <= through,
      ),
    );
    if (page.nextSequence === null || page.nextSequence >= through || page.nextSequence <= from)
      break;
    from = page.nextSequence;
  }
  return records;
}
const MAX_ROUNDS_PER_QUERY = 200;

interface ThreadCommandOutcome {
  readonly receipt: ThreadMutationReceipt;
}

function responseId(prefix: string, messageId: string): string {
  return `${prefix}:${messageId}`.slice(0, 128);
}

function threadSummary(thread: ProductThread) {
  return {
    threadId: thread.id,
    revision: thread.revision,
    status: thread.status,
    titleRef: thread.titleRef,
    titleSource: thread.titleSource,
    titleRevision: thread.titleRevision,
    pinOrder: thread.pinOrder,
    answerLocale: thread.answerLocale,
    messageWatermark: thread.messageWatermark,
    removalRevision: thread.removalRevision ?? 0,
    sourceThreadId: thread.lineage?.sourceThreadId ?? null,
    sourceWatermark: thread.lineage?.sourceWatermark ?? null,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  } as const;
}

function responseEnvelope(
  request: ThreadGatewayCommand | ThreadGatewayQuery,
  kind: "snapshot" | "result" | "conflict",
  type: string,
) {
  return {
    schemaVersion: request.schemaVersion,
    kind,
    type,
    messageId: responseId(kind, request.messageId),
    correlationId: request.correlationId,
    causationId: request.messageId,
    scope: request.scope,
    authority: request.authority,
    actor: { actorType: "system" as const, actorId: "thread-gateway" },
  };
}

function parseResult(value: unknown): ThreadGatewayRequestResult {
  const parsed = threadGatewayMessageSchema.parse(value);
  if (!["snapshot", "result", "conflict"].includes(parsed.kind)) {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "Thread Gateway adapter produced a non-response message",
    );
  }
  return parsed as ThreadGatewayRequestResult;
}

function commandThreadId(command: ThreadGatewayCommand): string {
  if (command.type === "thread.create") return command.payload.threadId;
  if (command.type === "thread.fork") return command.payload.targetThreadId;
  return command.payload.threadId;
}

function inOrder(
  here: readonly ProductThreadMessage[],
  fromMainChat: readonly ProductThreadMessage[],
): readonly ProductThreadMessage[] {
  if (fromMainChat.length === 0) return here;
  return [...here, ...fromMainChat].sort(
    (one, other) =>
      one.sequence - other.sequence || one.committedAt.localeCompare(other.committedAt),
  );
}

export class ProductThreadGatewayAdapter
  implements ThreadGatewayControlPlanePort, ThreadGatewayReadModelPort
{
  readonly #dependencies: ProductThreadGatewayAdapterDependencies;

  constructor(dependencies: ProductThreadGatewayAdapterDependencies) {
    this.#dependencies = dependencies;
  }

  async execute(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly command: ThreadGatewayCommand;
  }): Promise<ThreadGatewayRequestResult> {
    const { authentication, command } = input;
    const ownerId = createOwnerId(command.scope.ownerId);
    const agentId = createAgentId(command.scope.agentId);
    const replay = await this.#dependencies.repository.findReceipt(
      ownerId,
      agentId,
      command.idempotencyKey as ThreadMutationReceipt["idempotencyKey"],
    );
    try {
      if (command.type === "thread.run.cancel") {
        const thread = await this.#dependencies.repository.read(
          ownerId,
          agentId,
          createThreadId(command.payload.threadId),
        );
        const run = (
          await this.#dependencies.repository.listRuns(
            ownerId,
            agentId,
            createThreadId(command.payload.threadId),
            { runIds: [createRunId(command.payload.runId)] },
          )
        ).find((run) => run.runId === command.payload.runId);
        if (!thread || !run || !this.#dependencies.cancelRun)
          throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "THREAD_RUN_NOT_FOUND");
        if (
          run.revision !== command.payload.expectedRunRevision &&
          !["completed", "failed", "cancelled"].includes(run.status)
        )
          throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "RUN_REVISION_CONFLICT");
        await this.#dependencies.cancelRun({
          runId: createRunId(command.payload.runId),
          command: {
            idempotencyKey: createIdempotencyKey(command.idempotencyKey),
            commandFingerprint: threadCommandFingerprint(command.payload),
            payloadRef: command.payload.resultRef,
          },
        });
        return parseResult({
          ...responseEnvelope(command, "result", "thread.command_result"),
          payload: {
            commandType: command.type,
            commandId: command.messageId,
            threadId: thread.id,
            threadRevision: thread.revision,
            resultRef: command.payload.resultRef,
            replayed: run.status === "cancelled",
            committedAt: this.#dependencies.clock.now(),
          },
        });
      }
      if (command.type === "thread.background.stop") {
        const stop = this.#dependencies.backgroundWork?.stop;
        if (!stop)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_BACKGROUND_WORK_NOT_INSTALLED",
          );
        const stopped = await stop({
          threadId: command.payload.threadId,
          matter: command.payload.matter,
        });
        const thread = await this.#dependencies.repository.read(
          ownerId,
          agentId,
          createThreadId(command.payload.threadId),
        );
        if (!thread) throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "THREAD_NOT_FOUND");
        return parseResult({
          ...responseEnvelope(command, "result", "thread.command_result"),
          payload: {
            commandType: command.type,
            commandId: command.messageId,
            threadId: thread.id,
            threadRevision: thread.revision,
            resultRef: command.payload.resultRef,
            replayed: stopped.length === 0,
            committedAt: this.#dependencies.clock.now(),
          },
        });
      }
      if (command.type === "thread.words.place") {
        if (!this.#dependencies.placeWords)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_WORDS_PLACE_NOT_INSTALLED",
          );
        const { threadId, messageId, jobRunId, resultRef } = command.payload;
        const { changed } = await this.#dependencies.placeWords({
          threadId: createThreadId(threadId),
          messageId: createMessageId(messageId),
          jobRunId: jobRunId === null ? null : createRunId(jobRunId),
          sessionId: createSessionId(
            authentication.sessionId ?? `session:words:${authentication.deviceId}`,
          ),
          resultRef,
        });
        const thread = await this.#dependencies.repository.read(
          ownerId,
          agentId,
          createThreadId(threadId),
        );
        if (!thread) throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "THREAD_NOT_FOUND");
        return parseResult({
          ...responseEnvelope(command, "result", "thread.command_result"),
          payload: {
            commandType: command.type,
            commandId: command.messageId,
            threadId: thread.id,
            threadRevision: thread.revision,
            resultRef,
            replayed: !changed,
            committedAt: this.#dependencies.clock.now(),
          },
        });
      }
      if (command.type === "thread.message.submit_configured") {
        if (!this.#dependencies.validateModelSelection)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "MODEL_SELECTION_NOT_INSTALLED",
          );
        this.#dependencies.validateModelSelection(
          command.payload,
          command.payload.dataClassification,
        );
      }
      const outcome = await this.#executeCommand(command, ownerId, agentId, authentication);
      return parseResult({
        ...responseEnvelope(command, "result", "thread.command_result"),
        payload: {
          commandType: command.type,
          commandId: outcome.receipt.commandId,
          threadId: outcome.receipt.threadId,
          threadRevision: outcome.receipt.threadRevision,
          resultRef: outcome.receipt.resultRef,
          replayed: replay !== undefined,
          committedAt: outcome.receipt.committedAt,
        },
      });
    } catch (error) {
      if (!(error instanceof ApplicationPortError) || error.code !== PORT_ERROR_CODES.CONFLICT) {
        throw error;
      }
      const threadId = createThreadId(commandThreadId(command));
      const latest = await this.#dependencies.repository.read(ownerId, agentId, threadId);
      return parseResult({
        ...responseEnvelope(command, "conflict", "thread.conflict"),
        payload: {
          commandType: command.type,
          threadId,
          reasonCode: error.code,
          latest: latest ? threadSummary(latest) : null,
          generatedAt: this.#dependencies.clock.now(),
        },
      });
    }
  }

  async query(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly query: ThreadGatewayQuery;
  }): Promise<ThreadGatewayRequestResult> {
    const { query } = input;
    const ownerId = createOwnerId(query.scope.ownerId);
    const agentId = createAgentId(query.scope.agentId);
    const generatedAt = this.#dependencies.clock.now();
    const snapshotRef = responseId("snapshot", query.messageId);
    switch (query.type) {
      case "thread.list": {
        const threads = await this.#dependencies.queries.list({
          ownerId,
          agentId,
          statuses: query.payload.statuses,
          pinnedOnly: query.payload.pinnedOnly,
          afterThreadId:
            query.payload.afterCursor === null ? null : createThreadId(query.payload.afterCursor),
          limit: query.payload.limit,
        });
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.collection_snapshot"),
          payload: {
            threads: threads.map(threadSummary),
            nextCursor:
              threads.length === query.payload.limit ? (threads.at(-1)?.id ?? null) : null,
            snapshotRef,
            generatedAt,
          },
        });
      }
      case "thread.main": {
        if (!this.#dependencies.mainThread)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_MAIN_UNAVAILABLE",
          );
        const threadId = createThreadId(await this.#dependencies.mainThread.ensure());
        const detail = await this.#dependencies.queries.detail(ownerId, agentId, threadId, 0, 1);
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.main_snapshot"),
          payload: { thread: threadSummary(detail.thread), snapshotRef, generatedAt },
        });
      }
      case "thread.execution_state": {
        if (!this.#dependencies.execution?.readState)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_EXECUTION_STATE_NOT_INSTALLED",
          );
        const state = await this.#dependencies.execution.readState({
          ownerId,
          agentId,
          ...query.payload,
          canCancelRun: !!this.#dependencies.cancelRun,
        });
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.execution_state_snapshot"),
          payload: { ...query.payload, state, generatedAt },
        });
      }
      case "thread.background_work": {
        if (!this.#dependencies.backgroundWork)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_BACKGROUND_WORK_NOT_INSTALLED",
          );
        const [work, rounds] = await Promise.all([
          this.#dependencies.backgroundWork.read(),
          this.#roundsInBackground(ownerId, agentId),
        ]);
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.background_work_snapshot"),
          payload: { work, rounds, generatedAt },
        });
      }
      case "thread.task_tree": {
        const taskTree = this.#dependencies.backgroundWork?.taskTree;
        if (!taskTree)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_TASK_TREE_NOT_INSTALLED",
          );
        const { work, runs } = await taskTree(query.payload.runId);
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.task_tree_snapshot"),
          payload: { runId: query.payload.runId, work, runs, generatedAt },
        });
      }
      case "thread.online_computer": {
        const computer = await this.#dependencies.backgroundWork?.onlineComputer?.(
          query.payload.subthreadId,
        );
        if (!computer)
          throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "THREAD_ONLINE_COMPUTER");
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.online_computer_snapshot"),
          payload: { subthreadId: query.payload.subthreadId, computer, generatedAt },
        });
      }
      case "thread.step_results": {
        if (!this.#dependencies.stepResults)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_STEP_RESULTS_NOT_INSTALLED",
          );
        if (query.payload.itemIds.length > STEP_RESULTS_PER_QUERY)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.INVALID_OPERATION,
            "THREAD_STEP_RESULTS_TOO_MANY",
          );
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.step_results_snapshot"),
          payload: {
            runId: query.payload.runId,
            results: await this.#dependencies.stepResults.resultsOf(query.payload),
            generatedAt,
          },
        });
      }
      case "thread.rounds": {
        const rounds = this.#dependencies.backgroundWork?.rounds;
        if (!rounds)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_ROUNDS_NOT_INSTALLED",
          );
        if (query.payload.runIds.length > MAX_ROUNDS_PER_QUERY)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.INVALID_OPERATION,
            "THREAD_ROUNDS_TOO_MANY",
          );
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.rounds_snapshot"),
          payload: { rounds: await rounds(query.payload.runIds), generatedAt },
        });
      }
      case "thread.execution": {
        if (!this.#dependencies.execution)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_EXECUTION_NOT_INSTALLED",
          );
        const result = await this.#dependencies.execution.read({
          ownerId,
          agentId,
          ...query.payload,
        });
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.execution_snapshot"),
          payload: {
            threadId: query.payload.threadId,
            runId: query.payload.runId,
            ...result,
            generatedAt,
          },
        });
      }
      case "thread.detail": {
        const result = await this.#dependencies.queries.detail(
          ownerId,
          agentId,
          createThreadId(query.payload.threadId),
          query.payload.afterSequence,
          query.payload.limit,
          query.payload.runs,
        );
        const lastMessage = result.messages.at(-1);
        const decorations = this.#dependencies.messageOptions
          ? await this.#dependencies.messageOptions.decorate({
              ownerId,
              agentId,
              threadId: result.thread.id,
              messages: [...result.messages, ...result.saidInMainChat],
            })
          : new Map();
        const nextSequence =
          result.messages.length === query.payload.limit &&
          lastMessage &&
          lastMessage.sequence < result.thread.messageWatermark
            ? lastMessage.sequence
            : null;
        const files = this.#dependencies.messageFiles
          ? await this.#dependencies.messageFiles.files({
              ownerId,
              agentId,
              threadId: result.thread.id,
              messages: result.messages,
            })
          : new Map<string, readonly MessageFileV3[]>();
        const filesFromMainChat = new Map<string, readonly MessageFileV3[]>();
        const [firstFromMainChat] = result.saidInMainChat;
        if (this.#dependencies.messageFiles && firstFromMainChat)
          for (const [messageId, found] of await this.#dependencies.messageFiles.files({
            ownerId,
            agentId,
            threadId: firstFromMainChat.threadId,
            messages: result.saidInMainChat,
          }))
            filesFromMainChat.set(messageId, found);
        const spoken = this.#dependencies.spokenMessages
          ? await this.#dependencies.spokenMessages.spoken({
              ownerId,
              agentId,
              messages: result.messages,
            })
          : new Set<string>();
        const calls = await this.#callMarks(ownerId, agentId, result.messages);
        const memoryNotices = this.#dependencies.memoryNotices
          ? await this.#dependencies.memoryNotices.notices({
              ownerId,
              agentId,
              messages: result.messages,
            })
          : new Map<string, readonly MessageMemoryNoticeV3[]>();
        const letters = await this.#dependencies.letters?.letters({ messages: result.messages });
        const projects = this.#dependencies.messageProjects
          ? await this.#dependencies.messageProjects.projects({
              ownerId,
              agentId,
              messages: result.messages,
            })
          : new Map<string, readonly string[]>();
        const moved = this.#dependencies.movedWords
          ? await this.#dependencies.movedWords.moved({
              ownerId,
              agentId,
              threadId: result.thread.id,
              messages: result.messages,
            })
          : new Map<string, MovedWordsV3>();
        const skillNotices = this.#dependencies.skillNotices
          ? await this.#dependencies.skillNotices.notices({
              ownerId,
              agentId,
              messages: result.messages,
            })
          : new Map<string, readonly MessageSkillNoticeV3[]>();
        const soulNotices = this.#dependencies.soulNotices
          ? await this.#dependencies.soulNotices.notices({
              ownerId,
              agentId,
              messages: result.messages,
            })
          : new Map<string, readonly MessageSoulNoticeV3[]>();
        const chatAppTitle = (app: string | undefined) =>
          app === undefined ? null : (this.#dependencies.chatAppTitle?.(app) ?? app);
        const owedNotices = this.#dependencies.owedNotices
          ? await this.#dependencies.owedNotices.notices({
              ownerId,
              agentId,
              messages: result.messages,
            })
          : new Map<string, readonly MessageOwedNoticeV3[]>();
        const waitNotices = this.#dependencies.waitNotices
          ? await this.#dependencies.waitNotices.notices({
              ownerId,
              agentId,
              threadId: result.thread.id,
              messages: result.messages,
            })
          : new Map<string, readonly MessageWaitNoticeV3[]>();
        const rounds = await this.#progress(ownerId, agentId, result.thread, result.runs);
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.detail_snapshot"),
          payload: {
            thread: threadSummary(result.thread),
            messages: inOrder(result.messages, result.saidInMainChat).map((message) => ({
              messageId: message.id,
              sequence: message.sequence,
              role: message.role,
              contentRef: message.contentRef,
              dataClassification: message.dataClassification,
              status: message.status,
              turnId: message.turnId,
              runId: message.runId,
              committedAt: message.committedAt,
              options: decorations.get(message.id)?.options ?? null,
              chosenFrom: decorations.get(message.id)?.chosenFrom ?? null,
              spoken: spoken.has(message.id),
              call: calls.get(message.id) ?? null,
              saidInMainChat: message.threadId !== result.thread.id,
              moved: moved.get(message.id) ?? null,
              files: files.get(message.id) ?? filesFromMainChat.get(message.id) ?? [],
              memoryNotices: memoryNotices.get(message.id) ?? [],
              letters: letters?.get(message.id) ?? [],
              projects: projects.get(message.id) ?? [],
              skillNotices: skillNotices.get(message.id) ?? [],
              soulNotices: soulNotices.get(message.id) ?? [],
              fromChatApp: chatAppTitle(message.fromChatApp),
              sentToChatApp: chatAppTitle(message.sentToChatApp),
              answersBelow: message.answersBelow ?? null,
              owedNotices: owedNotices.get(message.id) ?? [],
              waitNotices: waitNotices.get(message.id) ?? [],
            })),
            runs: result.runs.flatMap(({ setAside: _setAside, ...run }) => {
              const progress = rounds.get(run.runId);
              return progress ? [{ ...run, progress }] : [];
            }),
            nextSequence,
            snapshotRef,
            generatedAt,
          },
        });
      }
      case "thread.search": {
        const threads = await this.#dependencies.queries.search({
          ownerId,
          agentId,
          tokenRefs: query.payload.tokenRefs,
          projectionVersion: query.payload.projectionVersion,
          statuses: query.payload.statuses,
          jobStatuses: query.payload.jobStatuses,
          updatedAfter: query.payload.updatedAfter,
          updatedBefore: query.payload.updatedBefore,
          afterThreadId:
            query.payload.afterCursor === null ? null : createThreadId(query.payload.afterCursor),
          limit: query.payload.limit,
        });
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.search_snapshot"),
          payload: {
            queryRef: query.payload.queryRef,
            projectionVersion: query.payload.projectionVersion,
            threads: threads.map(threadSummary),
            nextCursor:
              threads.length === query.payload.limit ? (threads.at(-1)?.id ?? null) : null,
            degraded: false,
            reasonCode: null,
            snapshotRef,
            generatedAt,
          },
        });
      }
      case "thread.lineage": {
        const detail = await this.#dependencies.queries.detail(
          ownerId,
          agentId,
          createThreadId(query.payload.threadId),
          0,
          1,
        );
        const lineage = detail.thread.lineage;
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.lineage_snapshot"),
          payload: {
            threadId: detail.thread.id,
            sourceThreadId: lineage?.sourceThreadId ?? null,
            sourceTurnId: lineage?.sourceTurnId ?? null,
            sourceWatermark: lineage?.sourceWatermark ?? null,
            summaryRefs: lineage?.summaryRefs ?? [],
            policyRefs: lineage?.policyRefs ?? [],
            sourceContentAvailable: lineage?.sourceContentAvailable ?? false,
            forkedAt: lineage?.forkedAt ?? null,
            snapshotRef,
            generatedAt,
          },
        });
      }
      case "thread.deletion_impact": {
        const impact = await this.#dependencies.deletion.inspect(
          ownerId,
          agentId,
          createThreadId(query.payload.threadId),
        );
        return parseResult({
          ...responseEnvelope(query, "snapshot", "thread.deletion_impact_snapshot"),
          payload: {
            ...impact,
            deletionAllowed: impact.activeTaskIds.length === 0,
            snapshotRef,
            generatedAt,
          },
        });
      }
    }
  }

  async *subscribe(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly subscription: ThreadGatewaySubscription;
    readonly signal?: AbortSignal;
  }): AsyncIterable<ThreadGatewayEvent> {
    const ownerId = createOwnerId(input.authentication.ownerId);
    const agentId = createAgentId(input.subscription.scope.agentId);
    let cursor = input.subscription.payload.afterCursor;
    const { changes } = this.#dependencies;
    while (!input.signal?.aborted) {
      const version = changes.version();
      const events = await this.#dependencies.repository.listGatewayEvents(
        ownerId,
        agentId,
        cursor,
        EVENT_PAGE,
      );
      for (const event of events) {
        if (input.signal?.aborted) return;
        const parsed = threadGatewayMessageSchema.parse({
          schemaVersion: "gateway.thread.v3",
          kind: "event",
          type: "thread.event",
          messageId: event.eventId,
          correlationId: event.causationCommandId,
          causationId: event.causationCommandId,
          scope: { ownerId: event.ownerId, agentId: event.agentId },
          authority: event.authority,
          actor: { actorType: "system", actorId: "thread-gateway" },
          payload: {
            eventId: event.eventId,
            threadId: event.threadId,
            revision: event.revision,
            cursor: event.cursor,
            causationCommandId: event.causationCommandId,
            eventType: event.eventType,
            payloadRef: event.payloadRef,
            occurredAt: event.occurredAt,
          },
        });
        if (parsed.type !== "thread.event") {
          throw new ApplicationPortError(
            PORT_ERROR_CODES.INVALID_OPERATION,
            "Thread Gateway event adapter produced an invalid message",
          );
        }
        cursor = parsed.payload.cursor;
        yield parsed;
      }
      if (events.length === EVENT_PAGE) continue;
      await storedChangeAfter({
        changes,
        version,
        atMostMilliseconds: LOOK_ANYWAY_MILLISECONDS,
        signal: input.signal,
      });
      await new Promise((resolve) => setTimeout(resolve, BETWEEN_LOOKS_MILLISECONDS));
    }
  }

  async #saidBefore(
    listRuns: () => ReturnType<ThreadRepositoryPort["listRuns"]>,
    writing: readonly { readonly runId: string; readonly itemId: string }[],
  ): Promise<PendingText[]> {
    const { saidWords } = this.#dependencies;
    if (!saidWords) return [];
    const said: PendingText[] = [];
    for (const { runId, status } of await listRuns()) {
      if (TERMINAL_RUN_STATUSES.has(status)) continue;
      const words = (await saidWords(runId)).flatMap(({ timestamp, text }) => {
        const { answer } = splitRecallCitations(text);
        const itemId = executionMessageItemId(runId, timestamp);
        return answer && itemId !== this.#dependencies.live?.withdrawnItem(runId)
          ? [{ runId, itemId, offset: 0, text: answer }]
          : [];
      });
      const shown = words.findIndex(({ itemId }) =>
        writing.some((current) => current.runId === runId && current.itemId === itemId),
      );
      said.push(...(shown < 0 ? words : words.slice(0, shown)));
    }
    return said;
  }

  async *watchExecution(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly subscription: ThreadExecutionEventsSubscription;
    readonly signal?: AbortSignal;
  }): AsyncIterable<ThreadExecutionStreamEvent> {
    const execution = this.#dependencies.execution;
    const observeRun = execution?.observeRun?.bind(execution);
    if (!execution || !observeRun)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "THREAD_EXECUTION_EVENTS_NOT_INSTALLED",
      );
    const ownerId = createOwnerId(input.authentication.ownerId);
    const agentId = createAgentId(input.subscription.scope.agentId);
    const threadId = createThreadId(input.subscription.payload.threadId);
    const { live, changes, repository } = this.#dependencies;
    const pendingTexts: PendingText[] = [];
    let changedRuns = false;
    let wake: (() => void) | undefined;
    const signalled = () => {
      const resolve = wake;
      wake = undefined;
      resolve?.();
    };
    const queueText = (text: PendingText) => {
      const last = pendingTexts.at(-1);
      if (
        last &&
        last.runId === text.runId &&
        last.itemId === text.itemId &&
        Boolean(last.written) === Boolean(text.written)
      ) {
        if (text.offset === 0)
          pendingTexts[pendingTexts.length - 1] = {
            ...text,
            ...(last.emittedAt ? { emittedAt: last.emittedAt } : {}),
          };
        else if (text.offset === last.offset + last.text.length) last.text += text.text;
        else pendingTexts.push({ ...text });
      } else pendingTexts.push({ ...text });
    };
    const writing = live?.current(threadId) ?? [];
    for (const current of writing)
      queueText({ runId: current.runId, itemId: current.itemId, offset: 0, text: current.text });
    for (const current of live?.toolContents(threadId) ?? [])
      queueText({
        runId: current.runId,
        itemId: executionToolItemId(current.toolCallId),
        written: true,
        offset: 0,
        text: current.text,
      });
    const unsubscribe = live?.subscribe((event) => {
      if (event.kind === "text") {
        if (event.threadId !== threadId) return;
        queueText(event);
      } else if (event.kind === "toolContent") {
        if (event.threadId !== threadId) return;
        queueText({
          runId: event.runId,
          itemId: executionToolItemId(event.toolCallId),
          written: true,
          offset: event.offset,
          text: event.text,
        });
      } else changedRuns = true;
      signalled();
    });
    const pause = (milliseconds: number) =>
      new Promise<void>((resolve) => {
        if (pendingTexts.length || changedRuns || input.signal?.aborted) return resolve();
        const timer = setTimeout(() => {
          wake = undefined;
          resolve();
        }, milliseconds);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    const onAbort = () => signalled();
    input.signal?.addEventListener("abort", onAbort, { once: true });
    const watched = new Map<string, WatchedExecutionRun>();
    const watchedSince = this.#dependencies.clock.now();
    let changedSince = watchedSince;
    let sequence = 0;
    let looks = 0;
    let lookedAt = Number.NEGATIVE_INFINITY;
    let lookedAtVersion = changes.version();
    let endedRunsToCheck = false;
    const unsubscribeFromStore = changes.subscribe(signalled);
    let clockAtLook = Number.NEGATIVE_INFINITY;
    const millisecondsUntilSilent = () => {
      let nearest = Number.POSITIVE_INFINITY;
      for (const { silentAt } of watched.values())
        if (silentAt !== null && silentAt > clockAtLook) nearest = Math.min(nearest, silentAt);
      return Math.max(0, nearest - Date.parse(this.#dependencies.clock.now()));
    };
    const nextLookAt = () =>
      Math.min(
        Date.now() + millisecondsUntilSilent(),
        lookedAt +
          (changes.version() !== lookedAtVersion
            ? BETWEEN_LOOKS_MILLISECONDS
            : endedRunsToCheck
              ? LOOK_AGAIN_AT_ENDED_RUN_MILLISECONDS
              : LOOK_ANYWAY_MILLISECONDS),
      );
    const message = (payload: unknown, type: ThreadExecutionStreamEvent["type"]) => {
      const parsed = threadGatewayMessageSchema.parse({
        schemaVersion: "gateway.thread.v3",
        kind: "event",
        type,
        messageId: responseId(`execution:${++sequence}`, input.subscription.messageId),
        correlationId: input.subscription.correlationId,
        causationId: input.subscription.messageId,
        scope: input.subscription.scope,
        authority: input.subscription.authority,
        actor: { actorType: "system", actorId: "thread-gateway" },
        payload,
      });
      if (
        parsed.type !== "thread.execution_changed" &&
        parsed.type !== "thread.execution_text" &&
        parsed.type !== "thread.execution_tool_content" &&
        parsed.type !== "thread.execution_records"
      )
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "Thread execution watcher produced an invalid message",
        );
      return parsed;
    };
    const ownerRuns = new Set<string>();
    const backgroundRuns = new Set<string>();
    const shownToOwner = async (runId: string) => {
      if (ownerRuns.has(runId)) return true;
      if (backgroundRuns.has(runId)) return false;
      for (const run of await repository.listRuns(ownerId, agentId, threadId, {
        runIds: [createRunId(runId)],
      }))
        ownerRuns.add(run.runId);
      if (ownerRuns.has(runId)) return true;
      backgroundRuns.add(runId);
      return false;
    };
    try {
      pendingTexts.unshift(
        ...(await this.#saidBefore(
          () => repository.listRuns(ownerId, agentId, threadId, { unfinished: true }),
          writing,
        )),
      );
      while (!input.signal?.aborted) {
        while (pendingTexts.length) {
          const text = pendingTexts.shift();
          if (!text) break;
          if (!(await shownToOwner(text.runId))) continue;
          for (let start = 0; start === 0 || start < text.text.length; start += 60000)
            yield text.written
              ? message(
                  {
                    threadId,
                    runId: text.runId,
                    itemId: text.itemId,
                    offset: text.offset + start,
                    text: text.text.slice(start, start + 60000),
                    observedAt: this.#dependencies.clock.now(),
                  },
                  "thread.execution_tool_content",
                )
              : message(
                  {
                    threadId,
                    runId: text.runId,
                    itemId: text.itemId,
                    offset: text.offset + start,
                    text: text.text.slice(start, start + 60000),
                    emittedAt: text.emittedAt ?? null,
                    observedAt: this.#dependencies.clock.now(),
                  },
                  "thread.execution_text",
                );
          if (input.signal?.aborted) return;
        }
        if (changedRuns || Date.now() >= nextLookAt()) {
          changedRuns = false;
          lookedAt = Date.now();
          lookedAtVersion = changes.version();
          clockAtLook = Date.parse(this.#dependencies.clock.now());
          const thread = await repository.read(ownerId, agentId, threadId);
          if (!thread || !["active", "archived"].includes(thread.status))
            throw new ApplicationPortError(
              PORT_ERROR_CODES.NOT_FOUND,
              "THREAD_EXECUTION_NOT_FOUND",
            );
          const listedAt = this.#dependencies.clock.now();
          const runs = await repository.listRuns(ownerId, agentId, threadId, {
            unfinished: true,
            takenBack: true,
            changedSince: new Date(
              Date.parse(changedSince) - LATE_STAMP_MILLISECONDS,
            ).toISOString(),
            runIds: [...watched].flatMap(([runId, { settled }]) =>
              settled ? [] : [createRunId(runId)],
            ),
          });
          changedSince = listedAt;
          looks += 1;
          for (const run of runs) {
            if (input.signal?.aborted) return;
            const terminal = TERMINAL_RUN_STATUSES.has(run.status);
            const endedBeforeWatching = terminal && looks > 1 && run.createdAt < watchedSince;
            const prior = watched.get(run.runId) ?? (endedBeforeWatching ? UNSEEN_RUN : undefined);
            const revised = !prior || prior.runRevision !== run.revision;
            const now = Date.parse(this.#dependencies.clock.now());
            if (prior && !revised) {
              if (prior.settled) continue;
              if (terminal && now - prior.checkedAt < LOOK_AGAIN_AT_ENDED_RUN_MILLISECONDS)
                continue;
            }
            const observation =
              terminal && !prior
                ? UNSEEN_OBSERVATION
                : await observeRun({
                    ownerId,
                    agentId,
                    threadId,
                    runId: run.runId,
                    afterSequence: prior?.observation.traceSequence ?? 0,
                    readTrace: !terminal || revised,
                  });
            const waitsFor =
              run.status === "accepted"
                ? ((await this.#progress(ownerId, agentId, thread, [run])).get(run.runId)
                    ?.waitedForRunId ?? null)
                : null;
            const steps = threadCommandFingerprint({
              revision: run.revision,
              status: run.status,
              setAside: run.setAside,
              waitsFor,
              traceSequence: observation.traceSequence,
              checkpointRevision: observation.checkpointRevision,
              liveRevision: observation.liveRevision,
            });
            const settled = terminal && (prior === undefined || prior.steps === steps);
            const fellSilent = (prior?.silentAt ?? Number.POSITIVE_INFINITY) <= now;
            const watching: WatchedExecutionRun = {
              runRevision: run.revision,
              steps,
              observation,
              settled,
              silentAt: fellSilent ? null : (prior?.silentAt ?? null),
              checkedAt: now,
            };
            watched.set(run.runId, watching);
            if (prior ? prior.steps !== steps || fellSilent : !terminal) {
              const afterSequence = prior?.observation.traceSequence ?? 0;
              const readable = await recordsUpTo(
                (from) =>
                  execution.read({
                    ownerId,
                    agentId,
                    threadId,
                    runId: run.runId,
                    afterSequence: from,
                    limit: 1000,
                  }),
                { afterSequence, through: observation.traceSequence },
              );
              if (!readable && !terminal) continue;
              const records = readable ?? [];
              const progress = (await this.#progress(ownerId, agentId, thread, [run])).get(
                run.runId,
              );
              if (input.signal?.aborted) return;
              if (!progress) continue;
              watched.set(run.runId, {
                ...watching,
                silentAt: fallsSilentAt(progress, this.#dependencies.clock.now()),
              });
              yield message(
                {
                  threadId,
                  runId: run.runId,
                  runRevision: run.revision,
                  runStatus: run.status,
                  afterSequence,
                  traceSequence: observation.traceSequence,
                  records,
                  progress,
                  observedAt: this.#dependencies.clock.now(),
                },
                "thread.execution_records",
              );
            }
            if (!prior || !revised) continue;
            yield message(
              {
                threadId,
                runId: run.runId,
                runRevision: run.revision,
                traceSequence: observation.traceSequence,
                observedAt: this.#dependencies.clock.now(),
              },
              "thread.execution_changed",
            );
          }
          endedRunsToCheck = runs.some(
            ({ runId, status }) =>
              TERMINAL_RUN_STATUSES.has(status) && watched.get(runId)?.settled === false,
          );
          continue;
        }
        await pause(Math.max(0, nextLookAt() - Date.now()));
      }
    } finally {
      unsubscribe?.();
      unsubscribeFromStore();
      input.signal?.removeEventListener("abort", onAbort);
    }
  }

  async #callMarks(
    ownerId: ProductThreadMessage["ownerId"],
    agentId: ProductThreadMessage["agentId"],
    messages: readonly ProductThreadMessage[],
  ): Promise<ReadonlyMap<string, MessageCallV3>> {
    if (messages.length === 0) return new Map();
    const said = await this.#dependencies.repository.readCallSpeech({
      ownerId,
      agentId,
      messageIds: messages.map(({ id }) => id),
    });
    return new Map(
      said.map(({ messageId, callId, cut, notesRef }) => [
        messageId as string,
        { callId, cut, lastWordsRef: cut ? notesRef : null },
      ]),
    );
  }

  async #roundsInBackground(ownerId: OwnerId, agentId: AgentId): Promise<ThreadBackgroundRounds> {
    const found = await this.#dependencies.backgroundWork?.roundsInBackground();
    if (!found?.threadId || found.rounds.length === 0) return [];
    const thread = await this.#dependencies.repository.read(
      ownerId,
      agentId,
      createThreadId(found.threadId),
    );
    if (!thread) return [];
    const progress = await this.#progress(
      ownerId,
      agentId,
      thread,
      found.rounds.map(({ run }) => run),
    );
    return found.rounds.flatMap(({ run, title, startedBy }) => {
      const line = progress.get(run.runId);
      return line
        ? [
            {
              runId: run.runId,
              threadId: thread.id,
              revision: run.revision,
              status: run.status,
              title,
              startedBy,
              progress: { ...line, inBackground: true },
            },
          ]
        : [];
    });
  }

  async #progress(
    ownerId: OwnerId,
    agentId: AgentId,
    thread: Pick<ProductThread, "id" | "answerLocale">,
    runs: readonly Pick<ThreadRunSummaryRecord, "runId" | "revision" | "status" | "background">[],
  ): Promise<ReadonlyMap<string, ThreadRoundProgress>> {
    if (runs.length === 0) return new Map();
    const { execution, repository } = this.#dependencies;
    if (execution?.progress)
      return execution.progress({
        ownerId,
        agentId,
        threadId: thread.id,
        answerLocale: thread.answerLocale,
        now: this.#dependencies.clock.now(),
        runs,
      });
    const facts = await repository.readRoundFacts({
      ownerId,
      agentId,
      runIds: runs.map(({ runId }) => runId),
    });
    return new Map(
      runs.flatMap((run) => {
        const fact = facts.find(({ runId }) => runId === run.runId);
        return fact
          ? [
              [
                run.runId,
                roundProgress(run, fact, [], thread.answerLocale, this.#dependencies.clock.now()),
              ] as const,
            ]
          : [];
      }),
    );
  }

  async #executeCommand(
    command: ThreadGatewayCommand,
    ownerId: ReturnType<typeof createOwnerId>,
    agentId: ReturnType<typeof createAgentId>,
    authentication: GatewayAuthenticationContext,
  ): Promise<ThreadCommandOutcome> {
    switch (command.type) {
      case "thread.create":
        return this.#dependencies.commands.create({
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          idempotencyKey: command.idempotencyKey,
          answerLocale: command.payload.answerLocale,
          resultRef: command.payload.resultRef,
        });
      case "thread.run.cancel":
        throw new Error("RUN_CANCEL_DISPATCH_INVALID");
      case "thread.background.stop":
        throw new Error("BACKGROUND_STOP_DISPATCH_INVALID");
      case "thread.words.place":
        throw new Error("WORDS_PLACE_DISPATCH_INVALID");
      case "thread.run.retry":
        if (!this.#dependencies.retryRun)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_RUN_RETRY_NOT_INSTALLED",
          );
        return this.#dependencies.retryRun({
          threadId: createThreadId(command.payload.threadId),
          runId: createRunId(command.payload.runId),
          sessionId: createSessionId(
            authentication.sessionId ?? `session:retry:${authentication.deviceId}`,
          ),
          resultRef: command.payload.resultRef,
        });
      case "thread.message.submit_configured":
      case "thread.message.submit":
        return this.#dependencies.commands.admitOwnerMessage({
          ...(command.type === "thread.message.submit_configured"
            ? {
                modelSelection: {
                  modelRef: command.payload.modelRef,
                  thinkingLevel: command.payload.thinkingLevel,
                },
              }
            : {}),
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          expectedThreadRevision: command.payload.expectedRevision,
          messageId: createMessageId(command.payload.messageId),
          turnId: createTurnId(command.payload.turnId),
          runId: createRunId(command.payload.runId),
          sessionId: createSessionId(command.payload.sessionId),
          idempotencyKey: command.idempotencyKey,
          contentRef: command.payload.contentRef,
          sourceProofRef: command.payload.sourceProofRef,
          dataClassification: command.payload.dataClassification,
          occurredAt: command.payload.occurredAt,
          resultRef: command.payload.resultRef,
        });
      case "thread.message.commit_assistant":
        return this.#dependencies.commands.commitAssistantMessage({
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          expectedThreadRevision: command.payload.expectedRevision,
          messageId: createMessageId(command.payload.messageId),
          turnId: createTurnId(command.payload.turnId),
          runId: createRunId(command.payload.runId),
          idempotencyKey: command.idempotencyKey,
          contentRef: command.payload.contentRef,
          dataClassification: command.payload.dataClassification,
          committedAt: command.payload.committedAt,
          resultRef: command.payload.resultRef,
        });
      case "thread.rename":
        return this.#dependencies.commands.rename({
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          expectedRevision: command.payload.expectedRevision,
          titleRef: command.payload.titleRef,
          source: command.payload.titleSource,
          idempotencyKey: command.idempotencyKey,
          resultRef: command.payload.resultRef,
        });
      case "thread.pin":
        return this.#dependencies.commands.pin({
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          expectedRevision: command.payload.expectedRevision,
          pinOrder: command.payload.pinOrder,
          idempotencyKey: command.idempotencyKey,
          resultRef: command.payload.resultRef,
        });
      case "thread.archive":
      case "thread.restore":
        return this.#dependencies.commands.setLifecycle({
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          expectedRevision: command.payload.expectedRevision,
          status: command.type === "thread.archive" ? "archived" : "active",
          reasonCode: command.payload.reasonCode,
          idempotencyKey: command.idempotencyKey,
          resultRef: command.payload.resultRef,
        });
      case "thread.fork":
        return this.#dependencies.forks.fork({
          ownerId,
          agentId,
          sourceThreadId: createThreadId(command.payload.sourceThreadId),
          sourceTurnId: createTurnId(command.payload.sourceTurnId),
          sourceWatermark: command.payload.sourceWatermark,
          targetThreadId: createThreadId(command.payload.targetThreadId),
          summaryRefs: command.payload.summaryRefs,
          policyRefs: command.payload.policyRefs,
          idempotencyKey: command.idempotencyKey,
          resultRef: command.payload.resultRef,
        });
      case "thread.set_answer_locale":
        return this.#dependencies.commands.setAnswerLocale({
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          expectedRevision: command.payload.expectedRevision,
          answerLocale: command.payload.answerLocale,
          idempotencyKey: command.idempotencyKey,
          resultRef: command.payload.resultRef,
        });
      case "thread.trash":
        return this.#dependencies.deletion.trash({
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          expectedThreadRevision: command.payload.expectedRevision,
          reasonCode: command.payload.reasonCode,
          idempotencyKey: command.idempotencyKey,
          resultRef: command.payload.resultRef,
        });
      case "thread.delete_permanently":
        return this.#dependencies.deletion.deletePermanently({
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          expectedThreadRevision: command.payload.expectedRevision,
          reasonCode: command.payload.reasonCode,
          authorizationRef: command.payload.authorizationRef,
          recentAuthenticationRef: command.payload.recentAuthenticationRef,
          authentication,
          idempotencyKey: command.idempotencyKey,
          resultRef: command.payload.resultRef,
        });
      case "thread.option.choose":
        if (!this.#dependencies.messageOptions)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "MESSAGE_OPTIONS_NOT_INSTALLED",
          );
        return this.#dependencies.messageOptions.choose({
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          messageId: command.payload.messageId,
          setId: command.payload.setId,
          optionId: command.payload.optionId,
          idempotencyKey: command.idempotencyKey,
          authentication,
        });
      case "thread.task.resolve":
        return this.#dependencies.deletion.resolveTask({
          ownerId,
          agentId,
          threadId: createThreadId(command.payload.threadId),
          taskId: command.payload.taskId,
          expectedTaskRevision: command.payload.expectedTaskRevision,
          resolution:
            command.payload.action === "rebind"
              ? {
                  action: "rebind",
                  targetThreadId: createThreadId(command.payload.targetThreadId as string),
                }
              : { action: command.payload.action },
          reasonCode: command.payload.reasonCode,
          idempotencyKey: command.idempotencyKey,
          resultRef: command.payload.resultRef,
        });
    }
  }
}
