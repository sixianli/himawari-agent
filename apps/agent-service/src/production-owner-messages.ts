import {
  INBOX_LOOP_DEFAULTS,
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
    "listRuns" | "readCommittedMessagesByIds" | "foldOwnerRuns" | "unfoldOwnerRun" | "setRunAside"
  >;
  readonly steering?: Pick<
    ProductionOwnerSteering,
    "listening" | "deliver" | "offer" | "finishingAnswer"
  >;
  readonly waitMs?: number;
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
        const joined = await this.#join(threadId, runId, entry.createdAt, input.signal);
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

  async #join(
    threadId: ThreadId,
    runId: RunId,
    saidAt: string,
    signal: AbortSignal,
  ): Promise<Placement | null> {
    const { clock, steering } = this.#options;
    const waitMs = this.#options.waitMs ?? INBOX_LOOP_DEFAULTS.ownerWaitSeconds * 1000;
    const waitedLongEnough = () => Date.parse(clock.now()) - Date.parse(saidAt) >= waitMs;
    for (;;) {
      const before = await this.#fold(undefined, runId, false);
      const head = before.runId;
      if (head === null || (!before.fromOwner && before.head === "closed")) return null;
      if (before.folded.length > 0) return { runId: head, outcome: "folded" };
      if (before.waitedForOwner || before.head === "closed" || before.head === "open")
        return (await this.#goAhead(threadId, runId, head)) ?? null;
      const offered =
        before.head === "running"
          ? steering?.offer({
              threadId,
              runId: head,
              fold: async () => (await this.#fold(head, runId, true)).folded,
            })
          : undefined;
      if (offered) {
        while (offered.state === "waiting" || offered.state === "taking") {
          if (waitedLongEnough() && !steering?.finishingAnswer(head) && offered.withdraw())
            return (await this.#goAhead(threadId, runId, head)) ?? null;
          await this.#pause(signal, () => offered.withdraw());
        }
        if (offered.state === "taken") return { runId: head, outcome: "steered" };
        if (offered.state === "refused")
          return (await this.#goAhead(threadId, runId, head)) ?? null;
        continue;
      }
      if (before.head === "running" && steering?.listening(head))
        return (
          (await this.#push(threadId, head, runId)) ??
          (await this.#goAhead(threadId, runId, head)) ??
          null
        );
      const ahead = waitedLongEnough() ? await this.#goAhead(threadId, runId, head) : undefined;
      if (ahead !== undefined) return ahead;
      await this.#pause(signal);
    }
  }

  async #push(threadId: ThreadId, head: RunId, runId: RunId): Promise<Placement | undefined> {
    const { ownerId, agentId, threads, steering } = this.#options;
    const { folded } = await this.#fold(head, runId, true);
    if (folded.length === 0) return undefined;
    if (await steering?.deliver({ threadId, runId: head, folded }).catch(() => false))
      return { runId: head, outcome: "steered" };
    for (const message of folded)
      await threads.unfoldOwnerRun({ ownerId, agentId, runId: head, foldedRunId: message.runId });
    return undefined;
  }

  async #goAhead(
    threadId: ThreadId,
    runId: RunId,
    head: RunId,
  ): Promise<Placement | null | undefined> {
    const { ownerId, agentId, threads, clock } = this.#options;
    const own = (await threads.listRuns(ownerId, agentId, threadId)).find(
      (run) => run.runId === runId,
    );
    if (own?.status !== "accepted")
      return { runId, outcome: own?.status === "completed" ? "folded" : "cancelled" };
    const madeWay = await threads.setRunAside({
      ownerId,
      agentId,
      runId: head,
      reason: "owner_message",
      now: clock.now(),
    });
    return madeWay ? null : undefined;
  }

  async #pause(signal: AbortSignal, stopped?: () => void): Promise<void> {
    try {
      await (this.#options.sleep ?? defaultSleep)(this.#options.pollMs ?? POLL_MS, signal);
    } catch (error) {
      stopped?.();
      throw error;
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
