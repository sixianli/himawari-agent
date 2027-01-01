import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  EnvelopePayloadProtector,
  RestrictedSecretFileSource,
} from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import { runAskLastAgain } from "../../apps/agent-service/src/ask-last-again.ts";

const TEMPLATE = fileURLToPath(
  new URL(
    "../../scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json",
    import.meta.url,
  ),
);
const KEY = ["gateway", "fixture", "key"].join("-");
const SAID_ALOUD = ["Tulip", "4471", "boat"].join("-");
const PICTURE = Buffer.alloc(900, 3).toString("base64");
const NOW = "2026-12-31T05:58:45.000Z";
const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const usage = { input: 9, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 10 };
const TALK = {
  systemPrompt: "你在聊天。",
  messages: [
    {
      role: "user",
      content: [
        { type: "text", text: `这是阳台的花。我的密码是 ${SAID_ALOUD}` },
        { type: "image", data: PICTURE, mimeType: "image/png" },
      ],
      timestamp: 1,
    },
    {
      role: "assistant",
      api: "openai-completions",
      stopReason: "stop",
      content: [
        { type: "thinking", thinking: "看着像郁金香", thinkingSignature: "reasoning_content" },
        { type: "text", text: "是郁金香。" },
      ],
      usage: { ...usage, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      timestamp: 2,
    },
    { role: "user", content: "几天浇一次水？", timestamp: 3 },
  ],
  tools: [
    { name: "weather", description: "查天气", parameters: { type: "object", properties: {} } },
  ],
};

async function gateway(status: number) {
  const asked: { readonly session: unknown; readonly body: Record<string, unknown> }[] = [];
  const server: Server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    if (!request.url?.endsWith("/chat/completions")) {
      response.writeHead(404).end("{}");
      return;
    }
    asked.push({
      session: request.headers["x-magpie-session"],
      body: JSON.parse(Buffer.concat(parts).toString("utf8")),
    });
    response.writeHead(status, { "content-type": "text/event-stream" });
    if (status !== 200) return void response.end("{}");
    const event = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
    response.write(event({ choices: [{ delta: { reasoning_content: "想" } }] }));
    response.write(event({ choices: [{ delta: { content: "两三天。" } }] }));
    response.write(
      event({
        choices: [],
        usage: {
          prompt_tokens: 40,
          completion_tokens: 5,
          prompt_tokens_details: { cached_tokens: 30 },
        },
      }),
    );
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return { asked, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

const BEFORE_SHORTENING = [
  {
    role: "user",
    content: [
      { type: "text", text: "窗台上这盆是什么？" },
      { type: "image", data: PICTURE, mimeType: "image/png" },
    ],
    timestamp: 1,
  },
  {
    role: "assistant",
    api: "openai-completions",
    provider: "magpie",
    model: "plan/earlier",
    stopReason: "toolUse",
    content: [{ type: "toolCall", id: "call-1", name: "weather", arguments: { town: "青石镇" } }],
    usage: { ...usage, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    timestamp: 2,
  },
  {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "weather",
    isError: false,
    content: [{ type: "text", text: "晴，二十度" }],
    timestamp: 3,
  },
  { role: "user", content: "那要搬进屋吗？", timestamp: 4 },
];

async function keepHistory(
  databasePath: string,
  protector: EnvelopePayloadProtector,
  { ownerId, agentId }: { readonly ownerId: string; readonly agentId: string },
  heavierAt: string,
) {
  const kept = await Promise.all(
    BEFORE_SHORTENING.map((message, index) =>
      protector.protect({
        ownerId: ownerId as never,
        agentId: agentId as never,
        ref: `payload-message-${index}` as never,
        dataClassification: "private",
        contentType: "application/json",
        plaintext: new TextEncoder().encode(JSON.stringify(message)),
        createdAt: NOW as never,
      }),
    ),
  );
  const database = await openMigratedDatabase(databasePath);
  const segment = database.prepare(
    `INSERT INTO conversation_segments (id, owner_id, agent_id, run_id, parent_segment_id,
       parent_length, created_at) VALUES (?, ?, ?, 'run-heavier', ?, ?, ?)`,
  );
  segment.run("segment-first", ownerId, agentId, null, 0, heavierAt);
  segment.run("segment-second", ownerId, agentId, "segment-first", 2, heavierAt);
  segment.run("segment-shortened", ownerId, agentId, null, 0, NOW);
  for (const [index, payload] of kept.entries()) {
    database
      .prepare(
        `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
           content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type,
           encryption_metadata_json)
         VALUES (?, ?, ?, 'private', 'sqlite_blob', ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(
        payload.ref,
        ownerId,
        agentId,
        payload.ciphertext,
        payload.contentDigest,
        payload.encryption.algorithm,
        payload.encryption.keyRef,
        NOW,
        payload.contentType,
        JSON.stringify(payload.encryption),
      );
    database
      .prepare(
        `INSERT INTO run_payload_artifacts (owner_id, agent_id, run_id, purpose, operation_key,
           payload_ref, content_digest, content_type, classification, created_at)
         VALUES (?, ?, 'run-heavier', 'runtime_history', ?, ?, ?, ?, 'private', ?)`,
      )
      .run(
        ownerId,
        agentId,
        `message:${index}`,
        payload.ref,
        payload.contentDigest,
        payload.contentType,
        NOW,
      );
    const item = database.prepare(
      `INSERT INTO conversation_items (segment_id, position, owner_id, agent_id, message_run_id,
         operation_key) VALUES (?, ?, ?, ?, 'run-heavier', ?)`,
    );
    if (index < 3) item.run("segment-first", index + 1, ownerId, agentId, `message:${index}`);
    if (index >= 2) item.run("segment-second", index + 1, ownerId, agentId, `message:${index}`);
    if (index === 3) item.run("segment-shortened", 1, ownerId, agentId, `message:${index}`);
  }
  database
    .prepare(
      `INSERT INTO conversation_heads (owner_id, agent_id, run_id, segment_id, length,
         classification, updated_at)
       VALUES (?, ?, 'run-heavier', 'segment-shortened', 1, 'private', ?)`,
    )
    .run(ownerId, agentId, NOW);
  database.close();
}

async function askedAgain({
  kept,
  status = 200,
  heavierAt,
}: {
  kept: boolean;
  status?: number;
  heavierAt?: string;
}) {
  const service = await gateway(status);
  const directory = mkdtempSync(path.join(tmpdir(), "ask-last-again-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  chmodSync(directory, 0o700);
  const stateRoot = path.join(directory, "state-root");
  mkdirSync(path.join(stateRoot, "data"), { recursive: true });
  const config = JSON.parse(
    readFileSync(TEMPLATE, "utf8").replaceAll("/var/lib/himawari/state", stateRoot),
  );
  const [primary] = config.modelDescriptors;
  primary.baseUrl = service.address;
  const { ownerId, agentId } = config;
  const secret = (purpose: string) =>
    config.secretReferences.find((each: { purpose: string }) => each.purpose === purpose);
  const payloadKey = secret("payload-encryption");
  writeFileSync(
    path.join(directory, `${payloadKey.ref}.${payloadKey.version}`),
    Buffer.alloc(32, 7).toString("base64"),
    { mode: 0o600 },
  );
  const modelKey = config.secretReferences.find(
    ({ ref }: { ref: string }) => ref === primary.secretRef,
  );
  writeFileSync(path.join(directory, `${modelKey.ref}.${modelKey.version}`), KEY, { mode: 0o600 });
  const file = path.join(directory, "config.json");
  writeFileSync(file, JSON.stringify(config));

  const databasePath = path.join(stateRoot, "data", "product.sqlite");
  const database = await openMigratedDatabase(databasePath);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  database
    .prepare(
      `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
       VALUES ('thread-main', ?, ?, 0, 'open', ?, ?)`,
    )
    .run(ownerId, agentId, NOW, NOW);
  if (heavierAt !== undefined) {
    database
      .prepare(
        `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
           content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
         VALUES ('payload-trigger', ?, ?, 'private', 'sqlite_blob', X'00', 'sha256:trigger',
           'fixture', 'fixture-key', 'active', ?, 'application/octet-stream')`,
      )
      .run(ownerId, agentId, heavierAt);
    database
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
           source_id, payload_ref, source_proof_ref, occurred_at)
         VALUES ('trigger-1', ?, ?, 'thread-main', 'trigger-1', 'user_message', 'source',
           'payload-trigger', 'proof', ?)`,
      )
      .run(ownerId, agentId, heavierAt);
    database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
           status, created_at, updated_at)
         VALUES ('run-heavier', ?, ?, 'thread-main', 'session-1', 'trigger-1', 1, 'completed', ?, ?)`,
      )
      .run(ownerId, agentId, heavierAt, heavierAt);
    database
      .prepare(
        `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
           source, provider, model, input_tokens, output_tokens, cache_read_tokens,
           cache_write_tokens, cache_reported, occurred_at)
         VALUES (?, ?, 'run-heavier', 'call-1', 'chat', 'agent-stream', 'magpie', 'm', 900, 5, 0, 0, 0, ?)`,
      )
      .run(ownerId, agentId, heavierAt);
  }
  database.close();
  if (kept) {
    const protector = new EnvelopePayloadProtector({
      keys: new RestrictedSecretFileSource(directory),
      activeKey: { keyRef: payloadKey.ref, kekVersion: payloadKey.version, dekVersion: "dek-v1" },
    });
    const payload = await protector.protect({
      ownerId,
      agentId,
      ref: "payload-last-request" as never,
      dataClassification: "private",
      contentType: "application/json",
      plaintext: new TextEncoder().encode(
        JSON.stringify({
          version: "cache-keepalive-request.v1",
          model: { api: "openai-completions", provider: "x", id: "x", baseUrl: "x" },
          context: {
            ...TALK,
            messages: TALK.messages.map((message) =>
              message.role === "assistant"
                ? { ...message, provider: primary.provider, model: primary.model }
                : message,
            ),
          },
          options: { reasoning: "medium", maxTokens: 32_000 },
          redactionRuleset: null,
        }),
      ),
      createdAt: NOW,
    });
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath,
      minimumFreeBytes: 0,
      now: () => NOW,
    });
    await repository.cacheKeepalive().remember({
      ownerId,
      agentId,
      threadId: "thread-main" as never,
      modelRef: primary.ref,
      provider: primary.provider,
      model: primary.model,
      retentionMs: 3_600_000,
      promptTokens: 40,
      sentAt: NOW,
      nextAt: "2026-12-31T06:50:00.000Z",
      rewriteCostMicros: 1,
      payload,
    } as never);
    await repository.close();
    if (heavierAt !== undefined)
      await keepHistory(databasePath, protector, { ownerId, agentId }, heavierAt);
  }
  let printed = "";
  const rests: { readonly milliseconds: number; readonly askedBefore: number }[] = [];
  const code = await runAskLastAgain(
    ["--config", file, "--secret-dir", directory],
    {
      write: (text) => {
        printed += text;
      },
    },
    async (milliseconds) => rests.push({ milliseconds, askedBefore: service.asked.length }),
  );
  const lines = (name: string) =>
    printed
      .split("\n")
      .filter((line) => line.startsWith(`OPS_MODEL last_${name} `))
      .map((line) => JSON.parse(line.slice(`OPS_MODEL last_${name} `.length)));
  return { code, printed, lines, asked: service.asked, rests };
}

describe("[ADR-0428] 把最近一次请求原样再问，再把图片、想的过程、工具说明各去掉一样，把回答的上限改小再问", () => {
  it("报出请求里各有多少、每种问法多久出第一个字，密码照旧遮住，一个字都不打印", async () => {
    const { code, printed, lines, asked, rests } = await askedAgain({ kept: true });
    expect(code, printed).toBe(0);
    expect(lines("made_of")).toEqual([
      expect.objectContaining({
        promptTokens: 40,
        ceiling: 32_000,
        talk: "newest",
        roles: {
          developer: { count: 1, bytes: expect.any(Number) },
          user: { count: 2, bytes: expect.any(Number) },
          assistant: { count: 1, bytes: expect.any(Number) },
        },
        tools: { count: 1, bytes: expect.any(Number) },
        pictures: { count: 1, bytes: expect.any(Number) },
        thoughts: { count: 1, bytes: expect.any(Number) },
      }),
    ]);
    const ways = ["whole", "words_only", "no_pictures", "no_thoughts", "no_tools", "small_ceiling"];
    expect(lines("ways")).toMatchObject([{ asked: ways, tooDear: [] }]);
    expect(asked).toHaveLength(ways.length * 3 + 9);
    expect(rests).toEqual(
      Array.from({ length: 9 }, (_, index) => ({
        milliseconds: 60_000,
        askedBefore: ways.length * 3 + index,
      })),
    );
    const rested = lines("asked").filter(({ restedMs }) => restedMs > 0);
    expect(rested.map(({ way }) => way)).toEqual(
      [1, 2, 3].flatMap(() => ["whole", "words_only", "no_pictures"]),
    );
    expect(asked.slice(-3)).toEqual(asked.slice(0, 3));
    const { bytes } = lines("ways")[0];
    expect(bytes.whole - bytes.no_pictures).toBeGreaterThan(PICTURE.length);
    expect(new Set(asked.map(({ session }) => session)).size).toBe(ways.length);
    const first = asked.slice(0, ways.length).map(({ body }) => JSON.stringify(body));
    const holds = (text: string) => first.map((body) => body.includes(text));
    expect(holds(PICTURE)).toEqual([true, false, false, true, true, true]);
    expect(holds("看着像郁金香")).toEqual([true, false, true, false, true, true]);
    expect(holds("查天气")).toEqual([true, false, true, true, false, true]);
    expect(holds("几天浇一次水")).not.toContain(false);
    expect(holds(SAID_ALOUD)).not.toContain(true);
    expect(asked.slice(0, ways.length).map(({ body }) => body["max_tokens"])).toEqual([
      32_000, 32_000, 32_000, 32_000, 32_000, 2_048,
    ]);
    for (const line of lines("asked"))
      expect(line).toMatchObject({
        status: 200,
        firstMs: expect.any(Number),
        firstSaidMs: expect.any(Number),
        input: 40,
        cached: 30,
        output: 5,
      });
    for (const hidden of [KEY, SAID_ALOUD, "郁金香", "两三天", "浇"])
      expect(printed).not.toContain(hidden);
  });

  it("这一天里更长的那次，哪怕同一轮后来把对话整理短了，也照整理之前的历史原样拼回来再问，再去掉工具往来问", async () => {
    const { code, printed, lines, asked } = await askedAgain({
      kept: true,
      heavierAt: "2026-12-31T01:00:00.000Z",
    });
    expect(code, printed).toBe(0);
    expect(lines("made_of")[1]).toMatchObject({
      talk: "heaviest",
      sentAt: "2026-12-31T01:00:00.000Z",
      promptTokens: 900,
      pictures: { count: 1 },
      roles: { user: { count: 2 }, assistant: { count: 1 }, tool: { count: 1 } },
    });
    expect(lines("ways")[1]).toMatchObject({
      talk: "heaviest",
      asked: ["whole", "words_only", "no_pictures", "no_tools", "no_tool_talk", "small_ceiling"],
    });
    const heavier = asked
      .map(({ body }) => JSON.stringify(body))
      .filter((body) => body.includes("那要搬进屋吗"));
    expect(heavier).toHaveLength(6 * 3 + 9);
    const holds = (text: string) => heavier.slice(0, 6).map((body) => body.includes(text));
    expect(holds(PICTURE)).toEqual([true, false, false, true, true, true]);
    expect(holds("二十度")).toEqual([true, false, true, true, false, true]);
    expect(holds("青石镇")).toEqual([true, false, true, true, false, true]);
    for (const hidden of ["窗台", "二十度", "青石镇", "搬进屋"])
      expect(printed).not.toContain(hidden);
  });

  it("反向：一天以前的不算，只问最近那次", async () => {
    const { code, lines } = await askedAgain({ kept: true, heavierAt: "2026-12-29T01:00:00.000Z" });
    expect(code).toBe(0);
    expect(lines("made_of").map(({ talk }) => talk)).toEqual(["newest"]);
  });

  it("反向：没有留着的请求，说没有，不去问", async () => {
    const { code, lines, asked } = await askedAgain({ kept: false });
    expect(code).toBe(0);
    expect(lines("nothing_kept")).toEqual([{}]);
    expect(asked).toEqual([]);
  });

  it("反向：前面那段只连着问，歇一分钟再问只用最长的那段", async () => {
    const { lines } = await askedAgain({ kept: true, heavierAt: "2026-12-31T01:00:00.000Z" });
    const rested = lines("asked").filter(({ restedMs }) => restedMs > 0);
    expect(new Set(rested.map(({ talk }) => talk))).toEqual(new Set(["heaviest"]));
  });

  it("反向：被拒绝就报状态码，这次算没成", async () => {
    const { code, lines } = await askedAgain({ kept: true, status: 429 });
    expect(code).toBe(1);
    expect(lines("asked")[0]).toMatchObject({ way: "whole", status: 429 });
  });
});
