// biome-ignore-all lint/complexity/useLiteralKeys: fake Pi options are intentionally inspected as a record
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Model,
} from "@earendil-works/pi-ai";
import type {
  ClockPort,
  ModelDescriptor,
  ModelInvocationEvent,
  ModelInvocationRequest,
} from "@himawari-agent/application/runtime-port";
import { EGRESS_PLACEHOLDER_LEGEND } from "@himawari-agent/application/runtime-port";
import { describe, expect, it, vi } from "vitest";
import {
  type PiModelBinding,
  type PiModelPayloadBoundary,
  PiModelTransport,
  type PiModelTransportOptions,
} from "../src/index.js";
import { testModelEgress } from "./helpers/model-egress.js";

const NOW = "2026-08-27T16:00:00.000Z";
const MODEL_ID = "deepseek/deepseek-v4.1-flash";
const PROVIDER_SECRET = ["provider", "secret"].join("-");
const model = {
  id: MODEL_ID,
  name: "DeepSeek V4.1 Flash",
  api: "openai-completions",
  provider: "vercel-ai-gateway",
  baseUrl: "https://ai-gateway.vercel.sh/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0.03, output: 0.1, cacheRead: 0.007, cacheWrite: 0 },
  contextWindow: 1_310_720,
  maxTokens: 32768,
} satisfies Model<"openai-completions">;

const descriptor: ModelDescriptor = {
  ref: "model-vercel-ai-gateway-primary",
  provider: "vercel-ai-gateway",
  model: MODEL_ID,
  version: "catalog-2026-08-28",
  routingClass: "primary",
  priority: 1,
  disclosure: "external_remote",
  capabilities: ["text"],
  providerRouting: { order: ["runware", "deepinfra", "morph"], sort: "cost" },
  secretRequirement: {
    secretRef: "vercel-ai-gateway-api-key",
    secretVersion: "v1",
    purpose: "model-provider-auth",
  },
};

const request: ModelInvocationRequest = {
  invocationId: "invocation-pi-transport-01",
  runId: "run-pi-transport-01" as never,
  modelRef: descriptor.ref,
  inputRef: "payload-pi-input-01",
  dataClassification: "private",
  allowedDisclosureRef: "disclosure-pi-transport-01",
  secretHandleRefs: ["handle-pi-transport-01"],
  correlationId: "correlation-pi-transport-01",
};

function assistant(content: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: content }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    responseId: "pi-response-01",
    usage: {
      input: 7,
      output: 2,
      cacheRead: 1,
      cacheWrite: 0,
      totalTokens: 10,
      cost: { input: 0.000001, output: 0.000002, cacheRead: 0, cacheWrite: 0, total: 0.000003 },
    },
    stopReason: "stop",
    timestamp: Date.parse(NOW),
  };
}

function payloadBoundary(prompt = "Say hello"): {
  readonly boundary: PiModelPayloadBoundary;
  readonly writes: string[];
} {
  const writes: string[] = [];
  return {
    writes,
    boundary: {
      readText: async () => prompt,
      writeText: async (input) => {
        writes.push(input.content);
        return `payload-pi-output-${input.sequence}`;
      },
    },
  };
}

function observationResponse(): Response {
  const body = [
    {
      id: "vercel-ai-gateway-generation-01",
      model: MODEL_ID,
      choices: [
        {
          index: 0,
          delta: {
            provider_metadata: {
              gateway: {
                generationId: "vercel-ai-gateway-generation-01",
                routing: { finalProvider: "deepinfra" },
                cost: "0.000012",
              },
            },
          },
        },
      ],
      usage: { cost: "0.000012" },
    },
    "[DONE]",
  ]
    .map((entry) => `data: ${typeof entry === "string" ? entry : JSON.stringify(entry)}\n\n`)
    .join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function errorMessage(message: string): AssistantMessage {
  return { ...assistant(""), stopReason: "error", errorMessage: message };
}

function runtimeWithTerminal(
  terminal: AssistantMessage,
  options: {
    readonly fetchProvider?: boolean;
    readonly deltas?: readonly string[];
  } = {},
) {
  return {
    stream(_model: Model<Api>, _context: Context, streamOptions?: Record<string, unknown>) {
      const events = async function* (): AsyncIterable<AssistantMessageEvent> {
        if (options.fetchProvider !== false) {
          const piFetch = streamOptions?.["fetch"] as typeof globalThis.fetch;
          await piFetch("https://ai-gateway.vercel.sh/v1/chat/completions");
        }
        const partial = assistant("");
        for (const delta of options.deltas ?? []) {
          yield { type: "text_delta", contentIndex: 0, delta, partial };
        }
        if (terminal.stopReason === "pending") throw new Error("terminal message is pending");
        if (terminal.stopReason === "error" || terminal.stopReason === "aborted") {
          yield { type: "error", reason: terminal.stopReason, error: terminal };
        } else {
          yield { type: "done", reason: terminal.stopReason, message: terminal };
        }
      };
      return events();
    },
  };
}

async function collect(
  events: AsyncIterable<ModelInvocationEvent>,
): Promise<ModelInvocationEvent[]> {
  const collected: ModelInvocationEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

describe("PiModelTransport", () => {
  it.each([
    { usageCost: "0.00000019", metadataCost: "0.00000019", expected: 1 },
    { usageCost: "0", metadataCost: "0", expected: 0 },
    { usageCost: "0.0000001", metadataCost: "0.0000002", expected: null },
    { usageCost: "not-a-fee", metadataCost: "0.00000019", expected: null },
    { usageCost: "0.00000019", metadataCost: "not-a-fee", expected: null },
    { usageCost: undefined, metadataCost: "0.00000019", expected: null },
  ])(
    "[R2-L5] validates terminal gateway fees $usageCost and $metadataCost",
    async ({ usageCost, metadataCost, expected }) => {
      const payloads = payloadBoundary();
      const body = {
        id: "chatcmpl-gateway-fee",
        model: MODEL_ID,
        usage: { cost: usageCost },
        choices: [
          {
            index: 0,
            delta: {
              provider_metadata: {
                gateway: {
                  generationId: "gen-gateway-fee",
                  routing: { finalProvider: "deepinfra" },
                  cost: metadataCost,
                },
              },
            },
          },
        ],
      };
      const transport = new PiModelTransport({
        egress: testModelEgress(),
        models: {
          resolve: async () =>
            ({
              model,
              modelRuntime: runtimeWithTerminal(assistant("answer")),
            }) as unknown as PiModelBinding,
        },
        payloads: payloads.boundary,
        clock: { now: () => NOW },
        fetch: async () =>
          new Response(`data: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`, {
            headers: { "content-type": "text/event-stream" },
          }),
      });
      const events = await collect(
        transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
      );
      if (expected === null) {
        expect(events.at(-1)).toMatchObject({
          type: "model.failed",
          errorCode: "AI_GATEWAY_PROVIDER_METADATA_MISSING",
        });
        expect(transport.observations()).toHaveLength(0);
      } else {
        expect(events.at(-1)).toMatchObject({
          type: "model.completed",
          costMicros: expected,
          providerObservation: {
            provider: "deepinfra",
            generationId: "gen-gateway-fee",
            model: MODEL_ID,
          },
        });
      }
    },
  );

  it("[R2-L5] rejects a transport output limit above 32768 before any request", () => {
    expect(
      () =>
        new PiModelTransport({
          egress: testModelEgress(),
          models: {
            resolve: async () => {
              throw new Error("No binding access");
            },
          },
          payloads: payloadBoundary().boundary,
          clock: { now: () => NOW },
          maxOutputTokens: 32769,
        }),
    ).toThrow("Pi maxOutputTokens must be an integer from 1 to 32768");
  });

  it.each([32, 32768])(
    "[R2-L5] delegates streaming with limit %s while preserving the configured cap",
    async (requestedLimit) => {
      const payloads = payloadBoundary();
      const fetch = vi.fn(async () => observationResponse());
      let observedContext: Context | undefined;
      let observedOptions: Record<string, unknown> | undefined;
      const runtime = {
        stream(_model: Model<Api>, context: Context, options?: Record<string, unknown>) {
          observedContext = context;
          observedOptions = options;
          const events = async function* (): AsyncIterable<AssistantMessageEvent> {
            const piFetch = options?.["fetch"] as typeof globalThis.fetch;
            await piFetch("https://ai-gateway.vercel.sh/v1/chat/completions");
            const partial = assistant("");
            yield { type: "start", partial };
            yield { type: "text_delta", contentIndex: 0, delta: "hello", partial };
            yield { type: "text_delta", contentIndex: 0, delta: " world", partial };
            yield { type: "done", reason: "stop", message: assistant("hello world") };
          };
          return events();
        },
      };
      const transport = new PiModelTransport({
        egress: testModelEgress(),
        models: {
          resolve: async () =>
            ({
              model: { ...model, maxTokens: 32 },
              modelRuntime: runtime,
            }) as unknown as PiModelBinding,
        },
        payloads: payloads.boundary,
        clock: { now: () => NOW } satisfies ClockPort,
        fetch,
        maxOutputTokens: requestedLimit,
        temperature: 0,
      });

      const events = await collect(
        transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
      );

      expect(events.map(({ type }) => type)).toEqual([
        "model.started",
        "model.output",
        "model.output",
        "model.completed",
      ]);
      expect(payloads.writes).toEqual(["hello", " world"]);
      expect(observedContext?.systemPrompt).toBe(EGRESS_PLACEHOLDER_LEGEND);
      expect(observedContext?.messages).toEqual([
        expect.objectContaining({ role: "user", content: "Say hello" }),
      ]);
      expect(observedOptions).toMatchObject({
        ["apiKey"]: PROVIDER_SECRET,
        maxTokens: 32,
        maxRetries: 0,
        temperature: 0,
      });
      const routePayload = observedOptions?.["onPayload"] as (payload: unknown) => unknown;
      expect(await routePayload({ model: MODEL_ID })).toMatchObject({
        providerOptions: { gateway: { order: ["runware", "deepinfra", "morph"], sort: "cost" } },
      });
      expect(JSON.stringify(observedOptions)).not.toContain("X-OpenRouter");
      expect(events.at(-1)).toMatchObject({
        type: "model.completed",
        inputTokens: 8,
        outputTokens: 2,
        costMicros: 12,
        providerObservation: {
          provider: "deepinfra",
          model: MODEL_ID,
          generationId: "vercel-ai-gateway-generation-01",
        },
      });
      expect(transport.observations()).toEqual([
        expect.objectContaining({
          requestedModel: MODEL_ID,
          provider: "deepinfra",
          costMicros: 12,
        }),
      ]);
    },
  );

  it("[mask-not-block] stores a machine secret split across Pi deltas as written", async () => {
    const payloads = payloadBoundary();
    const terminal = assistant(`password=${"x".repeat(12)}`);
    const runtime = {
      stream() {
        const events = async function* (): AsyncIterable<AssistantMessageEvent> {
          yield { type: "text_delta", contentIndex: 0, delta: "pass", partial: assistant("") };
          yield {
            type: "text_delta",
            contentIndex: 0,
            delta: `word=${"x".repeat(12)}`,
            partial: terminal,
          };
          yield { type: "done", reason: "stop", message: terminal };
        };
        return events();
      },
    };
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () => ({ model, modelRuntime: runtime }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () => observationResponse(),
    });

    await collect(transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }));

    expect(payloads.writes.join("")).toBe(`password=${"x".repeat(12)}`);
  });

  it("maps retryable provider failures without exposing the provider response, as refused before any output", async () => {
    const payloads = payloadBoundary();
    const fetch = vi.fn(async () => new Response("unsafe response", { status: 429 }));
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({
            model,
            modelRuntime: runtimeWithTerminal(errorMessage("unsafe provider response")),
          }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch,
    });

    const events = await collect(
      transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "AI_GATEWAY_RATE_LIMITED",
      retryable: true,
      rejection: { httpStatus: 429 },
    });
    expect(JSON.stringify(events)).not.toContain("unsafe");
  });

  it("maps a provider stream error returned with HTTP 200 as a response failure", async () => {
    const payloads = payloadBoundary();
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({
            model,
            modelRuntime: runtimeWithTerminal(errorMessage("provider stream error")),
          }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () => observationResponse(),
    });

    const events = await collect(
      transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "AI_GATEWAY_RESPONSE_ERROR",
      retryable: false,
    });
    expect(events.at(-1)).not.toHaveProperty("rejection");
  });

  async function sentBody(
    prompt: string,
    egress: Pick<PiModelTransportOptions, "egress" | "egressContext" | "egressThreadOf"> = {
      egress: testModelEgress(),
    },
  ): Promise<{
    readonly events: ModelInvocationEvent[];
    readonly body: string | undefined;
  }> {
    const payloads = payloadBoundary(prompt);
    let body: string | undefined;
    const runtime = {
      stream(_model: Model<Api>, context: Context, streamOptions?: Record<string, unknown>) {
        return (async function* (): AsyncIterable<AssistantMessageEvent> {
          const piFetch = streamOptions?.["fetch"] as typeof globalThis.fetch;
          await piFetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
            method: "POST",
            body: JSON.stringify({
              model: "m",
              messages: [
                ...(context.systemPrompt === undefined
                  ? []
                  : [{ role: "system", content: context.systemPrompt }]),
                ...context.messages.map(({ role, content }) => ({ role, content })),
              ],
            }),
          });
          yield { type: "done", reason: "stop", message: assistant("ok") };
        })();
      },
    };
    const transport = new PiModelTransport({
      ...egress,
      models: {
        resolve: async () => ({ model, modelRuntime: runtime }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async (_input, init) => {
        body = typeof init?.body === "string" ? init.body : undefined;
        return observationResponse();
      },
    });
    const events = await collect(
      transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
    );
    return { events, body };
  }

  it("redacts sensitive input before it reaches the model instead of rejecting the call", async () => {
    const sensitive = [
      ["password", "x".repeat(12)].join("="),
      "验证码 482910",
      "卡号 4111 1111 1111 1111",
    ].join("\n");
    const { events, body } = await sentBody(sensitive);
    expect(events.filter((event) => event.type === "model.failed")).toEqual([]);
    expect(body).toBeDefined();
    expect(body).not.toContain("xxxxxxxxxxxx");
    expect(body).not.toContain("482910");
    expect(body).toContain("卡号 4111 1111 1111 1111");
    expect(body).toMatch(/\[验证码#[a-z]{8}\]/u);
    expect(body).toMatch(/\[密码#[a-z]{8}\]/u);
  });

  it("[SI-2] reports what a background call masked under the conversation its run belongs to when it was sent", async () => {
    const reports: { context: unknown; sightings: readonly { part: string }[] }[] = [];
    const egressContext = {
      ownerId: "owner-background",
      agentId: "agent-background",
      threadId: null,
      source: "background",
      purpose: "action-review",
    } as unknown as NonNullable<PiModelTransportOptions["egressContext"]>;
    const egress = testModelEgress(undefined, (context, sightings) =>
      reports.push({ context, sightings }),
    );
    const asked: unknown[] = [];
    const egressThreadOf = async (runId: unknown) => {
      asked.push(runId);
      return "thread-of-run" as never;
    };
    await sentBody("验证码 482910", { egress, egressContext, egressThreadOf });
    await sentBody("验证码 482910", { egress, egressContext });
    await sentBody("验证码 482910", {
      egress,
      egressContext,
      egressThreadOf: async () => {
        throw new Error("database unavailable");
      },
    });
    expect(asked).toEqual([request.runId]);
    expect(reports).toHaveLength(3);
    expect(reports[0]?.context).toEqual({ ...egressContext, threadId: "thread-of-run" });
    expect(reports[1]?.context).toEqual(egressContext);
    expect(reports[2]?.context).toEqual(egressContext);
    expect(reports[0]?.sightings.map(({ part }) => part)).toEqual(["owner_message"]);
  });

  it("sends a prompt without sensitive values as the original text after the fixed legend", async () => {
    const { events, body } = await sentBody("Say hello");
    expect(events.filter((event) => event.type === "model.failed")).toEqual([]);
    expect(JSON.parse(body ?? "{}").messages).toEqual([
      { role: "system", content: EGRESS_PLACEHOLDER_LEGEND },
      { role: "user", content: "Say hello" },
    ]);
  });

  const legendBeforeTime = (sent: string) => {
    const legend = sent.indexOf(JSON.stringify(EGRESS_PLACEHOLDER_LEGEND).slice(1, 20));
    const time = sent.indexOf("当前时间：");
    return legend >= 0 && time >= 0 && legend < time;
  };

  it("[W-31] puts the fixed legend before the per-call time of a background prompt", async () => {
    const prompt =
      "你是整理器，只看下面的数据。\n数据：主人说他明天去大阪。\n当前时间：2026-11-05T09:00:00+09:00";
    const { events, body } = await sentBody(prompt);
    expect(events.filter((event) => event.type === "model.failed")).toEqual([]);
    expect(legendBeforeTime(body ?? "")).toBe(true);
    expect(JSON.parse(body ?? "{}").messages.at(-1)).toEqual({ role: "user", content: prompt });
  });

  it("[W-31] REVERSE: the old layout with the legend appended after the prompt fails the order check", () => {
    const prompt = "你是整理器。\n当前时间：2026-11-05T09:00:00+09:00";
    const old = JSON.stringify({
      messages: [{ role: "user", content: `${prompt}\n\n${EGRESS_PLACEHOLDER_LEGEND}` }],
    });
    expect(legendBeforeTime(old)).toBe(false);
  });

  it("fails closed when the bound Pi model drifts from the canonical descriptor", async () => {
    const payloads = payloadBoundary();
    const stream = vi.fn();
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({
            model: { ...model, id: "drifted/model" },
            modelRuntime: { stream },
          }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () => observationResponse(),
    });

    const events = await collect(
      transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "PI_MODEL_BINDING_MISMATCH",
      retryable: false,
    });
    expect(stream).not.toHaveBeenCalled();
  });

  it("prices a Magpie completion from the configured token rates without gateway metadata", async () => {
    const payloads = payloadBoundary();
    const magpieModel = {
      ...model,
      id: "group/himawari-main",
      provider: "magpie",
      baseUrl: "http://127.0.0.1:3425/v1",
    };
    const { providerRouting: _routing, ...gatewayFields } = descriptor;
    const magpieDescriptor: ModelDescriptor = {
      ...gatewayFields,
      ref: "magpie-primary",
      provider: "magpie",
      model: magpieModel.id,
    };
    const runtime = {
      stream(_model: Model<Api>, _context: Context, streamOptions?: Record<string, unknown>) {
        expect(streamOptions?.["onPayload"]).toBeUndefined();
        return runtimeWithTerminal(assistant("answer")).stream(_model, _context, streamOptions);
      },
    };
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({
            model: magpieModel,
            modelRuntime: runtime,
            admissionCost: {
              pricing: { input: 0.5, output: 2, cacheRead: 0.1, cacheWrite: 0.5 },
              estimatedCostMicros: 1,
            },
          }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () =>
        new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }),
    });

    const events = await collect(
      transport.invoke({
        descriptor: magpieDescriptor,
        request: { ...request, modelRef: magpieDescriptor.ref },
        secretValues: [PROVIDER_SECRET],
      }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "model.completed",
      costMicros: 8,
      providerObservation: {
        provider: "magpie",
        model: "group/himawari-main",
        generationId: request.invocationId,
      },
    });
    expect(payloads.writes.join("")).toBe("answer");
  });

  it.each([
    { name: "reports", usage: { prompt_tokens: 10, prompt_cache_hit_tokens: 0 }, expected: true },
    { name: "does not report", usage: { prompt_tokens: 10 }, expected: false },
  ])(
    "$name cache fields on the completed event from the provider usage frame",
    async ({ usage, expected }) => {
      const payloads = payloadBoundary();
      const magpieModel = {
        ...model,
        id: "group/himawari-main",
        provider: "magpie",
        baseUrl: "http://127.0.0.1:3425/v1",
      };
      const { providerRouting: _routing, ...gatewayFields } = descriptor;
      const magpieDescriptor: ModelDescriptor = {
        ...gatewayFields,
        ref: "magpie-primary",
        provider: "magpie",
        model: magpieModel.id,
      };
      const transport = new PiModelTransport({
        egress: testModelEgress(),
        models: {
          resolve: async () =>
            ({
              model: magpieModel,
              modelRuntime: runtimeWithTerminal(assistant("answer")),
              admissionCost: {
                pricing: { input: 0.5, output: 2, cacheRead: 0.1, cacheWrite: 0.5 },
                estimatedCostMicros: 1,
              },
            }) as unknown as PiModelBinding,
        },
        payloads: payloads.boundary,
        clock: { now: () => NOW },
        fetch: async () =>
          new Response(`data: ${JSON.stringify({ usage })}\n\ndata: [DONE]\n\n`, {
            headers: { "content-type": "text/event-stream" },
          }),
      });

      const events = await collect(
        transport.invoke({
          descriptor: magpieDescriptor,
          request: { ...request, modelRef: magpieDescriptor.ref },
          secretValues: [PROVIDER_SECRET],
        }),
      );

      expect(events.at(-1)).toMatchObject({ type: "model.completed", cacheReported: expected });
    },
  );

  it("fails closed when a Magpie binding has no pricing", async () => {
    const payloads = payloadBoundary();
    const magpieModel = { ...model, id: "group/himawari-main", provider: "magpie" };
    const { providerRouting: _routing, ...gatewayFields } = descriptor;
    const magpieDescriptor: ModelDescriptor = {
      ...gatewayFields,
      ref: "magpie-primary",
      provider: "magpie",
      model: magpieModel.id,
    };
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({
            model: magpieModel,
            modelRuntime: runtimeWithTerminal(assistant("answer")),
          }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () => new Response("data: [DONE]\n\n"),
    });

    const events = await collect(
      transport.invoke({
        descriptor: magpieDescriptor,
        request: { ...request, modelRef: magpieDescriptor.ref },
        secretValues: [PROVIDER_SECRET],
      }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "MODEL_PRICING_UNAVAILABLE",
    });
  });

  it("fails closed when AI Gateway omits actual provider or cost metadata", async () => {
    const payloads = payloadBoundary();
    const response = new Response(
      `data: ${JSON.stringify({ id: "generation-without-provider", model: MODEL_ID, choices: [] })}`,
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({
            model,
            modelRuntime: runtimeWithTerminal(assistant("answer")),
          }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () => response,
    });

    const events = await collect(
      transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "AI_GATEWAY_PROVIDER_METADATA_MISSING",
      retryable: false,
    });
    expect(events.some(({ type }) => type === "model.completed")).toBe(false);
  });

  it("does not fall through after protected output persistence fails", async () => {
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({
            model,
            modelRuntime: runtimeWithTerminal(assistant("answer"), { deltas: ["answer"] }),
          }) as unknown as PiModelBinding,
      },
      payloads: {
        readText: async () => "question",
        writeText: async () => {
          throw new Error("persistence unavailable");
        },
      },
      clock: { now: () => NOW },
      fetch: async () => observationResponse(),
    });

    const events = await collect(
      transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "AI_GATEWAY_OUTPUT_PERSIST_FAILED",
      retryable: false,
    });
    expect(events.some(({ type }) => type === "model.completed")).toBe(false);
  });

  it("rejects tool calls on the plain model port", async () => {
    const payloads = payloadBoundary();
    const terminal = {
      ...assistant(""),
      content: [
        {
          type: "toolCall" as const,
          id: "tool-call-unsupported",
          name: "read",
          arguments: { path: "README.md" },
        },
      ],
      stopReason: "toolUse" as const,
    } satisfies AssistantMessage;
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({ model, modelRuntime: runtimeWithTerminal(terminal) }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () => observationResponse(),
    });

    const events = await collect(
      transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "AI_GATEWAY_TOOL_CALL_UNSUPPORTED",
      retryable: false,
    });
    expect(payloads.writes).toEqual([]);
  });

  it("[I-70] accepts text when the provider reports toolUse but sent no tool call", async () => {
    const payloads = payloadBoundary();
    const terminal = {
      ...assistant("记住了"),
      stopReason: "toolUse" as const,
    } satisfies AssistantMessage;
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({ model, modelRuntime: runtimeWithTerminal(terminal) }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () => observationResponse(),
    });
    const events = await collect(
      transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
    );
    expect(events.at(-1)?.type).toBe("model.completed");
  });

  it("asks Magpie to turn thinking off only when the caller requests it", async () => {
    const payloads = payloadBoundary();
    const magpieModel = {
      ...model,
      id: "group/himawari-main",
      provider: "magpie",
      baseUrl: "http://127.0.0.1:3425/v1",
    };
    const { providerRouting: _routing, ...gatewayFields } = descriptor;
    const magpieDescriptor: ModelDescriptor = {
      ...gatewayFields,
      ref: "magpie-primary",
      provider: "magpie",
      model: magpieModel.id,
    };
    const run = async (disableThinking: boolean) => {
      let rewritten: unknown;
      const runtime = {
        stream(_model: Model<Api>, _context: Context, streamOptions?: Record<string, unknown>) {
          const onPayload = streamOptions?.["onPayload"] as
            | ((payload: unknown) => unknown)
            | undefined;
          rewritten = onPayload?.({ model: "group/himawari-main", max_tokens: 128 });
          return runtimeWithTerminal(assistant("answer")).stream(_model, _context, streamOptions);
        },
      };
      const transport = new PiModelTransport({
        egress: testModelEgress(),
        models: {
          resolve: async () =>
            ({ model: magpieModel, modelRuntime: runtime }) as unknown as PiModelBinding,
        },
        payloads: payloads.boundary,
        clock: { now: () => NOW },
        fetch: async () => observationResponse(),
        ...(disableThinking ? { disableThinking: true } : {}),
      });
      await collect(
        transport.invoke({
          descriptor: magpieDescriptor,
          request: { ...request, modelRef: magpieDescriptor.ref },
          secretValues: [PROVIDER_SECRET],
        }),
      );
      return rewritten;
    };

    expect(await run(true)).toEqual({
      model: "group/himawari-main",
      max_tokens: 128,
      thinking: { type: "disabled" },
    });
    expect(await run(false)).toBeUndefined();
  });

  it("logs why a response was rejected without logging its content", async () => {
    const payloads = payloadBoundary();
    const terminal = {
      ...assistant(""),
      content: [
        {
          type: "toolCall" as const,
          id: "tool-call-logged",
          name: "read",
          arguments: { path: "secret-path.md" },
        },
      ],
      stopReason: "toolUse" as const,
    } satisfies AssistantMessage;
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({ model, modelRuntime: runtimeWithTerminal(terminal) }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () => observationResponse(),
    });
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line) => {
      lines.push(String(line));
    });
    try {
      await collect(transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }));
    } finally {
      spy.mockRestore();
    }
    const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      event: "model.response_rejected",
      code: "AI_GATEWAY_TOOL_CALL_UNSUPPORTED",
      invocationId: request.invocationId,
      stopReason: "toolUse",
      partTypes: ["toolCall"],
      toolCallNames: ["read"],
    });
    expect(lines.join("\n")).not.toContain("secret-path.md");
  });

  it("does not report a max-token truncation as a completed result", async () => {
    const payloads = payloadBoundary();
    const terminal = { ...assistant("partial"), stopReason: "length" as const };
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({
            model,
            modelRuntime: runtimeWithTerminal(terminal, { deltas: ["partial"] }),
          }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () => observationResponse(),
    });

    const events = await collect(
      transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "AI_GATEWAY_OUTPUT_TRUNCATED",
      retryable: false,
    });
    expect(events.some(({ type }) => type === "model.completed")).toBe(false);
  });

  it("treats a successful provider response without output as retryable", async () => {
    const payloads = payloadBoundary();
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: {
        resolve: async () =>
          ({
            model,
            modelRuntime: runtimeWithTerminal(assistant("")),
          }) as unknown as PiModelBinding,
      },
      payloads: payloads.boundary,
      clock: { now: () => NOW },
      fetch: async () => observationResponse(),
    });

    const events = await collect(
      transport.invoke({ descriptor, request, secretValues: [PROVIDER_SECRET] }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "AI_GATEWAY_EMPTY_RESPONSE",
      retryable: true,
    });
    expect(payloads.writes).toEqual([]);
  });
});

it("passes cancellation to the pinned Pi provider API without adding tools", async () => {
  const controller = new AbortController();
  let received: Record<string, unknown> | undefined;
  let context: Context | undefined;
  const runtime = runtimeWithTerminal(assistant("{}"), { fetchProvider: false });
  const transport = new PiModelTransport({
    egress: testModelEgress(),
    models: {
      resolve: async () =>
        ({
          model,
          modelRuntime: {
            stream: (chosen: Model<Api>, input: Context, options?: Record<string, unknown>) => {
              received = options;
              context = input;
              return runtime.stream(chosen, input, options);
            },
          },
        }) as unknown as PiModelBinding,
    },
    payloads: payloadBoundary().boundary,
    clock: { now: () => NOW },
  });
  await collect(
    transport.invoke({
      descriptor,
      request: { ...request, signal: controller.signal },
      secretValues: [PROVIDER_SECRET],
    }),
  );
  expect(received?.["signal"]).toBe(controller.signal);
  expect(context?.tools).toBeUndefined();
});

it("[SI-2] stops waiting for the conversation lookup when the request is cancelled", async () => {
  const controller = new AbortController();
  const stream = vi.fn(() => runtimeWithTerminal(assistant("{}")).stream(model, { messages: [] }));
  const lookups: unknown[] = [];
  const transport = new PiModelTransport({
    egress: testModelEgress(),
    egressContext: {
      ownerId: "owner-cancel",
      agentId: "agent-cancel",
      threadId: null,
      source: "background",
      purpose: "action-review",
    } as unknown as NonNullable<PiModelTransportOptions["egressContext"]>,
    egressThreadOf: (runId) => {
      lookups.push(runId);
      queueMicrotask(() => controller.abort());
      return new Promise(() => undefined);
    },
    models: {
      resolve: async () => ({ model, modelRuntime: { stream } }) as unknown as PiModelBinding,
    },
    payloads: payloadBoundary("判断这个动作").boundary,
    clock: { now: () => NOW },
  });
  const outcome = await Promise.race([
    collect(
      transport.invoke({
        descriptor,
        request: { ...request, signal: controller.signal },
        secretValues: [PROVIDER_SECRET],
      }),
    ).then(
      (events) => events.map(({ type }) => type),
      () => ["thrown"],
    ),
    new Promise((resolve) => setTimeout(() => resolve("still waiting"), 1000)),
  ]);
  expect(lookups).toEqual([request.runId]);
  expect(outcome).toEqual(["model.started", "model.failed"]);
  expect(stream).not.toHaveBeenCalled();
});

it("does not read model input or resolve a binding after request cancellation", async () => {
  const controller = new AbortController();
  controller.abort();
  const readText = vi.fn(async () => "private text");
  const resolve = vi.fn(
    async () =>
      ({
        model,
        modelRuntime: runtimeWithTerminal(assistant("{}"), { fetchProvider: false }),
      }) as unknown as PiModelBinding,
  );
  const transport = new PiModelTransport({
    egress: testModelEgress(),
    models: { resolve },
    payloads: { ...payloadBoundary().boundary, readText },
    clock: { now: () => NOW },
  });
  await expect(
    collect(
      transport.invoke({
        descriptor,
        request: { ...request, signal: controller.signal },
        secretValues: [PROVIDER_SECRET],
      }),
    ),
  ).rejects.toThrow();
  expect(readText).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();
});

it("does not offer a retry after the caller cancels an active Pi stream", async () => {
  const controller = new AbortController();
  const transport = new PiModelTransport({
    egress: testModelEgress(),
    models: {
      resolve: async () =>
        ({
          model,
          modelRuntime: {
            stream: () =>
              (async function* (): AsyncIterable<AssistantMessageEvent> {
                controller.abort();
                yield {
                  type: "error",
                  reason: "aborted",
                  error: { ...assistant(""), stopReason: "aborted" },
                };
              })(),
          },
        }) as unknown as PiModelBinding,
    },
    payloads: payloadBoundary().boundary,
    clock: { now: () => NOW },
  });
  const events = await collect(
    transport.invoke({
      descriptor,
      request: { ...request, signal: controller.signal },
      secretValues: [PROVIDER_SECRET],
    }),
  );
  expect(events.at(-1)).toMatchObject({
    type: "model.failed",
    errorCode: "MODEL_REQUEST_CANCELLED",
    retryable: false,
  });
});
