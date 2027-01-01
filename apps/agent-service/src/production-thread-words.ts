import {
  isModelVisible,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import { looksLikeCredential } from "./production-memory-classification.js";

type Listed = Parameters<ThreadRepositoryPort["listMessages"]>;
type Message = Awaited<ReturnType<ThreadRepositoryPort["readCommittedMessagesByIds"]>>[number];

const BEFORE_MESSAGES = 4;
const BEFORE_WINDOW = 12;

export interface WordsBefore {
  readonly who: "user" | "himawari";
  readonly text: string;
}

export interface ProductionThreadWordsOptions {
  readonly ownerId: Listed[0];
  readonly agentId: Listed[1];
  readonly threads: Pick<ThreadRepositoryPort, "listMessages">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
}

export class ProductionThreadWords {
  readonly #options: ProductionThreadWordsOptions;

  constructor(options: ProductionThreadWordsOptions) {
    this.#options = options;
  }

  async before(threadId: Listed[2], sequenceOfWords: number): Promise<readonly WordsBefore[]> {
    const { ownerId, agentId, threads } = this.#options;
    const window = await threads.listMessages(
      ownerId,
      agentId,
      threadId,
      Math.max(0, sequenceOfWords - 1 - BEFORE_WINDOW),
      BEFORE_WINDOW,
    );
    const before: WordsBefore[] = [];
    for (const message of window.filter(
      ({ sequence, status, internal }) =>
        sequence < sequenceOfWords && status === "committed" && internal !== true,
    )) {
      const text = await this.text(message);
      if (text) before.push({ who: message.role === "owner" ? "user" : "himawari", text });
    }
    return before.slice(-BEFORE_MESSAGES);
  }

  async text({
    contentRef,
    dataClassification,
  }: Pick<Message, "contentRef" | "dataClassification">): Promise<string | undefined> {
    if (!isModelVisible(dataClassification)) return undefined;
    const { ownerId, agentId, payloads, protector } = this.#options;
    const payload = await payloads.get(contentRef);
    if (!payload) return undefined;
    const text = new TextDecoder("utf-8", { fatal: false })
      .decode(await protector.unprotect({ ownerId, agentId, payload }))
      .trim();
    return text && !looksLikeCredential(text) ? text : undefined;
  }
}
