import {
  INBOX_LOOP_DEFAULTS,
  OWNER_INBOX_PRIORITY,
  OWNER_MESSAGE_INBOX_KIND,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import type { InboxSourceRegistry } from "./production-inbox.js";
import type { InboxDeliveryEvent, InboxDeliveryResult } from "./production-inbox-worker.js";
import type { ProductionOvertakenWords } from "./production-overtaken-words.js";
import type { ProductionOwnerSteering } from "./production-owner-steering.js";
import type { MeantFor, ProductionSaidWhileWorking } from "./production-said-while-working.js";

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
    | "listRuns"
    | "readCommittedMessagesByIds"
    | "foldOwnerRuns"
    | "unfoldOwnerRun"
    | "setRunAside"
    | "decideOwnerWords"
    | "passOnOwnerRun"
  >;
  readonly passOn?: (said: {
    readonly threadId: string;
    readonly runId: string;
  }) => Promise<boolean>;
  readonly steering?: Pick<
    ProductionOwnerSteering,
    "listening" | "deliver" | "offer" | "finishingAnswer"
  >;
  readonly whileWorking?: Pick<ProductionSaidWhileWorking, "meantFor">;
  readonly overtaken?: Pick<ProductionOvertakenWords, "urged"> | undefined;
  readonly waitMs?: number;
  readonly limit: () => number;
  readonly clock: { now(): string };
  readonly released?: (threadId: string) => void;
  readonly pollMs?: number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

interface OwnerSaid {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly saidAt: string;
  readonly signal: AbortSignal;
}

interface Placement {
  readonly runId: string;
  readonly outcome: "answered" | "steered" | "folded" | "cancelled" | "missing" | "passed_on";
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
      const [own] = await threads.listRuns(ownerId, agentId, threadId, {
        runIds: [runId as RunId],
      });
      if (!own || own.status !== "accepted") {
        placements.set(entry.id, {
          runId,
          outcome: own?.status === "completed" ? "folded" : "cancelled",
        });
        continue;
      }
      if (await this.#options.passOn?.({ threadId, runId })) {
        const now = this.#options.clock.now();
        await threads.passOnOwnerRun({ ownerId, agentId, runId, now });
        placements.set(entry.id, { runId, outcome: "passed_on" });
        continue;
      }
      if (target !== undefined && (await this.#fold(target, runId, false)).folded.length > 0) {
        placements.set(entry.id, { runId: target, outcome: "folded" });
        continue;
      }
      if (target === undefined) {
        const joined = await this.#place({
          threadId,
          runId,
          messageId: entry.sourceRef as MessageId,
          saidAt: entry.createdAt,
          signal: input.signal,
        });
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

  async #place(said: OwnerSaid): Promise<Placement | null> {
    const { threadId, runId, saidAt, signal } = said;
    const meant = await this.#options.whileWorking?.meantFor(said);
    if (!meant) return this.#join(threadId, runId, saidAt, signal);
    await this.#decide(said, meant);
    if (meant.meant === "not_sure") return this.#join(threadId, runId, saidAt, signal);
    if (
      meant.meant === "same_job" &&
      (await this.#options.overtaken?.urged({ threadId, runId, job: meant.job })) === "taken_back"
    )
      return { runId: meant.job, outcome: "cancelled" };
    if (meant.meant === "this_job") {
      const heard = await this.#cutIn(said, meant.job);
      if (heard === "heard") return { runId: meant.job, outcome: "steered" };
      await this.#decide(said, {
        job: meant.job,
        meant: heard === "job_done" ? "job_done" : "not_sure",
      });
    }
    return this.#join(threadId, runId, saidAt, signal, true);
  }

  async #cutIn(
    { threadId, runId, saidAt, signal }: OwnerSaid,
    job: RunId,
  ): Promise<"heard" | "job_done" | "not_listening"> {
    const { ownerId, agentId, threads } = this.#options;
    for (;;) {
      if (await this.#push(threadId, job, runId, true)) return "heard";
      const [working] = await threads.listRuns(ownerId, agentId, threadId, { runIds: [job] });
      const status = working?.status;
      if (status === "awaiting_approval") return "not_listening";
      if (status !== "running" && status !== "building_context") return "job_done";
      if (this.#waitedLongEnough(saidAt)) return "not_listening";
      await this.#pause(signal);
    }
  }

  #waitedLongEnough(saidAt: string): boolean {
    const { clock, waitMs = INBOX_LOOP_DEFAULTS.ownerWaitSeconds * 1000 } = this.#options;
    return Date.parse(clock.now()) - Date.parse(saidAt) >= waitMs;
  }

  async #decide({ messageId, saidAt }: OwnerSaid, { job, meant }: MeantFor): Promise<void> {
    const { ownerId, agentId, threads, clock } = this.#options;
    await threads.decideOwnerWords({
      ownerId,
      agentId,
      messageId,
      jobRunId: job,
      meant,
      saidAt,
      now: clock.now(),
    });
  }

  async #join(
    threadId: ThreadId,
    runId: RunId,
    saidAt: string,
    signal: AbortSignal,
    atOnce = false,
  ): Promise<Placement | null> {
    const { steering } = this.#options;
    const waitedLongEnough = () => atOnce || this.#waitedLongEnough(saidAt);
    for (;;) {
      const before = await this.#fold(undefined, runId, false);
      const head = before.runId;
      if (head === null || (!before.fromOwner && before.head === "closed")) return null;
      if (before.folded.length > 0) return { runId: head, outcome: "folded" };
      if (before.waitedForOwner || before.head === "closed" || before.head === "open")
        return (await this.#goAhead(threadId, runId, head)) ?? null;
      const offered =
        before.head === "running" && !atOnce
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
      if (before.head === "running" && !atOnce && steering?.listening(head))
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

  async #push(
    threadId: ThreadId,
    head: RunId,
    runId: RunId,
    cutsIn = false,
  ): Promise<Placement | undefined> {
    const { ownerId, agentId, threads, steering } = this.#options;
    if (cutsIn && !steering?.listening(head)) return undefined;
    const { folded } = await this.#fold(head, runId, true, cutsIn);
    if (folded.length === 0) return undefined;
    if (await steering?.deliver({ threadId, runId: head, folded, cutsIn }).catch(() => false))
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
    const [own] = await threads.listRuns(ownerId, agentId, threadId, { runIds: [runId] });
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

  #fold(head: string | undefined, runId: string, whileRunning: boolean, meantForIt = false) {
    return this.#options.threads.foldOwnerRuns({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      ...(head === undefined ? {} : { runId: head as RunId }),
      folded: [runId as RunId],
      limit: Math.max(0, this.#options.limit() - 1),
      now: this.#options.clock.now(),
      ...(whileRunning ? { whileRunning: true as const } : {}),
      ...(meantForIt ? { meantForIt: true as const } : {}),
    });
  }
}
