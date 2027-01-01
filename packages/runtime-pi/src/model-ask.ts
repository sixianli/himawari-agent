import type {
  Api,
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { admitPiStream, piErrorEvent } from "./admitted-model-stream.js";
import { answeredWithin } from "./answered-within.js";
import type { AnswerInHand } from "./cuttable-stream.js";
import { resentOnceWhenCut, STAYED_SILENT } from "./dropped-model-line.js";
import { heldUntil } from "./held-answer.js";
import type { PiModelBinding, PiStreamFunction } from "./model-binding.js";
import {
  LINE_FAILURE_CODES,
  loggableModelFailure,
  modelFailureCode,
  modelRefusalOf,
  refusedForAnUnknownReason,
  stillUnavailable,
} from "./model-failures.js";
import {
  type AnsweringRoute,
  type AskedAnswer,
  fittedStreamOptions,
  fittedThinkingLevel,
  forwardThrough,
  hangsUpMessage,
  NEVER_SENT_AWAY,
  withFallbackOnRefusal,
} from "./model-fallback.js";
import type { PiRound } from "./pi-round.js";
import { type ModelRoute, quickerRoute, whenItReacts } from "./quicker-route.js";
import { unlessSentAway } from "./sent-away-answer.js";

interface AskedModel {
  readonly model: Model<Api>;
  readonly context: Context;
  readonly options: SimpleStreamOptions | undefined;
  readonly forward: PiStreamFunction;
  readonly inHand: AnswerInHand | null;
  readonly summarizing: boolean;
  readonly keepWarm: boolean;
  readonly inCall: boolean;
}

export class ModelAsk {
  private readonly round: PiRound;
  private readonly asked: AskedModel;

  constructor(round: PiRound, asked: AskedModel) {
    this.round = round;
    this.asked = asked;
  }

  async answer(): Promise<AssistantMessageEventStream> {
    const replacement = this.round.substitute;
    if (replacement !== undefined)
      return this.shownToPi(
        await this.admit(
          replacement,
          replacement.model,
          fittedStreamOptions(replacement.model, this.asked.options),
          forwardThrough(replacement),
        ),
      );
    const first = await this.firstAnswer();
    const { fallback } = this.round.choice;
    if (fallback === undefined || this.round.choice.startOn !== undefined)
      return this.shownToPi(first);
    const refusedOnce = (errorMessage: string | undefined) =>
      modelRefusalOf(errorMessage, this.round.lastModelResponse) !== null ||
      refusedForAnUnknownReason(errorMessage, this.round.lastModelResponse);
    return this.shownToPi(
      withFallbackOnRefusal(first, this.asked.model, refusedOnce, async () => {
        const refused = await fallback.unavailable(this.round.request.modelRef);
        const fallbackRef = fallback.fallbackRef();
        if (
          refused === undefined ||
          fallbackRef === undefined ||
          fallbackRef === this.round.request.modelRef ||
          (await stillUnavailable(fallback, fallbackRef))
        )
          return undefined;
        const target = await this.round.host.dependencies.models.resolve(fallbackRef);
        this.round.substitute = target;
        this.round.servingModelRef = fallbackRef;
        await this.round.enqueue(() =>
          this.round.emit({
            type: "runtime.model_substituted",
            runId: this.round.request.runId,
            chosenModelRef: this.round.choice.chosenModelRef,
            chosenModelName: this.round.choice.chosenModelName,
            modelRef: fallbackRef,
            modelName: target.model.name,
            provider: refused.provider,
            reason: refused.reason,
            httpStatus: refused.httpStatus,
            thinkingLevel: fittedThinkingLevel(target.model, this.round.request.thinkingLevel),
            occurredAt: this.round.host.now(),
          }),
        );
        return this.admit(
          target,
          target.model,
          fittedStreamOptions(target.model, this.asked.options),
          forwardThrough(target),
        );
      }),
    );
  }

  private cutMidway(errorMessage: string | undefined, signal: AbortSignal | undefined): boolean {
    if (signal?.aborted || (!this.round.workDone && this.round.startedAfresh)) return false;
    const code = modelFailureCode(errorMessage, this.round.lastModelResponse);
    if (code !== LINE_FAILURE_CODES.cut) return false;
    this.round.host.dependencies.onModelStreamResent?.(this.round.request, {
      code,
      message: loggableModelFailure(errorMessage),
    });
    return true;
  }

  private async admit(...sent: Parameters<ModelAsk["send"]>): Promise<AssistantMessageEventStream> {
    return resentOnceWhenCut(
      await this.send(...sent),
      (errorMessage) => this.cutMidway(errorMessage, sent[2]?.signal),
      () => this.send(sent[0], sent[1], sent[2], sent[3], sent[4]),
    );
  }

  private shownToPi(stream: AssistantMessageEventStream): AssistantMessageEventStream {
    const { inHand, model } = this.asked;
    const { recallOnItsWay } = this.round;
    if (!inHand) return stream;
    return inHand.follow(
      recallOnItsWay
        ? heldUntil({
            stream,
            settled: recallOnItsWay,
            stands: (blocks) => this.round.standsWith(inHand, blocks),
            failed: () => piErrorEvent(model, "Recall failed"),
          })
        : stream,
    );
  }

  async send(
    target: PiModelBinding,
    targetModel: Model<Api>,
    targetOptions: SimpleStreamOptions | undefined,
    targetForward: PiStreamFunction,
    route?: AnsweringRoute,
    already?: AskedAnswer,
  ): Promise<AssistantMessageEventStream> {
    const sentAt = this.round.host.now();
    if (route) route.response = undefined;
    if (!route?.isOther) this.round.lastModelResponse = undefined;
    const told = this.asked.summarizing ? [] : this.round.toldNext;
    const ordinal = ++this.round.streamOrdinal;
    if (already) {
      const heard = already.response();
      if (route) route.response = heard;
      if (!route?.isOther) this.round.lastModelResponse = heard;
      if (targetOptions?.signal?.aborted) already.leave();
      targetOptions?.signal?.addEventListener("abort", () => already.leave(), {
        once: true,
      });
    }
    const stream =
      already?.stream ??
      (await admitPiStream(
        {
          ...this.round.request,
          dataClassification: this.round.host.visibleOf(this.round.request),
        },
        target,
        this.round.host.dependencies.admission,
        targetModel,
        this.asked.context,
        targetOptions,
        ordinal,
        this.round.host.toolChangeSupport.forward(targetForward),
        this.round.host.dependencies.logicalSlot,
        this.round.host.dependencies.egress,
        this.round.host.dependencies.onModelAdmissionFailed,
        this.round.host.dependencies.usage,
        this.round.requestHead.bundle?.redactionRuleset,
        this.asked.summarizing ? "compaction" : "chat",
        (answeredRequest, response) => {
          if (route) route.response = response;
          if (!route?.isOther) this.round.lastModelResponse = response;
          this.round.host.dependencies.onModelResponse?.(answeredRequest, response);
        },
        () =>
          this.round.host.runsCancelledForGood.has(this.round.request.runId) ||
          this.asked.inHand?.hungUp === true ||
          route?.left.signal.aborted === true,
        "settle_estimate",
        this.round.toolLoadingOf,
      ));
    if (this.asked.inHand && !this.asked.inHand.hungUp) {
      if (!this.round.toldThePrompt)
        this.round.host.dependencies.tools.wordsHeard?.(this.round.request.runId, [], sentAt);
      this.round.toldThePrompt = true;
      this.round.toldNext = this.round.toldNext.filter((ref) => !told.includes(ref));
      if (told.length > 0)
        this.round.host.dependencies.tools.wordsHeard?.(this.round.request.runId, told, sentAt);
    }
    if (this.asked.keepWarm)
      void stream.result().then(
        (message) => {
          if (message.stopReason === "error" || message.stopReason === "aborted") return;
          this.round.keptRequest = {
            binding: target,
            context: this.asked.context,
            options: targetOptions,
            usage: message.usage,
            sentAt,
          };
        },
        () => undefined,
      );
    return stream;
  }

  private async otherBinding(): Promise<PiModelBinding | undefined> {
    const ref =
      this.round.choice.binding.descriptor &&
      this.round.timing.inTime?.otherRoute(this.round.choice.binding.descriptor.ref);
    if (ref === undefined || (await this.round.choice.fallback?.unavailable(ref)) !== undefined)
      return undefined;
    return this.round.host.dependencies.models.resolve(ref).catch(() => undefined);
  }

  private routeThrough(
    target: PiModelBinding,
    targetOptions: SimpleStreamOptions | undefined,
    targetForward: PiStreamFunction,
    isOther: boolean,
    already?: AskedAnswer,
  ): ModelRoute {
    const route: AnsweringRoute = { isOther, left: new AbortController() };
    const { signal, onResponse } = targetOptions ?? {};
    const heard: Parameters<NonNullable<SimpleStreamOptions["onResponse"]>>[] = [];
    return {
      answer: this.admit(
        target,
        target.model,
        {
          ...targetOptions,
          signal: signal ? AbortSignal.any([signal, route.left.signal]) : route.left.signal,
          ...(isOther && onResponse
            ? { onResponse: (...response) => void heard.push(response) }
            : {}),
        },
        targetForward,
        route,
        already,
      ),
      won: () => {
        this.round.lastModelResponse = route.response;
        for (const response of heard) void onResponse?.(...response);
      },
      lost: () => route.left.abort(),
    };
  }

  private async askInCall(
    already: AskedAnswer | undefined,
    left: AbortSignal,
  ): Promise<AssistantMessageEventStream> {
    const gaveUp = new AbortController();
    const signal = AbortSignal.any([
      ...(this.asked.options?.signal ? [this.asked.options.signal] : []),
      gaveUp.signal,
      left,
    ]);
    const fastRef =
      this.round.choice.binding.descriptor &&
      this.round.timing.inTime?.inCalls?.firstRoute(this.round.choice.binding.descriptor.ref);
    const target =
      already?.target ??
      (fastRef === undefined
        ? this.round.choice.binding
        : await this.round.host.dependencies.models
            .resolve(fastRef)
            .catch(() => this.round.choice.binding));
    const isChosen = target.descriptor?.ref === this.round.choice.binding.descriptor?.ref;
    const through = (asked: PiModelBinding, isOther: boolean, answered?: AskedAnswer): ModelRoute =>
      this.routeThrough(
        asked,
        { ...fittedStreamOptions(asked.model, this.asked.options), signal },
        asked === this.round.choice.binding ? this.asked.forward : forwardThrough(asked),
        isOther,
        answered,
      );
    const waited = already?.askedMsAgo ?? 0;
    const askedAt = performance.now() - waited;
    const askedRef = target.descriptor?.ref ?? "";
    const askAgainAfterMs = this.round.host.usualFirstReaction.askAgainAfterMs(
      askedRef,
      this.round.timing.callLimits,
    );
    const first = through(target, false, already);
    const silentFor = () => performance.now() - askedAt;
    return answeredWithin({
      stream: quickerRoute({
        first: {
          ...first,
          reacted: () => this.round.host.usualFirstReaction.heard(askedRef, silentFor()),
          lost: () => {
            if (silentFor() >= askAgainAfterMs)
              this.round.host.usualFirstReaction.heard(askedRef, silentFor());
            first.lost();
          },
        },
        other: () => {
          if (signal.aborted) return undefined;
          const ref = this.round.choice.binding.descriptor?.ref ?? "";
          if (isChosen) this.round.timing.inTime?.inCalls?.onAskedAgain?.(this.round.request, ref);
          else this.round.timing.inTime?.onOtherRouteAsked?.(this.round.request, ref);
          return through(this.round.choice.binding, true);
        },
        otherAfterMs: Math.max(0, askAgainAfterMs - waited),
        otherOnceFirstFails: true,
        failed: () => piErrorEvent(this.asked.model, "Model request failed"),
      }),
      withinMs: Math.max(0, this.round.timing.callLimits.noAnswerAfterMs - waited),
      leave: () => gaveUp.abort(),
      failed: () => piErrorEvent(this.asked.model, STAYED_SILENT),
    });
  }

  private async firstAnswer(): Promise<AssistantMessageEventStream> {
    const other =
      this.round.timing.inTime &&
      this.asked.inHand &&
      !this.asked.inCall &&
      !this.round.askedOtherRoute
        ? await this.otherBinding()
        : undefined;
    const already =
      this.asked.inHand &&
      (await this.round.host.askedAhead.take(this.round.request.runId, {
        modelRef: this.round.request.modelRef,
        context: this.asked.context,
        options: this.asked.options,
        redactionRuleset: this.round.requestHead.bundle?.redactionRuleset,
      }));
    const askedAt = performance.now() - ((already || undefined)?.askedMsAgo ?? 0);
    const chatReacted = () => {
      if (this.round.timing.inTime && this.round.substitute === undefined)
        this.round.host.usualFirstReaction.heard(
          this.round.choice.binding.descriptor?.ref ?? "",
          performance.now() - askedAt,
        );
    };
    const { inTime } = this.round.timing;
    return this.asked.inCall
      ? unlessSentAway({
          sentAway:
            this.round.host.dependencies.calls?.sentAway?.(this.round.request.runId) ??
            NEVER_SENT_AWAY,
          ask: async (left) =>
            resentOnceWhenCut(
              await this.askInCall(already ?? undefined, left),
              (errorMessage) => this.cutMidway(errorMessage, this.asked.options?.signal),
              () => this.askInCall(undefined, left),
            ),
          hangsUp: () => hangsUpMessage(this.asked.model),
        })
      : already
        ? whenItReacts(
            await this.admit(
              this.round.choice.binding,
              this.asked.model,
              this.asked.options,
              this.asked.forward,
              undefined,
              already,
            ),
            chatReacted,
          )
        : inTime && other
          ? quickerRoute({
              first: {
                ...this.routeThrough(
                  this.round.choice.binding,
                  this.asked.options,
                  this.asked.forward,
                  false,
                ),
                reacted: chatReacted,
              },
              other: () => {
                if (this.asked.options?.signal?.aborted || this.round.askedOtherRoute)
                  return undefined;
                this.round.askedOtherRoute = true;
                inTime.onOtherRouteAsked?.(this.round.request, other.descriptor?.ref ?? "");
                return this.routeThrough(
                  other,
                  fittedStreamOptions(other.model, this.asked.options),
                  forwardThrough(other),
                  true,
                );
              },
              otherAfterMs: this.round.timing.limits.otherRouteAfterMs,
              failed: () => piErrorEvent(this.asked.model, "Model request failed"),
            })
          : whenItReacts(
              await this.admit(
                this.round.choice.binding,
                this.asked.model,
                this.asked.options,
                this.asked.forward,
              ),
              chatReacted,
            );
  }
}
