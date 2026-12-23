// biome-ignore-all lint/complexity/useLiteralKeys: request bodies are read as records
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PictureGlanceRequest } from "@himawari-agent/application/runtime-port";
import {
  PICTURE_EYE,
  PICTURE_THINK,
  promptCatalogEntries,
  TRUSTED_PROMPT_TEXTS,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  boundPictureModel,
  ConfiguredPiModelBindingPort,
  gatewayPictureModel,
  PiPictureGlance,
} from "../src/index.js";
import { testModelEgress } from "./helpers/model-egress.js";

type Body = Record<string, unknown>;
interface Part {
  readonly type: string;
  readonly text?: string;
  readonly image_url?: { readonly url: string };
  readonly source?: { readonly media_type: string; readonly data: string };
}

const EYE = "example/quick-eye";
const FIRST = new Uint8Array([0xff, 0xd8, 0xff, 1]);
const NEWEST = new Uint8Array([0xff, 0xd8, 0xff, 2]);
const servers: Server[] = [];

afterEach(async () => {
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
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(sent);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen };
}

function gatewayAnswer(
  text: string,
  finish = "stop",
): (body: Body, write: (text: string) => void) => undefined {
  return (_body, write) => {
    const frame = (value: Body) => write(`data: ${JSON.stringify({ model: EYE, ...value })}\n\n`);
    for (const piece of text.match(/.{1,3}/gu) ?? [])
      frame({ id: "g-1", choices: [{ index: 0, delta: { content: piece } }] });
    frame({
      id: "g-1",
      choices: [
        {
          index: 0,
          finish_reason: finish,
          delta: {
            provider_metadata: {
              gateway: {
                generationId: "g-1",
                cost: "0.00025",
                routing: { finalProvider: "example" },
              },
            },
          },
        },
      ],
      usage: { prompt_tokens: 560, completion_tokens: 40, cost: 0.00025 },
    });
    write("data: [DONE]\n\n");
  };
}

function eye(baseUrl: string, timeoutMs = 5_000) {
  return new PiPictureGlance({
    egress: testModelEgress(),
    model: gatewayPictureModel({
      model: EYE,
      baseUrl,
      apiKey: async () => "loopback-fixture-key",
    }),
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
    const server = await listening(gatewayAnswer("盒子上写的是感冒药。"));

    await eye(server.baseUrl).look(ASKED, forever());

    const body = server.seen[0] as Body;
    const [head] = body["messages"] as readonly { role: string; content: string }[];
    expect(head?.content.startsWith(PICTURE_EYE.text)).toBe(true);
    const parts = partsOf(body);
    expect(parts.map(({ type }) => type)).toEqual(["image_url", "image_url", "text"]);
    expect(parts.slice(0, 2).map((part) => part.image_url?.url)).toEqual(
      [FIRST, NEWEST].map(
        (bytes) => `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`,
      ),
    );
    expect(parts[2]?.text).toBe(
      "刚才说过的话：\n用户：帮我看看药箱\n你：好，拿近一点。\n\n你记得的、可能有关的事：\n用户对阿司匹林过敏\n\n用户现在说：这是什么药？",
    );
  });

  it("asks only providers that keep nothing, and asks for no thinking", async () => {
    const server = await listening(gatewayAnswer("好。"));

    await eye(server.baseUrl).look(ASKED, forever());

    expect(server.seen[0]).toMatchObject({
      model: EYE,
      max_tokens: 200,
      reasoning: { enabled: false },
      providerOptions: { gateway: { zeroDataRetention: true } },
    });
  });

  it("goes to the Vercel gateway when the configuration names no other address", async () => {
    const asked: string[] = [];
    const glance = new PiPictureGlance({
      egress: testModelEgress(),
      model: gatewayPictureModel({ model: EYE, apiKey: async () => "loopback-fixture-key" }),
      prompt: PICTURE_EYE.text,
      maxOutputTokens: 200,
      timeoutMs: 5_000,
      fetch: async (input) => {
        asked.push(input instanceof Request ? input.url : String(input));
        return new Response("{}", { status: 503 });
      },
    });

    await expect(glance.look(ASKED, forever())).rejects.toThrow("PICTURE_GLANCE_HTTP_503");
    expect(new Set(asked)).toEqual(new Set(["https://ai-gateway.vercel.sh/v1/chat/completions"]));
  });

  it("has its words listed for the developer pages and known as our own when sensitive text is masked", () => {
    const listed = promptCatalogEntries().map(({ id }) => id);
    for (const { id, text } of [PICTURE_EYE, PICTURE_THINK]) {
      expect(listed).toContain(id);
      expect(TRUSTED_PROMPT_TEXTS).toContain(text);
    }
  });

  it("gives back the words and what they cost", async () => {
    const server = await listening(gatewayAnswer("盒子上写的是感冒药。"));

    expect(await eye(server.baseUrl).look(ASKED, forever())).toEqual({
      text: "盒子上写的是感冒药。",
      cut: false,
      costMicros: 250,
      inputTokens: 560,
      outputTokens: 40,
    });
  });

  it("says when the words were cut off at the limit", async () => {
    const server = await listening(gatewayAnswer("先关掉左边", "length"));

    expect(await eye(server.baseUrl).look(ASKED, forever())).toMatchObject({
      text: "先关掉左边",
      cut: true,
    });
  });

  it("never sends a password the owner said out loud", async () => {
    const server = await listening(gatewayAnswer("好。"));

    await eye(server.baseUrl).look(
      { ...ASKED, asked: "密码：hunter2secret99，帮我看看输对没有" },
      forever(),
    );

    expect(JSON.stringify(server.seen)).not.toContain("hunter2secret99");
  });

  it("does not ask anyone when there is no picture", async () => {
    const server = await listening(gatewayAnswer("好。"));

    await expect(
      eye(server.baseUrl).look({ ...ASKED, pictures: [] }, forever()),
    ).rejects.toMatchObject({ fault: "NO_PICTURE" });
    expect(server.seen).toHaveLength(0);
  });

  it("asks once and tells what went wrong when the answer does not come", async () => {
    const refused = await listening(() => 429);
    await expect(eye(refused.baseUrl).look(ASKED, forever())).rejects.toMatchObject({
      fault: "HTTP",
      status: 429,
    });
    expect(refused.seen).toHaveLength(1);

    const silent = await listening(() => "never");
    await expect(eye(silent.baseUrl, 100).look(ASKED, forever())).rejects.toMatchObject({
      fault: "TIMED_OUT",
    });

    const empty = await listening(gatewayAnswer(""));
    await expect(eye(empty.baseUrl).look(ASKED, forever())).rejects.toMatchObject({
      fault: "EMPTY",
    });
  });

  it("stops at once when nobody waits for the answer any more", async () => {
    const silent = await listening(() => "never");
    const stopped = new AbortController();
    const looking = eye(silent.baseUrl).look(ASKED, stopped.signal);
    setTimeout(() => stopped.abort(), 50);

    await expect(looking).rejects.toMatchObject({ fault: "CANCELLED" });
  });
});

function sse(type: string, data: Body): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

describe("the main model looks at the same pictures itself", () => {
  it("gets the pictures through its own interface without a long history, priced from its catalogue", async () => {
    const server = await listening((body, write) => {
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
      write(
        sse("content_block_delta", {
          index: 0,
          delta: { type: "text_delta", text: "先关左边那个蓝色把手。" },
        }),
      );
      write(sse("content_block_stop", { index: 0 }));
      write(
        sse("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 100 } }),
      );
      write(sse("message_stop", {}));
      return undefined;
    });
    const ref = "magpie:example/thinker";
    const models = new ConfiguredPiModelBindingPort({
      descriptors: [
        {
          ref,
          routingClass: "primary",
          priority: 1,
          provider: "magpie",
          model: "example/thinker",
          version: "v1",
          name: "thinker",
          api: "openai-completions",
          nativeApi: "anthropic-messages",
          baseUrl: server.baseUrl,
          reasoning: true,
          input: ["text", "image"],
          cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
          contextWindow: 1_000_000,
          maxTokens: 32_768,
          capabilities: ["text"],
          disclosure: "external_remote",
          secretRequirement: {
            secretRef: "k",
            secretVersion: "v1",
            purpose: "model-provider-auth",
          },
        },
      ],
      secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
    });
    const glance = new PiPictureGlance({
      egress: testModelEgress(),
      model: boundPictureModel(await models.resolve(ref)),
      prompt: PICTURE_THINK.text,
      maxOutputTokens: 400,
      timeoutMs: 5_000,
    });

    const seen = await glance.look({ ...ASKED, asked: "先拧哪个？" }, forever());

    expect(seen).toMatchObject({ text: "先关左边那个蓝色把手。", cut: false, costMicros: 3_000 });
    const parts = partsOf(server.seen[0]);
    expect(parts.map(({ type }) => type)).toEqual(["image", "image", "text"]);
    expect(parts[1]?.source).toMatchObject({
      media_type: "image/jpeg",
      data: Buffer.from(NEWEST).toString("base64"),
    });
    expect(server.seen[0]?.["thinking"]).toEqual({ type: "disabled" });
    await models.close();
  });
});
