import {
  getSupportedThinkingLevels,
  normalizeContext,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
  getPiModelPresentation,
} from "../src/index.js";
import { leastThinkingWithin, THINKING_TOKENS } from "../src/pi-model-transport.js";

const SECRET = "fixture-provider-value";

const ports: ConfiguredPiModelBindingPort[] = [];

afterEach(async () => {
  await Promise.all(ports.splice(0).map((port) => port.close()));
});

interface CatalogModel {
  readonly model: string;
  readonly thinkingLevels?: readonly string[];
  readonly nativeApi?: "anthropic-messages";
}

async function bind(listed: CatalogModel) {
  const descriptor: ConfiguredPiModelDescriptor = {
    ref: "model-under-test",
    routingClass: "primary",
    priority: 1,
    provider: "magpie",
    version: "catalog",
    name: listed.model,
    api: "openai-completions",
    reasoning: true,
    input: ["text"],
    cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
    contextWindow: 1_000_000,
    maxTokens: 32_768,
    capabilities: ["text"],
    disclosure: "external_remote",
    secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
    baseUrl: "http://127.0.0.1:3425/v1",
    ...listed,
  };
  const port = new ConfiguredPiModelBindingPort({
    descriptors: [descriptor],
    secretSource: { productionSuitable: true, resolve: async () => SECRET },
  });
  ports.push(port);
  return port.resolve(descriptor.ref);
}

interface SentStrength {
  readonly thinking?: { readonly type: string };
  readonly output_config?: { readonly effort: string };
  readonly reasoning_effort?: string;
}

async function sent(listed: CatalogModel, level: string): Promise<SentStrength> {
  const { model } = await bind(listed);
  let captured: SentStrength = {};
  const stream = streamSimple(
    model,
    normalizeContext({ messages: [{ role: "user", content: "ping", timestamp: 0 }] }),
    {
      apiKey: SECRET,
      ...(level === "off"
        ? {}
        : { reasoning: level as NonNullable<SimpleStreamOptions["reasoning"]> }),
      onPayload: (payload) => {
        captured = payload as SentStrength;
        throw new Error("PAYLOAD_CAPTURED");
      },
    },
  );
  for await (const event of stream) if (event.type === "done" || event.type === "error") break;
  return captured;
}

const offered = async (listed: CatalogModel) =>
  getPiModelPresentation(await bind(listed)).thinkingLevels;

const FLASH = {
  model: "opencode-go/deepseek-v4.1-flash",
  thinkingLevels: ["low", "high", "max"],
  nativeApi: "anthropic-messages",
} as const;
const GROUP = { model: "group/himawari-main", thinkingLevels: ["low", "high", "max"] } as const;

describe("the reasoning strengths a model offers are the ones it really takes", () => {
  it("[I-261225-ikf0] sends every level a non-Claude model lists by its own name on the Messages API, so max is not sent as high", async () => {
    for (const level of FLASH.thinkingLevels) {
      const payload = await sent(FLASH, level);
      expect(payload.output_config).toEqual({ effort: level });
      expect(payload.thinking?.type).toBe("adaptive");
    }
  });

  it("[I-261225-ikf0] offers off on the Messages API, which really stops DeepSeek and GLM from thinking, and sends it as disabled", async () => {
    for (const model of [FLASH.model, "opencode-go/glm-5.3-flash"]) {
      const listed = { ...FLASH, model };
      expect(await offered(listed)).toEqual(["off", "low", "high", "max"]);
      const payload = await sent(listed, "off");
      expect(payload.thinking).toEqual({ type: "disabled" });
      expect(payload.output_config).toBeUndefined();
    }
  });

  it("[I-261225-ikf0] offers no off for the same model on Chat Completions, where the gateway turns none into low", async () => {
    const listed = { model: FLASH.model, thinkingLevels: FLASH.thinkingLevels };
    expect(await offered(listed)).toEqual(["low", "high", "max"]);
  });

  it("[I-261225-ikf0] offers no off for a routing group that cannot be told to stop thinking", async () => {
    expect(await offered(GROUP)).toEqual(["low", "high", "max"]);
  });

  it("offers off and really sends it when the catalogue lists none", async () => {
    const listed = { ...GROUP, thinkingLevels: ["off", "low", "high"] };
    expect(await offered(listed)).toEqual(["off", "low", "high"]);
    expect((await sent(listed, "off")).reasoning_effort).toBe("none");
    expect((await sent(listed, "high")).reasoning_effort).toBe("high");
  });

  const askedForLeast = async (listed: CatalogModel) => {
    const least = leastThinkingWithin((await bind(listed)).model, 200);
    const onPayload = least["onPayload"] as (payload: unknown) => SentStrength;
    return { maxTokens: least.maxTokens, effort: onPayload({}).reasoning_effort };
  };

  it("[I-261217-6bjw] asks every plan model on Chat Completions for the least it really takes, with room to think first when it cannot stop", async () => {
    const cannotStop = getBuiltinModels("opencode-go").filter(
      (model) =>
        model.reasoning &&
        model.api !== "anthropic-messages" &&
        !getSupportedThinkingLevels(model).includes("off"),
    );
    expect(cannotStop.length).toBeGreaterThan(0);
    for (const model of cannotStop) {
      const thinkingLevels = getSupportedThinkingLevels(model);
      const asked = await askedForLeast({ model: `opencode-go/${model.id}`, thinkingLevels });
      expect(asked, model.id).toEqual({
        effort: thinkingLevels[0],
        maxTokens: 200 + THINKING_TOKENS,
      });
    }
  });

  it("[I-261217-6bjw] REVERSE: still tells a model that can stop thinking, or never said which levels it takes, to stop, and leaves no extra room", async () => {
    const listed = { ...GROUP, thinkingLevels: ["off", "low", "high"] };
    expect(await askedForLeast(listed)).toEqual({ effort: "none", maxTokens: 200 });
    expect(await askedForLeast({ model: GROUP.model })).toEqual({ effort: "none", maxTokens: 200 });
  });

  it("REVERSE: keeps off for a Claude model that can stop thinking and leaves it out for one that cannot", async () => {
    const thinkingLevels = ["low", "medium", "high", "xhigh", "max"];
    const published = getBuiltinModels("anthropic").filter(
      ({ thinkingLevelMap }) => thinkingLevelMap?.xhigh === "xhigh",
    );
    const listedAs = (canStop: boolean) => {
      const found = published.find(
        ({ thinkingLevelMap }) => (thinkingLevelMap?.off !== null) === canStop,
      );
      if (found === undefined) throw new Error("PUBLISHED_MODEL_MISSING");
      return {
        model: `claude-2/${found.id}`,
        thinkingLevels,
        nativeApi: "anthropic-messages" as const,
      };
    };
    const canStop = listedAs(true);
    expect(await offered(canStop)).toEqual(["off", ...thinkingLevels]);
    expect((await sent(canStop, "off")).thinking).toEqual({ type: "disabled" });
    const alwaysThinks = listedAs(false);
    expect(await offered(alwaysThinks)).toEqual(thinkingLevels);
    expect((await sent(alwaysThinks, "xhigh")).output_config).toEqual({ effort: "xhigh" });
  });
});
