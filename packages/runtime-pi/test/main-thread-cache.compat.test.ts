import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  ModelInvocationUsage,
  ModelUsageObservation,
  RuntimeEvent,
  RuntimeProjection,
  RuntimeProjectionPort,
  RuntimeRequest,
  RuntimeToolDescriptor,
  RuntimeToolPort,
} from "@himawari-agent/application/runtime-port";
import { fixedTimeZone } from "@himawari-agent/application/runtime-port";
import { afterEach, describe, expect, it } from "vitest";
import { ConfiguredPiModelBindingPort, PiAgentRuntimeAdapter } from "../src/index.js";
import { allowAdmission, fixtureExecutionLease } from "./helpers/admission.js";
import { testModelEgress } from "./helpers/model-egress.js";

const NOW = "2026-12-17T00:00:00.000Z";
const MAIN_THREAD = "thread-main";
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

interface Seen {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

async function readBody(incoming: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function magpie() {
  const seen: Seen[] = [];
  const server = createServer(async (incoming, response) => {
    const body = JSON.parse(await readBody(incoming)) as Record<string, unknown>;
    const path = new URL(incoming.url ?? "/", "http://127.0.0.1").pathname;
    seen.push({
      path,
      body,
    });
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (path === "/v1/messages") {
      const event = (type: string, data: Record<string, unknown>) =>
        `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
      response.write(
        event("message_start", {
          message: {
            id: `msg-${seen.length}`,
            type: "message",
            role: "assistant",
            model: String(body["model"]),
            content: [],
            stop_reason: null,
            usage: {
              input_tokens: 12,
              output_tokens: 0,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 3000,
              cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 3000 },
            },
          },
        }),
      );
      response.write(
        event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
      );
      response.write(
        event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "好的" } }),
      );
      response.write(event("content_block_stop", { index: 0 }));
      response.write(
        event("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }),
      );
      response.end(event("message_stop", {}));
      return;
    }
    const frame = (delta: Record<string, unknown>, finish?: string) =>
      `data: ${JSON.stringify({
        id: "chatcmpl",
        model: String(body["model"]),
        choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }],
        ...(finish
          ? {
              usage: {
                prompt_tokens: 20,
                completion_tokens: 2,
                prompt_tokens_details: { cached_tokens: 0 },
              },
            }
          : {}),
      })}\n\n`;
    response.write(frame({ role: "assistant", content: "好的" }));
    response.write(frame({}, "stop"));
    response.end("data: [DONE]\n\n");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, seen };
}

class Projection implements RuntimeProjectionPort {
  async resolveProjection(): Promise<RuntimeProjection> {
    return {
      systemInstruction: "你是 Himawari，主人的个人助手。",
      history: [],
      prompt: { id: "prompt", content: "明天要带伞吗", occurredAt: NOW },
      contextBlocks: [],
    };
  }

  async captureHistory(input: { runId: RuntimeRequest["runId"] }) {
    return {
      runId: input.runId,
      operationKey: `snapshot:${input.runId}`,
      payloadRef: `native-${input.runId}`,
      dataClassification: "private" as const,
    };
  }

  async capture(): Promise<string> {
    return "captured";
  }

  async captureFinalAnswer(): Promise<string> {
    return "final-answer";
  }

  async proposeCompaction(): Promise<string> {
    return "compaction";
  }
}

class Tools implements RuntimeToolPort {
  async preflight() {
    return { allowed: true, permissionDecisionRef: "permission", reasonCode: "grant_allows" };
  }

  async execute() {
    return {
      outcome: "succeeded" as const,
      resultRef: "payload-tool-result",
      errorCode: null,
      externalActionId: null,
      modelContent: "搜索结果：晴。",
    };
  }

  async listAuthorized(): Promise<readonly RuntimeToolDescriptor[]> {
    return [
      {
        capabilityRef: "web-search",
        capabilityHandleRef: "handle-web-search",
        name: "web_search",
        description: "Search the web",
        parameters: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
          additionalProperties: false,
        },
      },
    ];
  }
}

const descriptor = (baseUrl: string, model: string, nativeApi: boolean) => ({
  ref: `magpie:${model}`,
  routingClass: "primary" as const,
  priority: 1,
  provider: "magpie" as const,
  model,
  version: "v1",
  name: model,
  api: "openai-completions" as const,
  ...(nativeApi ? { nativeApi: "anthropic-messages" as const } : {}),
  baseUrl,
  reasoning: false,
  input: ["text" as const],
  cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  contextWindow: 200_000,
  maxTokens: 4096,
  capabilities: ["text", "tool_calling"],
  disclosure: "external_remote" as const,
  secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
});

async function turn(model: string, threadId: string) {
  const server = await magpie();
  const usages: ModelUsageObservation[] = [];
  const settled: ModelInvocationUsage[] = [];
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      descriptor(server.baseUrl, "claude-2/claude-sonnet-5-5", true),
      descriptor(server.baseUrl, "opencode-go/deepseek-v4.1-flash", false),
    ],
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  const adapter = new PiAgentRuntimeAdapter({
    egress: testModelEgress(),
    projection: new Projection(),
    tools: new Tools(),
    models,
    cwd: process.cwd(),
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => NOW,
    admission: async (scope) => {
      const gate = allowAdmission(scope);
      return {
        ...gate,
        begin: async (input) => {
          const result = await gate.begin(input);
          if (result.disposition !== "fresh") return result;
          return {
            ...result,
            permit: {
              ...result.permit,
              settle: async (usage) => {
                settled.push(usage);
                await result.permit.settle(usage);
              },
            },
          };
        },
      };
    },
    logicalSlot: (run, ordinal) => `${run.runId}:cache:${ordinal}`,
    cacheRetention: async (request) => (request.threadId === MAIN_THREAD ? "long" : undefined),
    usage: {
      store: {
        record: async (observation) => {
          usages.push(observation);
        },
      },
      onFailure: () => undefined,
    },
  });
  const events: RuntimeEvent[] = [];
  for await (const event of adapter.run({
    ownerId: "owner-cache",
    agentId: "agent-cache",
    runId: "run-cache-1",
    executionLease: fixtureExecutionLease(),
    sessionId: "session-cache",
    threadId,
    modelRef: `magpie:${model}`,
    systemInstructionRef: "payload-system",
    contextEnvelopeRef: "payload-context",
    workerResultRefs: [],
    capabilityHandleRefs: ["handle-web-search"],
    budget: { maxTurns: 4 },
    correlationId: "correlation-cache",
    dataClassification: "private",
  } as unknown as RuntimeRequest))
    events.push(event);
  expect(events.at(-1)?.type, JSON.stringify(events)).toBe("runtime.completed");
  return { seen: server.seen, usages, settled };
}

function marks(body: Record<string, unknown>): unknown[] {
  const found: unknown[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) {
        if (key === "cache_control") found.push(entry);
        else walk(entry);
      }
    }
  };
  walk(body);
  return found;
}

describe("[ADR-0339-D1-D2] the main thread asks for the long cache on the model's own API", () => {
  it("sends a Claude model of the main thread to Magpie's Messages endpoint with one-hour marks on tools, system and the last message, and keeps the one-hour write it is told", async () => {
    const { seen, usages, settled } = await turn("claude-2/claude-sonnet-5-5", MAIN_THREAD);
    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request?.path).toBe("/v1/messages");
    const body = request?.body ?? {};
    const tools = body["tools"] as Record<string, unknown>[];
    expect(tools.at(-1)?.["cache_control"]).toEqual({ type: "ephemeral", ttl: "1h" });
    const system = body["system"] as Record<string, unknown>[];
    expect(system.at(-1)?.["cache_control"]).toEqual({ type: "ephemeral", ttl: "1h" });
    const messages = body["messages"] as { role: string; content: Record<string, unknown>[] }[];
    expect(messages.at(-1)).toMatchObject({ role: "system", content: [] });
    expect(messages.at(-2)?.content.at(-1)?.["cache_control"]).toEqual({
      type: "ephemeral",
      ttl: "1h",
    });
    expect(usages).toHaveLength(1);
    expect(usages[0]?.purpose).toBe("chat");
    expect(usages[0]?.cacheWriteTiers).toEqual({ fiveMinuteTokens: 0, oneHourTokens: 3000 });
    expect(settled).toMatchObject([{ cacheWriteTokens: 3000, cacheWriteOneHourTokens: 3000 }]);
  });

  it("REVERSE: a run outside the main thread on the same model marks the default lifetime only", async () => {
    const { seen } = await turn("claude-2/claude-sonnet-5-5", "thread-subtask");
    expect(seen[0]?.path).toBe("/v1/messages");
    const found = marks(seen[0]?.body ?? {});
    expect(found.length).toBeGreaterThan(0);
    for (const mark of found) expect(mark).toEqual({ type: "ephemeral" });
  });

  it("REVERSE: a model Magpie's catalog does not mark for the Messages endpoint stays on Chat Completions with no retention fields", async () => {
    const { seen, usages, settled } = await turn("opencode-go/deepseek-v4.1-flash", MAIN_THREAD);
    expect(seen[0]?.path).toBe("/v1/chat/completions");
    const body = seen[0]?.body ?? {};
    expect(body["prompt_cache_retention"]).toBeUndefined();
    expect(marks(body)).toEqual([]);
    expect(usages[0]?.cacheWriteTiers).toBeUndefined();
    expect(settled).toHaveLength(1);
    expect(settled[0]).not.toHaveProperty("cacheWriteOneHourTokens");
  });
});
