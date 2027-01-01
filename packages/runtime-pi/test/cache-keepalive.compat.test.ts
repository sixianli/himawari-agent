import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  ModelUsageObservation,
  RuntimeEvent,
  RuntimeProjection,
  RuntimeProjectionPort,
  RuntimeRequest,
  RuntimeToolDescriptor,
  RuntimeToolPort,
} from "@himawari-agent/application/runtime-port";
import { fixedTimeZone } from "@himawari-agent/application/runtime-port";
import {
  CHAT_IDENTITY,
  CHAT_SPEAK_FIRST_REMINDER,
  COMPACTION_SUMMARY_CLOSING,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CacheKeepaliveSnapshot,
  ConfiguredPiModelBindingPort,
  PiAgentRuntimeAdapter,
} from "../src/index.js";
import { requestPartsOf } from "../src/request-parts.js";
import { allowAdmission, fixtureExecutionLease } from "./helpers/admission.js";
import { testModelEgress } from "./helpers/model-egress.js";

const SUMMARY = "## 用户说过的话\n问过明天要不要带伞。";
const NOW = "2026-12-17T00:00:00.000Z";
const MAIN_THREAD = "thread-main";
const OWNER_THINKING_LEVEL = "medium";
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

interface Receipt {
  readonly read: number;
  readonly write5m: number;
  readonly write1h: number;
}

const WRITE_1H: Receipt = { read: 0, write5m: 0, write1h: 3000 };
const READ: Receipt = { read: 3000, write5m: 0, write1h: 0 };

async function magpie(receipts: Receipt[], refusedModel?: string) {
  const seen: Seen[] = [];
  const server = createServer(async (incoming, response) => {
    const body = JSON.parse(await readBody(incoming)) as Record<string, unknown>;
    const reply = JSON.stringify(body["messages"]).includes("不要接着对话") ? SUMMARY : "好的";
    const path = new URL(incoming.url ?? "/", "http://127.0.0.1").pathname;
    seen.push({
      path,
      body,
    });
    if (body["model"] === refusedModel) {
      response.writeHead(403, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "subscription has ended" } }));
      return;
    }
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
            usage: (() => {
              const receipt = receipts[Math.min(seen.length - 1, receipts.length - 1)] ?? WRITE_1H;
              return {
                input_tokens: 12,
                output_tokens: 0,
                cache_read_input_tokens: receipt.read,
                cache_creation_input_tokens: receipt.write5m + receipt.write1h,
                cache_creation: {
                  ephemeral_5m_input_tokens: receipt.write5m,
                  ephemeral_1h_input_tokens: receipt.write1h,
                },
              };
            })(),
          },
        }),
      );
      response.write(
        event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
      );
      response.write(
        event("content_block_delta", { index: 0, delta: { type: "text_delta", text: reply } }),
      );
      response.write(event("content_block_stop", { index: 0 }));
      response.write(
        event("message_delta", {
          delta: { stop_reason: body["max_tokens"] === 1 ? "max_tokens" : "end_turn" },
          usage: { output_tokens: body["max_tokens"] === 1 ? 1 : 2 },
        }),
      );
      response.end(event("message_stop", {}));
      return;
    }
    const receipt = receipts[Math.min(seen.length - 1, receipts.length - 1)] ?? WRITE_1H;
    const prompt = receipt.read + receipt.write5m + receipt.write1h;
    const frame = (delta: Record<string, unknown>, finish?: string) =>
      `data: ${JSON.stringify({
        id: "chatcmpl",
        model: String(body["model"]),
        choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }],
        ...(finish
          ? {
              usage: {
                prompt_tokens: prompt,
                completion_tokens: 2,
                prompt_tokens_details: { cached_tokens: 0 },
              },
            }
          : {}),
      })}\n\n`;
    response.write(frame({ role: "assistant", content: reply }));
    response.write(frame({}, "stop"));
    response.end("data: [DONE]\n\n");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, seen };
}

const ONE_PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

class Projection implements RuntimeProjectionPort {
  saved: readonly unknown[] | undefined;
  question = "明天要带伞吗";
  systemInstruction = "你是 Himawari，主人的个人助手。";
  outside = false;
  livePicture: RuntimeProjection["prompt"]["livePicture"];

  async resolveProjection(): Promise<RuntimeProjection> {
    return {
      systemInstruction: this.systemInstruction,
      history: [],
      prompt: {
        id: "prompt",
        content: this.question,
        occurredAt: NOW,
        ...(this.outside ? { from: "outside" as const } : {}),
        ...(this.livePicture ? { livePicture: this.livePicture } : {}),
      },
      contextBlocks: [],
      ...(this.saved ? { nativeHistory: { messages: this.saved, coveredRunIds: [] } } : {}),
    };
  }

  async captureHistory(input: { runId: RuntimeRequest["runId"]; messages?: readonly unknown[] }) {
    this.saved = JSON.parse(JSON.stringify(input.messages));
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
    return {
      allowed: true as const,
      permissionDecisionRef: "permission",
      reasonCode: "grant_allows",
    };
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

const descriptor = (
  baseUrl: string,
  model: string,
  nativeApi: boolean,
  contextWindow = 200_000,
) => ({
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
  reasoning: nativeApi,
  ...(nativeApi ? { thinkingLevels: ["low", "medium", "high"] } : {}),
  input: ["text" as const, "image" as const],
  cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  contextWindow,
  maxTokens: 4096,
  capabilities: ["text", "tool_calling"],
  disclosure: "external_remote" as const,
  secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
});

async function setup(
  model: string,
  threadId: string,
  receipts: Receipt[],
  thinkingLevel = OWNER_THINKING_LEVEL,
  saved?: readonly unknown[],
  kept: {
    readonly warmUntil?: number;
    readonly contextWindow?: number;
    readonly defaultModel?: string;
    readonly summaryFromRecord?: () => Promise<string | undefined>;
  } = {},
) {
  const server = await magpie(receipts, kept.defaultModel === undefined ? undefined : model);
  const answered: { readonly modelRef: string; readonly status: number }[] = [];
  const projection = new Projection();
  projection.saved = saved;
  const usages: ModelUsageObservation[] = [];
  const remembered: CacheKeepaliveSnapshot[] = [];
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      descriptor(server.baseUrl, "claude-2/claude-sonnet-5-5", true, kept.contextWindow),
      descriptor(server.baseUrl, "claude-2/claude-haiku-4-5", true),
      descriptor(server.baseUrl, "opencode-go/deepseek-v4.1-flash", false, kept.contextWindow),
    ],
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  const adapter = new PiAgentRuntimeAdapter({
    egress: testModelEgress(),
    projection,
    tools: new Tools(),
    models,
    cwd: process.cwd(),
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => NOW,
    admission: async (scope) => allowAdmission(scope),
    logicalSlot: (run, ordinal) => `${run.runId}:cache:${ordinal}`,
    onModelResponse: (_request, { modelRef, status }) => {
      answered.push({ modelRef, status });
    },
    ...(kept.defaultModel === undefined
      ? {}
      : {
          modelFallback: {
            fallbackRef: () => `magpie:${kept.defaultModel}`,
            unavailable: async (modelRef: string) =>
              answered.some((answer) => answer.modelRef === modelRef && answer.status === 403)
                ? {
                    provider: "opencode-go",
                    reason: "refused" as const,
                    httpStatus: 403,
                    detail: "subscription has ended",
                  }
                : undefined,
            recheck: async () => undefined,
          },
        }),
    ...(kept.summaryFromRecord ? { summaryFromRecord: kept.summaryFromRecord } : {}),
    cacheRetention: async (request) => (request.threadId === MAIN_THREAD ? "long" : undefined),
    cacheKeepalive: {
      turnStarted: () => () => undefined,
      keptWarmUntil: async () => kept.warmUntil,
      remember: async (_request, snapshot) => {
        remembered.push(JSON.parse(JSON.stringify(snapshot)) as CacheKeepaliveSnapshot);
      },
      onFailure: (error) => {
        throw error;
      },
    },
    usage: {
      store: {
        record: async (observation) => {
          usages.push(observation);
        },
      },
      onFailure: () => undefined,
    },
  });
  let turns = 0;
  const turn = async (question = projection.question) => {
    projection.question = question;
    turns += 1;
    const events: RuntimeEvent[] = [];
    for await (const event of adapter.run({
      ownerId: "owner-cache",
      agentId: "agent-cache",
      runId: `run-cache-${turns}`,
      executionLease: fixtureExecutionLease(),
      sessionId: "session-cache",
      threadId,
      modelRef: `magpie:${model}`,
      systemInstructionRef: "payload-system",
      contextEnvelopeRef: "payload-context",
      budget: { maxTurns: 4 },
      correlationId: "correlation-cache",
      dataClassification: "private",
      thinkingLevel,
    } as unknown as RuntimeRequest))
      events.push(event);
    expect(events.at(-1)?.type, JSON.stringify(events)).toBe("runtime.completed");
  };
  await turn();
  const replay = (snapshot: CacheKeepaliveSnapshot, modelRef = snapshot.modelRef) => ({
    ownerId: "owner-cache" as RuntimeRequest["ownerId"],
    agentId: "agent-cache" as RuntimeRequest["agentId"],
    threadId: threadId as NonNullable<RuntimeRequest["threadId"]>,
    runId: "cache-keepalive:1" as RuntimeRequest["runId"],
    executionLease: fixtureExecutionLease(),
    dataClassification: "private" as const,
    modelRef,
    request: snapshot.request,
    admission: async (scope: Parameters<typeof allowAdmission>[0]) => allowAdmission(scope),
  });
  const warm = (snapshot: CacheKeepaliveSnapshot, modelRef?: string) =>
    adapter.warmCache(replay(snapshot, modelRef));
  return {
    seen: server.seen,
    usages,
    remembered,
    warm,
    adapter,
    projection,
    replay,
    turn,
    answered,
  };
}

describe("[ADR-0339-D3] the main thread's last request is kept warm between turns", () => {
  it("remembers the last main-thread request with the retention, refresh time and rewrite cost read from the receipt and the catalog", async () => {
    const { remembered } = await setup("claude-2/claude-sonnet-5-5", MAIN_THREAD, [WRITE_1H]);
    expect(remembered).toHaveLength(1);
    expect(remembered[0]).toMatchObject({
      modelRef: "magpie:claude-2/claude-sonnet-5-5",
      retentionMs: 3_600_000,
      promptTokens: 3012,
      sentAt: NOW,
      nextAt: "2026-12-17T00:54:00.000Z",
      rewriteCostMicros: 11_446,
    });
  });

  it("replays the stored request byte for byte apart from the output limit, records it as keepalive and charges what was read", async () => {
    const { seen, usages, remembered, warm } = await setup(
      "claude-2/claude-sonnet-5-5",
      MAIN_THREAD,
      [WRITE_1H, READ],
    );
    const snapshot = remembered[0];
    if (snapshot === undefined) throw new Error("nothing remembered");
    expect(await warm(snapshot)).toEqual({ outcome: "warmed", costMicros: 634 });
    expect(seen).toHaveLength(2);
    const [real, replay] = seen;
    expect(replay?.path).toBe("/v1/messages");
    expect(replay?.body["max_tokens"]).toBe(1);
    const { max_tokens: _real, ...realRest } = real?.body ?? {};
    const { max_tokens: _replay, ...replayRest } = replay?.body ?? {};
    expect(JSON.stringify(replayRest)).toBe(JSON.stringify(realRest));
    expect(usages.map(({ purpose }) => purpose)).toEqual(["chat", "cache-keepalive"]);
  });

  it("[ADR-0401-D11] sends the picture that went with the words, and stores the request without it", async () => {
    const { seen, remembered, projection, turn } = await setup(
      "claude-2/claude-sonnet-5-5",
      MAIN_THREAD,
      [WRITE_1H],
    );
    projection.livePicture = { mimeType: "image/png", data: ONE_PIXEL };
    await turn("这个是什么");
    expect(JSON.stringify(seen.at(-1)?.body)).toContain(ONE_PIXEL);
    expect(remembered).toHaveLength(2);
    expect(JSON.stringify(remembered.at(-1)?.request)).toContain("这个是什么");
    expect(JSON.stringify(remembered)).not.toContain(ONE_PIXEL);
  });

  it("[ADR-0363-D6] keeps the default model's cache warm when the chosen model was refused and the default answered", async () => {
    const { remembered, warm, answered } = await setup(
      "opencode-go/deepseek-v4.1-flash",
      MAIN_THREAD,
      [WRITE_1H, WRITE_1H, READ],
      "off",
      undefined,
      { defaultModel: "claude-2/claude-sonnet-5-5" },
    );
    expect(remembered.map(({ modelRef }) => modelRef)).toEqual([
      "magpie:claude-2/claude-sonnet-5-5",
    ]);
    const snapshot = remembered[0];
    if (snapshot === undefined) throw new Error("nothing remembered");
    expect(await warm(snapshot)).toMatchObject({ outcome: "warmed" });
    expect(answered).toEqual([
      { modelRef: "magpie:opencode-go/deepseek-v4.1-flash", status: 403 },
      { modelRef: "magpie:claude-2/claude-sonnet-5-5", status: 200 },
      { modelRef: "magpie:claude-2/claude-sonnet-5-5", status: 200 },
    ]);
  });

  it("[I-261216-3h52] asks a Claude that thinks only adaptively for adaptive thinking at the owner's level, so the main chat with thinking on is kept warm", async () => {
    const { seen, remembered, warm } = await setup(
      "claude-2/claude-sonnet-5-5",
      MAIN_THREAD,
      [WRITE_1H, READ],
      "medium",
    );
    expect(seen[0]?.body["thinking"]).toMatchObject({ type: "adaptive", display: "summarized" });
    expect((seen[0]?.body["messages"] as unknown[]).at(-1)).toEqual({
      role: "system",
      content: [],
      output_config: { effort: "medium" },
    });
    expect(remembered).toHaveLength(1);
    const snapshot = remembered[0];
    if (snapshot === undefined) throw new Error("nothing remembered");
    expect(await warm(snapshot)).toEqual({ outcome: "warmed", costMicros: 634 });
    expect(seen[1]?.body["thinking"]).toEqual(seen[0]?.body["thinking"]);
    expect(seen[1]?.body["output_config"]).toEqual(seen[0]?.body["output_config"]);
    expect(seen[1]?.body["messages"]).toEqual(seen[0]?.body["messages"]);
  });

  it("REVERSE: a Claude that thinks on a token budget, with thinking on, is remembered but not kept warm because the replay's output limit would change the budget", async () => {
    const { seen, remembered } = await setup("claude-2/claude-haiku-4-5", MAIN_THREAD, [WRITE_1H]);
    expect(seen[0]?.body["thinking"]).toMatchObject({ type: "enabled" });
    expect(remembered).toMatchObject([{ request: { keepWarm: false } }]);
  });

  it("stops when the replay wrote the cache again instead of reading it", async () => {
    const { remembered, warm } = await setup("claude-2/claude-sonnet-5-5", MAIN_THREAD, [
      WRITE_1H,
      WRITE_1H,
    ]);
    const snapshot = remembered[0];
    if (snapshot === undefined) throw new Error("nothing remembered");
    expect(await warm(snapshot)).toMatchObject({ outcome: "stop", reason: "not_read_from_cache" });
  });

  it("stops without sending when the model behind the reference is no longer the one that wrote the cache", async () => {
    const { seen, remembered, warm } = await setup("claude-2/claude-sonnet-5-5", MAIN_THREAD, [
      WRITE_1H,
    ]);
    const snapshot = remembered[0];
    if (snapshot === undefined) throw new Error("nothing remembered");
    expect(await warm(snapshot, "magpie:opencode-go/deepseek-v4.1-flash")).toEqual({
      outcome: "stop",
      reason: "model_changed",
    });
    expect(seen).toHaveLength(1);
  });

  it("REVERSE: a model whose receipt does not say how long the cache is kept is remembered for an hour but not kept warm", async () => {
    const { remembered } = await setup(
      "opencode-go/deepseek-v4.1-flash",
      MAIN_THREAD,
      [WRITE_1H],
      "off",
    );
    expect(remembered).toMatchObject([
      {
        modelRef: "magpie:opencode-go/deepseek-v4.1-flash",
        retentionMs: 3_600_000,
        nextAt: "2026-12-17T00:54:00.000Z",
        promptTokens: 3_000,
        request: { keepWarm: false },
      },
    ]);
  });

  it("REVERSE: a conversation that is not the main thread is not kept warm", async () => {
    const { remembered } = await setup("claude-2/claude-sonnet-5-5", "thread-subtask", [WRITE_1H]);
    expect(remembered).toEqual([]);
  });
});

describe("[ADR-0387-D1] compacting the main thread while the owner is away", () => {
  const MODEL = "claude-2/claude-sonnet-5-5";
  const LARGE: Receipt = { read: 0, write5m: 0, write1h: 160_000 };
  const longHistory = [0, 1, 2].flatMap((index) => {
    const at = Date.parse("2026-12-16T00:00:00.000Z") + index * 60_000;
    return [
      {
        role: "user",
        content: [{ type: "text", text: `旧问题${index} ${"alpha bravo ".repeat(6_000)}` }],
        timestamp: at,
      },
      {
        role: "assistant",
        api: "anthropic-messages",
        provider: "magpie",
        model: MODEL,
        content: [{ type: "text", text: `旧回答${index}` }],
        usage: {
          input: 10,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 11,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: at + 1_000,
      },
    ];
  });
  const contents = (body: Record<string, unknown> | undefined) =>
    (body?.["messages"] as { role: string; content: unknown }[]).map(({ role, content }) => ({
      role,
      content: JSON.parse(
        JSON.stringify(content, (key, value) => (key === "cache_control" ? undefined : value)),
      ),
    }));

  async function away(receipts: Receipt[] = [LARGE], history: readonly unknown[] = longHistory) {
    const f = await setup(MODEL, MAIN_THREAD, receipts, OWNER_THINKING_LEVEL, history);
    const snapshot = f.remembered[0];
    if (snapshot === undefined) throw new Error("nothing remembered");
    const idle = {
      ...f.replay(snapshot),
      history: f.projection.saved ?? [],
      promptTokens: snapshot.promptTokens,
    };
    return { ...f, snapshot, idle };
  }

  it("summarizes from the cached conversation, and the next turn reads exactly what was cached afterwards", async () => {
    const f = await away();
    const result = await f.adapter.compactWhileIdle(f.idle);
    if (result.outcome !== "compacted") throw new Error(JSON.stringify(result));
    const [asked, summarized] = f.seen;
    expect(contents(summarized?.body).slice(0, contents(asked?.body).length)).toEqual(
      contents(asked?.body),
    );
    expect(summarized?.body["system"]).toEqual(asked?.body["system"]);
    expect(summarized?.body["tools"]).toEqual(asked?.body["tools"]);
    expect(result.messages[0]).toMatchObject({
      role: "compactionSummary",
      summary: `${SUMMARY}\n\n${COMPACTION_SUMMARY_CLOSING.text}`,
    });
    expect(JSON.stringify(result.messages)).not.toContain("旧问题0");
    expect(result.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: "好的" }],
    });

    const next = await f.adapter.cacheAfterCompaction({ ...f.idle, history: result.messages });
    expect(next).toMatchObject({ promptTokens: 160_012, retentionMs: 3_600_000 });
    f.projection.saved = JSON.parse(JSON.stringify(result.messages));
    await f.turn("那后天呢");
    const [, , cached, answered] = f.seen;
    const sent = contents(cached?.body);
    expect(sent.at(-1)).toEqual({ role: "system", content: [] });
    const primed = sent.slice(0, -1);
    expect(primed.at(-1)?.role).toBe("user");
    expect(contents(answered?.body).slice(0, primed.length)).toEqual(primed);
    expect(answered?.body["system"]).toEqual(cached?.body["system"]);
    expect(answered?.body["tools"]).toEqual(cached?.body["tools"]);
    expect(f.usages.map(({ purpose }) => purpose)).toEqual([
      "chat",
      "compaction",
      "cache-keepalive",
      "chat",
    ]);
  });

  it("[I-261216-3h52] keeps a result cleared before the summary cleared in the request it caches, so the next turn still reads it", async () => {
    const at = Date.parse("2026-12-16T00:10:00.000Z");
    const small = {
      input: 10,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 11,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const lookedUp = [
      { role: "user", content: [{ type: "text", text: "再查一个" }], timestamp: at },
      {
        role: "assistant",
        api: "anthropic-messages",
        provider: "magpie",
        model: MODEL,
        content: [
          { type: "toolCall", id: "seen-0", name: "web_search", arguments: { query: "q" } },
        ],
        usage: small,
        stopReason: "toolUse",
        timestamp: at + 1,
      },
      {
        role: "toolResult",
        toolCallId: "seen-0",
        toolName: "web_search",
        content: [{ type: "text", text: `seen-0 ${"charlie delta ".repeat(1_500)}` }],
        isError: false,
        timestamp: at + 2,
        himawariClearedAt: at + 3,
      },
      {
        role: "assistant",
        api: "anthropic-messages",
        provider: "magpie",
        model: MODEL,
        content: [{ type: "text", text: "查到了" }],
        usage: small,
        stopReason: "stop",
        timestamp: at + 4,
      },
    ];
    const f = await away([LARGE], [...longHistory, ...lookedUp]);
    const result = await f.adapter.compactWhileIdle(f.idle);
    if (result.outcome !== "compacted") throw new Error(JSON.stringify(result));
    expect(JSON.stringify(result.messages)).toContain("himawariClearedAt");
    await f.adapter.cacheAfterCompaction({ ...f.idle, history: result.messages });
    f.projection.saved = JSON.parse(JSON.stringify(result.messages));
    await f.turn("那后天呢");
    const [, , cached, answered] = f.seen;
    const primed = contents(cached?.body);
    expect(JSON.stringify(cached?.body["messages"])).not.toContain("charlie delta");
    expect(contents(answered?.body).slice(0, primed.length)).toEqual(primed);
  });

  it("compacts for a model that never says how long it keeps its cache", async () => {
    const f = await setup(
      "opencode-go/deepseek-v4.1-flash",
      MAIN_THREAD,
      [LARGE],
      "off",
      longHistory,
    );
    const snapshot = f.remembered[0];
    if (snapshot === undefined) throw new Error("nothing remembered");
    const result = await f.adapter.compactWhileIdle({
      ...f.replay(snapshot),
      history: f.projection.saved ?? [],
      promptTokens: snapshot.promptTokens,
    });
    if (result.outcome !== "compacted") throw new Error(JSON.stringify(result));
    expect(result.messages[0]).toMatchObject({
      role: "compactionSummary",
      summary: `${SUMMARY}\n\n${COMPACTION_SUMMARY_CLOSING.text}`,
    });
    expect(JSON.stringify(result.messages)).not.toContain("旧问题0");
    expect(f.usages.map(({ purpose }) => purpose)).toEqual(["chat", "compaction"]);
  });

  it.each([
    ["从记录接着管", 1, "从记录接着管"],
    [undefined, 2, "问过明天要不要带伞"],
  ])(
    "while idle, a kept record (%s) replaces the summary the model would write",
    async (record, requests, summary) => {
      const f = await setup(MODEL, MAIN_THREAD, [LARGE], OWNER_THINKING_LEVEL, longHistory, {
        summaryFromRecord: async () => record,
      });
      const snapshot = f.remembered[0];
      if (snapshot === undefined) throw new Error("nothing remembered");
      const result = await f.adapter.compactWhileIdle({
        ...f.replay(snapshot),
        history: f.projection.saved ?? [],
        promptTokens: snapshot.promptTokens,
      });
      if (result.outcome !== "compacted") throw new Error(JSON.stringify(result));
      expect(f.seen).toHaveLength(requests);
      expect(JSON.stringify(result.messages[0])).toContain(summary);
    },
  );

  const endingOnATool = (history: readonly unknown[], results: readonly string[]) => {
    const { content: _content, ...answer } = history.at(-1) as Record<string, unknown>;
    const at = Number(answer["timestamp"]);
    return [
      ...history.slice(0, -1),
      {
        ...answer,
        content: [{ type: "toolCall", id: "skip-1", name: "reply_skip", arguments: {} }],
        stopReason: "toolUse",
      },
      ...results.map((toolCallId) => ({
        role: "toolResult",
        toolCallId,
        toolName: "reply_skip",
        content: [{ type: "text", text: "这一轮到此为止" }],
        isError: false,
        timestamp: at + 1,
      })),
    ];
  };

  it("[I-261231-poem] compacts after a round that a tool ended, such as one with nothing to say", async () => {
    const f = await away();
    const result = await f.adapter.compactWhileIdle({
      ...f.idle,
      history: endingOnATool(f.idle.history, ["skip-1"]),
    });
    if (result.outcome !== "compacted") throw new Error(JSON.stringify(result));
    expect(JSON.stringify(f.seen[1]?.body["messages"])).toContain("这一轮到此为止");
    expect(JSON.stringify(result.messages)).not.toContain("旧问题0");
    expect(result.messages.at(-1)).toMatchObject({ role: "toolResult", toolCallId: "skip-1" });
    f.projection.saved = JSON.parse(JSON.stringify(result.messages));
    await f.turn("那后天呢");
    expect(JSON.stringify(f.seen[2]?.body["messages"])).toContain("那后天呢");
  });

  it.each([
    ["has no result yet", []],
    ["got someone else's result", ["other-1"]],
  ])("[I-261231-poem] REVERSE: leaves a round alone whose tool call %s", async (_why, results) => {
    const f = await away();
    expect(
      await f.adapter.compactWhileIdle({
        ...f.idle,
        history: endingOnATool(f.idle.history, results),
      }),
    ).toEqual({ outcome: "not_needed" });
    expect(f.seen).toHaveLength(1);
  });

  it("REVERSE: leaves a conversation below the idle line alone", async () => {
    const f = await away([{ read: 0, write5m: 0, write1h: 90_000 }]);
    expect(await f.adapter.compactWhileIdle(f.idle)).toEqual({ outcome: "not_needed" });
    expect(f.seen).toHaveLength(1);
  });

  it("REVERSE: does not compact again when nothing was said since the last summary", async () => {
    const f = await away();
    const result = await f.adapter.compactWhileIdle(f.idle);
    if (result.outcome !== "compacted") throw new Error(JSON.stringify(result));
    expect(await f.adapter.compactWhileIdle({ ...f.idle, history: result.messages })).toEqual({
      outcome: "not_needed",
    });
    expect(f.seen).toHaveLength(2);
  });

  it("REVERSE: does not compact when the saved history has moved past the remembered request", async () => {
    const f = await away();
    expect(
      await f.adapter.compactWhileIdle({
        ...f.idle,
        history: [...f.idle.history, { role: "user", content: "还在吗", timestamp: 9 }],
      }),
    ).toEqual({ outcome: "not_needed" });
    expect(f.seen).toHaveLength(1);
  });

  it("gives up when a message arrives while the summary is being written", async () => {
    const f = await away();
    const arrived = new AbortController();
    const compacting = f.adapter.compactWhileIdle({ ...f.idle, signal: arrived.signal });
    arrived.abort();
    expect(await compacting).toEqual({ outcome: "abandoned" });
  });
});

describe("[ADR-0410-D1] the reminder to speak first reaches the model only when it is needed", () => {
  const MODEL = "opencode-go/deepseek-v4.1-flash";
  const at = Date.parse("2026-12-16T00:00:00.000Z");
  const reply = (content: unknown[], stopReason: string, timestamp: number) => ({
    role: "assistant",
    api: "openai-completions",
    provider: "magpie",
    model: MODEL,
    content,
    usage: {
      input: 10,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 11,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp,
  });
  const look = { type: "toolCall", id: "seen-0", name: "web_search", arguments: { query: "q" } };
  const lookedUp = (...before: unknown[]) => [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: "<himawari-context>\n时间\n</himawari-context>\n\n<owner-message>\n查天气\n</owner-message>",
        },
      ],
      timestamp: at,
    },
    reply([...before, look], "toolUse", at + 1),
    {
      role: "toolResult",
      toolCallId: "seen-0",
      toolName: "web_search",
      content: [{ type: "text", text: "晴" }],
      isError: false,
      timestamp: at + 2,
    },
    reply([{ type: "text", text: "晴天" }], "stop", at + 3),
  ];
  const spoke = { type: "text", text: "我查下天气。" };

  async function asked(
    history: readonly unknown[],
    change: (projection: Projection) => void = () => undefined,
  ) {
    const f = await setup(MODEL, MAIN_THREAD, [WRITE_1H], "off", history);
    f.projection.saved = history;
    f.projection.systemInstruction = CHAT_IDENTITY.text;
    change(f.projection);
    await f.turn("明天呢");
    return f.seen.at(-1)?.body as { messages: { role: string; content: unknown }[] };
  }
  const newest = async (...input: Parameters<typeof asked>) =>
    JSON.stringify((await asked(...input)).messages.at(-1));

  it("is named on its own in the parts the developer page lists", async () => {
    const parts = requestPartsOf(JSON.stringify(await asked(lookedUp())));
    expect(parts?.filter(({ section }) => section === "material").at(-1)?.kind).toBe(
      "speak-first-reminder",
    );
  });

  it("is part of the newest message while a silent round is still in view", async () => {
    expect(await newest(lookedUp())).toContain(CHAT_SPEAK_FIRST_REMINDER.text);
  });

  it("REVERSE: is not sent when the rounds in view spoke first, or when an outside event woke it", async () => {
    expect(await newest(lookedUp(spoke))).not.toContain(CHAT_SPEAK_FIRST_REMINDER.text);
    expect(
      await newest(lookedUp(), (projection) => {
        projection.outside = true;
      }),
    ).not.toContain(CHAT_SPEAK_FIRST_REMINDER.text);
  });
});

describe("[ADR-0410-D3] the main chat is summarized behind the talk instead of in the middle of it", () => {
  const MODEL = "opencode-go/deepseek-v4.1-flash";
  const receiptOf = (tokens: number): Receipt => ({ read: 0, write5m: 0, write1h: tokens });
  const rounds = (lastPromptTokens: number) =>
    [0, 1, 2].flatMap((index) => {
      const at = Date.parse("2026-12-16T00:00:00.000Z") + index * 60_000;
      const input = index === 2 ? lastPromptTokens : 10;
      return [
        {
          role: "user",
          content: [{ type: "text", text: `旧问题${index} ${"alpha bravo ".repeat(6_000)}` }],
          timestamp: at,
        },
        {
          role: "assistant",
          api: "openai-completions",
          provider: "magpie",
          model: MODEL,
          content: [{ type: "text", text: `旧回答${index}` }],
          usage: {
            input,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: input + 1,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: at + 1_000,
        },
      ];
    });
  const purposes = (f: Awaited<ReturnType<typeof setup>>) => f.usages.map(({ purpose }) => purpose);

  async function nearTheLine(tokens: number) {
    const f = await setup(MODEL, MAIN_THREAD, [receiptOf(tokens)], "off", rounds(10));
    const snapshot = f.remembered[0];
    if (snapshot === undefined) throw new Error("nothing remembered");
    return {
      ...f,
      snapshot,
      ahead: {
        ...f.replay(snapshot),
        ahead: true,
        history: f.projection.saved ?? [],
        promptTokens: snapshot.promptTokens,
      },
    };
  }

  it("keeps what was said while the summary was written, word for word, after it", async () => {
    const f = await nearTheLine(150_000);
    expect(f.snapshot.compactAhead).toBe(true);
    const result = await f.adapter.compactWhileIdle(f.ahead);
    if (result.outcome !== "compacted") throw new Error(JSON.stringify(result));
    await f.turn("写摘要时说的第一条");
    await f.turn("写摘要时说的第二条");
    const messages = result.messagesLater(f.projection.saved ?? []) ?? [];
    expect(messages[0]).toMatchObject({
      role: "compactionSummary",
      summary: `${SUMMARY}\n\n${COMPACTION_SUMMARY_CLOSING.text}`,
    });
    const kept = JSON.stringify(messages);
    expect(kept).not.toContain("旧问题0");
    expect(kept).toContain("写摘要时说的第一条");
    expect(kept).toContain("写摘要时说的第二条");
    expect(messages.slice(-4)).toEqual((f.projection.saved ?? []).slice(-4));

    f.projection.saved = JSON.parse(JSON.stringify(messages));
    await f.turn("换上以后的一句");
    const asked = JSON.stringify(f.seen.at(-1)?.body["messages"]);
    expect(asked).toContain("写摘要时说的第二条");
    expect(asked).not.toContain("旧问题0");
    expect(purposes(f)).toEqual(["chat", "compaction", "chat", "chat", "chat"]);
  });

  it("REVERSE: gives nothing to swap in when the history is no longer the one it summarized", async () => {
    const f = await nearTheLine(150_000);
    const result = await f.adapter.compactWhileIdle(f.ahead);
    if (result.outcome !== "compacted") throw new Error(JSON.stringify(result));
    expect(result.messagesLater((f.projection.saved ?? []).slice(2))).toBeUndefined();
    expect(result.messagesLater([...(f.projection.saved ?? []), ...result.messages])).toBe(
      undefined,
    );
  });

  it("REVERSE: does not ask for a summary before four fifths of the line", async () => {
    const f = await nearTheLine(140_000);
    expect(f.snapshot.compactAhead).toBe(false);
    expect(await f.adapter.compactWhileIdle(f.ahead)).toEqual({ outcome: "not_needed" });
    expect(purposes(f)).toEqual(["chat"]);
  });

  it.each([
    ["the main chat goes on past the line", MAIN_THREAD, 320_000, 1_000_000, ["chat"]],
    [
      "the main chat stops once the window is full",
      MAIN_THREAD,
      190_000,
      200_000,
      ["compaction", "chat"],
    ],
    [
      "another conversation still stops at the line",
      "thread-other",
      320_000,
      1_000_000,
      ["compaction", "chat"],
    ],
  ])("%s", async (_name, thread, tokens, contextWindow, expected) => {
    const f = await setup(MODEL, thread, [receiptOf(5_000)], "off", rounds(tokens), {
      contextWindow,
    });
    expect(purposes(f)).toEqual(expected);
  });
});

describe("[I-261216-3h52] old results are cleared only when the cache is really gone, and stay cleared", () => {
  const MODEL = "claude-2/claude-sonnet-5-5";
  const MINUTE = 60_000;
  const PAGE = "alpha bravo ".repeat(3_000);
  const usage = (prompt: number, oneHour = 0) => ({
    input: 10,
    output: 1,
    cacheRead: prompt - 10 - oneHour,
    cacheWrite: oneHour,
    cacheWrite1h: oneHour,
    totalTokens: prompt + 1,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  });
  const lookedUp = (at: number) => [
    { role: "user", content: [{ type: "text", text: "查五个网页" }], timestamp: at },
    ...["r-0", "r-1", "r-2", "r-3", "r-4"].flatMap((id, index) => [
      {
        role: "assistant",
        api: "anthropic-messages",
        provider: "magpie",
        model: MODEL,
        content: [{ type: "toolCall", id, name: "web_search", arguments: { query: id } }],
        usage: usage(1_000 + index * 12_000),
        stopReason: "toolUse",
        timestamp: at + 10 * (index + 1),
      },
      {
        role: "toolResult",
        toolCallId: id,
        toolName: "web_search",
        content: [{ type: "text", text: `${id} ${PAGE}` }],
        isError: false,
        timestamp: at + 10 * (index + 1) + 1,
      },
    ]),
    {
      role: "assistant",
      api: "anthropic-messages",
      provider: "magpie",
      model: MODEL,
      content: [{ type: "text", text: "五个都查完了" }],
      usage: usage(70_000, 9_000),
      stopReason: "stop",
      timestamp: at + 100,
    },
  ];
  const sentText = (body: Record<string, unknown> | undefined) =>
    JSON.stringify(body?.["messages"]);
  const contents = (body: Record<string, unknown> | undefined) =>
    (body?.["messages"] as { role: string; content: unknown }[]).map(({ role, content }) => ({
      role,
      content: JSON.parse(
        JSON.stringify(content, (key, value) => (key === "cache_control" ? undefined : value)),
      ),
    }));

  it("leaves earlier results in place at the start of a turn the keepalive kept warm, though the last real call was 79 minutes ago", async () => {
    const f = await setup(
      MODEL,
      MAIN_THREAD,
      [READ],
      OWNER_THINKING_LEVEL,
      lookedUp(Date.now() - 79 * MINUTE),
      {
        warmUntil: Date.now() + 30 * MINUTE,
      },
    );
    expect(sentText(f.seen[0]?.body)).toContain("r-0 alpha bravo");
    expect(sentText(f.seen[0]?.body)).toContain("r-1 alpha bravo");
    expect(JSON.stringify(f.projection.saved)).not.toContain("himawariClearedAt");
  });

  it("REVERSE: clears the older results at the start of a turn when nothing kept the cache warm past an hour", async () => {
    const f = await setup(
      MODEL,
      MAIN_THREAD,
      [WRITE_1H],
      OWNER_THINKING_LEVEL,
      lookedUp(Date.now() - 79 * MINUTE),
    );
    expect(sentText(f.seen[0]?.body)).not.toContain("r-0 alpha bravo");
    expect(sentText(f.seen[0]?.body)).not.toContain("r-1 alpha bravo");
    expect(sentText(f.seen[0]?.body)).toContain("r-2 alpha bravo");
    const saved = f.projection.saved as { toolCallId?: string; himawariClearedAt?: number }[];
    expect(
      saved
        .filter((message) => message.himawariClearedAt !== undefined)
        .map(({ toolCallId }) => toolCallId),
    ).toEqual(["r-0", "r-1"]);
  });

  it("keeps what an earlier turn cleared after a release moves the clearing line, so the next turn continues the cached request", async () => {
    const before = await setup(
      MODEL,
      MAIN_THREAD,
      [WRITE_1H],
      OWNER_THINKING_LEVEL,
      lookedUp(Date.now() - 79 * MINUTE),
    );
    const after = await setup(
      MODEL,
      MAIN_THREAD,
      [READ],
      OWNER_THINKING_LEVEL,
      before.projection.saved,
      {
        warmUntil: Date.now() + 30 * MINUTE,
        contextWindow: 1_000_000,
      },
    );
    const cached = contents(before.seen[0]?.body);
    expect(contents(after.seen[0]?.body).slice(0, cached.length)).toEqual(cached);
    expect(sentText(after.seen[0]?.body)).not.toContain("r-0 alpha bravo");
  });
});
