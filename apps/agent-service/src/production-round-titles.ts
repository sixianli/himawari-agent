import type {
  ClockPort,
  PayloadProtectorPort,
  PayloadStorePort,
  SubthreadStorePort,
  ThreadRepositoryPort,
  UntitledRoundRecord,
} from "@himawari-agent/application";
import {
  type RecordedClassification,
  sameClassification,
  storedClassification,
} from "@himawari-agent/application/runtime-port";
import {
  type EgressPlaceholderKind,
  mayAnswerPasswordLabel,
} from "@himawari-agent/sensitive-capture";
import type {
  MemoryBackgroundWork,
  MemoryWorkBacklog,
  MemoryWorkRequest,
  MemoryWorkScope,
} from "./production-memory-background.js";
import { openingWords, threadTitlePrompt, titleFromModel } from "./production-thread-titles.js";

const ROUND_TITLE_BATCH = 20;
const BACKLOG_LIMIT = 200;

export interface RoundTitleCall {
  readonly threadId: string;
  readonly roundRunId: string;
  readonly dataClassification: RecordedClassification;
}

export interface ProductionRoundTitlesOptions {
  readonly threads: Pick<ThreadRepositoryPort, "readMain">;
  readonly rounds: Pick<SubthreadStorePort, "untitledRounds" | "recordRoundTitle">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly assertActive: () => Promise<void>;
  readonly externalTag: () => Promise<(kind: EgressPlaceholderKind, value: string) => string>;
  readonly generate: (
    request: MemoryWorkRequest,
    prompt: string,
    call: RoundTitleCall,
  ) => Promise<string>;
}

export class ProductionRoundTitles implements MemoryBackgroundWork<"round-titles"> {
  readonly name = "round-titles" as const;
  readonly #options: ProductionRoundTitlesOptions;
  #stopping = false;

  constructor(options: ProductionRoundTitlesOptions) {
    this.#options = options;
  }

  stop(): void {
    this.#stopping = true;
  }

  async backlog(scope: MemoryWorkScope): Promise<MemoryWorkBacklog> {
    const threadId = await this.#options.threads.readMain(scope.ownerId, scope.agentId);
    const rounds = threadId
      ? await this.#options.rounds.untitledRounds({ ...scope, threadId, limit: BACKLOG_LIMIT })
      : [];
    return {
      kind: "queue",
      count: rounds.length,
      oldestAt: null,
      more: rounds.length === BACKLOG_LIMIT,
    };
  }

  async #summarize(
    request: MemoryWorkRequest,
    threadId: NonNullable<MemoryWorkRequest["threadId"]>,
    round: Pick<UntitledRoundRecord, "runId" | "classification">,
    text: string,
  ): Promise<string> {
    const prompt = threadTitlePrompt(text);
    const tag = await this.#options.externalTag();
    const generated = await this.#options.generate(
      { ...request, threadId, dataClassification: storedClassification(round.classification) },
      prompt,
      { threadId, roundRunId: round.runId, dataClassification: round.classification },
    );
    return titleOrOpening(() => titleFromModel(generated, prompt, tag), text);
  }

  async run(request: MemoryWorkRequest): Promise<void> {
    const { ownerId, agentId } = request;
    const threadId = await this.#options.threads.readMain(ownerId, agentId);
    if (!threadId) return;
    const skipped = new Set<string>();
    while (!this.#stopping) {
      const batch = (
        await this.#options.rounds.untitledRounds({
          ownerId,
          agentId,
          threadId,
          limit: ROUND_TITLE_BATCH + skipped.size,
        })
      ).filter((round) => !skipped.has(round.runId));
      if (batch.length === 0) return;
      for (const round of batch) {
        if (this.#stopping) return;
        const source = await this.#options.payloads.get(round.contentRef);
        const text =
          source &&
          source.contentType === "text/plain" &&
          sameClassification(source.dataClassification, round.classification)
            ? new TextDecoder("utf-8", { fatal: true }).decode(
                await this.#options.protector.unprotect({ ownerId, agentId, payload: source }),
              )
            : "";
        if (!text.trim()) {
          skipped.add(round.runId);
          continue;
        }
        await this.#options.assertActive();
        const title = mayAnswerPasswordLabel(text)
          ? openingWords(text)
          : await this.#summarize(request, threadId, round, text);
        await this.#options.assertActive();
        const ref = `round-title:${round.runId}`;
        if (!(await this.#options.payloads.get(ref as never)))
          await this.#options.payloads.put(
            await this.#options.protector.protect({
              ownerId,
              agentId,
              ref,
              contentType: "text/plain",
              dataClassification: storedClassification(round.classification),
              plaintext: new TextEncoder().encode(title),
              createdAt: this.#options.clock.now(),
            }),
          );
        await this.#options.rounds.recordRoundTitle({
          ownerId,
          agentId,
          runId: round.runId,
          threadId,
          titleRef: ref,
          now: this.#options.clock.now(),
        });
      }
    }
  }
}

function titleOrOpening(title: () => string, text: string): string {
  try {
    return title();
  } catch (error) {
    if (error instanceof Error && error.message === "THREAD_TITLE_RESPONSE_INVALID")
      return openingWords(text);
    throw error;
  }
}
