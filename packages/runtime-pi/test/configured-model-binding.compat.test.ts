// biome-ignore-all lint/complexity/useLiteralKeys: fake Pi SDK records are intentionally untrusted
import { normalizeContext } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
  getPiModelPresentation,
  type PiModelRuntime,
  type PiModelRuntimeFactory,
  pictureLimitsOf,
} from "../src/index.js";

const PRIMARY_REF = "model-gateway-primary";
const SECRET = "fixture-provider-value";
const BASE_URL = "http://127.0.0.1:3425/v1";

function modelDescriptor(
  role: "primary",
  overrides: Partial<ConfiguredPiModelDescriptor> = {},
): ConfiguredPiModelDescriptor {
  return {
    ref: PRIMARY_REF,
    routingClass: role,
    priority: 1,
    provider: "magpie",
    model: "deepseek/deepseek-v4.1-flash",
    version: "catalog-2026-10-06",
    name: "DeepSeek V4.1 Flash",
    api: "openai-completions",
    reasoning: false,
    input: ["text"],
    cost: { input: 0.3, output: 2.4, cacheRead: 0.3, cacheWrite: 0.3 },
    contextWindow: 1_000_000,
    maxTokens: 32768,
    capabilities: ["text", "tool_calling", "structured_outputs"],
    disclosure: "external_remote",
    secretRequirement: {
      secretRef: "magpie-api-key",
      secretVersion: "v1",
      purpose: "model-provider-auth",
    },
    baseUrl: BASE_URL,
    ...overrides,
  };
}

function descriptors(): readonly ConfiguredPiModelDescriptor[] {
  return [modelDescriptor("primary")];
}

class RecordingRuntime {
  readonly registered: {
    readonly providerId: string;
    readonly config: Readonly<Record<string, unknown>>;
  }[] = [];
  readonly apiKeys: { readonly providerId: string; readonly value: string }[] = [];
  readonly removedProviders: string[] = [];
  readonly models = new Map<string, unknown>();

  getModel(providerId: string, modelId: string): unknown | undefined {
    return this.models.get(`${providerId}:${modelId}`);
  }

  registerNativeProvider(provider: {
    readonly id: string;
    readonly baseUrl?: string;
    readonly auth?: unknown;
    getModels(): readonly unknown[];
  }): void {
    const models = provider.getModels();
    this.registered.push({
      providerId: provider.id,
      config: { baseUrl: provider.baseUrl, auth: provider.auth, models },
    });
    for (const model of models) {
      const id = (model as Record<string, unknown>)["id"];
      if (typeof id !== "string") throw new Error("invalid model id");
      this.models.set(`${provider.id}:${id}`, model);
    }
  }

  async refresh(): Promise<void> {}

  async setRuntimeApiKey(providerId: string, apiKey: string): Promise<void> {
    this.apiKeys.push({ providerId, value: apiKey });
  }

  async removeRuntimeApiKey(providerId: string): Promise<void> {
    this.removedProviders.push(providerId);
  }
}

describe("ConfiguredPiModelBindingPort", () => {
  afterEach(() => vi.restoreAllMocks());

  it("[ADR-0443] sizes a picture by what is published for the model in use, and gives none to a model that cannot see", async () => {
    const runtime = new RecordingRuntime();
    runtime.models.set("meta:sees-large", {
      inputLimits: { images: { resize: { maxWidth: 3000, maxHeight: 1500, jpegQuality: 70 } } },
    });
    const limitsOf = async (model: string, input: ConfiguredPiModelDescriptor["input"]) => {
      const binding = new ConfiguredPiModelBindingPort({
        descriptors: [modelDescriptor("primary", { model, input })],
        secretSource: { productionSuitable: true, resolve: async () => SECRET },
        runtimeFactory: { create: async () => runtime as unknown as PiModelRuntime },
      });
      const limits = pictureLimitsOf((await binding.resolve(PRIMARY_REF)).model);
      await binding.close();
      return limits;
    };
    const unpublished = { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 };
    expect(await limitsOf("meta/sees-large", ["text", "image"])).toEqual({
      maxWidth: 3000,
      maxHeight: 1500,
      maxBytes: unpublished.maxBytes,
      jpegQuality: 70,
    });
    expect(await limitsOf("meta/nobody-knows", ["text", "image"])).toEqual(unpublished);
    expect(await limitsOf("meta/sees-large", ["text"])).toBeNull();
  });

  it("[R2-L5] binds one primary DeepSeek model without a fallback or ambient key", async () => {
    const runtime = new RecordingRuntime();
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: [modelDescriptor("primary")],
      secretSource: { productionSuitable: true, resolve: async () => SECRET },
      runtimeFactory: { create: async () => runtime as unknown as PiModelRuntime },
    });
    const primary = await binding.resolve(PRIMARY_REF);

    expect(primary.model).toBe(runtime.models.get("magpie:deepseek/deepseek-v4.1-flash"));
    expect(runtime.registered[0]?.config["baseUrl"]).toBe("http://127.0.0.1:3425/v1");
    expect(runtime.registered[0]?.config["models"]).toHaveLength(1);
    expect(runtime.apiKeys).toHaveLength(0);
    expect(JSON.stringify(runtime.registered)).not.toContain(SECRET);
    await binding.close();
  });

  it("[R2-L5] rejects models behind two different addresses before Pi initialization", () => {
    expect(
      () =>
        new ConfiguredPiModelBindingPort({
          descriptors: [
            modelDescriptor("primary"),
            {
              ...modelDescriptor("primary"),
              ref: "another-address",
              baseUrl: "http://127.0.0.1:4000/v1",
            },
          ],
          secretSource: { productionSuitable: true, resolve: async () => SECRET },
        }),
    ).toThrow("PI_MODEL_BINDING_REQUIRES_ONE_PRIMARY");
  });

  it("[R2-L5] rejects output above the model limit", () => {
    expect(
      () =>
        new ConfiguredPiModelBindingPort({
          descriptors: [{ ...modelDescriptor("primary"), maxTokens: 32769 }],
          secretSource: { productionSuitable: true, resolve: async () => SECRET },
        }),
    ).toThrow("maxTokens must not exceed 32768");
  });

  it("omits off for endpoints that require reasoning, using Pi capability mapping", async () => {
    const runtime = new RecordingRuntime();
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: [modelDescriptor("primary", { reasoning: true, reasoningRequired: true })],
      secretSource: { productionSuitable: true, resolve: async () => SECRET },
      runtimeFactory: { create: async () => runtime as unknown as PiModelRuntime },
    });
    const primary = await binding.resolve(PRIMARY_REF);
    expect(getPiModelPresentation(primary).thinkingLevels).toEqual(["low", "high", "max"]);
    await binding.close();
    const plain = new ConfiguredPiModelBindingPort({
      descriptors: descriptors(),
      secretSource: { productionSuitable: true, resolve: async () => SECRET },
      runtimeFactory: { create: async () => new RecordingRuntime() as unknown as PiModelRuntime },
    });
    expect(getPiModelPresentation(await plain.resolve(PRIMARY_REF)).thinkingLevels).toEqual([
      "off",
    ]);
    await plain.close();
  });

  it("[ADR-0396] says which levels can rise for one message, and none when the model cannot change level midway", async () => {
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: [modelDescriptor("primary", { reasoning: true })],
      secretSource: { productionSuitable: true, resolve: async () => SECRET },
    });
    const primary = await binding.resolve(PRIMARY_REF);
    const raisable = (supportsMidConvoEffort: boolean) =>
      getPiModelPresentation({
        ...primary,
        model: {
          ...primary.model,
          compat: { ...primary.model.compat, supportsMidConvoEffort },
        } as typeof primary.model,
      }).raisableThinkingLevels;
    expect(raisable(true)).toEqual(["low", "high"]);
    expect(raisable(false)).toEqual([]);
    expect(getPiModelPresentation(primary).raisableThinkingLevels).toEqual([]);
    await binding.close();
  });

  it("offers only the reasoning efforts DeepSeek V4.1 Flash really distinguishes", async () => {
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: [modelDescriptor("primary", { reasoning: true })],
      secretSource: { productionSuitable: true, resolve: async () => SECRET },
    });
    const primary = await binding.resolve(PRIMARY_REF);
    expect(getPiModelPresentation(primary).thinkingLevels).toEqual(["low", "high", "max"]);
    const payloads: unknown[] = [];
    for (const level of ["low", "high", "max"] as const) {
      const stream = streamSimple(
        primary.model as Parameters<typeof streamSimple>[0],
        normalizeContext({ messages: [{ role: "user", content: "ping", timestamp: 0 }] }),
        {
          apiKey: SECRET,
          reasoning: level,
          onPayload: (payload) => {
            payloads.push(payload);
            throw new Error("PAYLOAD_CAPTURED");
          },
        },
      );
      for await (const event of stream) {
        if (event.type === "done" || event.type === "error") break;
      }
    }
    expect(
      payloads.map((payload) => (payload as Record<string, unknown>)["reasoning_effort"]),
    ).toEqual(["low", "high", "max"]);
    await binding.close();
  });

  it("registers exactly the closed model set and defers the shared secret", async () => {
    const runtime = new RecordingRuntime();
    const runtimeOptions: Parameters<PiModelRuntimeFactory["create"]>[0][] = [];
    const create: PiModelRuntimeFactory["create"] = vi.fn(async (options) => {
      runtimeOptions.push(options);
      return runtime as unknown as PiModelRuntime;
    });
    const resolveSecret = vi.fn(async () => SECRET);
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: descriptors(),
      secretSource: { productionSuitable: true, resolve: resolveSecret },
      runtimeFactory: { create },
    });

    expect(create).not.toHaveBeenCalled();
    expect(resolveSecret).not.toHaveBeenCalled();
    await expect(binding.resolve("model-not-configured")).rejects.toThrow(
      "PI_MODEL_REF_NOT_CONFIGURED",
    );
    expect(create).not.toHaveBeenCalled();
    expect(resolveSecret).not.toHaveBeenCalled();

    const primary = await binding.resolve(PRIMARY_REF);
    expect(primary.model).toBe(runtime.models.get("magpie:deepseek/deepseek-v4.1-flash"));
    expect(await binding.resolve(PRIMARY_REF)).toMatchObject({ modelRuntime: runtime });
    expect(create).toHaveBeenCalledTimes(1);
    expect(resolveSecret).not.toHaveBeenCalled();
    if (!primary.resolveSecret) throw new Error("Expected deferred secret resolver");
    await expect(primary.resolveSecret()).resolves.toBe(SECRET);
    expect(resolveSecret).toHaveBeenCalledTimes(1);
    expect(resolveSecret).toHaveBeenCalledWith("magpie-api-key", "v1");
    expect(runtimeOptions[0]).toMatchObject({
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    expect(runtimeOptions[0]).toHaveProperty("credentials");
    expect(JSON.stringify(runtimeOptions[0])).not.toContain(SECRET);
    expect(runtime.registered).toHaveLength(1);
    expect(runtime.registered[0]?.providerId).toBe("magpie");
    expect(runtime.registered[0]?.config["models"]).toEqual([
      expect.objectContaining({ id: "deepseek/deepseek-v4.1-flash" }),
    ]);
    expect(runtime.registered[0]?.config["models"]).toHaveLength(1);
    expect(Reflect.set(binding.configuredDescriptors()[0] ?? {}, "baseUrl", "other")).toBe(false);
    expect(JSON.stringify(binding.configuredDescriptors())).not.toContain(SECRET);
    expect(JSON.stringify(runtime.registered)).not.toContain(SECRET);
    expect(runtime.apiKeys).toEqual([]);

    await binding.close();
    expect(runtime.removedProviders).toEqual([]);
  });

  it("[R2-L5] rejects development secret sources", () => {
    expect(
      () =>
        new ConfiguredPiModelBindingPort({
          descriptors: descriptors(),
          secretSource: { productionSuitable: false, resolve: async () => SECRET },
        }),
    ).toThrow("PI_UNSAFE_PROVIDER_SECRET_SOURCE");
  });

  it("binds a Magpie routing group on a loopback address", async () => {
    const runtime = new RecordingRuntime();
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: [
        {
          ...modelDescriptor("primary"),
          model: "group/himawari-main",
          reasoning: true,
        },
      ],
      secretSource: { productionSuitable: true, resolve: async () => SECRET },
      runtimeFactory: { create: async () => runtime as unknown as PiModelRuntime },
    });

    const primary = await binding.resolve(PRIMARY_REF);

    expect(primary.model).toBe(runtime.models.get("magpie:group/himawari-main"));
    expect(runtime.registered[0]?.providerId).toBe("magpie");
    expect(runtime.registered[0]?.config["baseUrl"]).toBe("http://127.0.0.1:3425/v1");
    const registeredModel = (runtime.registered[0]?.config["models"] as unknown[])[0];
    expect(registeredModel).not.toHaveProperty("compat.thinkingFormat");
    expect(registeredModel).toHaveProperty("compat.sendSessionAffinityHeaders", true);
    await binding.close();
  });

  it.each([
    ["no base URL", { baseUrl: undefined }, "baseUrl is required"],
    [
      "a remote address without encryption",
      { baseUrl: "http://example.com/v1" },
      "loopback HTTP URL",
    ],
    ["no connection name", { provider: "" }, "provider"],
  ] as const)("rejects a connection with %s", (_name, overrides, message) => {
    expect(
      () =>
        new ConfiguredPiModelBindingPort({
          descriptors: [
            {
              ...modelDescriptor("primary"),
              model: "group/himawari-main",
              ...overrides,
            } as ConfiguredPiModelDescriptor,
          ],
          secretSource: { productionSuitable: true, resolve: async () => SECRET },
        }),
    ).toThrow(message);
  });

  it("[D7] registers no model with a prompt cache lifetime, so Pi never sends a cache warming request", async () => {
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: [
        {
          ...modelDescriptor("primary"),
          promptCache: { short: 300 },
        } as ConfiguredPiModelDescriptor,
      ],
      secretSource: { productionSuitable: true, resolve: async () => SECRET },
    });

    const primary = await binding.resolve(PRIMARY_REF);

    expect(primary.model).toBeDefined();
    expect(primary.model).not.toHaveProperty("promptCache");
    await binding.close();
  });

  it("works with the pinned Pi runtime without disk model discovery", async () => {
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: descriptors(),
      secretSource: { productionSuitable: true, resolve: async () => SECRET },
    });

    const primary = await binding.resolve(PRIMARY_REF);
    const same = await binding.resolve(PRIMARY_REF);

    expect(primary.model).toBeDefined();
    expect(same.model.id).toBe("deepseek/deepseek-v4.1-flash");
    expect(primary.modelRuntime).toBe(same.modelRuntime);
    await binding.close();
  });
  it.each([
    [
      "a DeepSeek model, whose thinking never carries a signature",
      "opencode-go/deepseek-v4.1-flash",
      true,
    ],
    ["a model Pi itself lists as unsigned", "opencode-go/qwen3.8-flash", true],
    ["a model Pi has never heard of", "opencode-go/not-in-any-catalog", true],
    ["a Claude model, which signs its thinking", "claude-2/claude-haiku-5-5", false],
    ["a Claude model Pi has never heard of", "claude-2/claude-haiku-9-9", false],
  ])(
    "[THINKING-REPLAY] tells Pi whether %s may go back unsigned",
    async (_name, model, unsigned) => {
      const binding = new ConfiguredPiModelBindingPort({
        descriptors: [modelDescriptor("primary", { model, nativeApi: "anthropic-messages" })],
        secretSource: { productionSuitable: true, resolve: async () => SECRET },
      });
      const { model: bound } = await binding.resolve(PRIMARY_REF);
      const compat = (bound as { readonly compat?: { readonly allowEmptySignature?: boolean } })
        .compat;
      expect(compat?.allowEmptySignature ?? false).toBe(unsigned);
      await binding.close();
    },
  );
  it("[D4] declares host-managed auth to the real Pi runtime without reading or storing the secret", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "ambient-environment-value");
    const reads: string[] = [];
    const binding = new ConfiguredPiModelBindingPort({
      descriptors: descriptors(),
      secretSource: {
        productionSuitable: true,
        resolve: async (ref) => {
          reads.push(ref);
          return SECRET;
        },
      },
    });
    try {
      const primary = await binding.resolve(PRIMARY_REF);
      const runtime = primary.modelRuntime;
      expect(runtime.hasConfiguredAuth("magpie")).toBe(true);
      expect(await runtime.checkAuth("magpie")).toEqual({
        type: "api_key",
        source: "himawari-host-secret",
      });
      expect(primary.model.provider).toBe("magpie");
      expect(await runtime.getAuth(primary.model)).toBeUndefined();
      expect((await runtime.getAuth(primary.model, { apiKey: SECRET }))?.auth.apiKey).toBe(SECRET);
      expect(await runtime.listCredentials()).toEqual([]);
      expect(reads).toEqual([]);
    } finally {
      await binding.close();
      vi.unstubAllEnvs();
    }
  });
});
