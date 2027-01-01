import {
  type ContextProjectionService,
  isEarlierAuthority,
  latestRunStop,
  type PayloadRef,
  RunAccountReader,
  type RunCheckpointStore,
  type RunDispatchPort,
  RunEndingWords,
  type RunPayloadArtifactPort,
  RuntimeContinuationService,
  type RuntimeRequest,
  type SessionTraceRecorder,
  ThreadPromptBundleService,
} from "@himawari-agent/application";
import { canonicalAuthorizationSnapshot } from "@himawari-agent/application/action-intent-snapshot";
import type { RunContext } from "./run-context.js";

export interface RunEndingsNeeds {
  readonly contentProjection: ContextProjectionService;
  readonly artifacts: RunPayloadArtifactPort;
  readonly checkpoints: RunCheckpointStore;
  readonly dispatch: RunDispatchPort;
  readonly trace: SessionTraceRecorder;
}

export function createRunEndings(
  running: RunContext,
  { contentProjection, artifacts, checkpoints, dispatch, trace }: RunEndingsNeeds,
) {
  const {
    ownerId,
    agentId,
    repository,
    payloads,
    protector,
    options,
    clock,
    ids,
    authority,
    fence,
    configuration,
    timings,
  } = running;
  const accounts = new RunAccountReader({
    ownerId,
    agentId,
    trace: repository.traceStore(),
    payloads,
    protector,
  });
  const endingWords = new RunEndingWords({
    account: (runId) => accounts.read(runId),
    answerLocale: async (threadId) =>
      (await repository.threadRepository().read(ownerId, agentId, threadId))?.answerLocale ?? "",
    keep: ({ runId, ending, text }) =>
      contentProjection.captureStoppedAnswer({
        runId,
        ending,
        text,
        dataClassification: "private",
      }),
  });
  const reportedWords = async (
    runId: RuntimeRequest["runId"],
    words: Promise<PayloadRef | null>,
  ) => {
    try {
      return await words;
    } catch (error) {
      options.onEndingWordsFailure?.(runId, error);
      return null;
    }
  };
  const failedAnswer = (
    runId: RuntimeRequest["runId"],
    threadId: NonNullable<RuntimeRequest["threadId"]>,
  ) => reportedWords(runId, endingWords.failed(runId, threadId));
  const continuations = new RuntimeContinuationService({
    artifacts,
    payloads,
    protector,
    clock,
    ids,
    authorizeAuthorityChange: async (request, ref, previousAuthority) => {
      const saved = await checkpoints.read(request.runId);
      const stop = latestRunStop(saved?.checkpoint);
      return (
        stop !== undefined &&
        stop.continuationRef === ref &&
        (stop.authority === null
          ? previousAuthority.deploymentId === request.executionLease.deploymentId &&
            isEarlierAuthority(previousAuthority, request.executionLease)
          : canonicalAuthorizationSnapshot(previousAuthority) ===
            canonicalAuthorizationSnapshot(stop.authority))
      );
    },
    assertActive: async (request) => {
      if (request.ownerId !== ownerId || request.agentId !== agentId)
        throw new Error("RUNTIME_SCOPE_INVALID");
      await authority.assertActive();
      await dispatch.assertHeld({
        runId: request.runId,
        executionLeaseId: request.executionLease.executionLeaseId,
        expectedLeaseRevision: request.executionLease.expectedLeaseRevision,
      });
      const current = await repository.runLifecycle(ownerId, agentId, fence).readRun(request.runId);
      if (!current || current.run.status !== "running") throw new Error("RUNTIME_RUN_NOT_ACTIVE");
    },
  });
  const promptBundles =
    configuration.runPolicy?.freezeThreadPrompts === false
      ? undefined
      : timings.methods(
          new ThreadPromptBundleService({
            store: repository.threadPromptBundles(),
            payloads,
            artifacts,
            protector,
            clock,
            ids,
            trace: (input) => trace.record(input),
          }),
          { resolve: "pi.prompt_bundle" },
        );
  return { continuations, promptBundles, accounts, reportedWords, endingWords, failedAnswer };
}
