import type {
  ContextProjectionService,
  ModelInvocationAdmissionResolver,
  RunAccountReader,
  RuntimeContinuationService,
  RuntimeEvent,
  RuntimeRequest,
  ThreadPromptBundleService,
} from "@himawari-agent/application";
import { type AsksAhead, PiAgentRuntimeAdapter } from "@himawari-agent/runtime-pi";
import type { BackgroundRoom } from "./production-background-room.js";
import { type ProductionCacheKeepalive, requestOutsideARun } from "./production-cache-keepalive.js";
import { isInboxRun } from "./production-inbox-delivery.js";
import type { RunContext } from "./run-context.js";
import type { createRunObservers } from "./run-observers.js";

export interface ChatRuntimeNeeds {
  readonly observedEvents: { onRunEvent: (event: RuntimeEvent) => Promise<void> };
  readonly continuations: RuntimeContinuationService;
  readonly projection: ContextProjectionService;
  readonly promptBundles: ThreadPromptBundleService | undefined;
  readonly accounts: RunAccountReader;
  readonly leaseOutsideARun: (
    purpose: string,
    threadId: string | null,
  ) => RuntimeRequest["executionLease"];
  readonly madeWay: ({ ownerId, agentId, runId }: RuntimeRequest) => Promise<boolean>;
  readonly admission: ModelInvocationAdmissionResolver;
  readonly liveProgress: ReturnType<typeof createRunObservers>["liveProgress"];
  readonly cacheKeepalive: ProductionCacheKeepalive;
  readonly cacheKeepaliveFailure: (error: unknown) => void;
  readonly room: BackgroundRoom;
}

export function createChatRuntime(
  running: RunContext,
  {
    observedEvents,
    continuations,
    projection,
    promptBundles,
    accounts,
    leaseOutsideARun,
    madeWay,
    admission,
    liveProgress,
    cacheKeepalive,
    cacheKeepaliveFailure,
    room,
  }: ChatRuntimeNeeds,
): PiAgentRuntimeAdapter {
  const {
    options,
    ids,
    fence,
    lease,
    clock,
    timings,
    configuration,
    repository,
    ownerId,
    agentId,
  } = running;
  return new PiAgentRuntimeAdapter({
    egress: options.egress,
    ...observedEvents,
    ...(options.toolRefusalLimits ? { toolRefusalLimits: options.toolRefusalLimits } : {}),
    continuations,
    projection,
    ...(promptBundles ? { promptBundles } : {}),
    account: (runId) => accounts.read(runId),
    ...(options.calls
      ? {
          calls: options.calls,
          asksAhead: {
            admission: ({ runId, threadId }) => {
              const executionLease = leaseOutsideARun("ask-ahead", threadId);
              return {
                executionLease,
                admission: requestOutsideARun({
                  runId,
                  invocationId: ids.next("ask-ahead"),
                  purpose: "ask-ahead",
                  executionLease,
                  authority: { fence, lease },
                  now: () => clock.now(),
                }),
              };
            },
            madeWay,
            ...(options.onAskedAhead ? { onSettled: options.onAskedAhead } : {}),
          } satisfies AsksAhead,
        }
      : {}),
    ...(options.endings ? { endings: options.endings } : {}),
    ...(options.openingWords
      ? {
          openingWords: {
            ...options.openingWords,
            withdrawn: ({ threadId, runId }, { timestamp }) =>
              options.openingLine?.withdraw({ threadId, runId, timestamp }),
          },
        }
      : {}),
    tools: timings.methods(
      options.tools,
      {
        listAuthorized: "tool.list",
        preflight: "tool.preflight",
        execute: "tool.execute",
      },
      (args) => {
        const first = args[0];
        if (typeof first === "string") return first;
        const runId = (first as { readonly runId?: unknown } | undefined)?.runId;
        return typeof runId === "string" ? runId : undefined;
      },
    ),
    models: options.models,
    cwd: options.cwd,
    ...(configuration.runPolicy?.userComputers ? { toolsRunInComputer: true } : {}),
    agentDir: options.agentDir,
    timeZone: options.timeZone,
    admission,
    measure: (runId, name, work) => timings.measure(runId, name, work),
    now: () => clock.now(),
    logicalSlot: (_request, ordinal) => `agent-stream:${ordinal}`,
    ...liveProgress,
    ...(options.answersInTime
      ? {
          answersInTime: {
            ...options.answersInTime,
            applies: async ({ runId, threadId }: RuntimeRequest) =>
              threadId !== null &&
              !isInboxRun(runId) &&
              (await repository.threadRepository().readMain(ownerId, agentId)) === threadId,
            onThoughtTold: ({ runId, threadId }: RuntimeRequest, words: string | null) =>
              options.live?.thought({ threadId, runId, words }),
          },
        }
      : {}),
    ...(options.onModelStreamFailed ? { onModelStreamFailed: options.onModelStreamFailed } : {}),
    ...(options.onAskedAgainWithRecall
      ? { onAskedAgainWithRecall: options.onAskedAgainWithRecall }
      : {}),
    ...(options.onCallWrittenInThought
      ? { onCallWrittenInThought: options.onCallWrittenInThought }
      : {}),
    onWentRoundInCircles: (request, dropped) => {
      const { threadId, runId } = request;
      options.openingLine?.withdraw({ threadId, runId, timestamp: dropped.timestamp });
      options.onWentRoundInCircles?.(request, dropped);
    },
    ...(options.onModelStreamResent ? { onModelStreamResent: options.onModelStreamResent } : {}),
    cacheRetention: async (request: RuntimeRequest) =>
      request.threadId !== null &&
      (await repository.threadRepository().readMain(ownerId, agentId)) === request.threadId
        ? "long"
        : undefined,
    cacheKeepalive: {
      turnStarted: (request) => cacheKeepalive.turnStarted(request),
      keptWarmUntil: (request) => cacheKeepalive.keptWarmUntil(request),
      remember: async (request, snapshot): Promise<void> => {
        if (!(await madeWay(request))) await cacheKeepalive.remember(request, snapshot);
      },
      onFailure: cacheKeepaliveFailure,
    },
    ...(options.summaryFromRecord ? { summaryFromRecord: options.summaryFromRecord } : {}),
    ...(options.onCompactionSummaryRequest
      ? { onCompactionSummaryRequest: options.onCompactionSummaryRequest }
      : {}),
    ...(options.onModelAdmissionFailed
      ? { onModelAdmissionFailed: options.onModelAdmissionFailed }
      : {}),
    onModelResponse: (request, response) => {
      room.modelAnswered(response);
      options.onModelResponse?.(request, response);
    },
    ...(options.modelFallback ? { modelFallback: options.modelFallback } : {}),
    ...(options.modelUsage ? { usage: options.modelUsage } : {}),
  });
}
