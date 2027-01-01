import {
  type AgentRuntimePort,
  type ContextFormationService,
  type PayloadRef,
  type RunCheckpointStore,
  RunCoordinator,
  type RunDispatchPort,
  type RunEndingWords,
  RunExecutionInputService,
  type RunPayloadArtifactPort,
  type RuntimeRequest,
  type SessionTraceRecorder,
} from "@himawari-agent/application";
import { putPayloadOnce } from "./payload-once.js";
import { ProductionBackgroundRuns } from "./production-background-runs.js";
import type { MemoryWorkName, ProductionMemoryBackground } from "./production-memory-background.js";
import type { ProductionRecallCitations } from "./production-recall-citations.js";
import type { ProductionThreadTitles } from "./production-thread-titles.js";
import { createProductionTitledRuntime } from "./production-titled-runtime.js";
import { ProductionUploadedFiles } from "./production-uploaded-files.js";
import type { RunContext } from "./run-context.js";

export interface RunExecutionNeeds {
  readonly runtime: AgentRuntimePort;
  readonly titles: ProductionThreadTitles | undefined;
  readonly memoryBackground: ProductionMemoryBackground<MemoryWorkName> | undefined;
  readonly recallCitations: ProductionRecallCitations;
  readonly dispatch: RunDispatchPort;
  readonly checkpoints: RunCheckpointStore;
  readonly context: ContextFormationService;
  readonly reportedWords: (
    runId: RuntimeRequest["runId"],
    words: Promise<PayloadRef | null>,
  ) => Promise<string | null>;
  readonly endingWords: RunEndingWords;
  readonly failedAnswer: (
    runId: RuntimeRequest["runId"],
    threadId: NonNullable<RuntimeRequest["threadId"]>,
  ) => Promise<string | null>;
  readonly trace: SessionTraceRecorder;
  readonly artifacts: RunPayloadArtifactPort;
}

export function createRunExecution(
  running: RunContext,
  {
    runtime,
    titles,
    memoryBackground,
    recallCitations,
    dispatch,
    checkpoints,
    context,
    reportedWords,
    endingWords,
    failedAnswer,
    trace,
    artifacts,
  }: RunExecutionNeeds,
) {
  const {
    timings,
    repository,
    payloads,
    protector,
    ids,
    clock,
    ownerId,
    agentId,
    fence,
    options,
    authority,
    configuration,
  } = running;
  const titledRuntime = createProductionTitledRuntime({
    runtime: timings.runtime(runtime, "pi"),
    ...(titles ? { titles } : {}),
    uploads: new ProductionUploadedFiles({
      threads: repository.threadRepository(),
      payloads,
      protector,
      store: repository.threadArtifacts(),
      ids,
      now: () => clock.now(),
    }),
    ...(memoryBackground ? { memoryBackground } : {}),
    beforeCompleted: (request) => recallCitations.recordUsed(request),
  });
  const runLifecycle = repository.runLifecycle(ownerId, agentId, fence);
  const background = options.backgroundCommands
    ? new ProductionBackgroundRuns({
        ownerId,
        agentId,
        commands: options.backgroundCommands,
        ...(options.resumeBackgroundCommands ? { resume: options.resumeBackgroundCommands } : {}),
        dispatch,
        runs: runLifecycle,
        storeNotice: (input) =>
          putPayloadOnce(payloads, input.ref, () =>
            protector.protect({
              ownerId,
              agentId,
              ref: input.ref,
              contentType: "text/plain",
              dataClassification: input.dataClassification,
              plaintext: new TextEncoder().encode(input.text),
              createdAt: clock.now(),
            }),
          ),
        authority: () => authority.authorityLease(),
        assertActive: () => authority.assertActive(),
        clock,
        ...(options.onBackgroundFailure ? { onFailure: options.onBackgroundFailure } : {}),
      })
    : undefined;
  const coordinator = new RunCoordinator({
    clock,
    runs: timings.methods(runLifecycle, {
      readRun: "run.read",
      transitionRun: "run.transition",
      completeRun: "run.complete",
    }),
    checkpoints,
    context,
    words: {
      stopped: (runId) => reportedWords(runId, endingWords.stopped(runId)),
      failed: failedAnswer,
    },
    answerText: async (contentRef) => {
      const payload = await payloads.get(contentRef);
      if (!payload) throw new Error("RUN_ANSWER_MISSING");
      return new TextDecoder("utf-8", { fatal: true }).decode(
        await protector.unprotect({ ownerId, agentId, payload }),
      );
    },
    runtime: timings.runtime(titledRuntime, "runtime"),
    trace,
    ...(options.nextRound ? { nextRound: options.nextRound } : {}),
    ...(background ? { background } : {}),
  });
  const input = new RunExecutionInputService({
    ...(options.projects
      ? {
          runsUntilDone: async (source) =>
            (await options.projects?.lineOf(source.threadId)) !== undefined,
        }
      : {}),
    roundMs: configuration.deadlines.runMs,
    source: repository.runExecutionSource(ownerId, agentId),
    artifacts,
    payloads,
    protector,
    clock,
    ids,
    dispatch,
    policy: options.policy,
    ...(options.searchText ? { searchText: options.searchText } : {}),
    folds: repository.threadRepository(),
  });
  return { coordinator, input, background };
}
