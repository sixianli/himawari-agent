import {
  ApplicationPortError,
  type ClockPort,
  PORT_ERROR_CODES,
  type RunModelSelection,
  type ThreadCommandService,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";

type Admission = Parameters<ThreadCommandService["admitOwnerMessage"]>[0];

export interface RetryRoundInput {
  readonly threadId: Admission["threadId"];
  readonly runId: NonNullable<Admission["retryOf"]>;
  readonly sessionId: Admission["sessionId"];
  readonly resultRef: Admission["resultRef"];
}

export interface ProductionRoundRetryOptions {
  readonly ownerId: Admission["ownerId"];
  readonly agentId: Admission["agentId"];
  readonly threads: Pick<ThreadRepositoryPort, "read" | "readRetryableQuestion">;
  readonly commands: Pick<ThreadCommandService, "admitOwnerMessage">;
  readonly modelSelection: () => Promise<RunModelSelection | null>;
  readonly wakeRuns: () => void;
  readonly clock: Pick<ClockPort, "now">;
}

export class ProductionRoundRetry {
  readonly #options: ProductionRoundRetryOptions;

  constructor(options: ProductionRoundRetryOptions) {
    this.#options = options;
  }

  async retry(input: RetryRoundInput): ReturnType<ThreadCommandService["admitOwnerMessage"]> {
    const { ownerId, agentId, threads, commands, clock } = this.#options;
    const { threadId, runId, sessionId, resultRef } = input;
    const thread = await threads.read(ownerId, agentId, threadId);
    const question = await threads.readRetryableQuestion({ ownerId, agentId, threadId, runId });
    if (!thread || !question)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "ROUND_NOT_RETRYABLE");
    if (question.retriedByRunId)
      throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "ROUND_ALREADY_RETRIED");
    const modelSelection = await this.#options.modelSelection();
    const admitted = await commands.admitOwnerMessage({
      ownerId,
      agentId,
      threadId,
      expectedThreadRevision: thread.revision,
      sessionId,
      idempotencyKey: `retry:${runId}`,
      contentRef: question.contentRef,
      sourceProofRef: question.sourceProofRef,
      dataClassification: question.dataClassification,
      resultRef,
      occurredAt: clock.now(),
      ...(modelSelection ? { modelSelection } : {}),
      internal: true,
      visibleAnswer: true,
      retryOf: runId,
    });
    this.#options.wakeRuns();
    return admitted;
  }
}
