import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { ModelUsageStorePort, PhoneTalkModelPort } from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import { PHONE_TALK_LIMITS } from "@himawari-agent/runtime-pi";
import { createReferenceAdapterSet, testModelEgress } from "@himawari-agent/testing";
import { createProductionModelComposition } from "../../apps/agent-service/src/production-model-composition.js";

export const QUICK_TALKER = "magpie:opencode-go/quick-talker";

export interface QuickTalker {
  readonly talk: (modelRef: string) => PhoneTalkModelPort;
  readonly thoughtTalk: (modelRef: string) => PhoneTalkModelPort;
  readonly used: Parameters<ModelUsageStorePort["record"]>[0][];
  readonly asked: { readonly role: string; readonly content: unknown }[][];
  close(): Promise<void>;
}

export async function startQuickTalker(
  answer: (said: string) => string | null,
): Promise<QuickTalker> {
  const asked: { role: string; content: unknown }[][] = [];
  const server = createServer(async (incoming, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      readonly messages: { role: string; content: unknown }[];
    };
    asked.push(messages);
    const words = answer(JSON.stringify(messages.at(-1)?.content));
    if (words === null) {
      response.writeHead(503).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (choice: Record<string, unknown>, usage?: Record<string, number>) =>
      response.write(
        `data: ${JSON.stringify({
          id: "talk",
          object: "chat.completion.chunk",
          created: 0,
          model: "quick-talker",
          choices: [{ index: 0, delta: {}, finish_reason: null, ...choice }],
          ...(usage ? { usage } : {}),
        })}\n\n`,
      );
    for (const piece of words.match(/.{1,4}/gu) ?? []) send({ delta: { content: piece } });
    send({ finish_reason: "stop" }, { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 });
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const used: QuickTalker["used"] = [];
  const adapters = createReferenceAdapterSet();
  const models = createProductionModelComposition({
    egress: testModelEgress(),
    ownerId: createOwnerId("owner-quick-talker"),
    agentId: createAgentId("agent-quick-talker"),
    handles: adapters.secret,
    payloads: adapters.payload,
    protector: adapters.payloadProtector,
    ids: adapters.ids,
    clock: { now: () => new Date().toISOString() },
    usage: {
      store: { record: async (observation) => void used.push(observation) } as ModelUsageStorePort,
      onFailure: (error) => {
        throw error;
      },
    },
    descriptors: [
      {
        ref: QUICK_TALKER,
        routingClass: "primary",
        priority: 1,
        provider: "magpie",
        model: "opencode-go/quick-talker",
        version: "v1",
        name: "quick-talker",
        api: "openai-completions",
        baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
        reasoning: false,
        input: ["text"],
        cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1 },
        contextWindow: 200_000,
        maxTokens: PHONE_TALK_LIMITS.maxOutputTokens,
        capabilities: ["text"],
        disclosure: "external_remote",
        secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
      },
    ],
    secretSource: {
      kind: "macos-keychain",
      productionSuitable: true,
      resolve: async () => "loopback-fixture-key",
    },
  });
  const { voiceTalk, thoughtTalk } = models;
  if (!voiceTalk || !thoughtTalk)
    throw new Error("the production composition offers no voice talker");
  return {
    talk: voiceTalk,
    thoughtTalk,
    asked,
    used,
    close: async () => {
      await models.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
