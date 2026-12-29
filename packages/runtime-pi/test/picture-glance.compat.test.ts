// biome-ignore-all lint/complexity/useLiteralKeys: request bodies are read as records
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PictureGlanceRequest } from "@himawari-agent/application/runtime-port";
import {
  PICTURE_DESCRIBE,
  PICTURE_EYE,
  PICTURE_THINK,
  promptCatalogEntries,
  TRUSTED_PROMPT_TEXTS,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  boundPictureModel,
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
  PiPictureGlance,
} from "../src/index.js";
import { testModelEgress } from "./helpers/model-egress.js";

type Body = Record<string, unknown>;
interface Part {
  readonly type: string;
  readonly text?: string;
  readonly source?: { readonly media_type: string; readonly data: string };
}

const EYE = "example/quick-eye";
const CHEAP_EYE = "opencode-go/cheap-eye";
const ALWAYS_THINKS = "claude-2/claude-sonnet-5-5";
const FIRST = new Uint8Array([0xff, 0xd8, 0xff, 1]);
const NEWEST = new Uint8Array([0xff, 0xd8, 0xff, 2]);
const servers: Server[] = [];
const opened: ConfiguredPiModelBindingPort[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((models) => models.close()));
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

async function listening(
  answer: (body: Body, write: (text: string) => void) => number | "never" | undefined,
  answeredBy?: string,
) {
  const seen: Body[] = [];
  const server = createServer(async (incoming, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body;
    seen.push(body);
    let sent = "";
    const outcome = answer(body, (text) => {
      sent += text;
    });
    if (outcome === "never") return;
    if (typeof outcome === "number") {
      response.writeHead(outcome, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "no" } }));
      return;
    }
    response.writeHead(200, {
      "content-type": "text/event-stream",
      ...(answeredBy === undefined ? {} : { "x-magpie-model": answeredBy }),
    });
    response.end(sent);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen };
}

function sse(type: string, data: Body): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function answers(
  text: string,
  stop = "end_turn",
): (body: Body, write: (text: string) => void) => undefined {
  return (body, write) => {
    write(
      sse("message_start", {
        message: {
          id: "m-1",
          type: "message",
          role: "assistant",
          model: String(body["model"]),
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1_000, output_tokens: 0 },
        },
      }),
    );
    write(sse("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
    for (const piece of text.match(/.{1,3}/gu) ?? [])
      write(sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: piece } }));
    write(sse("content_block_stop", { index: 0 }));
    write(sse("message_delta", { delta: { stop_reason: stop }, usage: { output_tokens: 100 } }));
    write(sse("message_stop", {}));
  };
}

const listed = (baseUrl: string, name: string, cost: ConfiguredPiModelDescriptor["cost"]) => ({
  ref: name,
  routingClass: "primary" as const,
  priority: 1,
  provider: "magpie" as const,
  model: name,
  version: "v1",
  name: "eye",
  api: "openai-completions" as const,
  nativeApi: "anthropic-messages" as const,
  baseUrl,
  reasoning: true,
  input: ["text" as const, "image" as const],
  cost,
  contextWindow: 1_000_000,
  maxTokens: 32_768,
  capabilities: ["text"],
  disclosure: "external_remote" as const,
  secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
});

async function eye(baseUrl: string, timeoutMs = 5_000, name = EYE) {
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      listed(baseUrl, name, { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }),
      listed(baseUrl, CHEAP_EYE, { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 }),
    ],
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  opened.push(models);
  return new PiPictureGlance({
    egress: testModelEgress(),
    model: boundPictureModel(await models.resolve(name)),
    prompt: PICTURE_EYE.text,
    maxOutputTokens: 200,
    timeoutMs,
  });
}

const ASKED: PictureGlanceRequest = {
  asked: "这是什么药？",
  before: [{ owner: "帮我看看药箱", reply: "好，拿近一点。" }],
  known: ["用户对阿司匹林过敏"],
  pictures: [
    { mimeType: "image/jpeg", bytes: FIRST },
    { mimeType: "image/jpeg", bytes: NEWEST },
  ],
};

function partsOf(body: Body | undefined): readonly Part[] {
  const messages = (body?.["messages"] ?? []) as readonly { role: string; content: unknown }[];
  return messages.find(({ role }) => role === "user")?.content as readonly Part[];
}

const forever = () => new AbortController().signal;

describe("the eye looks at what the phone shows", () => {
  it("sends the fixed words first, then the pictures oldest to newest, then the question", async () => {
    const server = await listening(answers("盒子上写的是感冒药。"));

    await (await eye(server.baseUrl)).look(ASKED, forever());

    const body = server.seen[0] as Body;
    const [head] = body["system"] as readonly { text: string }[];
    expect(head?.text.startsWith(PICTURE_EYE.text)).toBe(true);
    const parts = partsOf(body);
    expect(parts.map(({ type }) => type)).toEqual(["image", "image", "text"]);
    expect(parts.slice(0, 2).map(({ source }) => source)).toEqual(
      [FIRST, NEWEST].map((bytes) => ({
        type: "base64",
        media_type: "image/jpeg",
        data: Buffer.from(bytes).toString("base64"),
      })),
    );
    expect(parts[2]?.text).toBe(
      "刚才说过的话：\n用户：帮我看看药箱\n你：好，拿近一点。\n\n你记得的、可能有关的事：\n用户对阿司匹林过敏\n\n用户现在说：这是什么药？",
    );
  });

  it("[ADR-0401-D6] tells the eye to say it cannot make a blurred thing out before naming anything", async () => {
    const server = await listening(answers("看不清是什么。"));

    await (await eye(server.baseUrl)).look(ASKED, forever());

    const [head] = (server.seen[0] as Body)["system"] as readonly { text: string }[];
    expect(head?.text).toContain("糊得认不出是什么东西时，第一句就直说看不清是什么");
    expect(head?.text).toContain("这样的大类，也要看清了轮廓才说");
  });

  it("asks for a short answer without thinking", async () => {
    const server = await listening(answers("好。"));

    await (await await eye(server.baseUrl)).look(ASKED, forever());

    expect(server.seen[0]).toMatchObject({
      model: EYE,
      max_tokens: 200,
      thinking: { type: "disabled" },
    });
  });

  it("[ADR-0396] gives an eye that cannot stop thinking its least effort, and room to think before the answer", async () => {
    const server = await listening(answers("好。"));

    await (await eye(server.baseUrl, 5_000, ALWAYS_THINKS)).look(ASKED, forever());

    const [body] = server.seen;
    expect(body?.["thinking"]).toMatchObject({ type: "adaptive" });
    expect(body?.["output_config"]).toMatchObject({ effort: "low" });
    expect(body?.["max_tokens"]).toBeGreaterThanOrEqual(4_000);
    expect(body?.["messages"]).toHaveLength(1);
  });

  it("has its words listed for the developer pages and known as our own when sensitive text is masked", () => {
    const listed = promptCatalogEntries().map(({ id }) => id);
    for (const { id, text } of [PICTURE_EYE, PICTURE_THINK, PICTURE_DESCRIBE]) {
      expect(listed).toContain(id);
      expect(TRUSTED_PROMPT_TEXTS).toContain(text);
    }
  });

  it("gives back the words and what they cost", async () => {
    const server = await listening(answers("盒子上写的是感冒药。"));

    expect(await (await eye(server.baseUrl)).look(ASKED, forever())).toEqual({
      text: "盒子上写的是感冒药。",
      cut: false,
      costMicros: 3_000,
      inputTokens: 1_000,
      outputTokens: 100,
    });
  });

  it("counts the cost at the price of the model that looked, when the group sent it on", async () => {
    const server = await listening(answers("盒子上写的是感冒药。"), CHEAP_EYE);

    expect(await (await eye(server.baseUrl)).look(ASKED, forever())).toMatchObject({
      costMicros: 210,
    });
  });

  it("says when the words were cut off at the limit", async () => {
    const server = await listening(answers("先关掉左边", "max_tokens"));

    expect(await (await eye(server.baseUrl)).look(ASKED, forever())).toMatchObject({
      text: "先关掉左边",
      cut: true,
    });
  });

  it("never sends a password the owner said out loud", async () => {
    const server = await listening(answers("好。"));

    await (await eye(server.baseUrl)).look(
      { ...ASKED, asked: "密码：hunter2secret99，帮我看看输对没有" },
      forever(),
    );

    expect(JSON.stringify(server.seen)).not.toContain("hunter2secret99");
  });

  it("does not ask anyone when there is no picture", async () => {
    const server = await listening(answers("好。"));

    await expect(
      (await eye(server.baseUrl)).look({ ...ASKED, pictures: [] }, forever()),
    ).rejects.toMatchObject({ fault: "NO_PICTURE" });
    expect(server.seen).toHaveLength(0);
  });

  it("asks once and tells what went wrong when the answer does not come", async () => {
    const refused = await listening(() => 429);
    await expect((await eye(refused.baseUrl)).look(ASKED, forever())).rejects.toMatchObject({
      fault: "HTTP",
      status: 429,
    });
    expect(refused.seen).toHaveLength(1);

    const silent = await listening(() => "never");
    await expect((await eye(silent.baseUrl, 100)).look(ASKED, forever())).rejects.toMatchObject({
      fault: "TIMED_OUT",
    });

    const empty = await listening(answers(""));
    await expect((await eye(empty.baseUrl)).look(ASKED, forever())).rejects.toMatchObject({
      fault: "EMPTY",
    });
  });

  it("stops at once when nobody waits for the answer any more", async () => {
    const silent = await listening(() => "never");
    const stopped = new AbortController();
    const looking = (await eye(silent.baseUrl)).look(ASKED, stopped.signal);
    setTimeout(() => stopped.abort(), 50);

    await expect(looking).rejects.toMatchObject({ fault: "CANCELLED" });
  });
});
