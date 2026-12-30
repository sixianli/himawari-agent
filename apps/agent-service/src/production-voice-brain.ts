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
const LOOK_FOR_ANSWERS_MS = 1_000;

type ThreadPlace = Parameters<ThreadRepositoryPort["read"]>;
type RunId = Awaited<ReturnType<ThreadRepositoryPort["listRuns"]>>[number]["runId"];
type Records = Extract<ThreadExecutionStreamEvent, { type: "thread.execution_records" }>["payload"];

export interface ProductionVoiceBrainOptions {
  readonly ownerId: ThreadPlace[0];
  readonly agentId: ThreadPlace[1];
  readonly threadId: ThreadPlace[2];
  readonly thread: Pick<ProductionVoiceThread, "ask">;
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages" | "listRuns">;
  readonly wake: () => void;
  readonly readAloud?: (runId: string) => void;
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

function tellUnanswered(
  runId: string,
  status: string,
  over: Set<string>,
  tell: (news: VoiceBrainNews) => void,
): void {
  if (over.has(runId)) return;
  over.add(runId);
  tell({
    type: "answered",
    runId,
    messageId: null,
    answer: { outcome: status === "failed" ? "failed" : "stopped", text: "" },
  });
}

export class ProductionVoiceBrain implements VoiceBrainPort {
  readonly #options: ProductionVoiceBrainOptions;
  readonly #waitingFor = new Set<string>();
  #heardSoFar: Promise<void> = Promise.resolve();

  constructor(options: ProductionVoiceBrainOptions) {
    this.#options = options;
  }

  async ask(input: Parameters<VoiceBrainPort["ask"]>[0]): ReturnType<VoiceBrainPort["ask"]> {
    await this.#heardSoFar;
    const { messageId, runId } = await this.#options.thread.ask(input);
    this.#waitingFor.add(runId);
    this.#options.readAloud?.(runId);
    this.#options.wake();
    return { messageId, runId };
  }

  listen(listener: (news: VoiceBrainNews) => void): () => void {
    const stopped = new AbortController();
    void this.#listen(listener, stopped.signal);
    return () => stopped.abort();
  }

  async #listen(listener: (news: VoiceBrainNews) => void, signal: AbortSignal): Promise<void> {
    const { watch, onFailure } = this.#options;
    const over = new Set<string>();
    const tell = (news: VoiceBrainNews) => {
      if (!signal.aborted) listener(news);
    };
    const report = (error: unknown) => {
      if (!signal.aborted) onFailure(error);
    };
    let heardThrough: number | null = null;
    let looking: Promise<void> = Promise.resolve();
    const look = () => {
      looking = looking
        .then(async () => {
          heardThrough = await this.#tellSettled(heardThrough, over, tell);
        })
        .catch(report);
      return looking;
    };
    const again = async (milliseconds: number, work: () => Promise<void>) => {
      while (!signal.aborted) {
        await work().catch(report);
        await delay(milliseconds, undefined, { signal }).catch(() => undefined);
      }
    };
    this.#heardSoFar = look();
    const texts = new Map<string, { readonly partId: string; readonly soFar: string }>();
    await Promise.all([
      again(LOOK_FOR_ANSWERS_MS, async () => {
        if (this.#waitingFor.size > 0) await look();
      }),
      again(WATCH_AGAIN_MS, async () => {
        await look();
        for await (const event of watch(signal)) {
          if (event.type === "thread.execution_text") {
            const { runId, itemId: partId, offset, text } = event.payload;
            const before = texts.get(runId);
            if (text === "" && before && before.partId !== partId) continue;
            const read = before?.partId === partId ? before.soFar.slice(0, offset) : "";
            if (read.length < offset || over.has(runId)) continue;
            const soFar = `${read}${text}`;
            texts.set(runId, { partId, soFar });
            if (this.#waitingFor.has(runId)) tell({ type: "writing", runId, partId, soFar });
            continue;
          }
          if (event.type !== "thread.execution_records") continue;
          const { runId, runStatus } = event.payload;
          await look();
          if (mayWaitForOwner(event.payload)) await this.#tellApprovals(tell);
          if (over.has(runId)) continue;
          if (runStatus === "failed" || runStatus === "cancelled") {
            tellUnanswered(runId, runStatus, over, tell);
            continue;
          }
          const said = doing(event.payload);
          if (said) tell({ type: "doing", text: said });
        }
      }),
    ]);
  }

  async #tellSettled(
    after: number | null,
    over: Set<string>,
    tell: (news: VoiceBrainNews) => void,
  ): Promise<number> {
    const { ownerId, agentId, threadId, threads } = this.#options;
    if (after === null)
      return (await threads.read(ownerId, agentId, threadId))?.messageWatermark ?? 0;
    const asked = new Set(this.#waitingFor);
    const settled =
      asked.size === 0
        ? []
        : (
            await threads.listRuns(ownerId, agentId, threadId, {
              runIds: [...asked] as RunId[],
            })
          ).filter(
            ({ runId, status }) =>
              asked.has(runId) &&
              (status === "completed" || status === "failed" || status === "cancelled"),
          );
    const through = await this.#tellAnswers(after, over, tell);
    for (const { runId, status } of settled) {
      this.#waitingFor.delete(runId);
      if (status === "completed") tell({ type: "over", runId });
      else tellUnanswered(runId, status, over, tell);
    }
    return through;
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
