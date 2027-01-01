import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type Context,
  createAssistantMessageEventStream,
  type Model,
  normalizeContext,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { clampMaxTokensToContext } from "@earendil-works/pi-ai/api/simple-options";
import { estimateContextTokens, estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  type ModelEgress,
  ModelEgressRefusedError,
  type ModelInvocationAdmissionResolver,
  type ModelInvocationPermit,
  type ModelInvocationPricing,
  type ModelInvocationUsage,
  type ModelToolLoading,
  type RuntimeRequest,
} from "@himawari-agent/application/runtime-port";
import { type CacheFieldObservation, observeCacheFields } from "./cache-usage-observation.js";
import { STREAM_FAILED, STREAM_WITHOUT_ENDING } from "./dropped-model-line.js";
import { restoreModelStream, withPlaceholderLegend } from "./egress-context.js";
import type { ModelResponse, PiModelBinding, PiStreamFunction } from "./model-binding.js";
import { PI_CONTEXT_WINDOW_EXHAUSTED } from "./model-failures.js";
import type { PiAgentRuntimeAdapterDependencies } from "./pi-runtime-dependencies.js";
import {
  answeredPricing,
  observeAnsweringModel,
  observeProviderAcceptance,
  observeProviderResponses,
  type ProviderAcceptance,
} from "./provider-response-observation.js";
import { observeRequestShape } from "./request-shape-observation.js";

function sameExecutionLeaseClaim(
  left: RuntimeRequest["executionLease"],
  right: RuntimeRequest["executionLease"],
): boolean {
  return (
    left.executionLeaseId === right.executionLeaseId &&
    left.expectedLeaseRevision === right.expectedLeaseRevision &&
    left.authorityLeaseId === right.authorityLeaseId &&
    left.authorityFencingToken === right.authorityFencingToken &&
    left.deploymentId === right.deploymentId &&
    left.authorityEpoch === right.authorityEpoch &&
    left.fencingToken === right.fencingToken &&
    left.consumerId === right.consumerId
  );
}

export const MIN_CONTEXT_ANSWER_TOKENS = 512;

const MODEL_REQUEST_MAX_RETRIES = 2;

const MODEL_REQUEST_MAX_RETRY_DELAY_MS = 10_000;

type ReportedUsage = Omit<ModelInvocationUsage, "answeredPricing">;

function safePiUsage(message: AssistantMessage): ReportedUsage | undefined {
  const usage = message.usage;
  const inputTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  const outputTokens = usage.output;
  if (
    !Number.isSafeInteger(inputTokens) ||
    inputTokens < 0 ||
    !Number.isSafeInteger(outputTokens) ||
    outputTokens < 0 ||
    !Number.isSafeInteger(usage.input) ||
    usage.input < 0 ||
    !Number.isSafeInteger(usage.cacheRead) ||
    usage.cacheRead < 0 ||
    !Number.isSafeInteger(usage.cacheWrite) ||
    usage.cacheWrite < 0
  ) {
    return undefined;
  }
  return Object.freeze({
    inputTokens,
    outputTokens,
    cacheReadTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
  });
}

function estimatedCallUsage(
  transcript: TranscriptContext,
  partial: AssistantMessage | undefined,
  pricing: ModelInvocationPricing | null,
): ModelInvocationUsage {
  return Object.freeze({
    inputTokens: estimateContextTokens(transcript).tokens,
    outputTokens: partial === undefined ? 0 : estimateMessageTokens(partial),
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    answeredPricing: pricing,
  });
}

export function piErrorEvent(
  model: Model<Api>,
  errorMessage: string,
): Extract<AssistantMessageEvent, { readonly type: "error" }> {
  const error: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage,
    timestamp: Date.now(),
  };
  return { type: "error", reason: "error", error };
}

function admissionFailure(error: unknown): {
  readonly code: string;
  readonly reason: string | null;
} {
  const code =
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Z][A-Z0-9_]{0,127}$/.test(error.code)
      ? error.code
      : error instanceof Error && /^[A-Z][A-Z0-9_]{0,127}$/.test(error.message)
        ? error.message
        : "MODEL_ADMISSION_UNEXPECTED";
  const reason =
    code.startsWith("PORT_") && error instanceof Error ? error.message.slice(0, 160) : null;
  return { code, reason };
}

export function failedPiStream(
  model: Model<Api>,
  errorMessage: string,
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  stream.push(piErrorEvent(model, errorMessage));
  return stream;
}

export function unansweredMessage(model: Model<Api>): AssistantMessage {
  const { errorMessage: _errorMessage, ...message } = piErrorEvent(model, "").error;
  return { ...message, content: [] };
}

function deferredPiStream(
  model: Model<Api>,
  start: () => Promise<AssistantMessageEventStream>,
): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  void (async () => {
    try {
      for await (const event of await start()) output.push(event);
    } catch {
      output.push(piErrorEvent(model, "Model request failed"));
    } finally {
      output.end();
    }
  })().catch(() => undefined);
  return output;
}

export function governedModelRuntime(
  target: ModelRuntime,
  govern: (
    model: Model<Api>,
    context: TranscriptContext,
    options: SimpleStreamOptions | undefined,
    forward: PiStreamFunction,
  ) => Promise<AssistantMessageEventStream>,
): ModelRuntime {
  const forward: PiStreamFunction = (model, context, options) =>
    target.streamSimple(model, context, options);
  return new Proxy(target, {
    get(runtime, property) {
      if (property === "streamSimple")
        return (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) =>
          deferredPiStream(model, () => govern(model, context, options, forward));
      const value = Reflect.get(runtime, property, runtime);
      return typeof value === "function" ? value.bind(runtime) : value;
    },
  });
}

type BrokenCalls = "settle_estimate" | "leave_unknown";

function relayAdmittedPiStream(
  stream: AssistantMessageEventStream,
  permit: ModelInvocationPermit,
  model: Model<Api>,
  signal: AbortSignal | undefined,
  recordUsage: (
    usage: ReportedUsage,
    cacheReported: boolean,
    firstChunkAt: string | undefined,
  ) => Promise<void>,
  cacheFields: Pick<CacheFieldObservation, "reported" | "writeTiers">,
  transcript: TranscriptContext,
  runCancelled: () => boolean,
  rejectedBeforeOutput: ProviderAcceptance["rejectedBeforeOutput"],
  brokenCalls: BrokenCalls,
  pricingOfAnswer: () => ModelInvocationPricing | null,
): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  let accounted = false;
  let partial: AssistantMessage | undefined;
  let firstChunkAt: string | undefined;
  const settleEstimate = async (): Promise<boolean> => {
    try {
      await permit.settle(estimatedCallUsage(transcript, partial, pricingOfAnswer()));
      accounted = true;
      return true;
    } catch {
      return false;
    }
  };
  const markUnknown = async (
    reasonCode: "provider_unresolved" | "transport_unresolved" | "cancel_unresolved",
  ): Promise<boolean> => {
    if (accounted) return true;
    if (
      reasonCode === "cancel_unresolved" &&
      signal?.aborted &&
      runCancelled() &&
      (await settleEstimate())
    )
      return true;
    const rejection = reasonCode === "cancel_unresolved" ? undefined : rejectedBeforeOutput();
    if (rejection !== undefined) {
      try {
        await permit.settleRejected(rejection);
        accounted = true;
        return true;
      } catch {}
    }
    if (
      reasonCode !== "cancel_unresolved" &&
      brokenCalls === "settle_estimate" &&
      (await settleEstimate())
    )
      return true;
    try {
      await permit.markUnknown(reasonCode);
      accounted = true;
      return true;
    } catch {
      return false;
    }
  };
  void (async () => {
    try {
      for await (const event of stream) {
        if ("partial" in event) partial = event.partial;
        if (firstChunkAt === undefined && event.type !== "start")
          firstChunkAt = new Date().toISOString();
        if (event.type === "done") {
          let usage = safePiUsage(event.message);
          if (usage !== undefined) {
            const oneHourTokens = (await cacheFields.writeTiers())?.oneHourTokens ?? 0;
            if (oneHourTokens > 0)
              usage = {
                ...usage,
                cacheWriteOneHourTokens: Math.min(oneHourTokens, usage.cacheWriteTokens),
              };
          }
          if (usage === undefined) {
            const accountedUnknown = await markUnknown("provider_unresolved");
            output.push(
              piErrorEvent(
                model,
                accountedUnknown
                  ? "Model provider usage is unavailable"
                  : "Model budget accounting is unavailable",
              ),
            );
          } else {
            try {
              await permit.settle({ ...usage, answeredPricing: pricingOfAnswer() });
              accounted = true;
              await recordUsage(usage, await cacheFields.reported(), firstChunkAt);
              output.push(event);
            } catch {
              const accountedUnknown = await markUnknown("transport_unresolved");
              output.push(
                piErrorEvent(
                  model,
                  accountedUnknown
                    ? "Model budget settlement failed"
                    : "Model budget accounting is unavailable",
                ),
              );
            }
          }
          return;
        }
        if (event.type === "error") {
          partial = event.error;
          const accountedUnknown = await markUnknown(
            signal?.aborted ? "cancel_unresolved" : "provider_unresolved",
          );
          output.push(
            accountedUnknown
              ? event
              : piErrorEvent(model, "Model budget accounting is unavailable"),
          );
          return;
        }
        output.push(event);
      }
      const accountedUnknown = await markUnknown(
        signal?.aborted ? "cancel_unresolved" : "transport_unresolved",
      );
      output.push(
        piErrorEvent(
          model,
          accountedUnknown ? STREAM_WITHOUT_ENDING : "Model budget accounting is unavailable",
        ),
      );
    } catch {
      const accountedUnknown = await markUnknown(
        signal?.aborted ? "cancel_unresolved" : "transport_unresolved",
      );
      output.push(
        accountedUnknown
          ? piErrorEvent(model, STREAM_FAILED)
          : piErrorEvent(model, "Model budget accounting is unavailable"),
      );
    } finally {
      output.end();
    }
  })().catch(() => undefined);
  return output;
}

export type AdmittedRequest = Pick<
  RuntimeRequest,
  "ownerId" | "agentId" | "runId" | "executionLease" | "threadId" | "dataClassification"
>;

export async function admitPiStream<R extends AdmittedRequest>(
  request: R,
  binding: PiModelBinding,
  resolver: ModelInvocationAdmissionResolver | undefined,
  model: Model<Api>,
  context: Context,
  options: SimpleStreamOptions | undefined,
  ordinal: number,
  original: PiStreamFunction,
  logicalSlotFor: (request: R, ordinal: number) => string,
  egress: ModelEgress,
  onAdmissionFailed:
    | ((request: R, failure: { readonly code: string; readonly reason: string | null }) => void)
    | undefined,
  usageRecording: PiAgentRuntimeAdapterDependencies["usage"],
  redactionRuleset: number | undefined,
  usagePurpose: "chat" | "compaction" | "cache-keepalive",
  onResponse: ((request: R, response: ModelResponse) => void) | undefined,
  runCancelled: () => boolean,
  brokenCalls: BrokenCalls,
  toolLoadingOf: (messages: readonly { readonly role: string }[]) => ModelToolLoading | undefined,
): Promise<AssistantMessageEventStream> {
  let permit: ModelInvocationPermit | undefined;
  let started = false;
  let releaseAttempted = false;
  let reservationReleased = false;
  let acceptance: ProviderAcceptance | undefined;
  let settleBroken: (() => Promise<void>) | undefined;
  const releaseBeforeStart = async (): Promise<boolean> => {
    if (started || permit === undefined) return true;
    if (releaseAttempted) return reservationReleased;
    releaseAttempted = true;
    try {
      await permit.releaseReserved();
      reservationReleased = true;
    } catch {
      await permit.markUnknown("transport_unresolved").catch(() => undefined);
    }
    return reservationReleased;
  };
  try {
    const desiredMaxTokens = options?.maxTokens ?? model.maxTokens;
    const transcript = normalizeContext(withPlaceholderLegend(context));
    if (
      clampMaxTokensToContext(model, transcript, desiredMaxTokens) <
      Math.min(desiredMaxTokens, MIN_CONTEXT_ANSWER_TOKENS)
    )
      return failedPiStream(model, PI_CONTEXT_WINDOW_EXHAUSTED);
    const gate = await resolver?.({
      ownerId: request.ownerId,
      agentId: request.agentId,
      runId: request.runId,
      executionLease: request.executionLease,
    });
    if (
      !gate ||
      gate.context.ownerId !== request.ownerId ||
      gate.context.agentId !== request.agentId ||
      gate.context.runId !== request.runId ||
      !Object.isFrozen(request.executionLease) ||
      !Object.isFrozen(gate.context.executionLease) ||
      !sameExecutionLeaseClaim(gate.context.executionLease, request.executionLease) ||
      binding.descriptor === undefined ||
      binding.admissionCost === undefined ||
      (binding.descriptor.secretRequirement !== null && binding.resolveSecret === undefined)
    ) {
      return failedPiStream(model, "Model invocation admission is unavailable");
    }
    if (model !== binding.model) {
      return failedPiStream(model, "Model invocation binding mismatch");
    }
    const logicalSlot = logicalSlotFor(request, ordinal);
    if (typeof logicalSlot !== "string" || logicalSlot.trim().length === 0) {
      return failedPiStream(model, "Model invocation logical slot is unavailable");
    }
    const admission = await gate.begin({
      modelRef: binding.descriptor.ref,
      provider: binding.descriptor.provider,
      model: binding.descriptor.model,
      modelVersion: binding.descriptor.version,
      dataClassification: request.dataClassification,
      logicalSlot,
      source: "agent-stream",
      ordinal,
      estimatedCostMicros: binding.admissionCost.estimatedCostMicros,
      pricing: binding.admissionCost.pricing,
    });
    if (admission.disposition !== "fresh") {
      return failedPiStream(
        model,
        admission.disposition === "replay"
          ? "Model invocation reconciliation is required"
          : "Model invocation admission was blocked",
      );
    }
    permit = admission.permit;
    const descriptor = binding.descriptor;
    await permit.assertActive();
    if (options?.signal?.aborted) {
      const released = await releaseBeforeStart();
      return failedPiStream(
        model,
        released ? "Model invocation was cancelled" : "Model budget accounting is unavailable",
      );
    }
    const withoutAmbientApiKey: SimpleStreamOptions = { ...options };
    delete withoutAmbientApiKey.apiKey;
    const exchange = egress.exchange({
      ownerId: request.ownerId,
      agentId: request.agentId,
      threadId: request.threadId,
      source: "chat",
      purpose: usagePurpose === "cache-keepalive" ? "cache-keepalive" : "chat",
      ...(redactionRuleset === undefined ? {} : { redactionRuleset }),
    });
    const requestShape = observeRequestShape(options?.fetch ?? globalThis.fetch);
    acceptance = observeProviderAcceptance(
      exchange.wrapFetch(requestShape.fetch),
      (error) => error instanceof ModelEgressRefusedError,
    );
    const cacheFields = observeCacheFields(
      observeProviderResponses(
        acceptance.fetch,
        onResponse === undefined
          ? undefined
          : (response) => onResponse(request, { ...response, modelRef: descriptor.ref }),
      ),
    );
    const answering = observeAnsweringModel(cacheFields.fetch);
    const pricingOfAnswer = () => answeredPricing(binding, answering.answeredBy());
    withoutAmbientApiKey.fetch = answering.fetch;
    const secret = binding.resolveSecret ? await binding.resolveSecret() : undefined;
    await permit.assertActive();
    if (options?.signal?.aborted) {
      const released = await releaseBeforeStart();
      return failedPiStream(
        model,
        released ? "Model invocation was cancelled" : "Model budget accounting is unavailable",
      );
    }
    await permit.markStarted();
    started = true;
    const startedCall = permit;
    if (brokenCalls === "settle_estimate")
      settleBroken = () =>
        startedCall.settle(estimatedCallUsage(transcript, undefined, pricingOfAnswer()));
    if (options?.signal?.aborted) {
      if (runCancelled())
        await permit.settle({
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          answeredPricing: null,
        });
      else await permit.markUnknown("cancel_unresolved");
      return failedPiStream(model, "Model invocation was cancelled");
    }
    const stream = restoreModelStream(
      await original(model, transcript, {
        ...withoutAmbientApiKey,
        ...(secret === undefined ? {} : { apiKey: secret }),
        maxRetries: usagePurpose === "cache-keepalive" ? 0 : MODEL_REQUEST_MAX_RETRIES,
        maxRetryDelayMs: MODEL_REQUEST_MAX_RETRY_DELAY_MS,
      }),
      exchange,
    );
    const invocationId = admission.identity.invocationId;
    const recordUsage = async (
      usage: ReportedUsage,
      cacheReported: boolean,
      firstChunkAt: string | undefined,
    ): Promise<void> => {
      if (usageRecording === undefined) return;
      const shape = requestShape.latest();
      const parts = requestShape.latestParts();
      const texts = requestShape.latestTexts();
      const toolLoading = toolLoadingOf(transcript.messages);
      const occurredAt = new Date().toISOString();
      const tiers = cacheReported ? await cacheFields.writeTiers() : undefined;
      try {
        await usageRecording.store.record({
          ownerId: request.ownerId,
          agentId: request.agentId,
          runId: request.runId,
          invocationId,
          purpose: usagePurpose,
          source: "agent-stream",
          provider: model.provider,
          model: model.id,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: cacheReported ? usage.cacheReadTokens : 0,
          cacheWriteTokens: cacheReported ? usage.cacheWriteTokens : 0,
          cacheReported,
          ...(tiers === undefined ? {} : { cacheWriteTiers: tiers }),
          occurredAt,
          ...(shape === undefined ? {} : { requestShape: shape }),
          ...(parts === undefined ? {} : { requestParts: parts }),
          ...(toolLoading === undefined ? {} : { toolLoading }),
          ...(firstChunkAt === undefined ? {} : { firstChunkAt }),
        });
      } catch (error) {
        usageRecording.onFailure(error);
        return;
      }
      if (usageRecording.texts !== undefined && texts !== undefined)
        void usageRecording.texts
          .keep({
            ownerId: request.ownerId,
            agentId: request.agentId,
            seenAt: occurredAt,
            texts,
          })
          .catch(usageRecording.onFailure);
    };
    return relayAdmittedPiStream(
      stream,
      permit,
      model,
      options?.signal,
      recordUsage,
      cacheFields,
      transcript,
      runCancelled,
      acceptance.rejectedBeforeOutput,
      brokenCalls,
      pricingOfAnswer,
    );
  } catch (error) {
    onAdmissionFailed?.(request, admissionFailure(error));
    if (started && permit !== undefined) {
      const startedPermit = permit;
      const rejection = options?.signal?.aborted ? undefined : acceptance?.rejectedBeforeOutput();
      const account =
        rejection !== undefined
          ? () => startedPermit.settleRejected(rejection)
          : options?.signal?.aborted
            ? undefined
            : settleBroken;
      const leaveUnknown = () => startedPermit.markUnknown("transport_unresolved");
      await (account ? account().catch(leaveUnknown) : leaveUnknown()).catch(() => undefined);
    } else {
      const released = await releaseBeforeStart();
      if (!released) return failedPiStream(model, "Model budget accounting is unavailable");
    }
    return failedPiStream(model, "Model invocation admission failed");
  }
}
