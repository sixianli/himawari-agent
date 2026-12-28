// biome-ignore-all lint/complexity/useLiteralKeys: Messages request bodies are read as records
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  ModelDescriptor,
  ModelInvocationEvent,
  ModelInvocationRequest,
} from "@himawari-agent/application/runtime-port";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConfiguredPiModelBindingPort,
  type PiModelPayloadBoundary,
  PiModelTransport,
  type PiModelTransportOptions,
} from "../src/index.js";
import { testModelEgress } from "./helpers/model-egress.js";

const NOW = "2026-12-17T05:00:00.000Z";
const MODEL = "claude-2/claude-sonnet-5-5";
const MODEL_THAT_CAN_STOP_THINKING = "claude-2/claude-haiku-5-5";
const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

async function readBody(incoming: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const MESSAGES_FIELDS = new Set([
  "model",
  "messages",
  "max_tokens",
  "system",
  "metadata",
  "stop_sequences",
  "stream",
  "temperature",
  "top_p",
  "top_k",
  "tools",
  "tool_choice",
  "thinking",
  "output_config",
  "service_tier",
  "inference_geo",
  "context_management",
  "container",
  "mcp_servers",
  "speed",
  "betas",
]);

function sse(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

async function strictMessagesServer() {
  const seen: Record<string, unknown>[] = [];
  const server = createServer(async (incoming, response) => {
    const body = JSON.parse(await readBody(incoming)) as Record<string, unknown>;
    seen.push(body);
    const extra = Object.keys(body).find((key) => !MESSAGES_FIELDS.has(key));
    if (extra !== undefined) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          type: "error",
          error: {
            type: "invalid_request_error",
            message: `${extra}: Extra inputs are not permitted`,
          },
        }),
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(
      sse("message_start", {
        message: {
          id: "msg-1",
          type: "message",
          role: "assistant",
          model: String(body["model"]),
          content: [],
          stop_reason: null,
          usage: { input_tokens: 40, output_tokens: 0 },
        },
      }),
    );
    response.write(
      sse("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    );
    response.write(
      sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: "记好了" } }),
    );
    response.write(sse("content_block_stop", { index: 0 }));
    response.write(
      sse("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }),
    );
    response.end(sse("message_stop", {}));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, seen };
}

async function messagesServer(refusal: {
  readonly status: number;
  readonly message: string;
  readonly provider?: string;
}) {
  const seen: Record<string, unknown>[] = [];
  const server = createServer(async (incoming, response) => {
    seen.push(JSON.parse(await readBody(incoming)) as Record<string, unknown>);
    response.writeHead(refusal.status, {
      "content-type": "application/json",
      ...(refusal.provider ? { "x-magpie-provider": refusal.provider } : {}),
    });
    response.end(
      JSON.stringify({
        type: "error",
        error: { type: "invalid_request_error", message: refusal.message },
      }),
    );
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, seen };
}

function descriptor(baseUrl: string, model = MODEL) {
  return {
    ref: `magpie:${model}`,
    routingClass: "primary" as const,
    priority: 1,
    provider: "magpie" as const,
    model,
    version: "v1",
    name: model,
    api: "openai-completions" as const,
    nativeApi: "anthropic-messages" as const,
    baseUrl,
    reasoning: true,
    thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
    input: ["text" as const],
    cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    contextWindow: 1_000_000,
    maxTokens: 32_768,
    capabilities: ["text"],
    disclosure: "external_remote" as const,
    secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
  };
}

const payloads: PiModelPayloadBoundary = {
  readText: async () => "把这段对话整理成记忆。",
  writeText: async (input) => `payload-out-${input.sequence}`,
};

async function invoke(
  baseUrl: string,
  disableThinking: boolean,
  model = MODEL,
  onResponse?: PiModelTransportOptions["onResponse"],
) {
  const configured = descriptor(baseUrl, model);
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [configured],
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  const transport = new PiModelTransport({
    egress: testModelEgress(),
    models,
    payloads,
    clock: { now: () => NOW },
    maxOutputTokens: 4096,
    ...(disableThinking ? { disableThinking: true } : {}),
    ...(onResponse ? { onResponse } : {}),
  });
  const request: ModelInvocationRequest = {
    invocationId: "memory-episode:invocation-1",
    runId: "memory-batch:episode-1" as never,
    modelRef: configured.ref,
    inputRef: "payload-in",
    dataClassification: "private",
    allowedDisclosureRef: "disclosure-1",
    secretHandleRefs: ["handle-1"],
    correlationId: "correlation-1",
  };
  const events: ModelInvocationEvent[] = [];
  for await (const event of transport.invoke({
    descriptor: configured as ModelDescriptor,
    request,
    secretValues: ["loopback-fixture-key"],
  }))
    events.push(event);
  await models.close();
  return events;
}

describe("a background call on a model reached through its native Messages API", () => {
  it("[I-261217-6bjw] asks for thinking off without a Chat Completions field the Messages API refuses, so memory and title calls are answered", async () => {
    const server = await strictMessagesServer();

    const events = await invoke(server.baseUrl, true, MODEL_THAT_CAN_STOP_THINKING);

    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: "model.completed" });
    expect(server.seen).toHaveLength(1);
    expect(server.seen[0]).not.toHaveProperty("reasoning_effort");
    expect(server.seen[0]?.["thinking"]).toEqual({ type: "disabled" });
  });

  it.each([
    "claude-2/claude-sonnet-5-5",
    "claude-2/claude-sonnet-5-6",
    "claude-2/claude-opus-5-6",
    "claude-2/claude-sonnet-5-99",
  ])(
    "asks %s, which cannot stop thinking, for its least effort instead of off or the default high",
    async (model) => {
      const server = await strictMessagesServer();

      const events = await invoke(server.baseUrl, true, model);

      expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: "model.completed" });
      expect(server.seen).toHaveLength(1);
      expect(server.seen[0]?.["thinking"]).toMatchObject({ type: "adaptive" });
      expect(server.seen[0]?.["output_config"]).toEqual({ effort: "low" });
      expect(server.seen[0]).not.toHaveProperty("reasoning_effort");
    },
  );

  it("REVERSE: a background call that may think sends no thinking field, so the model's own default applies", async () => {
    const server = await strictMessagesServer();

    const events = await invoke(server.baseUrl, false);

    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: "model.completed" });
    expect(server.seen[0]).not.toHaveProperty("thinking");
    expect(server.seen[0]).not.toHaveProperty("reasoning_effort");
  });

  it("writes the provider's own reason for a refused request to the service log", async () => {
    const server = await messagesServer({
      status: 400,
      message: "thinking.type: disabled is not supported for this model",
    });
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      logged.push(String(line));
    });

    const events = await invoke(server.baseUrl, false);

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "AI_GATEWAY_REQUEST_REJECTED",
      rejection: { httpStatus: 400 },
    });
    const entry = logged
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((line) => line["event"] === "model.request_rejected");
    expect(entry).toMatchObject({
      code: "AI_GATEWAY_REQUEST_REJECTED",
      httpStatus: 400,
      api: "anthropic-messages",
      modelRef: `magpie:${MODEL}`,
    });
    expect(String(entry?.["detail"])).toContain(
      "thinking.type: disabled is not supported for this model",
    );
    expect(String(entry?.["detail"])).not.toContain("把这段对话");
  });

  it("[ADR-0363] hands every answer to the availability record with the model, the answering provider and its words", async () => {
    const server = await messagesServer({
      status: 403,
      message: "The OpenCode Go subscription for this API key's workspace has ended.",
      provider: "opencode-go",
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answers: Parameters<NonNullable<PiModelTransportOptions["onResponse"]>>[0][] = [];

    const events = await invoke(server.baseUrl, false, MODEL, (answer) => answers.push(answer));

    expect(events.at(-1)).toMatchObject({
      type: "model.failed",
      errorCode: "AI_GATEWAY_AUTH_REJECTED",
    });
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({
      modelRef: `magpie:${MODEL}`,
      status: 403,
      provider: "opencode-go",
    });
    expect(answers[0]?.detail).toContain("subscription for this API key's workspace has ended");

    const accepted: typeof answers = [];
    const fine = await strictMessagesServer();
    await invoke(fine.baseUrl, false, MODEL, (answer) => accepted.push(answer));
    expect(accepted).toEqual([expect.objectContaining({ status: 200, detail: "" })]);
  });
});
