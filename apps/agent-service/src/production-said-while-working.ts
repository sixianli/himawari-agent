import {
  askWhichJobIsMeant,
  type JudgmentPort,
  jobThatIsMeant,
  jobThatIsUrged,
  type OwnerWordsMeant,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import { ProductionThreadWords } from "./production-thread-words.js";

type Scope = Parameters<ThreadRepositoryPort["readRunOwnerMessages"]>[0];
type ThreadId = Parameters<ThreadRepositoryPort["listRuns"]>[2];
type RunId = Scope["runId"];
type MessageId = Parameters<
  ThreadRepositoryPort["readCommittedMessagesByIds"]
>[0]["messageIds"][number];
type Message = Awaited<ReturnType<ThreadRepositoryPort["readCommittedMessagesByIds"]>>[number];
type Run = Awaited<ReturnType<ThreadRepositoryPort["listRuns"]>>[number];

const IN_HAND: ReadonlySet<Run["status"]> = new Set([
  "building_context",
  "running",
  "awaiting_approval",
]);

export interface MeantFor {
  readonly job: RunId;
  readonly meant: OwnerWordsMeant;
}

export interface SaidWhileWorkingInput {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly signal: AbortSignal;
}

export interface ProductionSaidWhileWorkingOptions {
  readonly ownerId: Scope["ownerId"];
  readonly agentId: Scope["agentId"];
  readonly threads: Pick<
    ThreadRepositoryPort,
    | "listRuns"
    | "listMessages"
    | "readCommittedMessagesByIds"
    | "readRunOwnerMessages"
    | "readRoundFacts"
  >;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
  readonly judge: Pick<JudgmentPort, "judge" | "settings"> | undefined;
  readonly steps: (threadId: ThreadId, run: Run) => Promise<readonly string[]>;
  readonly onFailure: (error: unknown) => void;
}

export class ProductionSaidWhileWorking {
  readonly #options: ProductionSaidWhileWorkingOptions;
  readonly #words: ProductionThreadWords;

  constructor(options: ProductionSaidWhileWorkingOptions) {
    this.#options = options;
    this.#words = new ProductionThreadWords(options);
  }

  async meantFor(input: SaidWhileWorkingInput): Promise<MeantFor | null> {
    const jobs = await this.#jobsInHand(input);
    const latest = jobs.at(-1);
    if (!latest) return null;
    const notSure: MeantFor = { job: latest.runId, meant: "not_sure" };
    const { judge } = this.#options;
    const settings = judge?.settings("saidWhileWorking");
    if (!judge || !settings) return notSure;
    try {
      const said = await this.#message(input.threadId, input.messageId);
      const words = said && (await this.#words.text(said));
      if (!said || !words) return notSure;
      const inHand = await Promise.all(
        jobs.map(async (run, at) => ({
          id: `job_${at + 1}`,
          asked: await this.#asked(input.threadId, run.runId),
          steps: await this.#options.steps(input.threadId, run),
        })),
      );
      const answer = await askWhichJobIsMeant(
        judge,
        {
          before: await this.#words.before(input.threadId, said.sequence),
          said: words,
          jobs: inHand,
        },
        input.signal,
      );
      const named = (id: string | null) => jobs[inHand.findIndex((job) => job.id === id)];
      const changed = named(jobThatIsMeant(answer, settings.minConfidence));
      if (changed) return { job: changed.runId, meant: "this_job" };
      const urged = named(jobThatIsUrged(answer, settings.minConfidence));
      if (urged) return { job: urged.runId, meant: "same_job" };
      return answer.confidence >= settings.minConfidence
        ? { job: latest.runId, meant: "something_else" }
        : notSure;
    } catch (error) {
      input.signal.throwIfAborted();
      this.#options.onFailure(error);
      return notSure;
    }
  }

  async #jobsInHand({ threadId, runId }: SaidWhileWorkingInput): Promise<readonly Run[]> {
    const { ownerId, agentId, threads } = this.#options;
    const inHand = (
      await threads.listRuns(ownerId, agentId, threadId, { unfinished: true })
    ).filter((run) => run.runId !== runId && IN_HAND.has(run.status));
    if (inHand.length === 0) return [];
    const facts = await threads.readRoundFacts({
      ownerId,
      agentId,
      runIds: inHand.map((run) => run.runId),
    });
    const asked = new Set(
      facts.filter(({ messageId }) => messageId !== null).map((fact) => fact.runId),
    );
    return inHand.filter((run) => asked.has(run.runId));
  }

  async #asked(threadId: ThreadId, runId: RunId): Promise<string> {
    const { ownerId, agentId, threads } = this.#options;
    const said = await threads.readRunOwnerMessages({ ownerId, agentId, runId });
    const messages = await threads.readCommittedMessagesByIds({
      ownerId,
      agentId,
      threadId,
      messageIds: said.map(({ messageId }) => messageId),
    });
    const words: string[] = [];
    for (const message of messages.toSorted((one, other) => one.sequence - other.sequence)) {
      const text = await this.#words.text(message);
      if (text) words.push(text);
    }
    return words.join("\n");
  }

  async #message(threadId: ThreadId, messageId: MessageId): Promise<Message | undefined> {
    const { ownerId, agentId, threads } = this.#options;
    return (
      await threads.readCommittedMessagesByIds({
        ownerId,
        agentId,
        threadId,
        messageIds: [messageId],
      })
    )[0];
  }
}
