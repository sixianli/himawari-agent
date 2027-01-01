// biome-ignore-all lint/complexity/useLiteralKeys: provider metadata is parsed as an untrusted record
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  FetchFunction,
  Model,
  ModelThinkingLevel,
} from "@earendil-works/pi-ai";
import {
  type ClockPort,
  type DataClassification,
  type ModelDescriptor,
  type ModelEgress,
  type ModelEgressContext,
  ModelEgressRefusedError,
  type ModelInvocationEvent,
  type ModelInvocationPricing,
  type ModelInvocationRequest,
  type PayloadProtectionRequest,
  type PayloadProtectorPort,
  type PayloadStorePort,
} from "@himawari-agent/application/runtime-port";
import { observeCacheFields } from "./cache-usage-observation.js";
import { backgroundModelContext } from "./egress-context.js";
import { answererHeaders } from "./model-gateway.js";
import { leastThinkingLevel } from "./model-presentation.js";
import type { ModelResponse, PiModelBindingPort } from "./pi-runtime-adapter.js";
import {
  answeredPricing,
  readProviderResponse,
  servedModelFromHeaders,
} from "./provider-response-observation.js";

export interface PiModelPayloadBoundary {
  readText(payloadRef: string): Promise<string>;
  writeText(input: {
    readonly invocationId: string;
    readonly sequence: number;
    readonly dataClassification: DataClassification;
    readonly content: string;
    readonly occurredAt: string;
  }): Promise<string>;
}

export interface ProtectedPiModelPayloadBoundaryOptions {
  readonly ownerId: PayloadProtectionRequest["ownerId"];
  readonly agentId: PayloadProtectionRequest["agentId"];
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly ids: { next(scope: string): string };
  readonly clock: ClockPort;
}

export class ProtectedPiModelPayloadBoundary implements PiModelPayloadBoundary {
  readonly #ownerId: PayloadProtectionRequest["ownerId"];
  readonly #agentId: PayloadProtectionRequest["agentId"];
  readonly #payloads: PayloadStorePort;
  readonly #protector: PayloadProtectorPort;
  readonly #ids: { next(scope: string): string };
  readonly #clock: ClockPort;

  constructor(options: ProtectedPiModelPayloadBoundaryOptions) {
    this.#ownerId = options.ownerId;
    this.#agentId = options.agentId;
    this.#payloads = options.payloads;
    this.#protector = options.protector;
    this.#ids = options.ids;
    this.#clock = options.clock;
  }

  async readText(payloadRef: string): Promise<string> {
    const payload = await this.#payloads.get(payloadRef);
    if (!payload) throw new Error("MODEL_PAYLOAD_NOT_FOUND");
    const plaintext = await this.#protector.unprotect({
      ownerId: this.#ownerId,
      agentId: this.#agentId,
      payload,
    });
    return new TextDecoder().decode(plaintext);
  }

  async writeText(input: {
    readonly invocationId: string;
    readonly sequence: number;
    readonly dataClassification: DataClassification;
    readonly content: string;
    readonly occurredAt: string;
  }): Promise<string> {
    const ref = this.#ids.next("model-output");
    const payload = await this.#protector.protect({
      ownerId: this.#ownerId,
      agentId: this.#agentId,
      ref,
      dataClassification: input.dataClassification,
      contentType: "text/plain",
      plaintext: new TextEncoder().encode(input.content),
      createdAt: input.occurredAt || this.#clock.now(),
    });
    await this.#payloads.put(payload);
    return ref;
  }

  async release(payloadRefs: readonly string[]): Promise<void> {
    for (const ref of payloadRefs) await this.#payloads.delete(ref);
  }
}

export interface PiModelTransportInput {
  readonly descriptor: ModelDescriptor;
  readonly request: ModelInvocationRequest;
  readonly secretValues: readonly string[];
}

export interface PiModelTransportOptions {
  readonly egress: ModelEgress;
  readonly models: PiModelBindingPort;
  readonly payloads: PiModelPayloadBoundary;
  readonly clock: ClockPort;
  readonly fetch?: FetchFunction;
  readonly maxOutputTokens?: number;
  readonly requestTimeoutMs?: number;
  readonly temperature?: number;
  readonly disableThinking?: boolean;
  readonly thinkingLevel?: ModelThinkingLevel;
  readonly omitThinking?: boolean;
  readonly egressContext?: ModelEgressContext;
  readonly egressThreadOf?: (
    runId: ModelInvocationRequest["runId"],
  ) => Promise<ModelEgressContext["threadId"]>;
  readonly onResponse?: (response: ModelResponse) => void;
}

export interface PiModelTransportObservation {
  readonly invocationId: string;
  readonly requestedModel: string;
  readonly generationId: string | null;
  readonly provider: string | null;
  readonly responseModel: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costMicros: number;
}

export const THINKING_TOKENS = 4_096;

export function askedOnce(model: Model<Api>): Model<Api> {
  if (model.api !== "anthropic-messages") return model;
  return { ...model, compat: { ...model.compat, supportsMidConvoEffort: false } } as Model<Api>;
}

function thinkingAt(model: Model<Api>, level: ModelThinkingLevel): Record<string, unknown> {
  if (model.api === "anthropic-messages")
    return level === "off"
      ? { thinkingEnabled: false }
      : {
          thinkingEnabled: true,
          effort: model.thinkingLevelMap?.[level] ?? (level === "minimal" ? "low" : level),
        };
  const effort = level === "off" ? "none" : (model.thinkingLevelMap?.[level] ?? level);
  return {
    onPayload: (payload: unknown) => ({
      ...(payload as Record<string, unknown>),
      reasoning_effort: effort,
    }),
  };
}

function saysWhichLevelsItTakes({ thinkingLevelMap }: Model<Api>): boolean {
  return Object.entries(thinkingLevelMap ?? {}).some(
    ([level, sent]) => level !== "off" && typeof sent === "string",
  );
}

function leastLevelToAskFor(model: Model<Api>): ModelThinkingLevel {
  return model.api === "anthropic-messages" || saysWhichLevelsItTakes(model)
    ? leastThinkingLevel(model)
    : "off";
}

export function leastThinking(model: Model<Api>): Record<string, unknown> {
  return thinkingAt(model, leastLevelToAskFor(model));
}

const NO_THINKING_SETTINGS = Object.freeze({
  onPayload: (payload: unknown) => {
    const { reasoning_effort: _effort, ...rest } = payload as Record<string, unknown>;
    return rest;
  },
});

export function leastThinkingWithin(
  model: Model<Api>,
  answerTokens: number,
): Record<string, unknown> & { readonly maxTokens: number } {
  const thinks = leastLevelToAskFor(model) !== "off";
  return {
    ...leastThinking(model),
    maxTokens: Math.min(answerTokens + (thinks ? THINKING_TOKENS : 0), model.maxTokens),
  };
}

function statusFailure(status: number): { readonly code: string; readonly retryable: boolean } {
  if (status === 408) return { code: "AI_GATEWAY_REQUEST_TIMEOUT", retryable: true };
  if (status === 429) return { code: "AI_GATEWAY_RATE_LIMITED", retryable: true };
  if (status >= 500) return { code: "AI_GATEWAY_PROVIDER_UNAVAILABLE", retryable: true };
  if (status === 401 || status === 403) {
    return { code: "AI_GATEWAY_AUTH_REJECTED", retryable: false };
  }
  if (status === 402) return { code: "AI_GATEWAY_PAYMENT_REQUIRED", retryable: false };
  return { code: "AI_GATEWAY_REQUEST_REJECTED", retryable: false };
}

function isFailureStatus(status: number): boolean {
  return status > 0 && (status < 200 || status >= 300);
}

function failed(
  request: ModelInvocationRequest,
  code: string,
  retryable: boolean,
  latencyMs: number,
  occurredAt: string,
  rejection?: { readonly httpStatus: number | null },
): ModelInvocationEvent {
  return Object.freeze({
    type: "model.failed" as const,
    invocationId: request.invocationId,
    errorCode: code,
    retryable,
    latencyMs,
    occurredAt,
    ...(rejection === undefined ? {} : { rejection: Object.freeze({ ...rejection }) }),
  });
}

const NOT_SENT = Object.freeze({ httpStatus: null });

function textOf(message: AssistantMessage): string {
  return message.content
    .filter(
      (item): item is Extract<(typeof message.content)[number], { type: "text" }> =>
        item.type === "text",
    )
    .map(({ text }) => text)
    .join("");
}

export function pricedCostMicros(
  usage: AssistantMessage["usage"],
  pricing: ModelInvocationPricing | undefined,
): number | undefined {
  if (pricing === undefined) return undefined;
  const total = Math.ceil(
    usage.input * pricing.input +
      usage.output * pricing.output +
      usage.cacheRead * pricing.cacheRead +
      usage.cacheWrite * pricing.cacheWrite,
  );
  return Number.isSafeInteger(total) && total >= 0 ? total : undefined;
}

export class PiModelTransport {
  readonly #egress: ModelEgress;
  readonly #egressContext: ModelEgressContext | undefined;
  readonly #egressThreadOf:
    | ((runId: ModelInvocationRequest["runId"]) => Promise<ModelEgressContext["threadId"]>)
    | undefined;
  readonly #models: PiModelBindingPort;
  readonly #payloads: PiModelPayloadBoundary;
  readonly #clock: ClockPort;
  readonly #fetch: FetchFunction;
  readonly #maxOutputTokens: number;
  readonly #requestTimeoutMs: number;
  readonly #temperature: number | undefined;
  readonly #disableThinking: boolean;
  readonly #omitThinking: boolean;
  readonly #thinkingLevel: ModelThinkingLevel | undefined;
  readonly #onResponse: ((response: ModelResponse) => void) | undefined;
  readonly #observations: PiModelTransportObservation[] = [];

  constructor(options: PiModelTransportOptions) {
    const maxOutputTokens = options.maxOutputTokens ?? 512;
    if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 32768) {
      throw new RangeError("Pi maxOutputTokens must be an integer from 1 to 32768");
    }
    const requestTimeoutMs = options.requestTimeoutMs ?? 60_000;
    if (
      !Number.isSafeInteger(requestTimeoutMs) ||
      requestTimeoutMs < 1 ||
      requestTimeoutMs > 300_000
    ) {
      throw new RangeError("Pi requestTimeoutMs must be an integer from 1 to 300000");
    }
    if (
      options.temperature !== undefined &&
      (!Number.isFinite(options.temperature) || options.temperature < 0 || options.temperature > 2)
    ) {
      throw new RangeError("Pi temperature must be between 0 and 2");
    }
    const fetch = options.fetch ?? globalThis.fetch;
    if (typeof fetch !== "function") throw new TypeError("Pi model transport requires fetch");
    this.#egress = options.egress;
    this.#egressContext = options.egressContext;
    this.#egressThreadOf = options.egressThreadOf;
    this.#models = options.models;
    this.#payloads = options.payloads;
    this.#clock = options.clock;
    this.#fetch = fetch;
    this.#maxOutputTokens = maxOutputTokens;
    this.#requestTimeoutMs = requestTimeoutMs;
    this.#temperature = options.temperature;
    this.#disableThinking = options.disableThinking === true;
    this.#omitThinking = options.omitThinking === true;
    this.#thinkingLevel = options.thinkingLevel;
    this.#onResponse = options.onResponse;
  }

  observations(): readonly PiModelTransportObservation[] {
    return structuredClone(this.#observations);
  }

  async #egressContextFor(
    request: ModelInvocationRequest,
  ): Promise<ModelEgressContext | undefined> {
    const context = this.#egressContext;
    const threadOf = this.#egressThreadOf;
    const signal = request.signal;
    if (context === undefined || threadOf === undefined || signal?.aborted) return context;
    let stop: (() => void) | undefined;
    const cancelled = new Promise<null>((resolve) => {
      stop = () => resolve(null);
      signal?.addEventListener("abort", stop, { once: true });
    });
    try {
      const found = await Promise.race([
        threadOf(request.runId).then((threadId) => ({ threadId })),
        cancelled,
      ]);
      return found === null ? context : { ...context, threadId: found.threadId };
    } catch {
      return context;
    } finally {
      if (stop !== undefined) signal?.removeEventListener("abort", stop);
    }
  }

  async *invoke(input: PiModelTransportInput): AsyncIterable<ModelInvocationEvent> {
    const { descriptor, request, secretValues } = input;
    request.signal?.throwIfAborted();
    const startedAt = Date.now();
    const now = () => this.#clock.now();
    yield Object.freeze({
      type: "model.started" as const,
      invocationId: request.invocationId,
      occurredAt: now(),
    });
    if (request.modelRef !== descriptor.ref) {
      yield failed(
        request,
        "AI_GATEWAY_PROVIDER_MISMATCH",
        false,
        Date.now() - startedAt,
        now(),
        NOT_SENT,
      );
      return;
    }
    const secret = secretValues[0];
    if (secret === undefined || secret.length === 0 || secretValues.length !== 1) {
      yield failed(
        request,
        "AI_GATEWAY_CREDENTIAL_MISSING",
        false,
        Date.now() - startedAt,
        now(),
        NOT_SENT,
      );
      return;
    }

    let prompt: string;
    try {
      prompt = await this.#payloads.readText(request.inputRef);
    } catch {
      yield failed(
        request,
        "AI_GATEWAY_INPUT_REJECTED",
        false,
        Date.now() - startedAt,
        now(),
        NOT_SENT,
      );
      return;
    }

    let binding: Awaited<ReturnType<PiModelBindingPort["resolve"]>>;
    try {
      binding = await this.#models.resolve(descriptor.ref);
    } catch {
      yield failed(
        request,
        "PI_MODEL_BINDING_FAILED",
        false,
        Date.now() - startedAt,
        now(),
        NOT_SENT,
      );
      return;
    }
    if (binding.model.provider !== descriptor.provider || binding.model.id !== descriptor.model) {
      yield failed(
        request,
        "PI_MODEL_BINDING_MISMATCH",
        false,
        Date.now() - startedAt,
        now(),
        NOT_SENT,
      );
      return;
    }
    const context: Context = backgroundModelContext(prompt, Date.now());
    let responseStatus = 0;
    let responseAccepted = false;
    let egressRefused = false;
    const exchange = this.#egress.exchange(await this.#egressContextFor(request));
    const redactingFetch = exchange.wrapFetch(this.#fetch);
    const upstreamHeaders: Record<string, string> = {};
    let answeredBy: string | undefined;
    let rejectionDetail = "";
    const logRequestRejected = (code: string) =>
      console.error(
        JSON.stringify({
          event: "model.request_rejected",
          code,
          httpStatus: responseStatus,
          invocationId: request.invocationId,
          modelRef: request.modelRef,
          api: binding.model.api,
          detail: rejectionDetail,
          upstream: upstreamHeaders,
          at: new Date().toISOString(),
        }),
      );
    const statusFetch: FetchFunction = async (fetchInput, init) => {
      let response: Response;
      try {
        response = await redactingFetch(fetchInput, init);
      } catch (error) {
        if (error instanceof ModelEgressRefusedError) egressRefused = true;
        throw error;
      }
      responseStatus = response.status;
      if (response.ok) responseAccepted = true;
      answeredBy = response.ok ? servedModelFromHeaders(response.headers) : undefined;
      const observed = await readProviderResponse(fetchInput, response);
      rejectionDetail = observed.detail;
      for (const [name, value] of Object.entries(answererHeaders(response.headers)))
        upstreamHeaders[name] = value.slice(0, 128);
      try {
        this.#onResponse?.({ ...observed, modelRef: request.modelRef });
      } catch {}
      return response;
    };
    const cacheFields = observeCacheFields(statusFetch);

    const rejectedBeforeOutput = () =>
      !responseAccepted && !request.signal?.aborted && isFailureStatus(responseStatus)
        ? Object.freeze({ httpStatus: responseStatus })
        : undefined;
    let sequence = 0;
    let sawTextDelta = false;
    let terminalMessage: AssistantMessage | undefined;
    let terminalError = false;
    const persist = async (content: string): Promise<ModelInvocationEvent> => {
      sequence += 1;
      const occurredAt = now();
      const payloadRef = await this.#payloads.writeText({
        invocationId: request.invocationId,
        sequence,
        dataClassification: request.dataClassification,
        content,
        occurredAt,
      });
      return Object.freeze({
        type: "model.output" as const,
        invocationId: request.invocationId,
        sequence,
        payloadRef,
        occurredAt,
      });
    };
    try {
      request.signal?.throwIfAborted();
      const stream = binding.modelRuntime.stream(askedOnce(binding.model), context, {
        apiKey: secret,
        fetch: cacheFields.fetch,
        sessionId: request.runId,
        ...(this.#disableThinking ? leastThinking(binding.model) : {}),
        ...(this.#thinkingLevel ? thinkingAt(binding.model, this.#thinkingLevel) : {}),
        ...(this.#omitThinking ? NO_THINKING_SETTINGS : {}),
        maxTokens: Math.min(this.#maxOutputTokens, binding.model.maxTokens),
        maxRetries: 0,
        timeoutMs: this.#requestTimeoutMs,
        ...(request.signal ? { signal: request.signal } : {}),
        ...(this.#temperature === undefined ? {} : { temperature: this.#temperature }),
      });
      for await (const event of stream as AsyncIterable<AssistantMessageEvent>) {
        if (event.type === "text_delta") {
          sawTextDelta = true;
          const content = event.delta;
          if (content.length > 0) {
            try {
              yield await persist(content);
            } catch {
              yield failed(
                request,
                "AI_GATEWAY_OUTPUT_PERSIST_FAILED",
                false,
                Date.now() - startedAt,
                now(),
              );
              return;
            }
          }
        } else if (event.type === "done") {
          terminalMessage = event.message;
        } else if (event.type === "error") {
          terminalMessage = event.error;
          terminalError = true;
        }
      }
    } catch {
      if (egressRefused) {
        yield failed(
          request,
          "AI_GATEWAY_INPUT_REJECTED",
          false,
          Date.now() - startedAt,
          now(),
          NOT_SENT,
        );
        return;
      }
      const failure = request.signal?.aborted
        ? { code: "MODEL_REQUEST_CANCELLED", retryable: false }
        : isFailureStatus(responseStatus)
          ? statusFailure(responseStatus)
          : { code: "PI_MODEL_STREAM_ERROR", retryable: true };
      if (isFailureStatus(responseStatus)) logRequestRejected(failure.code);
      yield failed(
        request,
        failure.code,
        failure.retryable,
        Date.now() - startedAt,
        now(),
        rejectedBeforeOutput(),
      );
      return;
    }

    if (terminalError || terminalMessage === undefined) {
      if (egressRefused) {
        yield failed(
          request,
          "AI_GATEWAY_INPUT_REJECTED",
          false,
          Date.now() - startedAt,
          now(),
          NOT_SENT,
        );
        return;
      }
      const failure = request.signal?.aborted
        ? { code: "MODEL_REQUEST_CANCELLED", retryable: false }
        : isFailureStatus(responseStatus)
          ? statusFailure(responseStatus)
          : { code: "AI_GATEWAY_RESPONSE_ERROR", retryable: false };
      if (isFailureStatus(responseStatus)) logRequestRejected(failure.code);
      yield failed(
        request,
        failure.code,
        failure.retryable,
        Date.now() - startedAt,
        now(),
        rejectedBeforeOutput(),
      );
      return;
    }
    const rejected = (code: string) =>
      console.error(
        JSON.stringify({
          event: "model.response_rejected",
          code,
          invocationId: request.invocationId,
          modelRef: request.modelRef,
          responseModel: String(terminalMessage?.model ?? "").slice(0, 128),
          stopReason: terminalMessage?.stopReason,
          outputTokens: terminalMessage?.usage?.output ?? null,
          partTypes: (terminalMessage?.content ?? []).map((item) => item.type),
          toolCallNames: (terminalMessage?.content ?? [])
            .flatMap((item) => (item.type === "toolCall" ? [String(item.name).slice(0, 64)] : []))
            .slice(0, 5),
          upstream: upstreamHeaders,
          at: new Date().toISOString(),
        }),
      );
    if (terminalMessage.content.some((item) => item.type === "toolCall")) {
      rejected("AI_GATEWAY_TOOL_CALL_UNSUPPORTED");
      yield failed(
        request,
        "AI_GATEWAY_TOOL_CALL_UNSUPPORTED",
        false,
        Date.now() - startedAt,
        now(),
      );
      return;
    }
    if (terminalMessage.stopReason === "length") {
      rejected("AI_GATEWAY_OUTPUT_TRUNCATED");
      yield failed(request, "AI_GATEWAY_OUTPUT_TRUNCATED", false, Date.now() - startedAt, now());
      return;
    }
    if (!sawTextDelta) {
      const content = textOf(terminalMessage);
      if (content.length > 0) {
        try {
          yield await persist(content);
        } catch {
          yield failed(
            request,
            "AI_GATEWAY_OUTPUT_PERSIST_FAILED",
            false,
            Date.now() - startedAt,
            now(),
          );
          return;
        }
      }
    }
    if (sequence === 0) {
      yield failed(request, "AI_GATEWAY_EMPTY_RESPONSE", true, Date.now() - startedAt, now());
      return;
    }

    const usage = terminalMessage.usage;
    const pricing = answeredPricing(binding, answeredBy);
    const costMicros = pricedCostMicros(usage, pricing ?? binding.admissionCost?.pricing);
    if (costMicros === undefined) {
      yield failed(request, "MODEL_PRICING_UNAVAILABLE", false, Date.now() - startedAt, now());
      return;
    }
    const providerObservation = Object.freeze({
      provider: descriptor.provider,
      model: descriptor.model,
      generationId: request.invocationId,
    });
    this.#observations.push(
      Object.freeze({
        invocationId: request.invocationId,
        requestedModel: descriptor.model,
        generationId: providerObservation.generationId,
        provider: providerObservation.provider,
        responseModel: providerObservation.model,
        inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
        outputTokens: usage.output,
        costMicros,
      }),
    );
    yield Object.freeze({
      type: "model.completed" as const,
      invocationId: request.invocationId,
      inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
      outputTokens: usage.output,
      cacheReadTokens: usage.cacheRead,
      cacheWriteTokens: usage.cacheWrite,
      cacheReported: await cacheFields.reported(),
      ...(pricing === null ? {} : { answeredPricing: pricing }),
      costMicros,
      latencyMs: Date.now() - startedAt,
      providerObservation,
      occurredAt: now(),
    });
  }
}
