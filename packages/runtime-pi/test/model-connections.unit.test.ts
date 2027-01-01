import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ModelInvocationEvent } from "@himawari-agent/application/runtime-port";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
  modelGateway,
  PiModelTransport,
} from "../src/index.js";
import { testModelEgress } from "./helpers/model-egress.js";

const FLASH = "deepseek-v4.1-flash";
const PASTED = `sk-${"a".repeat(24)}`;
const bearer = (ref: string) => ["Bearer", `value-of-${ref}`].join(" ");
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

async function service() {
  const seen: { path: string; key: string | undefined; conversation: unknown; model: unknown }[] =
    [];
  const sent: string[] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += String(chunk);
    sent.push(text);
    seen.push({
      path: request.url ?? "",
      key: request.headers.authorization,
      conversation: request.headers["x-opencode-session"],
      model: JSON.parse(text).model,
    });
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const frame of [
      {
        id: "chat-1",
        model: FLASH,
        choices: [{ index: 0, delta: { role: "assistant", content: "你好" } }],
      },
      {
        id: "chat-1",
        model: FLASH,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 },
      },
    ])
      response.write(`data: ${JSON.stringify(frame)}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { root: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, sent };
}

function descriptor(change: Partial<ConfiguredPiModelDescriptor>): ConfiguredPiModelDescriptor {
  return {
    ref: "primary",
    routingClass: "primary",
    priority: 1,
    provider: "magpie",
    model: "group/himawari-main",
    version: "v1",
    name: "main",
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:3425/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
    contextWindow: 1_000_000,
    maxTokens: 32768,
    capabilities: ["text"],
    disclosure: "external_remote",
    secretRequirement: {
      secretRef: "gateway-key",
      secretVersion: "v1",
      purpose: "model-provider-auth",
    },
    ...change,
  };
}

const direct = (root: string) =>
  descriptor({
    ref: "direct",
    provider: "go",
    gateway: "opencode-go",
    model: FLASH,
    baseUrl: root,
    secretRequirement: {
      secretRef: "go-key",
      secretVersion: "v1",
      purpose: "model-provider-auth",
    },
  });

const secretSource = {
  productionSuitable: true,
  resolve: async (ref: string) => `value-of-${ref}`,
};

describe("[ADR-0431] model connections", () => {
  it("reaches each connection at its own address with its own key, masks a pasted token on both, and counts an answer without a named answerer as the model asked for", async () => {
    const [magpie, go] = await Promise.all([service(), service()]);
    const connected = direct(go.root);
    const through = descriptor({ baseUrl: `${magpie.root}/v1` });
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models: new ConfiguredPiModelBindingPort({ descriptors: [through, connected], secretSource }),
      payloads: { readText: async () => `记下 token ${PASTED}`, writeText: async () => "written" },
      clock: { now: () => "2026-12-30T00:00:00.000Z" },
      maxOutputTokens: 64,
    });
    const ask = async (asked: ConfiguredPiModelDescriptor) => {
      const events: ModelInvocationEvent[] = [];
      for await (const event of transport.invoke({
        descriptor: asked,
        request: {
          invocationId: "invocation-1",
          runId: "run-1" as never,
          modelRef: asked.ref,
          inputRef: "input-1",
          dataClassification: "private",
          allowedDisclosureRef: "disclosure-1",
          secretHandleRefs: [],
          correlationId: "correlation-1",
        },
        secretValues: [`value-of-${asked.secretRequirement.secretRef}`],
      }))
        events.push(event);
      return events.at(-1);
    };

    expect(await ask(connected)).toMatchObject({
      type: "model.completed",
      costMicros: 210,
      answeredPricing: connected.cost,
    });
    expect(await ask(through)).not.toHaveProperty("answeredPricing");
    expect(go.seen).toEqual([
      {
        path: "/openai/v1/chat/completions",
        key: bearer("go-key"),
        conversation: expect.any(String),
        model: FLASH,
      },
    ]);
    expect(go.sent.join("")).toContain("记下 token");
    expect(go.sent.join("")).not.toContain(PASTED);
    expect(magpie.seen).toEqual([
      {
        path: "/v1/chat/completions",
        key: bearer("gateway-key"),
        conversation: undefined,
        model: "group/himawari-main",
      },
    ]);
  });

  it("finds a judgment model through the connection its name starts with; reverse: an unknown connection is refused", async () => {
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: [descriptor({}), direct("https://opencode.ai/inference/go")],
      secretSource,
    });
    expect((await binding.resolveClassifier("go:jev-1.16")).model).toMatchObject({
      id: "jev-1.16",
      provider: "go",
      baseUrl: "https://opencode.ai/inference/go/systemone/v1",
    });
    expect((await binding.resolveClassifier("magpie:jev/jev-1.16")).model).toMatchObject({
      id: "jev/jev-1.16",
      baseUrl: "http://127.0.0.1:3425/v1",
    });
    for (const ref of ["go:jev-1.16", "magpie:jev/jev-1.16"])
      expect((await binding.resolveClassifier(ref)).model.input).toContain("image");
    expect((await binding.resolveClassifier("magpie:jev/no-such-judge")).model.input).toEqual([
      "text",
    ]);
    await expect(binding.resolveClassifier("elsewhere:jev-1.16")).rejects.toThrow(
      "PI_MODEL_REF_NOT_CONFIGURED",
    );
  });

  it.each(["opencode-go", "anthropic", "openai"])(
    "refuses a connection named %s, a name Pi already uses for its own provider",
    (provider) => {
      expect(
        () =>
          new ConfiguredPiModelBindingPort({
            descriptors: [descriptor({ provider })],
            secretSource,
          }),
      ).toThrow("provider is unsupported");
    },
  );

  it("keeps its connections when the model list is read again; only the configuration changes them", async () => {
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: [descriptor({})],
      secretSource,
    });
    await expect(
      binding.replaceDescriptors([direct("https://opencode.ai/inference/go")]),
    ).rejects.toThrow("PI_MODEL_BINDING_REQUIRES_ONE_PRIMARY");
    expect(binding.configuredDescriptors()).toMatchObject([{ provider: "magpie" }]);
  });

  it("reads the models and the three usage limits OpenCode Go reports itself, and claims neither usage nor a voice for a plain service", () => {
    const go = modelGateway("opencode-go");
    expect(go.models({ data: [{ id: FLASH }, { id: "not-in-the-catalogue" }] })).toMatchObject([
      { id: FLASH, acceptsText: true, outsideThePlan: false },
    ]);
    expect(go.models({ error: "no" })).toEqual([]);
    const at = "2027-01-04T00:00:00.000Z";
    const window = (percent: number) => ({ percent, status: "ok", resetsAt: at });
    expect(
      go.usage?.plans({ usage: { rolling: window(1), weekly: window(91), monthly: window(78) } }),
    ).toEqual([
      {
        provider: "opencode-go",
        windows: [
          { name: "5 hours", used: 1, resetsAt: at },
          { name: "7 days", used: 91, resetsAt: at },
          { name: "Month", used: 78, resetsAt: at },
        ],
      },
    ]);
    const plain = modelGateway("openai-compatible");
    expect([plain.usage, plain.speechUrl]).toEqual([null, null]);
  });
});
