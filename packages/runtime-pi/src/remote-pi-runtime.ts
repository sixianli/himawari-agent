import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  type AgentRuntimePort,
  type PayloadRef,
  type RuntimeCancelReason,
  type RuntimeEvent,
  type RuntimeHistoryReference,
  type RuntimeProjectionPort,
  type RuntimeRequest,
  type RuntimeSteerNote,
  storedClassification,
  toolResultOutcome,
} from "@himawari-agent/application/runtime-port";
import { redactMachineSecrets } from "@himawari-agent/sensitive-capture";
import { draftOf, withDraft } from "./interrupted-draft.js";
import type { ModelResponse } from "./model-binding.js";
import { loggableModelFailure, modelFailureCause, modelFailureCode } from "./model-failures.js";
import { historyRecovered } from "./pi-round-state.js";
import {
  type RemotePiEnding,
  type RemotePiMessage,
  RemotePiSession,
  type RemotePiStep,
  wordsIn,
} from "./remote-pi-session.js";
import {
  contentBoundaries,
  messageProgress,
  type RuntimeToolCallProgress,
  toolCallProgress,
} from "./tool-call-progress.js";

export interface RemotePiChunk {
  readonly bytes: Uint8Array;
  readonly alive: boolean;
}

export interface RemotePiPrompt {
  readonly id: string;
  readonly message: string;
  readonly images?: readonly { readonly mimeType: string; readonly data: string }[];
  readonly alsoCarries?: readonly string[];
}

export interface RemotePi {
  begin(prompt: RemotePiPrompt, signal: AbortSignal): Promise<void>;
  steer(prompt: RemotePiPrompt): Promise<void>;
  interrupt(id: string): Promise<void>;
  read(offset: number, signal: AbortSignal): Promise<RemotePiChunk>;
  stop(): Promise<void>;
  kill(): Promise<void>;
}

export interface RemotePiToolResult {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
  readonly result: unknown;
  readonly isError: boolean;
}

export interface RemotePiToolProgress extends RemotePiToolResult {
  readonly phase: "started" | "updated" | "ended";
}

export interface RemotePiContinuation {
  readonly version: "remote-pi.v1";
  readonly offset: number;
  readonly history: RuntimeHistoryReference | null;
}

export interface RemotePiRuntimeDependencies {
  readonly remote: (request: RuntimeRequest) => Promise<RemotePi>;
  readonly projection: Pick<
    RuntimeProjectionPort,
    | "resolveProjection"
    | "captureFinalAnswer"
    | "captureStoppedAnswer"
    | "captureHistory"
    | "historyMessageRef"
  >;
  readonly continuations: {
    save(request: RuntimeRequest, value: unknown): Promise<string>;
    load(request: RuntimeRequest, ref: string): Promise<unknown>;
  };
  readonly subscribeSteer?: (
    runId: RuntimeRequest["runId"],
    listener: (note: RuntimeSteerNote) => boolean,
  ) => () => void;
  readonly carriedNotes?: (runId: RuntimeRequest["runId"]) => Promise<readonly RuntimeSteerNote[]>;
  readonly wordsHeard?: (
    runId: RuntimeRequest["runId"],
    refs: readonly string[],
    at: string,
  ) => void;
  readonly wordsHeld?: (runId: RuntimeRequest["runId"], ref: string) => void;
  readonly onAssistantText?: (
    request: RuntimeRequest,
    update: { readonly timestamp: unknown; readonly text: string },
  ) => void;
  readonly onToolCallProgress?: (
    request: RuntimeRequest,
    progress: RuntimeToolCallProgress,
  ) => void;
  readonly onToolProgress?: (request: RuntimeRequest, progress: RemotePiToolProgress) => void;
  readonly onToolResult?: (request: RuntimeRequest, result: RemotePiToolResult) => Promise<void>;
  readonly onRunEvent?: (event: RuntimeEvent) => Promise<void>;
  readonly onFailure?: (request: RuntimeRequest, code: string, detail: string) => void;
  readonly lastModelResponse?: (request: RuntimeRequest) => ModelResponse | undefined;
  readonly now: () => string;
  readonly stopGraceMs: number;
  readonly pace?: RemotePiPace;
}

export interface RemotePiPace {
  readonly quietMs: number;
  readonly commandMs: number;
}

interface ActiveRun {
  readonly request: RuntimeRequest;
  readonly session: RemotePiSession;
  readonly reading: AbortController;
  remote?: RemotePi;
  cancelled?: RuntimeCancelReason;
  failure?: string;
  stopping?: Promise<void>;
  cut?: { readonly id: string; readonly notes: RuntimeSteerNote[] };
  readonly unheard: Map<string, string>;
  heardNext: { readonly refs: string[]; at: string } | undefined;
  caughtUp: boolean;
  toldThePrompt?: boolean;
}

type TurnId = Extract<RuntimeEvent, { readonly type: "runtime.turn_completed" }>["turnId"];

export const REMOTE_PI_TOOL_CAPABILITY_PREFIX = "project.pi.";
const HANDOVER_TOOL_CALL = "project-pi";
const LINE_FEED = 10;
const SECOND_MS = 1000;

function continuationOf(value: unknown): RemotePiContinuation {
  const saved = value as Partial<RemotePiContinuation> | null;
  if (saved?.version !== "remote-pi.v1" || !Number.isSafeInteger(saved.offset))
    throw new Error("RUNTIME_CONTINUATION_CONTEXT_CHANGED");
  return saved as RemotePiContinuation;
}

export class RemotePiRuntime implements AgentRuntimePort {
  readonly #dependencies: RemotePiRuntimeDependencies;
  readonly #active = new Map<RuntimeRequest["runId"], ActiveRun>();
  #handover = false;

  constructor(dependencies: RemotePiRuntimeDependencies) {
    this.#dependencies = dependencies;
  }

  pauseForHandover(): void {
    this.#handover = true;
    for (const active of this.#active.values()) active.reading.abort();
  }

  async cancel(runId: RuntimeRequest["runId"], reason: RuntimeCancelReason): Promise<void> {
    const active = this.#active.get(runId);
    if (!active) return;
    active.cancelled = reason;
    if (reason === "execution_interrupted" || !active.remote) active.reading.abort();
    else await this.#stop(active, active.remote);
  }

  async captureStoppedAnswer(runId: RuntimeRequest["runId"]): Promise<PayloadRef | null> {
    const active = this.#active.get(runId);
    const text = active?.session.shownText ?? "";
    const capture = this.#dependencies.projection.captureStoppedAnswer;
    if (!active || !capture || text.trim() === "") return null;
    return capture.call(this.#dependencies.projection, {
      runId,
      text: redactMachineSecrets(text),
      dataClassification: storedClassification(active.request.dataClassification),
    });
  }

  async *run(request: RuntimeRequest): AsyncIterable<RuntimeEvent> {
    for await (const event of this.#run(request)) {
      await this.#dependencies.onRunEvent?.(event);
      yield event;
    }
  }

  #stop(active: ActiveRun, remote: RemotePi): Promise<void> {
    active.stopping ??= (async () => {
      const force = setTimeout(() => {
        void remote
          .kill()
          .catch((error: unknown) =>
            this.#dependencies.onFailure?.(active.request, "PROJECT_PI_KILL_FAILED", String(error)),
          )
          .finally(() => active.reading.abort());
      }, this.#dependencies.stopGraceMs);
      active.reading.signal.addEventListener("abort", () => clearTimeout(force), { once: true });
      await remote.stop();
    })();
    return active.stopping;
  }

  async *#run(request: RuntimeRequest): AsyncGenerator<RuntimeEvent> {
    const active: ActiveRun = {
      request,
      session: new RemotePiSession(),
      reading: new AbortController(),
      unheard: new Map(),
      heardNext: undefined,
      caughtUp: false,
    };
    this.#active.set(request.runId, active);
    let unsubscribe: (() => void) | undefined;
    try {
      const projection = await this.#dependencies.projection.resolveProjection(request);
      const recovered = historyRecovered(request, projection, this.#dependencies.now());
      if (recovered) yield recovered;
      const resumed = request.continuationRef
        ? continuationOf(
            await this.#dependencies.continuations.load(request, request.continuationRef),
          )
        : undefined;
      const remote = await this.#dependencies.remote(request);
      active.remote = remote;
      const prompt: RemotePiPrompt = {
        id: request.runId,
        message: projection.prompt.content,
        ...(projection.prompt.images?.length ? { images: projection.prompt.images } : {}),
      };
      active.session.expect(prompt.id);
      await this.#unlessPaused(active, () => remote.begin(prompt, active.reading.signal));
      if (active.cancelled === "run_cancelled") await this.#stop(active, remote);
      unsubscribe = this.#dependencies.subscribeSteer?.(request.runId, (note) => {
        if (active.session.finished || active.cancelled || active.reading.signal.aborted)
          return false;
        this.#say(active, remote, note);
        return true;
      });
      for (const note of (await this.#dependencies.carriedNotes?.(request.runId)) ?? []) {
        if (active.unheard.has(note.ref)) continue;
        active.session.expect(note.ref);
        active.unheard.set(note.ref, note.modelContent);
        this.#send(active, remote, note);
      }
      const covered = projection.nativeHistory;
      yield* this.#follow(active, remote, {
        from: resumed?.offset ?? 0,
        history: resumed ? resumed.history : (covered?.reference ?? null),
        earlier: covered?.messages ?? [],
        coveredRunIds: covered?.coveredRunIds ?? [],
      });
    } catch (error) {
      if (active.cancelled) yield this.#cancelled(request);
      else {
        this.#dependencies.onFailure?.(request, "PROJECT_PI_RUNTIME_FAILED", String(error));
        yield this.#failed(request, "PROJECT_PI_RUNTIME_FAILED");
      }
    } finally {
      unsubscribe?.();
      active.reading.abort();
      await active.stopping?.catch(() => undefined);
      this.#active.delete(request.runId);
    }
  }

  #stillFor(session: RemotePiSession): number {
    const { pace } = this.#dependencies;
    if (!pace) return Infinity;
    if (!session.usingTools) return pace.quietMs;
    const own = Math.max(0, ...session.commandSeconds) * SECOND_MS;
    return own === 0 ? pace.commandMs : own + pace.quietMs;
  }

  #say(active: ActiveRun, remote: RemotePi, note: RuntimeSteerNote): void {
    const { session } = active;
    session.expect(note.ref);
    active.unheard.set(note.ref, note.modelContent);
    if (active.cut) {
      active.cut.notes.push(note);
      return;
    }
    if (note.cutsIn && active.caughtUp && session.answering) {
      const id = `cut:${note.ref}`;
      session.expect(id);
      active.cut = { id, notes: [note] };
      this.#reach(active, () => remote.interrupt(id));
      return;
    }
    if (note.cutsIn && session.usingTools)
      this.#dependencies.wordsHeld?.(active.request.runId, note.ref);
    this.#send(active, remote, note);
  }

  #afterTheCut(active: ActiveRun, remote: RemotePi): void {
    const notes = active.cut?.notes ?? [];
    delete active.cut;
    if (active.cancelled) return;
    const midway = active.session.stoppedMidway;
    const draft = midway && draftOf(midway, { wordsStay: false });
    const [first, ...others] = notes;
    if (!first) return;
    for (const { ref } of others) active.session.forget(ref);
    const images = notes.flatMap((note) => note.images ?? []);
    const together: RuntimeSteerNote = {
      ref: first.ref,
      modelContent: notes.map(({ modelContent }) => modelContent).join("\n\n"),
      ...(images.length > 0 ? { images } : {}),
    };
    this.#send(
      active,
      remote,
      withDraft(together, draft),
      others.map(({ ref }) => ref),
    );
  }

  #send(
    active: ActiveRun,
    remote: RemotePi,
    { ref, modelContent, images }: RuntimeSteerNote,
    alsoCarries: readonly string[] = [],
  ): void {
    this.#reach(active, () =>
      remote.steer({
        id: ref,
        message: modelContent,
        ...(images?.length ? { images } : {}),
        ...(alsoCarries.length > 0 ? { alsoCarries } : {}),
      }),
    );
  }

  #reach(active: ActiveRun, work: () => Promise<void>): void {
    void work().catch((error: unknown) => {
      active.failure = "PROJECT_PI_STEER_FAILED";
      this.#dependencies.onFailure?.(active.request, active.failure, String(error));
      active.reading.abort();
    });
  }

  #hear(active: ActiveRun, step: RemotePiStep, now: string): void {
    if (step.kind !== "message" || step.phase !== "started") return;
    if (step.message.role === "user") {
      const words = wordsIn(step.message);
      const refs = [...active.unheard].flatMap(([ref, said]) =>
        words.includes(said) ? [ref] : [],
      );
      for (const ref of refs) active.unheard.delete(ref);
      if (refs.length > 0)
        active.heardNext = { refs: [...(active.heardNext?.refs ?? []), ...refs], at: now };
    } else if (step.message.role === "assistant") {
      const { wordsHeard } = this.#dependencies;
      if (!active.toldThePrompt) wordsHeard?.(active.request.runId, [], now);
      active.toldThePrompt = true;
      const { heardNext } = active;
      if (heardNext) wordsHeard?.(active.request.runId, heardNext.refs, heardNext.at);
      active.heardNext = undefined;
    }
  }

  async #unlessPaused<T>(active: ActiveRun, work: () => Promise<T>): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      if (active.reading.signal.aborted) return undefined;
      throw error;
    }
  }

  async *#follow(
    active: ActiveRun,
    remote: RemotePi,
    start: {
      readonly from: number;
      readonly history: RuntimeHistoryReference | null;
      readonly earlier: readonly unknown[];
      readonly coveredRunIds: NonNullable<
        Parameters<NonNullable<RuntimeProjectionPort["captureHistory"]>>[0]["coveredRunIds"]
      >;
    },
  ): AsyncGenerator<RuntimeEvent> {
    const { request, session } = active;
    const decoder = new TextDecoder();
    const toolEndedAt = new Map<string, string>();
    let history = start.history;
    let assistantRef: PayloadRef | undefined;
    let offset = 0;
    let received = 0;
    let pending: Uint8Array[] = [];
    let heardAt = Date.parse(this.#dependencies.now());
    const record = async (message: RemotePiMessage): Promise<PayloadRef | undefined> => {
      const { captureHistory, historyMessageRef } = this.#dependencies.projection;
      if (!captureHistory) return undefined;
      history = await captureHistory.call(this.#dependencies.projection, {
        runId: request.runId,
        dataClassification: storedClassification(request.dataClassification),
        messages: [...start.earlier, ...session.messages],
        coveredRunIds: start.coveredRunIds,
        ...(history ? { base: history } : {}),
      });
      if (message.role !== "assistant" && message.role !== "toolResult") return undefined;
      return "segmentId" in history && history.length > 0
        ? historyMessageRef?.call(this.#dependencies.projection, history)
        : undefined;
    };
    for (;;) {
      if (active.reading.signal.aborted) {
        if (active.failure && !active.cancelled) {
          yield this.#failed(request, active.failure);
          return;
        }
        if (active.cancelled || !this.#handover) {
          yield this.#cancelled(request);
          return;
        }
        const value: RemotePiContinuation = {
          version: "remote-pi.v1",
          offset: Math.max(offset, start.from),
          history,
        };
        const continuationRef = await this.#dependencies.continuations.save(request, value);
        yield {
          type: "runtime.handover_paused",
          runId: request.runId,
          continuationRef: continuationRef as PayloadRef,
          toolCallId: HANDOVER_TOOL_CALL,
          occurredAt: this.#dependencies.now(),
        };
        return;
      }
      const chunk = await this.#unlessPaused(active, () =>
        remote.read(received, active.reading.signal),
      );
      if (!chunk) continue;
      received += chunk.bytes.length;
      const readAt = Date.parse(this.#dependencies.now());
      if (chunk.bytes.length > 0) heardAt = readAt;
      else if (!active.failure && readAt - heardAt >= this.#stillFor(session)) {
        active.failure = "PROJECT_PI_QUIET";
        this.#dependencies.onFailure?.(request, active.failure, `${readAt - heardAt} ms`);
        await this.#stop(active, remote);
      }
      let rest = chunk.bytes;
      for (let end = rest.indexOf(LINE_FEED); end >= 0; end = rest.indexOf(LINE_FEED)) {
        const line = Buffer.concat([...pending, rest.subarray(0, end)]);
        pending = [];
        rest = rest.subarray(end + 1);
        offset += line.length + 1;
        if (line.length === 0) continue;
        const fresh = offset > start.from;
        active.caughtUp ||= fresh;
        for (const step of session.accept(decoder.decode(line))) {
          if (step.kind === "replied") {
            if (step.id === active.cut?.id) this.#afterTheCut(active, remote);
            continue;
          }
          this.#hear(active, step, this.#dependencies.now());
          if (step.kind === "tool") {
            const called: RemotePiToolResult = {
              toolCallId: step.toolCallId,
              toolName: step.toolName,
              args: step.args,
              result: step.result,
              isError: step.isError === true,
            };
            this.#dependencies.onToolProgress?.(request, { ...called, phase: step.phase });
            if (step.phase === "ended") await this.#dependencies.onToolResult?.(request, called);
          }
          if (!fresh || (step.kind === "tool" && step.phase === "updated")) continue;
          const now = this.#dependencies.now();
          this.#show(request, step);
          if (step.kind === "message" && step.phase === "ended") {
            const ref = await record(step.message);
            if (step.message.role === "assistant") assistantRef = ref;
            yield this.#message(request, step, now, ref, toolEndedAt);
          } else if (step.kind === "message") {
            if (
              step.phase === "started" ||
              Object.hasOwn(contentBoundaries, step.update?.type ?? "")
            )
              yield this.#message(request, step, now, undefined, toolEndedAt);
          } else if (step.kind === "tool") {
            if (step.phase === "ended") toolEndedAt.set(step.toolCallId, now);
            yield this.#tool(request, step, now, assistantRef);
          } else if (step.kind === "turn") {
            yield step.phase === "started"
              ? {
                  type: "runtime.turn_started",
                  runId: request.runId,
                  turnIndex: step.index,
                  occurredAt: now,
                }
              : {
                  type: "runtime.turn_completed",
                  runId: request.runId,
                  turnId: `${request.runId}:turn:${step.index}` as TurnId,
                  occurredAt: now,
                };
          } else if (step.kind === "started") {
            yield {
              type: "runtime.model_started",
              runId: request.runId,
              modelRef: request.modelRef,
              thinkingLevel: request.thinkingLevel ?? "off",
              occurredAt: now,
            };
          }
        }
      }
      if (rest.length > 0) pending.push(rest);
      if (session.finished) {
        yield await this.#ended(active, session.ending());
        return;
      }
      if (!chunk.alive && chunk.bytes.length === 0 && !active.reading.signal.aborted) {
        yield active.cancelled
          ? this.#cancelled(request)
          : this.#failed(request, active.failure ?? "PROJECT_PI_EXITED");
        return;
      }
    }
  }

  async #ended(active: ActiveRun, ending: RemotePiEnding): Promise<RuntimeEvent> {
    const { request } = active;
    if (active.cancelled) return this.#cancelled(request);
    if (active.failure) return this.#failed(request, active.failure);
    if (ending.kind === "stopped") return this.#cancelled(request);
    if (ending.kind === "failed") {
      const code = modelFailureCode(
        ending.errorMessage,
        this.#dependencies.lastModelResponse?.(request),
      );
      this.#dependencies.onFailure?.(request, code, loggableModelFailure(ending.errorMessage));
      return this.#failed(request, code, modelFailureCause(ending.errorMessage));
    }
    if (ending.kind === "unfinished") return this.#failed(request, "PI_FINAL_ANSWER_INCOMPLETE");
    const contentRef = await this.#dependencies.projection.captureFinalAnswer({
      runId: request.runId,
      text: redactMachineSecrets(ending.text),
      dataClassification: storedClassification(request.dataClassification),
    });
    if (active.cancelled) return this.#cancelled(request);
    return {
      type: "runtime.completed",
      runId: request.runId,
      output: { kind: "assistant-answer", contentRef },
      occurredAt: this.#dependencies.now(),
    };
  }

  #show(request: RuntimeRequest, step: RemotePiStep): void {
    if (step.kind !== "message" || step.message.role !== "assistant" || step.phase === "started")
      return;
    const message = step.message as AssistantMessage;
    this.#dependencies.onAssistantText?.(request, {
      timestamp: message.timestamp,
      text: message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
    });
    this.#dependencies.onToolCallProgress?.(
      request,
      step.phase === "ended"
        ? { timestamp: message.timestamp, calls: [] }
        : toolCallProgress(message),
    );
  }

  #message(
    request: RuntimeRequest,
    step: Extract<RemotePiStep, { kind: "message" }>,
    now: string,
    payloadRef: PayloadRef | undefined,
    toolEndedAt: Map<string, string>,
  ): RuntimeEvent {
    const { message, phase } = step;
    const toolCallId = (message as { readonly toolCallId?: unknown }).toolCallId;
    const endedAt = typeof toolCallId === "string" ? toolEndedAt.get(toolCallId) : undefined;
    return {
      type: "runtime.message",
      runId: request.runId,
      phase,
      role: message.role,
      sequence: step.sequence,
      ...(phase !== "ended" && message.role === "assistant"
        ? { progress: messageProgress(message as AssistantMessage, step.update) }
        : {}),
      ...(payloadRef ? { payloadRef } : {}),
      ...(typeof toolCallId === "string" ? { toolCallId } : {}),
      ...(endedAt ? { toolEndedAt: endedAt } : {}),
      occurredAt: now,
    };
  }

  #tool(
    request: RuntimeRequest,
    step: Extract<RemotePiStep, { kind: "tool" }>,
    now: string,
    assistantRef: PayloadRef | undefined,
  ): RuntimeEvent {
    const tool = {
      runId: request.runId,
      capabilityRef: `${REMOTE_PI_TOOL_CAPABILITY_PREFIX}${step.toolName}`,
      toolCallId: step.toolCallId,
      toolName: step.toolName,
      occurredAt: now,
    };
    return step.phase === "started"
      ? {
          type: "runtime.tool_intent",
          ...tool,
          ...(assistantRef ? { payloadRef: assistantRef } : {}),
        }
      : {
          type: "runtime.tool_result",
          ...tool,
          outcome: toolResultOutcome({ result: step.result, isError: step.isError === true }),
        };
  }

  #cancelled(request: RuntimeRequest): RuntimeEvent {
    return {
      type: "runtime.cancelled",
      runId: request.runId,
      reasonCode: "PI_ABORTED",
      occurredAt: this.#dependencies.now(),
    };
  }

  #failed(
    request: RuntimeRequest,
    errorCode: string,
    cause: { readonly causeCode?: string } = {},
  ): RuntimeEvent {
    return {
      type: "runtime.failed",
      runId: request.runId,
      errorCode,
      ...cause,
      occurredAt: this.#dependencies.now(),
    };
  }
}
