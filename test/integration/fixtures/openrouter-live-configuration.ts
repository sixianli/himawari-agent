import { parseProductConfiguration } from "@himawari-agent/platform-node";
import {
  LOCAL_EMBEDDING_DIMENSIONS,
  localEmbeddingDescriptor,
} from "../../../apps/agent-service/test/local-embedding.fixture.ts";

export const LIVE_CATALOG_VERSION = "catalog-2026-10-06";
export const OPENCODE_GO_MODEL = "deepseek-v4.1-flash";
export const OPENCODE_GO_COST = Object.freeze({
  input: 0.15,
  output: 0.6,
  cacheRead: 0.003,
  cacheWrite: 0.15,
});
const MAGPIE_SECRET_REF = "magpie-api-key";

export interface MagpieLiveModel {
  readonly model: string;
  readonly cost: Readonly<Record<keyof typeof OPENCODE_GO_COST, number>>;
  readonly messagesEndpoint?: boolean;
}

export const OPENCODE_GO_LIVE_MODEL: MagpieLiveModel = Object.freeze({
  model: OPENCODE_GO_MODEL,
  cost: OPENCODE_GO_COST,
});

export function createMagpieLiveConfiguration(
  stateRoot: string,
  baseUrl: string,
  live: MagpieLiveModel = OPENCODE_GO_LIVE_MODEL,
) {
  const configuration = parseProductConfiguration(
    {
      schemaVersion: "himawari.configuration.v1",
      deploymentId: "deployment-live-qualification",
      ownerId: "owner-live-qualification",
      agentId: "agent-live-qualification",
      stateRoot,
      runtimeDirectory: `${stateRoot}/runtime`,
      cacheDirectory: `${stateRoot}/cache`,
      publicOrigin: "http://127.0.0.1",
      publicMode: false,
      modelDescriptors: [
        {
          ref: "model-primary",
          role: "primary",
          provider: "magpie",
          baseUrl,
          model: live.model,
          version: LIVE_CATALOG_VERSION,
          priority: 1,
          name: live.model,
          api: "openai-completions",
          reasoning: false,
          input: ["text"],
          capabilities: ["text", "tool_calling", "structured_outputs"],
          cost: { ...live.cost },
          contextWindow: 1_048_576,
          maxTokens: 32768,
          disclosure: "external_remote",
          secretRef: MAGPIE_SECRET_REF,
        },
        localEmbeddingDescriptor(),
      ],
      memory: {
        version: "3.3.1",
        storagePath: `${stateRoot}/data/memory`,
        dimensions: LOCAL_EMBEDDING_DIMENSIONS,
      },
      repositoryAllowlistRefs: [],
      secretReferences: [
        {
          ref: MAGPIE_SECRET_REF,
          version: "v1",
          purpose: "model-provider-auth",
          scope: "model",
        },
      ],
      concurrency: { totalRuns: 1, foregroundReserved: 1, perCategory: {} },
      deadlines: { runMs: 300_000, workerRequestMs: 30_000, providerRequestMs: 120_000 },
    },
    "2026-10-06T00:00:00.000Z",
  );
  if (!live.messagesEndpoint) return configuration;
  return {
    ...configuration,
    modelDescriptors: configuration.modelDescriptors.map((descriptor) =>
      descriptor.role === "primary"
        ? { ...descriptor, nativeApi: "anthropic-messages" as const }
        : descriptor,
    ),
  };
}
