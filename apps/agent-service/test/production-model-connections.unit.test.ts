import {
  ConfiguredPiModelBindingPort,
  getPiModelPresentation,
  modelGateway,
} from "@himawari-agent/runtime-pi";
import { describe, expect, it } from "vitest";
import { resolveConfiguredModelDescriptorSet } from "../src/production-model-composition.js";
import {
  expandConfigurationWithConnectedModels,
  priceTiers,
  readPlanUsage,
} from "../src/production-model-connections.js";

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  context_length: 1_000_000,
  context_window: 1_000_000,
  display_name: id,
  id,
  magpie_label: `${id} · OpenCode Go`,
  max_input_tokens: 1_000_000,
  max_output_tokens: 384_000,
  modalities: { input: ["text"], output: ["text"] },
  object: "model",
  reasoning: true,
  reasoning_levels: ["high", "max"],
  tool_call: true,
  type: "model",
  ...extra,
});

const LIST = {
  object: "list",
  data: [
    entry("group/himawari-main", {
      context_window: 200_000,
      max_output_tokens: 200_000,
      reasoning_levels: ["low", "medium", "high", "xhigh", "max"],
    }),
    entry("auto/grok-4.7", {
      reasoning_levels: ["low", "medium", "high", "xhigh"],
      pricing: { completion: "0.000006", prompt: "0.000002" },
    }),
    entry("opencode-go/deepseek-v4-pro", {
      pricing: { completion: "0.00000198", input_cache_read: "0.000000022", prompt: "0.00000066" },
    }),
    entry("opencode-go/glm-5.3-flash", {
      max_output_tokens: 131_072,
      modalities: { input: ["text", "image"] },
      reasoning_levels: ["low", "medium", "high"],
      pricing: { completion: "0.0000005", prompt: "0.00000015" },
    }),
    entry("opencode-go/kimi-k3", {
      pricing: { completion: "0.000015", prompt: "0.000003" },
    }),
    entry("opencode-go/plain", { reasoning: false, reasoning_levels: [] }),
    entry("opencode-go/no-tools", { tool_call: false }),
    entry("opencode-go/image-only", { modalities: { input: ["image"] } }),
  ],
};

const configuration = () =>
  ({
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
        name: "DeepSeek V4.1 Flash",
        api: "openai-completions",
        reasoning: true,
        input: ["text"],
        cost: { input: 0.3, output: 2.4, cacheRead: 0.3, cacheWrite: 0.3 },
        contextWindow: 1_000_000,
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

const jsonFetch = (body: unknown, status = 200) =>
  (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
const calls: { url: string; authorization: string | null }[] = [];

describe("Magpie model discovery", () => {
  it("reads the real /v1/models fields: limits, image input, real reasoning levels, per-token prices", () => {
    const parsed = modelGateway("magpie").models(LIST);
    const pro = parsed.find(({ id }) => id === "opencode-go/deepseek-v4-pro");
    expect(pro).toMatchObject({
      label: "opencode-go/deepseek-v4-pro · OpenCode Go",
      contextWindow: 1_000_000,
      maxOutputTokens: 384_000,
      reasoningLevels: ["high", "max"],
      acceptsImages: false,
    });
    expect(pro?.price?.input).toBeCloseTo(0.66);
    expect(pro?.price?.output).toBeCloseTo(1.98);
    expect(parsed.find(({ id }) => id === "opencode-go/glm-5.3-flash")?.acceptsImages).toBe(true);
    expect(parsed.find(({ id }) => id === "opencode-go/plain")?.reasoningLevels).toEqual([]);
    expect(modelGateway("magpie").models({ data: [{ id: "x" }, 7, null] })).toEqual([]);
    expect(modelGateway("magpie").models("nope")).toEqual([]);
  });

  it("adds every listed tool-calling text model as its own descriptor and keeps the configured one first", async () => {
    calls.length = 0;
    const expansion = await expandConfigurationWithConnectedModels(configuration(), {
      resolveSecret: async () => "gateway-key\n",
      fetch: jsonFetch(LIST),
    });
    expect(calls).toEqual([
      { url: "http://127.0.0.1:3425/v1/models", authorization: "Bearer gateway-key" },
    ]);
    const primaries = expansion.configuration.modelDescriptors.filter(
      ({ role }) => role === "primary",
    );
    expect(primaries.map((descriptor) => descriptor.model)).toEqual([
      "group/himawari-main",
      "opencode-go/deepseek-v4-pro",
      "opencode-go/glm-5.3-flash",
      "opencode-go/kimi-k3",
      "opencode-go/plain",
    ]);
    expect(primaries[0]).toMatchObject({
      thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
    });
    const glm = primaries.find((descriptor) => descriptor.model === "opencode-go/glm-5.3-flash");
    expect(glm).toMatchObject({
      ref: "magpie:opencode-go/glm-5.3-flash",
      provider: "magpie",
      baseUrl: "http://127.0.0.1:3425/v1",
      secretRef: "magpie-gateway",
      input: ["text", "image"],
      maxTokens: 32768,
      contextWindow: 1_000_000,
      reasoning: true,
      thinkingLevels: ["low", "medium", "high"],
    });
    expect(glm).toMatchObject({
      cost: { input: expect.closeTo(0.15), output: expect.closeTo(0.5) },
    });
    expect(primaries.find((descriptor) => descriptor.model === "opencode-go/plain")).toMatchObject({
      reasoning: false,
      cost: { input: 0.3, output: 2.4 },
    });
    expect([...expansion.prices.keys()].sort()).toEqual([
      "magpie:opencode-go/deepseek-v4-pro",
      "magpie:opencode-go/glm-5.3-flash",
      "magpie:opencode-go/kimi-k3",
    ]);
    expect([...expansion.automaticRefs]).toEqual(["model-primary"]);
  });

  it("[ADR-0339-D1] sends a model Magpie lists with the Messages endpoint on Pi's Anthropic API, and the rest on Chat Completions", async () => {
    const expansion = await expandConfigurationWithConnectedModels(configuration(), {
      resolveSecret: async () => "gateway-key",
      fetch: jsonFetch({
        data: [
          ...LIST.data,
          entry("claude-2/claude-sonnet-5-5", { native_endpoints: ["/v1/messages"] }),
          entry("opencode-go/responses-only", { native_endpoints: ["/v1/responses"] }),
        ],
      }),
    });
    const byModel = new Map(
      expansion.configuration.modelDescriptors.map((descriptor) => [descriptor.model, descriptor]),
    );
    expect(byModel.get("claude-2/claude-sonnet-5-5")).toMatchObject({
      nativeApi: "anthropic-messages",
    });
    expect(byModel.get("opencode-go/responses-only")).not.toHaveProperty("nativeApi");
    expect(byModel.get("opencode-go/kimi-k3")).not.toHaveProperty("nativeApi");
    expect(byModel.get("group/himawari-main")).not.toHaveProperty("nativeApi");
    const models = new ConfiguredPiModelBindingPort({
      descriptors: resolveConfiguredModelDescriptorSet(expansion.configuration).generation.filter(
        (descriptor) => descriptor.api === "openai-completions",
      ) as never[],
      secretSource: { productionSuitable: true, resolve: async () => "gateway-key" },
    });
    const claude = await models.resolve("magpie:claude-2/claude-sonnet-5-5");
    expect(claude.model).toMatchObject({
      api: "anthropic-messages",
      baseUrl: "http://127.0.0.1:3425",
    });
    const kimi = await models.resolve("magpie:opencode-go/kimi-k3");
    expect(kimi.model).toMatchObject({
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:3425/v1",
    });
  });

  it("[MAGPIE-FREE] leaves out the free models that newer Magpie lists beside the plan, and keeps the plan's own", async () => {
    const expansion = await expandConfigurationWithConnectedModels(configuration(), {
      resolveSecret: async () => "gateway-key",
      fetch: jsonFetch({
        data: [
          ...LIST.data,
          entry("opencode-go/big-pickle", { free: true }),
          entry("opencode-go/iceman-free", { free: true, native_endpoints: ["/v1/messages"] }),
          entry("opencode-go/not-free", { free: false }),
        ],
      }),
    });
    const models = expansion.configuration.modelDescriptors.map(({ model }) => model);
    expect(models).not.toContain("opencode-go/big-pickle");
    expect(models).not.toContain("opencode-go/iceman-free");
    expect(models).toContain("opencode-go/not-free");
    expect(models).toContain("opencode-go/kimi-k3");
  });

  it("[ATTACH-IMAGES] takes the configured chat model's image input from what Magpie lists for it", async () => {
    const primaryOf = async (modalities: string[]) =>
      (
        await expandConfigurationWithConnectedModels(configuration(), {
          resolveSecret: async () => "k",
          fetch: jsonFetch({
            object: "list",
            data: [entry("group/himawari-main", { modalities: { input: modalities } })],
          }),
        })
      ).configuration.modelDescriptors.find(({ role }) => role === "primary");
    expect(await primaryOf(["text", "image"])).toMatchObject({ input: ["text", "image"] });
    const configured = configuration() as { modelDescriptors: Record<string, unknown>[] };
    configured.modelDescriptors[0] = {
      ...configured.modelDescriptors[0],
      input: ["text", "image"],
    };
    const narrowed = await expandConfigurationWithConnectedModels(configured as never, {
      resolveSecret: async () => "k",
      fetch: jsonFetch({
        object: "list",
        data: [entry("group/himawari-main", { modalities: { input: ["text"] } })],
      }),
    });
    expect(
      narrowed.configuration.modelDescriptors.find(({ role }) => role === "primary"),
    ).toMatchObject({ input: ["text"] });
  });

  it("falls back to the configured model when Magpie cannot be read", async () => {
    const events: Record<string, string | number>[] = [];
    const original = configuration();
    for (const fetcher of [
      jsonFetch({}, 500),
      (async () => {
        throw new Error("connect ECONNREFUSED");
      }) as typeof fetch,
    ]) {
      const expansion = await expandConfigurationWithConnectedModels(original, {
        resolveSecret: async () => "k",
        fetch: fetcher,
        onDiagnostic: (event) => events.push(event),
      });
      expect(expansion.configuration).toBe(original);
      expect(expansion.prices.size).toBe(0);
    }
    expect(events.map(({ event }) => event)).toEqual([
      "magpie-models.discovery_failed",
      "magpie-models.discovery_failed",
    ]);
  });

  it("leaves a configuration without a connection alone, without any request", async () => {
    calls.length = 0;
    const direct = configuration() as { modelDescriptors: { provider: string }[] };
    const original = {
      ...direct,
      modelDescriptors: direct.modelDescriptors.map((descriptor, index) =>
        index === 0 ? { ...descriptor, baseUrl: undefined } : descriptor,
      ),
    } as never;
    const expansion = await expandConfigurationWithConnectedModels(original, {
      resolveSecret: async () => "k",
      fetch: jsonFetch(LIST),
    });
    expect(expansion.configuration).toBe(original);
    expect(calls).toEqual([]);
  });

  it("splits tiers by the listed prices themselves, not by fixed thresholds", () => {
    const tiers = priceTiers(
      new Map([
        ["a", { input: 0.1, output: 0.2 }],
        ["b", { input: 0.2, output: 0.2 }],
        ["c", { input: 1, output: 2 }],
        ["d", { input: 1, output: 3 }],
        ["e", { input: 5, output: 20 }],
        ["f", { input: 9, output: 40 }],
      ]),
    );
    expect([...tiers]).toEqual([
      ["a", "low"],
      ["b", "low"],
      ["c", "mid"],
      ["d", "mid"],
      ["e", "high"],
      ["f", "high"],
    ]);
    const scaled = priceTiers(
      new Map([
        ["a", { input: 100, output: 200 }],
        ["b", { input: 200, output: 200 }],
        ["c", { input: 1000, output: 2000 }],
      ]),
    );
    expect([...scaled.values()]).toEqual(["low", "mid", "high"]);
    expect(priceTiers(new Map()).size).toBe(0);
  });

  it("gives every discovered model only the reasoning levels Magpie lists for it", async () => {
    const expansion = await expandConfigurationWithConnectedModels(configuration(), {
      resolveSecret: async () => "k",
      fetch: jsonFetch({
        data: [
          ...LIST.data,
          entry("opencode-go/hy4-flash", { reasoning_levels: ["high"] }),
          entry("opencode-go/can-stop", { reasoning_levels: ["none", "low"] }),
        ],
      }),
    });
    const resolved = resolveConfiguredModelDescriptorSet(expansion.configuration);
    const pi = resolved.generation.filter(
      (descriptor) => descriptor.api === "openai-completions",
    ) as never[];
    const port = new ConfiguredPiModelBindingPort({
      descriptors: pi,
      secretSource: { productionSuitable: true, resolve: async () => "secret" },
    });
    const levels = async (ref: string) =>
      getPiModelPresentation(await port.resolve(ref)).thinkingLevels;
    expect(await levels("model-primary")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(await levels("magpie:opencode-go/deepseek-v4-pro")).toEqual(["high", "max"]);
    expect(await levels("magpie:opencode-go/hy4-flash")).toEqual(["off", "high"]);
    expect(await levels("magpie:opencode-go/can-stop")).toEqual(["off", "low"]);
    expect(await levels("magpie:opencode-go/glm-5.3-flash")).toEqual(["low", "medium", "high"]);
    expect(await levels("magpie:opencode-go/plain")).toEqual(["off"]);
    await port.close();
  });

  it("[review] ignores a model listed twice instead of failing the whole startup", async () => {
    const twice = { data: [...LIST.data, entry("opencode-go/kimi-k3")] };
    expect(
      modelGateway("magpie")
        .models(twice)
        .filter(({ id }) => id === "opencode-go/kimi-k3"),
    ).toHaveLength(1);
    const expansion = await expandConfigurationWithConnectedModels(configuration(), {
      resolveSecret: async () => "k",
      fetch: jsonFetch(twice),
    });
    const refs = expansion.configuration.modelDescriptors.map(({ ref }) => ref);
    expect(new Set(refs).size).toBe(refs.length);
  });

  it("[review] gives no price tag when every listed price is the same", () => {
    expect(
      priceTiers(
        new Map([
          ["a", { input: 1, output: 2 }],
          ["b", { input: 1, output: 2 }],
        ]),
      ).size,
    ).toBe(0);
  });

  it("[review] caps the output limit at the configured one and keeps a smaller listed limit", async () => {
    const small = {
      data: [
        entry("opencode-go/small-output", { max_output_tokens: 4096, reasoning_levels: ["high"] }),
      ],
    };
    const expansion = await expandConfigurationWithConnectedModels(configuration(), {
      resolveSecret: async () => "k",
      fetch: jsonFetch(small),
    });
    expect(
      expansion.configuration.modelDescriptors.find(
        (descriptor) =>
          descriptor.role === "primary" && descriptor.model === "opencode-go/small-output",
      ),
    ).toMatchObject({ maxTokens: 4096 });
  });

  it("[review] lets Magpie's reasoning levels override the built-in table for the same model name", async () => {
    const expansion = await expandConfigurationWithConnectedModels(configuration(), {
      resolveSecret: async () => "k",
      fetch: jsonFetch(LIST),
    });
    const [first] = resolveConfiguredModelDescriptorSet(expansion.configuration).generation;
    const port = new ConfiguredPiModelBindingPort({
      descriptors: [
        {
          ...(first as never as Record<string, unknown>),
          model: "deepseek/deepseek-v4.1-flash",
          thinkingLevels: ["low", "medium", "high"],
        } as never,
      ],
      secretSource: { productionSuitable: true, resolve: async () => "secret" },
    });
    expect(getPiModelPresentation(await port.resolve("model-primary")).thinkingLevels).toEqual([
      "low",
      "medium",
      "high",
    ]);
    await port.close();
  });

  it("[review] treats an empty or malformed 200 reply, an empty key and a stalled secret lookup as failures", async () => {
    const original = configuration();
    const events: Record<string, string | number>[] = [];
    const run = (options: Parameters<typeof expandConfigurationWithConnectedModels>[1]) =>
      expandConfigurationWithConnectedModels(original, {
        ...options,
        onDiagnostic: (event) => events.push(event),
      });
    for (const body of [{}, { data: [] }]) {
      const expansion = await run({ resolveSecret: async () => "k", fetch: jsonFetch(body) });
      expect(expansion.configuration).toBe(original);
    }
    expect(
      (await run({ resolveSecret: async () => "  ", fetch: jsonFetch(LIST) })).configuration,
    ).toBe(original);
    const stalled = await run({
      resolveSecret: () => new Promise<string>(() => undefined),
      fetch: jsonFetch(LIST),
      timeoutMs: 20,
    });
    expect(stalled.configuration).toBe(original);
    expect(events.map((event) => event["code"])).toEqual([
      "CONNECTION_MODEL_LIST_EMPTY",
      "CONNECTION_MODEL_LIST_EMPTY",
      "CONNECTION_MODEL_LIST_EMPTY_KEY",
      "CONNECTION_MODEL_LIST_TIMEOUT",
    ]);
  });

  it("[review] logs only stable error codes, never free text from the network error", async () => {
    const events: Record<string, string | number>[] = [];
    await expandConfigurationWithConnectedModels(configuration(), {
      resolveSecret: async () => "k",
      fetch: (async () => {
        throw new Error("connect failed for Bearer sk-secret");
      }) as typeof fetch,
      onDiagnostic: (event) => events.push(event),
    });
    expect(events).toEqual([{ event: "magpie-models.discovery_failed", code: "unknown" }]);
  });

  it("[review] reads an empty price string as no price, not as free", () => {
    const [parsed] = modelGateway("magpie").models({
      data: [entry("x/y", { pricing: { prompt: "", completion: "" } })],
    });
    expect(parsed?.price).toBeUndefined();
  });

  it("[review] gives no tags with fewer than three distinct prices", () => {
    expect(
      priceTiers(
        new Map([
          ["a", { input: 1, output: 1 }],
          ["b", { input: 2, output: 2 }],
        ]),
      ).size,
    ).toBe(0);
    expect(
      priceTiers(
        new Map([
          ["a", { input: 1, output: 1 }],
          ["b", { input: 2, output: 2 }],
          ["c", { input: 3, output: 3 }],
        ]),
      ).size,
    ).toBe(3);
  });

  it("[review] reports when the configured model is missing from the list", async () => {
    const events: Record<string, string | number>[] = [];
    await expandConfigurationWithConnectedModels(configuration(), {
      resolveSecret: async () => "k",
      fetch: jsonFetch({ data: [entry("opencode-go/kimi-k3")] }),
      onDiagnostic: (event) => events.push(event),
    });
    expect(events.map(({ event }) => event)).toContain("magpie-models.primary_missing_from_list");
  });

  it("[ADR-0414] 带着聊天那把钥匙读 Magpie 留着的额度；反向：连接读不出用量就不读，读不到就报错，不当成还有额度", async () => {
    calls.length = 0;
    const read = (given: unknown, status = 200) =>
      readPlanUsage(given as never, {
        kept: true,
        resolveSecret: async () => " key ",
        fetch: jsonFetch({ data: ["kept"] }, status),
      });
    expect(await read(configuration())).toEqual({ data: ["kept"] });
    expect(calls).toEqual([
      { url: "http://127.0.0.1:3425/v1/magpie/quotas?kept=1", authorization: "Bearer key" },
    ]);
    await expect(read(configuration(), 503)).rejects.toThrow("MODEL_PLAN_USAGE_HTTP_503");
    calls.length = 0;
    const direct = configuration() as { modelDescriptors: { provider: string }[] };
    const elsewhere = {
      ...direct,
      modelDescriptors: direct.modelDescriptors.map((descriptor) => ({
        ...descriptor,
        gateway: "openai-compatible",
      })),
    };
    expect(await read(elsewhere)).toBeUndefined();
    expect(calls).toEqual([]);
  });
});
