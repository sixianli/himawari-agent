import type { RuntimeEvent, RuntimeRequest } from "@himawari-agent/application";
import { processStepWritesWholeFile } from "@himawari-agent/gateway-contracts";
import type { RuntimeToolCallProgress } from "@himawari-agent/runtime-pi";
import { answerPlacing } from "./production-answer-places.js";
import type { ProductionRecallCitations } from "./production-recall-citations.js";
import { observeRunEvents } from "./production-run-observations.js";
import type { RunContext } from "./run-context.js";

export interface RunObserversNeeds {
  readonly recallCitations: ProductionRecallCitations;
}

export function createRunObservers(running: RunContext, { recallCitations }: RunObserversNeeds) {
  const { options, ownerId, agentId, repository } = running;
  const observeRunEvent = options.runObservations
    ? observeRunEvents({ ownerId, agentId, recording: options.runObservations })
    : undefined;
  const placeAnswerOf = answerPlacing({
    ownerId,
    agentId,
    threads: repository.threadRepository(),
    onFailure: (error) => options.onAnswerPlaceFailure?.(error),
  });
  const observedEvents = {
    onRunEvent: async (event: RuntimeEvent) => {
      await placeAnswerOf(event);
      await observeRunEvent?.(event);
    },
  };
  const liveProgress = options.openingLine
    ? {
        onAssistantText: (
          request: RuntimeRequest,
          message: { readonly timestamp: unknown; readonly text: string },
        ) =>
          options.openingLine?.assistantText({
            threadId: request.threadId,
            runId: request.runId,
            timestamp: message.timestamp,
            text: recallCitations.liveText(message.text),
          }),
        onAssistantTextOver: (
          { threadId, runId }: RuntimeRequest,
          { timestamp }: { readonly timestamp: unknown },
        ) => options.openingLine?.assistantTextOver({ threadId, runId, timestamp }),
        onToolCallProgress: (request: RuntimeRequest, progress: RuntimeToolCallProgress) =>
          options.openingLine?.toolProgress({
            threadId: request.threadId,
            runId: request.runId,
            calls: progress.calls.map(({ content, ...call }) =>
              content !== undefined && processStepWritesWholeFile(call.name)
                ? { ...call, content }
                : call,
            ),
          }),
      }
    : {};
  return { observedEvents, liveProgress };
}
