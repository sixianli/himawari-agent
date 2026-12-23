import { setTimeout as delay } from "node:timers/promises";
import type {
  ThreadRepositoryPort,
  VoiceBrainNews,
  VoiceBrainPort,
} from "@himawari-agent/application";
import type { ThreadExecutionStreamEvent } from "@himawari-agent/gateway-contracts";
import type { ProductionVoiceThread } from "./production-voice-thread.js";

const MESSAGE_PAGE = 100;
const WATCH_AGAIN_MS = 1_000;

type ThreadPlace = Parameters<ThreadRepositoryPort["read"]>;
type Records = Extract<ThreadExecutionStreamEvent, { type: "thread.execution_records" }>["payload"];

export interface ProductionVoiceBrainOptions {
  readonly ownerId: ThreadPlace[0];
  readonly agentId: ThreadPlace[1];
  readonly threadId: ThreadPlace[2];
  readonly thread: Pick<ProductionVoiceThread, "ask">;
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages">;
  readonly wake: () => void;
  readonly watch: (signal: AbortSignal) => AsyncIterable<ThreadExecutionStreamEvent>;
  readonly readText: (contentRef: string) => Promise<string>;
  readonly waitingApprovals: () => Promise<
    readonly { readonly approvalId: string; readonly title: string }[]
  >;
  readonly onFailure: (error: unknown) => void;
}

function doing({ records }: Records): string | null {
  const said = records.findLast(
    ({ kind, phase, activity }) => kind === "tool" && phase !== "failed" && activity.trim() !== "",
  );
  return said?.activity.trim() ?? null;
}

function mayWaitForOwner({ runStatus, records }: Records): boolean {
  return (
    runStatus === "awaiting_approval" ||
    runStatus === "completed" ||
    records.some(({ phase }) => phase === "waiting")
  );
}

export class ProductionVoiceBrain implements VoiceBrainPort {
  readonly #options: ProductionVoiceBrainOptions;

  constructor(options: ProductionVoiceBrainOptions) {
    this.#options = options;
  }

  async ask(input: Parameters<VoiceBrainPort["ask"]>[0]): Promise<{ readonly messageId: string }> {
    const { messageId } = await this.#options.thread.ask(input);
    this.#options.wake();
    return { messageId };
  }

  listen(listener: (news: VoiceBrainNews) => void): () => void {
    const stopped = new AbortController();
    void this.#listen(listener, stopped.signal);
    return () => stopped.abort();
  }

  async #listen(listener: (news: VoiceBrainNews) => void, signal: AbortSignal): Promise<void> {
    const { ownerId, agentId, threadId, threads, watch, onFailure } = this.#options;
    let heardThrough: number | null = null;
    const over = new Set<string>();
    const tell = (news: VoiceBrainNews) => {
      if (!signal.aborted) listener(news);
    };
    while (!signal.aborted) {
      try {
        heardThrough ??= (await threads.read(ownerId, agentId, threadId))?.messageWatermark ?? 0;
        heardThrough = await this.#tellAnswers(heardThrough, over, tell);
        for await (const event of watch(signal)) {
          if (event.type !== "thread.execution_records") continue;
          const { runId, runStatus } = event.payload;
          heardThrough = await this.#tellAnswers(heardThrough, over, tell);
          if (mayWaitForOwner(event.payload)) await this.#tellApprovals(tell);
          if (over.has(runId)) continue;
          if (runStatus === "failed" || runStatus === "cancelled") {
            over.add(runId);
            tell({
              type: "answered",
              runId,
              messageId: null,
              answer: { outcome: runStatus === "failed" ? "failed" : "stopped", text: "" },
            });
            continue;
          }
          const said = doing(event.payload);
          if (said) tell({ type: "doing", text: said });
        }
      } catch (error) {
        if (signal.aborted) return;
        onFailure(error);
      }
      await delay(WATCH_AGAIN_MS, undefined, { signal }).catch(() => undefined);
    }
  }

  async #tellAnswers(
    after: number,
    over: Set<string>,
    tell: (news: VoiceBrainNews) => void,
  ): Promise<number> {
    const { ownerId, agentId, threadId, threads, readText, onFailure } = this.#options;
    let through = after;
    for (;;) {
      const messages = await threads.listMessages(
        ownerId,
        agentId,
        threadId,
        through,
        MESSAGE_PAGE,
      );
      for (const message of messages) {
        if (message.role === "agent" && message.runId !== null && message.internal !== true) {
          const text = await readText(message.contentRef).catch((error: unknown) => {
            onFailure(error);
            return null;
          });
          over.add(message.runId);
          tell({
            type: "answered",
            runId: message.runId,
            messageId: message.id,
            answer: { outcome: text === null ? "failed" : "done", text: text ?? "" },
          });
        }
        through = message.sequence;
      }
      if (messages.length < MESSAGE_PAGE) return through;
    }
  }

  async #tellApprovals(tell: (news: VoiceBrainNews) => void): Promise<void> {
    for (const approval of await this.#options.waitingApprovals())
      tell({ type: "asks", ...approval });
  }
}
