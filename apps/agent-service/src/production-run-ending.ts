import {
  isModelVisible,
  type RunAccount,
  type RunEndingContext,
  RunEndingJudgment,
  RunEndingReviewer,
  type RunEndingStorePort,
  type RunEndingTalk,
  type RunEndingWait,
  type RunExecutionSource,
  type RunExecutionSourcePort,
  type RunStep,
  type RuntimeRequest,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import { looksLikeCredential } from "./production-memory-classification.js";
import {
  type OwnerWordsDependencies,
  ownerWordsDependencies,
  type ProductionOwnerIntentOptions,
  startingMessage,
  withinBytes,
} from "./production-owner-intent.js";
import type { ProductionSubthreads, SubthreadTask } from "./production-subthreads.js";

type RunId = RuntimeRequest["runId"];
type ThreadId = NonNullable<RuntimeRequest["threadId"]>;
type OwnerMessage = Awaited<
  ReturnType<OwnerWordsDependencies["threads"]["readCommittedMessagesByIds"]>
>[number];

const EARLIER_MESSAGES = 6;
const MAXIMUM_WORDS_BYTES = 6_000;
const REPORTED_RUNS = 5;

export interface RunEndingContextOptions {
  readonly words: OwnerWordsDependencies;
  readonly source: Pick<RunExecutionSourcePort, "read">;
  readonly inboxRuns: Pick<InboxRunRegistry, "get">;
  readonly subthreads: Pick<ProductionSubthreads, "taskOf" | "tasksReportedIn" | "waitingFor">;
  readonly threads: Pick<ThreadRepositoryPort, "listRoundsInBackground" | "listRuns" | "readMain">;
  readonly account: (runId: RunId) => Promise<Pick<RunAccount, "steps">>;
  readonly reminders: () => Promise<readonly { readonly text: string }[]>;
  readonly commands: (threadId: string) => readonly RunEndingWait[];
  readonly recoveries: (threadId: string) => Promise<readonly RunEndingWait[]>;
}

export class ProductionRunEndingContext {
  readonly #options: RunEndingContextOptions;

  constructor(options: RunEndingContextOptions) {
    this.#options = options;
  }

  async read(runId: RunId): Promise<RunEndingContext | undefined> {
    const source = await this.#options.source.read(runId);
    if (!source?.threadId) return undefined;
    const threadId = source.threadId as ThreadId;
    const asked = await this.#asked(source, threadId);
    return asked && asked.ask.length > 0
      ? { ...asked, waiting: await this.#waiting(threadId, runId) }
      : undefined;
  }

  async #asked(
    source: RunExecutionSource,
    threadId: ThreadId,
  ): Promise<Omit<RunEndingContext, "waiting"> | undefined> {
    const task = await this.#options.subthreads.taskOf(threadId);
    if (task) return task.handedOver ? undefined : this.#assigned(source, task);
    const inbox = this.#options.inboxRuns.get(source.runId);
    if (inbox) {
      const reported = (await this.#options.subthreads.tasksReportedIn(inbox.events)).filter(
        ({ startedBy }) => startedBy === "owner",
      );
      return {
        before: [],
        ask: reported.map(({ brief }) => clipped(brief)),
        earlierSteps: await this.#stepsOf(reported),
      };
    }
    return this.#spoken(source, threadId);
  }

  async #assigned(
    source: RunExecutionSource,
    { brief }: SubthreadTask,
  ): Promise<Omit<RunEndingContext, "waiting">> {
    const message = await this.#text(source.payloadRef);
    const repeated = message === undefined || message.includes(brief);
    return {
      before: [],
      ask: repeated ? [clipped(message ?? brief)] : [clipped(brief), clipped(message)],
      earlierSteps: [],
    };
  }

  async #spoken(
    source: RunExecutionSource,
    threadId: ThreadId,
  ): Promise<Omit<RunEndingContext, "waiting"> | undefined> {
    const { ownerId, agentId, threads } = this.#options.words;
    const current = await startingMessage(this.#options.words, source);
    if (!current || (current.internal === true && !source.retryOf)) return undefined;
    const asked = await this.#heard(source.runId, threadId);
    const own = new Set(asked.map(({ id }) => id));
    const first = asked[0]?.sequence ?? current.sequence;
    const window = await threads.listMessages(
      ownerId,
      agentId,
      threadId,
      Math.max(0, first - 1 - EARLIER_MESSAGES * 2),
      EARLIER_MESSAGES * 2,
    );
    const earlier = window
      .filter(
        (message) =>
          message.sequence < first &&
          !own.has(message.id) &&
          message.status === "committed" &&
          message.internal !== true,
      )
      .slice(-EARLIER_MESSAGES);
    const before: RunEndingTalk[] = [];
    for (const message of earlier) {
      const text = await this.#visible(message);
      if (text) before.push({ from: message.role === "owner" ? "user" : "himawari", text });
    }
    return {
      before,
      ask: await this.#wordsOf(asked),
      earlierSteps: [],
      ...(source.viaCall ? { spokenInCall: true as const } : {}),
    };
  }

  async #heard(runId: RunId, threadId: ThreadId): Promise<readonly OwnerMessage[]> {
    const { ownerId, agentId, threads } = this.#options.words;
    const said = await threads.readRunOwnerMessages({ ownerId, agentId, runId });
    if (said.length === 0) return [];
    const heard = await threads.readCommittedMessagesByIds({
      ownerId,
      agentId,
      threadId,
      messageIds: said.map(({ messageId }) => messageId),
    });
    return heard.toSorted((left, right) => left.sequence - right.sequence);
  }

  async #wordsOf(messages: readonly OwnerMessage[]): Promise<readonly string[]> {
    const words: string[] = [];
    for (const message of messages) {
      const text = await this.#visible(message);
      if (text) words.push(text);
    }
    return words;
  }

  async #jobs(threadId: ThreadId, own: RunId): Promise<readonly RunEndingWait[]> {
    const { ownerId, agentId } = this.#options.words;
    const jobs: RunEndingWait[] = [];
    for (const { runId } of await this.#options.threads.listRoundsInBackground(
      ownerId,
      agentId,
      threadId,
    )) {
      if (runId === own) continue;
      const words = await this.#wordsOf(await this.#heard(runId, threadId));
      if (words.length > 0) jobs.push({ kind: "job", title: words.join("\n") });
    }
    return jobs;
  }

  async #stepsOf(tasks: readonly SubthreadTask[]): Promise<readonly RunStep[]> {
    const { ownerId, agentId } = this.#options.words;
    const steps: RunStep[] = [];
    for (const { threadId } of tasks) {
      const runs = await this.#options.threads.listRuns(ownerId, agentId, threadId as ThreadId);
      for (const { runId } of runs.slice(-REPORTED_RUNS))
        steps.push(...(await this.#options.account(runId)).steps);
    }
    return steps;
  }

  async #waiting(threadId: ThreadId, own: RunId): Promise<readonly RunEndingWait[]> {
    const { ownerId, agentId } = this.#options.words;
    const main = await this.#options.threads.readMain(ownerId, agentId);
    const reminders = main === threadId ? await this.#options.reminders() : [];
    return [
      ...reminders.map(({ text }) => ({ kind: "reminder" as const, title: text })),
      ...(await this.#options.subthreads.waitingFor(threadId)),
      ...(await this.#jobs(threadId, own)),
      ...this.#options.commands(threadId),
      ...(await this.#options.recoveries(threadId)),
    ].map(({ kind, title }) => ({ kind, title: clipped(title) }));
  }

  async #visible({
    contentRef,
    dataClassification,
  }: {
    readonly contentRef: string;
    readonly dataClassification: string;
  }): Promise<string | undefined> {
    if (!isModelVisible(dataClassification)) return undefined;
    const text = await this.#text(contentRef);
    return text && !looksLikeCredential(text) ? clipped(text) : undefined;
  }

  async #text(ref: string): Promise<string | undefined> {
    return (await this.#options.words.readText(ref).catch(() => undefined))?.trim();
  }
}

function clipped(text: string): string {
  return withinBytes(text, MAXIMUM_WORDS_BYTES);
}

export function productionRunEndings(
  options: Pick<
    ProductionOwnerIntentOptions,
    "configuration" | "judge" | "threads" | "payloads" | "protector"
  > &
    Omit<RunEndingContextOptions, "words" | "threads"> & {
      readonly runs: RunEndingContextOptions["threads"];
      readonly store: RunEndingStorePort;
      readonly now: () => string;
      readonly onFailure: (error: unknown) => void;
    },
): RunEndingReviewer | undefined {
  const { judge } = options;
  const ending = judge?.settings("runEnding");
  const proof = judge?.settings("runProof");
  if (!judge || !ending || !proof) return undefined;
  const context = new ProductionRunEndingContext({
    ...options,
    threads: options.runs,
    words: ownerWordsDependencies(options),
  });
  return new RunEndingReviewer({
    settings: {
      endingMinConfidence: ending.minConfidence,
      proofMinConfidence: proof.minConfidence,
      goOn: options.configuration.runPolicy?.runEndings?.goOn === true,
    },
    check: new RunEndingJudgment(judge),
    context: ({ runId }) => context.read(runId),
    store: options.store,
    now: options.now,
    onFailure: options.onFailure,
  });
}
