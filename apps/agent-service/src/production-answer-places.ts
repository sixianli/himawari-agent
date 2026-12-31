import type { RuntimeEvent, ThreadRepositoryPort } from "@himawari-agent/application";

type Started = Parameters<ThreadRepositoryPort["noteAnswerStarted"]>[0];

export function answerPlacing(input: {
  readonly ownerId: Started["ownerId"];
  readonly agentId: Started["agentId"];
  readonly threads: Pick<ThreadRepositoryPort, "noteAnswerStarted">;
  readonly onFailure: (error: unknown) => void;
}): (event: RuntimeEvent) => Promise<void> {
  return async (event) => {
    if (
      event.type !== "runtime.message" ||
      event.role !== "assistant" ||
      event.progress?.outputBoundary?.kind !== "text"
    )
      return;
    try {
      await input.threads.noteAnswerStarted({
        ownerId: input.ownerId,
        agentId: input.agentId,
        runId: event.runId,
        startedAt: event.occurredAt,
      });
    } catch (error) {
      input.onFailure(error);
    }
  };
}
