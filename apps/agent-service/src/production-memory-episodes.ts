import type {
  ClockPort,
  MemoryChangeBatchStorePort,
  PayloadProtectorPort,
  PayloadStorePort,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import {
  type ConversationTurnService,
  type EpisodeSegment,
  episodeSummaryFrom,
  type MemoryEpisodeService,
} from "@himawari-agent/memory-engine";
import type { MemoryWorkBacklog, MemoryWorkRequest } from "./production-memory-background.js";
import {
  captureErrorCode,
  type MemoryCaptureCall,
  MemoryModelNotChargedError,
} from "./production-memory-candidates.js";

export const EPISODE_KIND = "episode" as const;

const MAXIMUM_EPISODES_PER_RUN = 1;
const MAXIMUM_TURNS_PER_RUN = 20;
const EPISODE_BACKLOG_COUNT_LIMIT = 99;

export interface ProductionMemoryEpisodesOptions {
  readonly service: Pick<
    MemoryEpisodeService,
    "dueSegments" | "dueBacklog" | "summarize" | "backfillEmbeddings"
  >;
  readonly turns?: Pick<ConversationTurnService, "indexDue" | "backfillEmbeddings">;
  readonly threads: Pick<ThreadRepositoryPort, "read">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly store: Pick<MemoryChangeBatchStorePort, "begin" | "finish">;
  readonly clock: ClockPort;
  readonly assertActive: () => Promise<void>;
  readonly claimant: () => string;
  readonly generate: (
    request: MemoryWorkRequest,
    prompt: string,
    purpose: string,
    call: MemoryCaptureCall,
  ) => Promise<string>;
  readonly embedWithin?: <T>(
    request: MemoryWorkRequest,
    slot: string,
    operation: () => Promise<T>,
  ) => Promise<T>;
  readonly onFailure: (error: unknown) => void;
  readonly maximumPerRun?: number;
}

export class ProductionMemoryEpisodes {
  readonly #options: ProductionMemoryEpisodesOptions;
  #stopping = false;

  constructor(options: ProductionMemoryEpisodesOptions) {
    this.#options = options;
  }

  stop(): void {
    this.#stopping = true;
  }

  async backlog(scope: {
    readonly ownerId: MemoryWorkRequest["ownerId"];
    readonly agentId: MemoryWorkRequest["agentId"];
  }): Promise<MemoryWorkBacklog> {
    const due = await this.#options.service.dueBacklog({
      ...scope,
      limit: EPISODE_BACKLOG_COUNT_LIMIT,
    });
    return Object.freeze({
      kind: "queue",
      count: due.count,
      oldestAt: due.oldestEndedAt,
      more: due.more,
    });
  }

  async runDue(request: MemoryWorkRequest): Promise<void> {
    if (this.#stopping) return;
    await this.#summarize(request);
  }

  #within<T>(request: MemoryWorkRequest, slot: string, operation: () => Promise<T>): Promise<T> {
    return this.#options.embedWithin
      ? this.#options.embedWithin(request, `${slot}:${request.runId}`, operation)
      : operation();
  }

  async #indexTurns(request: MemoryWorkRequest): Promise<void> {
    const turns = this.#options.turns;
    if (!turns) return;
    let slot = 0;
    const within = <T>(
      dataClassification: MemoryWorkRequest["dataClassification"],
      operation: () => Promise<T>,
    ) => {
      slot += 1;
      return this.#within(
        { ...request, dataClassification },
        `conversation-turn-${slot}`,
        operation,
      );
    };
    await turns
      .backfillEmbeddings({
        ownerId: request.ownerId,
        agentId: request.agentId,
        limit: MAXIMUM_TURNS_PER_RUN,
        within,
      })
      .catch(this.#options.onFailure);
    if (this.#stopping) return;
    await turns
      .indexDue({
        ownerId: request.ownerId,
        agentId: request.agentId,
        limit: MAXIMUM_TURNS_PER_RUN,
        within,
      })
      .catch(this.#options.onFailure);
  }

  async #summarize(request: MemoryWorkRequest): Promise<void> {
    await this.#indexTurns(request);
    await this.#options.service
      .backfillEmbeddings({
        ownerId: request.ownerId,
        agentId: request.agentId,
        limit: 1,
        within: ({ id, dataClassification }, operation) =>
          this.#within(
            { ...request, dataClassification },
            `memory-episode-backfill:${id}`,
            operation,
          ),
      })
      .catch(this.#options.onFailure);
    const segments = await this.#options.service.dueSegments({
      ownerId: request.ownerId,
      agentId: request.agentId,
      limit: this.#options.maximumPerRun ?? MAXIMUM_EPISODES_PER_RUN,
    });
    for (const [index, segment] of segments.entries()) {
      if (this.#stopping) return;
      await this.#options.assertActive();
      await this.#segment(request, segment, index);
    }
  }

  async #segment(
    request: MemoryWorkRequest,
    segment: EpisodeSegment,
    index: number,
  ): Promise<void> {
    const batch = await this.#options.store.begin({
      ownerId: request.ownerId,
      agentId: request.agentId,
      kind: EPISODE_KIND,
      id: `${EPISODE_KIND}:${segment.threadId}:${segment.firstSequence}:${segment.lastSequence}`,
      startedAt: this.#options.clock.now(),
      claimedBy: this.#options.claimant(),
    });
    if (batch.status === "completed" || batch.status === "gave_up") return;
    const scoped = { ...request, dataClassification: segment.dataClassification };
    try {
      await this.#within(scoped, `memory-episode-embed-${index}`, () =>
        this.#options.service.summarize(segment, (prompt, dataClassification) =>
          this.#options.generate(
            { ...request, dataClassification },
            prompt,
            `memory-episode-${index}`,
            {
              batchId: batch.id,
              invocationId: `${batch.id}:${batch.attempts}`,
              retryToolCall: true,
              job: "episode-summary",
              check: (answer) => {
                episodeSummaryFrom(answer);
              },
            },
          ),
        ),
      );
    } catch (error) {
      await this.#options.store
        .finish({
          id: batch.id,
          status: "failed",
          sourceThrough: null,
          errorCode: captureErrorCode(error),
          finishedAt: this.#options.clock.now(),
          charged: !(error instanceof MemoryModelNotChargedError) && !this.#stopping,
        })
        .catch(this.#options.onFailure);
      throw error;
    }
    await this.#options.store.finish({
      id: batch.id,
      status: "completed",
      sourceThrough: null,
      errorCode: null,
      finishedAt: this.#options.clock.now(),
      charged: false,
    });
  }
}
