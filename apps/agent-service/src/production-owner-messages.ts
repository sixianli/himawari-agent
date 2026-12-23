import {
  OWNER_INBOX_PRIORITY,
  OWNER_MESSAGE_INBOX_KIND,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import type { InboxSourceRegistry } from "./production-inbox.js";
import type { InboxDeliveryEvent, InboxDeliveryResult } from "./production-inbox-worker.js";
import type { ProductionOwnerSteering } from "./production-owner-steering.js";

type Scope = Parameters<ThreadRepositoryPort["readFoldedOwnerMessages"]>[0];
type ThreadId = Parameters<ThreadRepositoryPort["listRuns"]>[2];
type RunId = Scope["runId"];
type MessageId = Parameters<
  ThreadRepositoryPort["readCommittedMessagesByIds"]
>[0]["messageIds"][number];

const POLL_MS = 50;

export function isOwnerMessageEvent(sourceKind: string): boolean {
  return sourceKind === OWNER_MESSAGE_INBOX_KIND;
}

export function registerOwnerMessageSource(registry: InboxSourceRegistry): void {
  registry.register({
    kind: OWNER_MESSAGE_INBOX_KIND,
    describe: "你的消息",
    label: { zh: "你在对话里说", en: "You said in the chat", ja: "チャットであなたが言った" },
    externalContent: false,
    fromOwner: true,
    priority: OWNER_INBOX_PRIORITY,
    contentInThread: true,
  });
}

export interface ProductionOwnerMessagesOptions {
  readonly ownerId: Scope["ownerId"];
  readonly agentId: Scope["agentId"];
  readonly threads: Pick<
    ThreadRepositoryPort,
    "listRuns" | "readCommittedMessagesByIds" | "foldOwnerRuns" | "unfoldOwnerRun"
  >;
  readonly steering?: Pick<ProductionOwnerSteering, "listening" | "deliver">;
  readonly limit: () => number;
  readonly clock: { now(): string };
  readonly released?: (threadId: string) => void;
  readonly pollMs?: number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

interface Placement {
  readonly runId: string;
  readonly outcome: "answered" | "steered" | "folded" | "cancelled" | "missing";
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}

export class ProductionOwnerMessages {
  readonly #options: ProductionOwnerMessagesOptions;

  constructor(options: ProductionOwnerMessagesOptions) {
    this.#options = options;
  }

  async deliver(input: {
    readonly threadId: string;
    readonly events: readonly InboxDeliveryEvent[];
    readonly signal: AbortSignal;
  }): Promise<InboxDeliveryResult> {
    const { ownerId, agentId, threads } = this.#options;
    const threadId = input.threadId as ThreadId;
    const messages = await threads.readCommittedMessagesByIds({
      ownerId,
      agentId,
      threadId,
      messageIds: input.events.map(({ entry }) => entry.sourceRef as MessageId),
    });
    const runOf = new Map(messages.map((message) => [message.id as string, message.runId]));
    const placements = new Map<string, Placement>();
    let target: string | undefined;
    for (const { entry } of input.events) {
      const runId = runOf.get(entry.sourceRef) ?? null;
      if (runId === null) {
        placements.set(entry.id, { runId: entry.sourceRef, outcome: "missing" });
        continue;
      }
      const runs = await threads.listRuns(ownerId, agentId, threadId);
      const own = runs.find((run) => run.runId === runId);
      if (!own || own.status !== "accepted") {
        placements.set(entry.id, {
          runId,
          outcome: own?.status === "completed" ? "folded" : "cancelled",
        });
        continue;
      }
      if (target !== undefined && (await this.#fold(target, runId, false)).folded.length > 0) {
        placements.set(entry.id, { runId: target, outcome: "folded" });
        continue;
      }
      if (target === undefined) {
        const joined = await this.#join(runId, input.signal);
        if (joined) {
          placements.set(entry.id, joined);
          continue;
        }
      }
      target = runId;
      placements.set(entry.id, { runId, outcome: "answered" });
    }
    this.#options.released?.(input.threadId);
    const first = [...placements.values()][0];
    return {
      status: "handled",
      outcome: first?.outcome ?? "answered",
      reasonCode: "owner_message",
      runId: first?.runId ?? null,
      each: Object.freeze(
        Object.fromEntries(
          [...placements].map(([entryId, placement]) => [entryId, Object.freeze({ ...placement })]),
        ),
      ),
    };
  }

  async #join(runId: RunId, signal: AbortSignal): Promise<Placement | null> {
    const { ownerId, agentId, threads } = this.#options;
    const sleep = this.#options.sleep ?? defaultSleep;
    for (;;) {
      const before = await this.#fold(undefined, runId, false);
      const head = before.runId;
      if (head === null) return null;
      if (before.folded.length > 0) return { runId: head, outcome: "folded" };
      if (before.head === "closed" || before.head === "open") return null;
      if (before.head === "running" && this.#options.steering?.listening(head)) {
        const during = await this.#fold(head, runId, true);
        if (during.folded.length > 0) {
          if (await this.#options.steering.deliver(head, during.folded).catch(() => false))
            return { runId: head, outcome: "steered" };
          for (const message of during.folded)
            await threads.unfoldOwnerRun({
              ownerId,
              agentId,
              runId: head,
              foldedRunId: message.runId,
            });
          return null;
        }
        if (during.head === "running") return null;
      }
      await sleep(this.#options.pollMs ?? POLL_MS, signal);
    }
  }

  #fold(head: string | undefined, runId: string, whileRunning: boolean) {
    return this.#options.threads.foldOwnerRuns({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      ...(head === undefined ? {} : { runId: head as RunId }),
      folded: [runId as RunId],
      limit: Math.max(0, this.#options.limit() - 1),
      now: this.#options.clock.now(),
      ...(whileRunning ? { whileRunning: true as const } : {}),
    });
  }
}
