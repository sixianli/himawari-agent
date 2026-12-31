import {
  askWhetherSentAway,
  isSentAway,
  type JudgmentPort,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import { looksLikeCredential } from "./production-memory-classification.js";
import {
  ProductionThreadWords,
  type ProductionThreadWordsOptions,
} from "./production-thread-words.js";

type ThreadId = Parameters<ThreadRepositoryPort["read"]>[2];

export interface SentAwayPort {
  judge(
    said: { readonly threadId: ThreadId; readonly text: string },
    signal: AbortSignal,
  ): Promise<boolean>;
}

export interface ProductionSentAwayOptions extends ProductionThreadWordsOptions {
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages">;
  readonly judge: Pick<JudgmentPort, "judge" | "settings"> | undefined;
  readonly onFailure: (error: unknown) => void;
}

export class ProductionSentAway implements SentAwayPort {
  readonly #options: ProductionSentAwayOptions;
  readonly #words: ProductionThreadWords;

  constructor(options: ProductionSentAwayOptions) {
    this.#options = options;
    this.#words = new ProductionThreadWords(options);
  }

  async judge(
    { threadId, text }: Parameters<SentAwayPort["judge"]>[0],
    signal: AbortSignal,
  ): Promise<boolean> {
    const { ownerId, agentId, threads, judge, onFailure } = this.#options;
    const settings = judge?.settings("sentAway");
    if (!judge || !settings || looksLikeCredential(text)) return false;
    try {
      const thread = await threads.read(ownerId, agentId, threadId);
      const before = await this.#words.before(threadId, (thread?.messageWatermark ?? 0) + 1);
      const answer = await askWhetherSentAway(judge, { before, said: text }, signal);
      return isSentAway(answer, settings.minConfidence);
    } catch (error) {
      if (!signal.aborted) onFailure(error);
      return false;
    }
  }
}
