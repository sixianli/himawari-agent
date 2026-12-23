import {
  AI_GATEWAY_BASE_URL,
  QWEN3_EMBEDDING_8B_COST,
  QWEN3_EMBEDDING_8B_DIMENSIONS,
  QWEN3_EMBEDDING_8B_MODEL,
  QWEN3_EMBEDDING_8B_VERSION,
} from "@himawari-agent/memory-engine";
import { parseProductConfiguration } from "@himawari-agent/platform-node";

export const AI_GATEWAY_LIVE_BUDGET_USD = 1;
export const AI_GATEWAY_LIVE_BUDGET_MICROS = AI_GATEWAY_LIVE_BUDGET_USD * 1_000_000;
export const AI_GATEWAY_PRIMARY_MODEL = "deepseek/deepseek-v4.1-flash";
export const AI_GATEWAY_GENERATION_SNAPSHOT = "catalog-2026-10-06";
export const AI_GATEWAY_PROVIDER_SECRET_REF = "vercel-ai-gateway-api-key";
export const AI_GATEWAY_PROVIDER_SECRET_VERSION = "v1";
export const AI_GATEWAY_PRIMARY_ROUTING = Object.freeze({
  order: Object.freeze(["runware", "deepinfra", "morph"]),
  sort: "cost" as const,
});

export const OPENCODE_GO_MODEL = "deepseek-v4.1-flash";
export const OPENCODE_GO_COST = Object.freeze({
  input: 0.15,
  output: 0.6,
  cacheRead: 0.003,
  cacheWrite: 0.15,
});
const MAGPIE_SECRET_REF = "magpie-api-key";

export function createAiGatewayLiveConfiguration(stateRoot: string) {
  return liveConfiguration(stateRoot, {
    ref: "model-primary",
    role: "primary",
    provider: "vercel-ai-gateway",
    model: AI_GATEWAY_PRIMARY_MODEL,
    version: AI_GATEWAY_GENERATION_SNAPSHOT,
    priority: 1,
    name: "DeepSeek V4.1 Flash",
    api: "openai-completions",
    reasoning: false,
    input: ["text"],
    capabilities: ["text", "tool_calling", "structured_outputs"],
    cost: { input: 0.3, output: 2.4, cacheRead: 0.3, cacheWrite: 0.3 },
    contextWindow: 1_048_576,
    maxTokens: 32768,
    disclosure: "external_remote",
    secretRef: AI_GATEWAY_PROVIDER_SECRET_REF,
    providerRouting: AI_GATEWAY_PRIMARY_ROUTING,
  });
}

export interface MagpieLiveModel {
  readonly model: string;
  readonly cost: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
  };
  readonly messagesEndpoint: boolean;
}

export function createMagpieLiveConfiguration(
  stateRoot: string,
  baseUrl: string,
  subject: MagpieLiveModel = {
    model: OPENCODE_GO_MODEL,
    cost: OPENCODE_GO_COST,
    messagesEndpoint: false,
  },
) {
  const configuration = liveConfiguration(stateRoot, {
    ref: "model-primary",
    role: "primary",
    provider: "magpie",
    baseUrl,
    model: subject.model,
    version: AI_GATEWAY_GENERATION_SNAPSHOT,
    priority: 1,
    name: subject.model,
    api: "openai-completions",
    reasoning: false,
    input: ["text"],
    capabilities: ["text", "tool_calling", "structured_outputs"],
    cost: { ...subject.cost },
    contextWindow: 1_048_576,
    maxTokens: 32768,
    disclosure: "external_remote",
    secretRef: MAGPIE_SECRET_REF,
  });
  if (!subject.messagesEndpoint) return configuration;
  return {
    ...configuration,
    modelDescriptors: configuration.modelDescriptors.map((descriptor) =>
      descriptor.role === "primary"
        ? { ...descriptor, nativeApi: "anthropic-messages" as const }
        : descriptor,
    ),
  };
}

function liveConfiguration(stateRoot: string, primary: Record<string, unknown>) {
  return parseProductConfiguration(
    {
      schemaVersion: "himawari.configuration.v1",
      deploymentId: "deployment-ai-gateway-live-qualification",
      ownerId: "owner-ai-gateway-live-qualification",
      agentId: "agent-ai-gateway-live-qualification",
      stateRoot,
      runtimeDirectory: `${stateRoot}/runtime`,
      cacheDirectory: `${stateRoot}/cache`,
      publicOrigin: "http://127.0.0.1",
      publicMode: false,
      modelDescriptors: [
        primary,
        {
          ref: "model-embedding",
          role: "embedding",
          provider: "vercel-ai-gateway",
          model: QWEN3_EMBEDDING_8B_MODEL,
          version: QWEN3_EMBEDDING_8B_VERSION,
          capabilities: ["embedding"],
          cost: QWEN3_EMBEDDING_8B_COST,
          dimensions: QWEN3_EMBEDDING_8B_DIMENSIONS,
          disclosure: "external_remote",
          secretRef: AI_GATEWAY_PROVIDER_SECRET_REF,
        },
      ],
      memory: {
        version: "3.3.1",
        storagePath: `${stateRoot}/data/memory`,
        dimensions: QWEN3_EMBEDDING_8B_DIMENSIONS,
      },
      repositoryAllowlistRefs: [],
      secretReferences: [
        {
          ref: AI_GATEWAY_PROVIDER_SECRET_REF,
          version: AI_GATEWAY_PROVIDER_SECRET_VERSION,
          purpose: "model-provider-auth",
          scope: "model",
        },
        ...(primary["secretRef"] === MAGPIE_SECRET_REF
          ? [
              {
                ref: MAGPIE_SECRET_REF,
                version: AI_GATEWAY_PROVIDER_SECRET_VERSION,
                purpose: "model-provider-auth",
                scope: "model",
              },
            ]
          : []),
      ],
      concurrency: { totalRuns: 1, foregroundReserved: 1, perCategory: {} },
      deadlines: { runMs: 300_000, workerRequestMs: 30_000, providerRequestMs: 120_000 },
    },
    "2026-10-06T00:00:00.000Z",
  );
}

export { AI_GATEWAY_BASE_URL };
