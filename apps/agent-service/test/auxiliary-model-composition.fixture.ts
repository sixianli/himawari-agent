// biome-ignore-all lint/complexity/useLiteralKeys: fake Pi SDK records are intentionally untrusted

import type { PayloadStorePort } from "@himawari-agent/application";
import type { ConfiguredPiModelDescriptor, PiModelRuntime } from "@himawari-agent/runtime-pi";
import { createReferenceAdapterSet, testModelEgress } from "@himawari-agent/testing";
import { vi } from "vitest";
import { createProductionModelComposition } from "../src/production-model-composition.js";

type CompositionOptions = Parameters<typeof createProductionModelComposition>[0];

export function auxiliaryModelDescriptor(ref: string): ConfiguredPiModelDescriptor {
  return {
    ref,
    provider: "vercel-ai-gateway",
    model: "deepseek/deepseek-v4.1-flash",
    version: "catalog-2026-10-06",
    routingClass: "primary",
    priority: 1,
    disclosure: "external_remote",
    capabilities: ["text"],
    secretRequirement: {
      secretRef: "vercel-ai-gateway-api-key",
      secretVersion: "v1",
      purpose: "model-provider-auth",
    },
    providerRouting: { order: ["runware", "deepinfra", "morph"], sort: "cost" },
    name: "DeepSeek V4.1 Flash",
    api: "openai-completions",
    reasoning: false,
    input: ["text"],
    cost: { input: 0.3, output: 2.4, cacheRead: 0.3, cacheWrite: 0.3 },
    contextWindow: 1_048_576,
    maxTokens: 32768,
  };
}

export class AuxiliaryModelRuntime {
  readonly models = new Map<string, unknown>();
  failing = false;
  answer = "答案";
  calls = 0;
  getModel(providerId: string, modelId: string): unknown {
    const value = this.models.get(`${providerId}:${modelId}`);
    return value ? { ...(value as Record<string, unknown>), provider: providerId } : undefined;
  }
  registerNativeProvider(provider: { readonly id: string; getModels(): readonly unknown[] }): void {
    for (const model of provider.getModels() as { id: string }[])
      this.models.set(`${provider.id}:${model.id}`, model);
  }
  async refresh(): Promise<void> {}
  stream(model: { readonly id: string }, _context: unknown, options: Record<string, unknown>) {
    const failing = this.failing;
    const answer = this.answer;
    this.calls += 1;
    return (async function* () {
      if (failing) throw new Error("PROVIDER_DOWN");
      const response = await (options["fetch"] as typeof fetch)(
        "https://ai-gateway.vercel.sh/v1/chat/completions",
      );
      if (!response.ok) {
        yield {
          type: "error",
          reason: "error",
          error: {
            role: "assistant",
            content: [],
            api: "openai-completions",
            provider: "vercel-ai-gateway",
            model: model.id,
            stopReason: "error",
            errorMessage: await response.text(),
            timestamp: Date.now(),
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          },
        };
        return;
      }
      yield {
        type: "done",
        message: {
          role: "assistant",
          content: [{ type: "text", text: answer }],
          api: "openai-completions",
          provider: "vercel-ai-gateway",
          model: model.id,
          stopReason: "stop",
          timestamp: Date.now(),
          usage: {
            input: 30,
            output: 10,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 40,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.000001 },
          },
        },
      };
    })();
  }
}

export function auxiliaryModelComposition(input: {
  readonly ownerId: CompositionOptions["ownerId"];
  readonly agentId: CompositionOptions["agentId"];
  readonly modelRef: string;
  readonly adapters?: ReturnType<typeof createReferenceAdapterSet>;
  readonly payloads?: PayloadStorePort;
}) {
  const adapters = input.adapters ?? createReferenceAdapterSet();
  const runtime = new AuxiliaryModelRuntime();
  const descriptor = auxiliaryModelDescriptor(input.modelRef);
  const fetch = gatewayFetch(descriptor.model);
  const composition = createProductionModelComposition({
    egress: testModelEgress(),
    ownerId: input.ownerId,
    agentId: input.agentId,
    descriptors: [descriptor],
    handles: adapters.secret,
    secretSource: {
      kind: "macos-keychain" as const,
      productionSuitable: true,
      resolve: vi.fn(async () => "fixture-provider-value"),
    },
    payloads: input.payloads ?? adapters.payload,
    protector: adapters.payloadProtector,
    ids: adapters.ids,
    clock: adapters.clock,
    runtimeFactory: { create: async () => runtime as unknown as PiModelRuntime },
    fetch,
  });
  return { composition, runtime, descriptor, adapters, fetch };
}

export function auxiliaryGatewayResponse(model: string): Response {
  return new Response(
    `data: ${JSON.stringify({ id: "generation:auxiliary", model, usage: { cost: 0.000001 }, choices: [{ index: 0, delta: { provider_metadata: { gateway: { generationId: "generation:auxiliary", routing: { finalProvider: "deepinfra" }, cost: 0.000001 } } } }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

function gatewayFetch(model: string) {
  return vi.fn(async (_input?: unknown, _init?: unknown) => auxiliaryGatewayResponse(model));
}
