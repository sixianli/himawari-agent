import type { OwnerPreferencesStorePort } from "@himawari-agent/application";
import {
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
  getPiModelPresentation,
} from "@himawari-agent/runtime-pi";
import { describe, expect, it } from "vitest";
import { deviceChatModels } from "../src/production-device-chat-models.js";
import { ProductionModelCatalog } from "../src/production-model-catalog.js";
import { resolveConfiguredModelDescriptorSet } from "../src/production-model-composition.js";
import { expandConfigurationWithConnectedModels } from "../src/production-model-connections.js";

const entry = (id: string) => ({
  id,
  object: "model",
  owned_by: id.split("/")[0],
  context_window: 200_000,
  max_output_tokens: 32_768,
  modalities: { input: ["text"], output: ["text"] },
  reasoning: true,
  reasoning_levels: ["low", "high"],
  tool_call: true,
});

const configuration = () =>
  ({
    ownerId: "o",
    agentId: "a",
    modelDescriptors: [
      {
        ref: "model-primary",
        role: "primary",
        provider: "magpie",
        model: "group/himawari-main",
        version: "v1",
        priority: 1,
        disclosure: "trusted_remote",
        capabilities: ["text", "tool_calling"],
        secretRef: "magpie-gateway",
        name: "Himawari",
        api: "openai-completions",
        reasoning: true,
        input: ["text"],
        cost: { input: 0.3, output: 2.4, cacheRead: 0.3, cacheWrite: 0.3 },
        contextWindow: 200_000,
        maxTokens: 32768,
        baseUrl: "http://127.0.0.1:3425/v1",
      },
      {
        ref: "model-embedding",
        role: "embedding",
        provider: "deterministic",
        model: "embedding-fixture",
        version: "fixture-1",
        dimensions: 8,
        capabilities: ["embedding"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        disclosure: "local_only",
        secretRef: null,
      },
    ],
    memory: { dimensions: 8 },
    secretReferences: [
      { ref: "magpie-gateway", version: "v1", purpose: "model-auth", scope: "model-primary" },
    ],
  }) as never;

const preferences: OwnerPreferencesStorePort = {
  read: async () => ({ revision: 0 }),
} as unknown as OwnerPreferencesStorePort;

async function world() {
  const listing = {
    status: 200,
    ids: ["group/himawari-main", "opencode-go/deepseek-v4.1-flash"],
  };
  const fetch = (async () =>
    new Response(JSON.stringify({ object: "list", data: listing.ids.map(entry) }), {
      status: listing.status,
    })) as typeof globalThis.fetch;
  const initial = await expandConfigurationWithConnectedModels(configuration(), {
    resolveSecret: async () => "gateway-key",
    fetch,
  });
  const piDescriptors = (expansion: typeof initial) =>
    resolveConfiguredModelDescriptorSet(expansion.configuration).generation.filter(
      (descriptor): descriptor is ConfiguredPiModelDescriptor =>
        descriptor.api === "openai-completions",
    );
  const models = new ConfiguredPiModelBindingPort({
    descriptors: piDescriptors(initial),
    secretSource: { productionSuitable: true, resolve: async () => "gateway-key" },
  });
  let entries = await Promise.all(
    piDescriptors(initial).map(async (descriptor) =>
      getPiModelPresentation(await models.resolve(descriptor.ref)),
    ),
  );
  const applied: string[][] = [];
  const failures: unknown[] = [];
  const catalog = new ProductionModelCatalog({
    initial,
    apply: async (next) => {
      await models.replaceDescriptors(piDescriptors(next));
      entries = await Promise.all(
        piDescriptors(next).map(async (descriptor) =>
          getPiModelPresentation(await models.resolve(descriptor.ref)),
        ),
      );
      applied.push(next.configuration.modelDescriptors.map(({ ref }) => ref));
    },
    onFailure: (error) => failures.push(error),
  });
  const chat = deviceChatModels({
    catalog: { entries: () => entries, refresh: () => catalog.refresh() },
    configuration: catalog.configuration,
    preferences,
  });
  return { listing, models, catalog, chat, applied, failures };
}

const refs = (w: Awaited<ReturnType<typeof world>>) =>
  w.catalog.configuration.modelDescriptors.map(({ ref }) => ref);

describe("[ADR-0363-D5] the model list follows Magpie without a restart", () => {
  it("adds a model Magpie starts listing when the model page opens, and the new model can be used straight away", async () => {
    const w = await world();
    try {
      expect(refs(w)).not.toContain("magpie:opencode-go/glm-5.3");
      w.listing.ids.push("opencode-go/glm-5.3");
      const listed = await w.chat?.refresh();
      expect(listed?.options.map(({ ref }) => ref)).toContain("magpie:opencode-go/glm-5.3");
      expect(refs(w)).toContain("magpie:opencode-go/glm-5.3");
      expect((await w.models.resolve("magpie:opencode-go/glm-5.3")).model.id).toBe(
        "opencode-go/glm-5.3",
      );
      expect(w.catalog.current.owners.get("magpie:opencode-go/glm-5.3")).toBe("opencode-go");

      w.listing.ids.splice(w.listing.ids.indexOf("opencode-go/deepseek-v4.1-flash"), 1);
      const shrunk = await w.chat?.refresh();
      expect(shrunk?.options.map(({ ref }) => ref)).not.toContain(
        "magpie:opencode-go/deepseek-v4.1-flash",
      );
      await expect(w.models.resolve("magpie:opencode-go/deepseek-v4.1-flash")).rejects.toThrow(
        "PI_MODEL_REF_NOT_CONFIGURED",
      );
      expect(w.failures).toEqual([]);
    } finally {
      await w.models.close();
    }
  });

  it("REVERSE: an unchanged list applies nothing, and a list Magpie fails to give keeps the models it had", async () => {
    const w = await world();
    try {
      const before = refs(w);
      await w.chat?.refresh();
      expect(w.applied).toEqual([]);
      w.listing.status = 503;
      await w.chat?.refresh();
      expect(w.applied).toEqual([]);
      expect(refs(w)).toEqual(before);
      expect((await w.models.resolve("magpie:opencode-go/deepseek-v4.1-flash")).model.id).toBe(
        "opencode-go/deepseek-v4.1-flash",
      );
    } finally {
      await w.models.close();
    }
  });
});
