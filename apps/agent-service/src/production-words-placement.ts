import { createHash } from "node:crypto";
import {
  ApplicationPortError,
  type CancelCoordinatedRunInput,
  type ClockPort,
  PORT_ERROR_CODES,
  type RunModelSelection,
  type ThreadCommandService,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import type { ProductionOwnerSteering } from "./production-owner-steering.js";

type Admission = Parameters<ThreadCommandService["admitOwnerMessage"]>[0];
type RunId = NonNullable<Admission["retryOf"]>;
type MessageId = NonNullable<Admission["messageId"]>;
type Run = Awaited<ReturnType<ThreadRepositoryPort["listRuns"]>>[number];

const STANDS_APART: ReadonlySet<string | undefined> = new Set([
  "something_else",
  "same_job",
  "not_sure",
]);
const FINISHED: ReadonlySet<Run["status"]> = new Set(["completed", "failed", "cancelled"]);

export interface PlaceWordsInput {
  readonly threadId: Admission["threadId"];
  readonly messageId: MessageId;
  readonly jobRunId: RunId | null;
  readonly sessionId: Admission["sessionId"];
  readonly resultRef: Admission["resultRef"];
}

export interface ProductionWordsPlacementOptions {
  readonly ownerId: Admission["ownerId"];
  readonly agentId: Admission["agentId"];
  readonly threads: Pick<
    ThreadRepositoryPort,
    | "read"
    | "listRuns"
    | "readCommittedMessagesByIds"
    | "readRetryableQuestion"
    | "readRoundFacts"
    | "moveOwnerWords"
    | "carryOwnerWords"
    | "setRunAside"
  >;
  readonly commands: Pick<ThreadCommandService, "admitOwnerMessage">;
  readonly steering?: Pick<ProductionOwnerSteering, "passOn" | "takeBack">;
  readonly cancelRun?: (
    input: Pick<CancelCoordinatedRunInput, "runId" | "command">,
  ) => Promise<void>;
  readonly modelSelection: () => Promise<RunModelSelection | null>;
  readonly wakeRuns: () => void;
  readonly clock: Pick<ClockPort, "now">;
}

export class ProductionWordsPlacement {
  readonly #options: ProductionWordsPlacementOptions;

  constructor(options: ProductionWordsPlacementOptions) {
    this.#options = options;
  }

  async place(input: PlaceWordsInput): Promise<{ readonly changed: boolean }> {
    const { ownerId, agentId, threads, clock } = this.#options;
    const { threadId, messageId, jobRunId } = input;
    const said = (
      await threads.readCommittedMessagesByIds({
        ownerId,
        agentId,
        threadId,
        messageIds: [messageId],
      })
    )[0];
    if (said?.role !== "owner" || !said.runId) throw notFound("WORDS_NOT_FOUND");
    const own = await this.#latestRound(threadId, said.runId as RunId);
    const receipt = (await threads.readRoundFacts({ ownerId, agentId, runIds: [own] }))[0]?.receipt;
    const about = jobRunId ?? receipt?.jobRunId;
    if (!about || about === own) throw notFound("WORDS_NOT_PLACEABLE");
    const apart = STANDS_APART.has(receipt?.meant);
    if (jobRunId === null ? apart : receipt?.jobRunId === jobRunId && !apart)
      return { changed: false };
    const runs = await threads.listRuns(ownerId, agentId, threadId, {
      runIds: [about as RunId, own],
    });
    const job = runs.find((run) => run.runId === about);
    if (!job) throw notFound("WORDS_JOB_NOT_FOUND");
    const ownGoing = !FINISHED.has(runs.find((run) => run.runId === own)?.status ?? "completed");
    const jobGoing = !FINISHED.has(job.status);
    const move = (meant: "this_job" | "job_done" | "something_else") =>
      threads.moveOwnerWords({
        ownerId,
        agentId,
        messageId,
        jobRunId: about,
        meant,
        saidAt: clock.now(),
        now: clock.now(),
      });
    if (jobRunId !== null && ownGoing) await this.#stop(own, input);
    if (jobGoing)
      await threads.setRunAside({
        ownerId,
        agentId,
        runId: about,
        reason: "owner_message",
        now: clock.now(),
      });
    const meant = jobRunId === null ? "something_else" : jobGoing ? "this_job" : "job_done";
    const { takenFrom } = await move(meant);
    if (takenFrom) await this.#options.steering?.takeBack(takenFrom, messageId);
    if (meant === "this_job") {
      const carried = await threads.carryOwnerWords({
        ownerId,
        agentId,
        fromRunId: own,
        runId: about,
        now: clock.now(),
      });
      if (carried.state === "carried") {
        await this.#options.steering?.passOn(about, carried.words);
        return { changed: true };
      }
      await move("job_done");
    }
    if (jobRunId !== null || !ownGoing)
      await this.#answerAgain(own, input, meant === "something_else" ? "own" : "job_done", about);
    return { changed: true };
  }

  async #latestRound(threadId: PlaceWordsInput["threadId"], first: RunId): Promise<RunId> {
    const { ownerId, agentId, threads } = this.#options;
    let runId = first;
    for (;;) {
      const question = await threads.readRetryableQuestion({
        ownerId,
        agentId,
        threadId,
        runId,
        moved: true,
      });
      if (!question?.retriedByRunId) return runId;
      runId = question.retriedByRunId;
    }
  }

  async #stop(runId: RunId, { resultRef, messageId, jobRunId }: PlaceWordsInput): Promise<void> {
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([runId, messageId, jobRunId]))
      .digest("hex");
    await this.#options.cancelRun?.({
      runId,
      command: {
        idempotencyKey:
          `words-placed:${fingerprint}` as CancelCoordinatedRunInput["command"]["idempotencyKey"],
        commandFingerprint: fingerprint,
        payloadRef: resultRef,
      },
    });
  }

  async #answerAgain(
    runId: RunId,
    { threadId, sessionId, resultRef }: PlaceWordsInput,
    to: "own" | "job_done",
    aboutRunId: RunId,
  ): Promise<void> {
    const { ownerId, agentId, threads, commands, clock } = this.#options;
    const thread = await threads.read(ownerId, agentId, threadId);
    const question = await threads.readRetryableQuestion({
      ownerId,
      agentId,
      threadId,
      runId,
      moved: true,
    });
    if (!thread || !question) throw notFound("WORDS_NOT_PLACEABLE");
    const modelSelection = await this.#options.modelSelection();
    await commands.admitOwnerMessage({
      ownerId,
      agentId,
      threadId,
      expectedThreadRevision: thread.revision,
      sessionId,
      idempotencyKey: `words-placed:${runId}`,
      contentRef: question.contentRef,
      sourceProofRef: question.sourceProofRef,
      dataClassification: question.dataClassification,
      resultRef,
      occurredAt: clock.now(),
      ...(modelSelection ? { modelSelection } : {}),
      internal: true,
      visibleAnswer: true,
      retryOf: runId,
      moved: { to, aboutRunId },
    });
    this.#options.wakeRuns();
  }
}

function notFound(code: string): ApplicationPortError {
  return new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, code);
}
