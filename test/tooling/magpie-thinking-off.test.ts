import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelEgress, type ModelInvocationEvent } from "@himawari-agent/application/runtime-port";
import {
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
  PiModelTransport,
} from "@himawari-agent/runtime-pi";
import { afterEach, expect, it } from "vitest";
import {
  installGateway,
  magpie,
  startGateway,
  stopAllGateways,
} from "../../scripts/model-review/gateway.mjs";

const UPSTREAM_PROVIDER = "claude-upstream";
const UPSTREAM_MODEL = "thinking-upstream-model";
const OUTPUT_CEILING = 1024;
const servers: Server[] = [];
const roots: string[] = [];

afterEach(async () => {
  stopAllGateways();
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface UpstreamBody {
  readonly thinking?: { readonly type?: string };
  readonly max_tokens?: number;
}

async function readBody(request: IncomingMessage): Promise<UpstreamBody> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as UpstreamBody) : {};
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function claudeThatThinksUnlessTurnedOff(): Promise<{
  readonly url: string;
  readonly bodies: UpstreamBody[];
}> {
  const bodies: UpstreamBody[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || !request.url?.endsWith("/messages")) {
      response.writeHead(404).end();
      return;
    }
    const body = await readBody(request);
    bodies.push(body);
    const thinkingOff = body.thinking?.type === "disabled";
    const ceiling = body.max_tokens ?? 0;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(
      sse("message_start", {
        type: "message_start",
        message: {
          id: "msg_upstream",
          type: "message",
          role: "assistant",
          model: UPSTREAM_MODEL,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 40, output_tokens: 1 },
        },
      }),
    );
    if (thinkingOff) {
      response.write(
        sse("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        }),
      );
      response.write(
        sse("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "日本今日头条" },
        }),
      );
      response.write(sse("content_block_stop", { type: "content_block_stop", index: 0 }));
      response.write(
        sse("message_delta", {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 8 },
        }),
      );
    } else {
      response.write(
        sse("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "", signature: "" },
        }),
      );
      response.write(
        sse("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "signature_delta", signature: "sig" },
        }),
      );
      response.write(sse("content_block_stop", { type: "content_block_stop", index: 0 }));
      response.write(
        sse("message_delta", {
          type: "message_delta",
          delta: { stop_reason: "max_tokens" },
          usage: { output_tokens: ceiling },
        }),
      );
    }
    response.end(sse("message_stop", { type: "message_stop" }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, bodies };
}

function egress(): ModelEgress {
  const key = new TextEncoder().encode("magpie-thinking-off");
  return new ModelEgress({
    key: async () => key,
    sign: (secret, message) =>
      new Uint8Array(createHmac("sha256", secret).update(message).digest()),
  });
}

it(
  "[I-35] a title with thinking turned off comes back from a thinking Claude model behind the pinned Magpie",
  { timeout: 180_000 },
  async () => {
    const upstream = await claudeThatThinksUnlessTurnedOff();
    const root = mkdtempSync(join(tmpdir(), "magpie-thinking-off-"));
    roots.push(root);
    const install = installGateway();
    const gateway = await startGateway({ install, root, models: [], providers: [] });
    magpie(
      install.binary,
      [
        "provider",
        "add",
        UPSTREAM_PROVIDER,
        `anthropic=${upstream.url}`,
        "key=upstream-placeholder",
        `models=${UPSTREAM_MODEL}`,
      ],
      gateway.env,
    );
    await gateway.serve();

    const descriptor: ConfiguredPiModelDescriptor = {
      ref: "magpie-anthropic-upstream",
      routingClass: "primary",
      priority: 1,
      provider: "magpie",
      model: `${UPSTREAM_PROVIDER}/${UPSTREAM_MODEL}`,
      version: "magpie-pinned",
      name: "Anthropic-format upstream behind Magpie",
      api: "openai-completions",
      baseUrl: gateway.baseURL,
      reasoning: true,
      input: ["text"],
      cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.1 },
      contextWindow: 1_000_000,
      maxTokens: 32768,
      capabilities: ["text"],
      disclosure: "external_remote",
      secretRequirement: {
        secretRef: "magpie-gateway-key",
        secretVersion: "v1",
        purpose: "model-provider-auth",
      },
    };
    const writes: string[] = [];
    const transport = new PiModelTransport({
      egress: egress(),
      models: new ConfiguredPiModelBindingPort({
        descriptors: [descriptor],
        secretSource: { productionSuitable: true, resolve: async () => "magpie" },
      }),
      payloads: {
        readText: async () => "给这段对话起个标题：今天日本有什么新闻",
        writeText: async (input) => {
          writes.push(input.content);
          return `payload-${input.sequence}`;
        },
      },
      clock: { now: () => "2026-12-13T05:48:48.000Z" },
      maxOutputTokens: OUTPUT_CEILING,
      disableThinking: true,
    });

    const events: ModelInvocationEvent[] = [];
    for await (const event of transport.invoke({
      descriptor,
      request: {
        invocationId: "memory-episode-0:magpie-thinking-off",
        runId: "run-magpie-thinking-off" as never,
        modelRef: descriptor.ref,
        inputRef: "payload-input",
        dataClassification: "private",
        allowedDisclosureRef: "disclosure-magpie",
        secretHandleRefs: ["handle-magpie"],
        correlationId: "correlation-magpie",
      },
      secretValues: ["magpie"],
    })) {
      events.push(event);
    }

    expect(events.at(-1)).toMatchObject({ type: "model.completed" });
    expect(writes.join("")).toBe("日本今日头条");
    expect(upstream.bodies).toHaveLength(1);
    expect(upstream.bodies[0]?.thinking).toEqual({ type: "disabled" });
  },
);
