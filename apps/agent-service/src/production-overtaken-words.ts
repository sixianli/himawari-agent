import {
  type CancelCoordinatedRunInput,
  type ClockPort,
  type RunLifecyclePort,
  type ThreadRepositoryPort,
  threadCommandFingerprint,
} from "@himawari-agent/application";
import type { LiveCalls } from "./live-calls.js";
import type { CancelRun } from "./production-waiting-cards.js";

type Scope = Parameters<ThreadRepositoryPort["readRunOwnerMessages"]>[0];
type ThreadId = Parameters<ThreadRepositoryPort["listRuns"]>[2];
type RunId = Scope["runId"];

export interface UrgedJob {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly job: RunId;
}

export interface ProductionOvertakenWordsOptions {
  readonly ownerId: Scope["ownerId"];
  readonly agentId: Scope["agentId"];
  readonly threads: Pick<
    ThreadRepositoryPort,
    "listRuns" | "listMessages" | "readRoundFacts" | "readCommittedMessagesByIds" | "markOwnerWords"
  >;
  readonly runs: Pick<RunLifecyclePort, "readRun">;
  readonly calls: Pick<LiveCalls, "urges" | "takeBack"> | undefined;
  readonly cancelRun: CancelRun;
  readonly clock: Pick<ClockPort, "now">;
  readonly onFailure: (error: unknown) => void;
}

type Said = Awaited<ReturnType<ThreadRepositoryPort["readCommittedMessagesByIds"]>>[number];

interface Urge {
  readonly runId: RunId;
  readonly said: Said;
}

const MESSAGES_READ = 100;

export class ProductionOvertakenWords {
  readonly #options: ProductionOvertakenWordsOptions;

  constructor(options: ProductionOvertakenWordsOptions) {
    this.#options = options;
  }

  async urged({ threadId, runId, job }: UrgedJob): Promise<"answers" | "taken_back"> {
    this.#options.calls?.urges(runId, job);
    const urges = await this.#urgesOf(threadId, job);
    for (const urge of urges) if (urge.runId !== runId) await this.#takeBack(urge);
    const own = urges.find((urge) => urge.runId === runId);
    return own && (await this.#toldAfter(job, own)) && (await this.#takeBack(own))
      ? "taken_back"
      : "answers";
  }

  async told(runId: string): Promise<void> {
    try {
      const run = (await this.#options.runs.readRun(runId as RunId))?.run;
      if (!run?.threadId) return;
      for (const urge of await this.#urgesOf(run.threadId, run.id))
        if (await this.#toldAfter(run.id, urge)) await this.#takeBack(urge);
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  async #urgesOf(threadId: ThreadId, job: RunId): Promise<readonly Urge[]> {
    const { ownerId, agentId, threads } = this.#options;
    const unfinished = await threads.listRuns(ownerId, agentId, threadId, { unfinished: true });
    const runIds = unfinished.map(({ runId }) => runId);
    if (runIds.length === 0) return [];
    const urges = (await threads.readRoundFacts({ ownerId, agentId, runIds })).flatMap(
      ({ runId, messageId, receipt }) =>
        messageId !== null && receipt?.meant === "same_job" && receipt.jobRunId === job
          ? [{ runId, messageId }]
          : [],
    );
    if (urges.length === 0) return [];
    const messages = await threads.readCommittedMessagesByIds({
      ownerId,
      agentId,
      threadId,
      messageIds: urges.map(({ messageId }) => messageId),
    });
    return urges.flatMap(({ runId, messageId }) => {
      const said = messages.find(({ id }) => id === messageId);
      return said ? [{ runId, said }] : [];
    });
  }

  async #toldAfter(job: RunId, { said }: Urge): Promise<boolean> {
    const { ownerId, agentId, threads, runs } = this.#options;
    const status = (await runs.readRun(job))?.run.status;
    if (status !== "completed") return status === "failed";
    for (let after = said.sequence; ; ) {
      const later = await threads.listMessages(
        ownerId,
        agentId,
        said.threadId,
        after,
        MESSAGES_READ,
      );
      if (later.some(({ role, runId, internal }) => role === "agent" && runId === job && !internal))
        return true;
      const last = later.at(-1);
      if (!last || later.length < MESSAGES_READ) return false;
      after = last.sequence;
    }
  }

  async #takeBack({ runId, said }: Urge): Promise<boolean> {
    const { ownerId, agentId, threads, calls, cancelRun, clock, onFailure } = this.#options;
    if (calls?.takeBack(runId) === false) return false;
    try {
      await threads.markOwnerWords({
        ownerId,
        agentId,
        messageIds: [said.id],
        now: clock.now(),
        as: "heard",
      });
      await cancelRun({
        runId,
        leavesNoWords: true,
        command: {
          idempotencyKey:
            `words-overtaken:${runId}` as CancelCoordinatedRunInput["command"]["idempotencyKey"],
          commandFingerprint: threadCommandFingerprint({ type: "words.overtaken", runId }),
          payloadRef: said.contentRef,
        },
      });
      return true;
    } catch (error) {
      onFailure(error);
      return false;
    }
  }
}
