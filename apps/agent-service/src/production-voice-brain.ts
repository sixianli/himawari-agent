import { setTimeout as delay } from "node:timers/promises";
import {
  type CallPicture,
  type CallView,
  type ClockPort,
  type ExecutionLiveFeed,
  isTerminalRunStatus,
  type RunLifecyclePort,
  type ThreadRepositoryPort,
  type VoiceBrainNews,
  type VoiceBrainPort,
  type VoiceHeardAloud,
  type VoiceSentence,
} from "@himawari-agent/application";
import type { RuntimeProjectionImage } from "@himawari-agent/application/runtime-port";
import type { ThreadExecutionStreamEvent } from "@himawari-agent/gateway-contracts";
import { type LiveCalls, pictureForModel } from "./live-calls.js";
import type { SentAwayPort } from "./production-sent-away.js";
import type { CallSentenceIds, ProductionVoiceThread } from "./production-voice-thread.js";

const MESSAGE_PAGE = 100;
const WATCH_AGAIN_MS = 1_000;
const LOOK_FOR_ANSWERS_MS = 1_000;

type ThreadPlace = Parameters<ThreadRepositoryPort["read"]>;
type Records = Extract<ThreadExecutionStreamEvent, { type: "thread.execution_records" }>["payload"];
type Approvals = Extract<VoiceBrainNews, { type: "asks" }>["approvals"];

export interface CallSentenceAhead {
  readonly threadId: ThreadPlace[2];
  readonly runId: CallSentenceIds["runId"];
  readonly messageId: string;
  readonly text: string;
  readonly aloud?: VoiceHeardAloud;
  readonly occurredAt: string;
  readonly livePicture?: RuntimeProjectionImage | undefined;
}

export interface AskAheadPort {
  begin(sentence: CallSentenceAhead): void;
  drop(): void;
}

export interface ProductionVoiceBrainOptions {
  readonly callId: string;
  readonly ownerId: ThreadPlace[0];
  readonly agentId: ThreadPlace[1];
  readonly threadId: ThreadPlace[2];
  readonly thread: Pick<ProductionVoiceThread, "idsOf" | "admit">;
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages">;
  readonly runs: Pick<RunLifecyclePort, "readRun">;
  readonly calls: LiveCalls;
  readonly view: CallView | null;
  readonly ahead: AskAheadPort | null;
  readonly sentAway: SentAwayPort;
  readonly clock: ClockPort;
  readonly wake: () => void;
  readonly readAloud?: (runId: string) => void;
  readonly live: Pick<ExecutionLiveFeed, "subscribe">;
  readonly watch: (signal: AbortSignal) => AsyncIterable<ThreadExecutionStreamEvent>;
  readonly readText: (contentRef: string) => Promise<string>;
  readonly waitingApprovals: () => Promise<Approvals>;
  readonly onFailure: (error: unknown) => void;
}

function doing({ records }: Records): string | null {
  const said = records.findLast(
    ({ kind, phase, activity }) => kind === "tool" && phase !== "failed" && activity.trim() !== "",
  );
  return said?.activity.trim() ?? null;
}

const GOING_ON: ReadonlySet<Records["records"][number]["phase"]> = new Set([
  "started",
  "updated",
  "waiting",
]);

export class ProductionVoiceBrain implements VoiceBrainPort {
  readonly #options: ProductionVoiceBrainOptions;
  readonly #waitingFor = new Map<string, CallSentenceAhead["runId"]>();
  readonly #started = new Set<string>();
  readonly #over = new Set<string>();
  readonly #spoken = new Set<string>();
  readonly #stepsOf = new Map<string, Set<string>>();
  #ahead:
    | (VoiceSentence & { readonly occurredAt: string; readonly picture: CallPicture | undefined })
    | null = null;
  #judging: (VoiceSentence & { readonly verdict: Promise<boolean>; stop(): void }) | null = null;
  #left: string | null = null;
  #tell: ((news: VoiceBrainNews) => void) | null = null;
  #admitting: Promise<unknown> = Promise.resolve();
  #heardSoFar: Promise<void> = Promise.resolve();

  constructor(options: ProductionVoiceBrainOptions) {
    this.#options = options;
  }

  askAhead(sentence: VoiceSentence): void {
    const { thread, threadId, ahead, clock } = this.#options;
    const occurredAt = clock.now();
    const picture = this.#shown();
    this.#ahead = { ...sentence, occurredAt, picture };
    const { runId, messageId } = thread.idsOf(sentence.turnId);
    this.#judge(sentence);
    ahead?.begin({
      threadId,
      runId,
      messageId,
      text: sentence.text,
      ...(sentence.aloud ? { aloud: sentence.aloud } : {}),
      occurredAt,
      livePicture: picture && pictureForModel(picture),
    });
  }

  dropAhead(): void {
    this.#judging?.stop();
    this.#judging = null;
    if (!this.#ahead) return;
    this.#ahead = null;
    this.#options.ahead?.drop();
  }

  ask({ turnId, text, aloud }: VoiceSentence): ReturnType<VoiceBrainPort["ask"]> {
    const { thread, clock, wake, readAloud } = this.#options;
    const ahead = this.#ahead;
    const shown = this.#shown();
    const same =
      ahead?.turnId === turnId &&
      ahead.text === text &&
      ahead.aloud === aloud &&
      (ahead.picture === undefined) === (shown === undefined);
    if (ahead && !same) this.dropAhead();
    this.#ahead = null;
    const occurredAt = same && ahead ? ahead.occurredAt : clock.now();
    const { runId, messageId } = thread.idsOf(turnId);
    const picture = same && ahead ? ahead.picture : shown;
    if (picture) this.#options.view?.goesWith(messageId, picture);
    this.#waitingFor.set(runId, runId);
    readAloud?.(runId);
    this.#leavesWhenSentAway(runId, { turnId, text });
    const kept = this.#admitting
      .then(() => this.#heardSoFar)
      .then(() => thread.admit({ sentenceId: turnId, text, occurredAt, aloud }));
    this.#admitting = kept.then(
      () => wake(),
      () => this.#waitingFor.delete(runId),
    );
    return { runId, kept };
  }

  speaks(runId: string): void {
    this.#spoken.add(runId);
  }

  leaves(runId: string): void {
    this.#left = runId;
    this.#options.calls.leftAfter(runId);
  }

  #judge(sentence: VoiceSentence) {
    this.#judging?.stop();
    const stopped = new AbortController();
    const { sentAway, threadId } = this.#options;
    const judging = {
      ...sentence,
      verdict: sentAway.judge({ threadId, text: sentence.text }, stopped.signal),
      stop: () => stopped.abort(),
    };
    this.#judging = judging;
    return judging;
  }

  #leavesWhenSentAway(runId: string, sentence: VoiceSentence): void {
    const tell = this.#tell;
    if (!tell) return;
    const ahead = this.#judging;
    const same = ahead?.turnId === sentence.turnId && ahead.text === sentence.text;
    const { verdict } = same ? ahead : this.#judge(sentence);
    this.#judging = null;
    const left = verdict.then((isSentAway) => {
      if (isSentAway) tell({ type: "sent_away", runId });
      return this.#left === runId;
    });
    this.#options.calls.judging(runId, left);
  }

  #shown(): CallPicture | undefined {
    return this.#options.view?.latest(1)[0];
  }

  listen(listener: (news: VoiceBrainNews) => void): () => void {
    const stopped = new AbortController();
    const { signal } = stopped;
    const tell = (news: VoiceBrainNews) => {
      if (!signal.aborted) listener(news);
    };
    this.#tell = tell;
    const closed = this.#options.calls.open({
      callId: this.#options.callId,
      threadId: this.#options.threadId,
      view: this.#options.view,
      stopLooking: () => tell({ type: "stops_looking" }),
      hangUp: (runId) => tell({ type: "hangs_up", runId }),
      tryingAgain: (runId) => tell({ type: "trying_again", runId }),
      urges: (runId, jobRunId) => tell({ type: "urges", runId, jobRunId }),
      takeBack: (runId) => {
        if (this.#spoken.has(runId)) return false;
        tell({ type: "takes_back", runId });
        return true;
      },
    });
    const quiet = this.#readWhatIsWritten(tell);
    void this.#listen(tell, signal);
    return () => {
      this.#tell = null;
      closed();
      quiet();
      stopped.abort();
    };
  }

  #readWhatIsWritten(tell: (news: VoiceBrainNews) => void): () => void {
    const { live, threadId } = this.#options;
    const texts = new Map<string, { readonly partId: string; readonly soFar: string }>();
    return live.subscribe((event) => {
      if ((event.kind !== "text" && event.kind !== "textOver") || event.threadId !== threadId)
        return;
      const { runId, itemId: partId } = event;
      if (!this.#waitingFor.has(runId) || this.#over.has(runId)) return;
      const before = texts.get(runId);
      if (event.kind === "textOver") {
        if (before?.partId === partId) tell({ type: "writing", runId, ...before, over: true });
        return;
      }
      const { offset, text } = event;
      if (text === "" && before && before.partId !== partId) return;
      const read = before?.partId === partId ? before.soFar.slice(0, offset) : "";
      if (read.length < offset) return;
      const soFar = `${read}${text}`;
      texts.set(runId, { partId, soFar });
      tell({ type: "writing", runId, partId, soFar, over: false });
    });
  }

  async #listen(tell: (news: VoiceBrainNews) => void, signal: AbortSignal): Promise<void> {
    const report = (error: unknown) => {
      if (!signal.aborted) this.#options.onFailure(error);
    };
    let heardThrough: number | null = null;
    let looking: Promise<void> = Promise.resolve();
    const look = () => {
      looking = looking
        .then(async () => {
          heardThrough = await this.#tellSettled(heardThrough, tell);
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
    await Promise.all([
      again(LOOK_FOR_ANSWERS_MS, async () => {
        if (this.#waitingFor.size > 0) await look();
      }),
      again(WATCH_AGAIN_MS, async () => {
        await look();
        await this.#watch(tell, look, signal);
      }),
    ]);
  }

  async #watch(
    tell: (news: VoiceBrainNews) => void,
    look: () => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    let asked = "[]";
    for await (const event of this.#options.watch(signal)) {
      if (event.type !== "thread.execution_records") continue;
      const { runId } = event.payload;
      const said = doing(event.payload);
      if (said && this.#waitingFor.has(runId)) tell({ type: "doing", runId, what: said });
      if (this.#waitingFor.has(runId)) this.#tellSteps(event.payload, tell);
      await look();
      const approvals = await this.#options.waitingApprovals();
      const waiting = JSON.stringify(approvals);
      if (waiting === asked) continue;
      asked = waiting;
      tell({ type: "asks", approvals });
    }
  }

  #tellSteps({ runId, records }: Records, tell: (news: VoiceBrainNews) => void): void {
    const steps = records.filter(({ kind }) => kind === "tool");
    if (steps.length === 0) return;
    const goingOn = this.#stepsOf.get(runId) ?? new Set();
    this.#stepsOf.set(runId, goingOn);
    for (const { itemId, phase } of steps)
      if (GOING_ON.has(phase)) goingOn.add(itemId);
      else goingOn.delete(itemId);
    tell({ type: "steps", runId, allOver: goingOn.size === 0 });
  }

  async #tellSettled(after: number | null, tell: (news: VoiceBrainNews) => void): Promise<number> {
    const { ownerId, agentId, threadId, threads, runs } = this.#options;
    if (after === null)
      return (await threads.read(ownerId, agentId, threadId))?.messageWatermark ?? 0;
    const stored = await Promise.all([...this.#waitingFor.values()].map((id) => runs.readRun(id)));
    const waitedFor = stored.flatMap((found) => (found ? [found.run] : []));
    const settled = waitedFor.filter(({ status }) => isTerminalRunStatus(status));
    const cancelled = new Set<string>(
      settled.filter(({ status }) => status === "cancelled").map(({ id }) => id),
    );
    const through = await this.#tellAnswers(after, cancelled, tell);
    for (const { id: runId, status } of waitedFor)
      if (status !== "accepted" && !this.#started.has(runId)) {
        this.#started.add(runId);
        tell({ type: "started", runId });
      }
    for (const { id: runId, status } of settled) {
      this.#waitingFor.delete(runId);
      if (status !== "failed" || this.#over.has(runId)) {
        this.#over.add(runId);
        tell({ type: "over", runId });
        continue;
      }
      this.#over.add(runId);
      tell({
        type: "answered",
        runId,
        messageId: null,
        answer: { outcome: "failed", text: "" },
      });
    }
    return through;
  }

  async #tellAnswers(
    after: number,
    cancelled: ReadonlySet<string>,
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
          this.#over.add(message.runId);
          tell({
            type: "answered",
            runId: message.runId,
            messageId: message.id,
            answer: cancelled.has(message.runId)
              ? { outcome: "stopped", text: "" }
              : { outcome: text === null ? "failed" : "done", text: text ?? "" },
          });
        }
        through = message.sequence;
      }
      if (messages.length < MESSAGE_PAGE) return through;
    }
  }
}
