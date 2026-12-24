import { readFileSync } from "node:fs";
import path from "node:path";
import { parseProductConfiguration } from "@himawari-agent/platform-node";
import { describe, expect, it } from "vitest";
import {
  buildProductPathConfiguration,
  type ProductPathConfigurationInput,
} from "../fixtures/product-path-configuration.ts";

const root = path.join("/tmp", "himawari-product-path-configuration");
const input = (
  extra: Partial<ProductPathConfigurationInput> = {},
): ProductPathConfigurationInput => ({
  deploymentId: "deployment-product-path",
  ownerId: "owner-product-path",
  agentId: "agent-product-path",
  stateRoot: path.join(root, "state"),
  runtimeDirectory: path.join(root, "state", "runtime"),
  publicOrigin: "https://himawari.example.test",
  hostId: "host-product-path",
  workerInstanceId: "worker-product-path",
  grantId: "grant-product-path",
  capabilityDeployment: undefined,
  ...extra,
});

const LOADED_AT = "2026-11-02T00:00:00.000Z";

describe("[I-74] the product path test configuration is one the product accepts", () => {
  it.each([
    ["the default installation", {}],
    ["ask-before-running approval", { approval: "ask" as const }],
    ["web search enabled", { webSearch: true }],
    [
      "selectable models from a Magpie list",
      { modelCatalogUrl: "http://127.0.0.1:3425/v1", approval: "ask" as const, webSearch: true },
    ],
  ])("parses for %s", (_name, extra) => {
    const parsed = parseProductConfiguration(
      buildProductPathConfiguration(input(extra)),
      LOADED_AT,
    );
    expect(parsed.modelDescriptors.filter(({ role }) => role === "primary")).toHaveLength(1);
  });

  it("makes the selectable-models installation a Magpie primary, the way production lists models", () => {
    const parsed = parseProductConfiguration(
      buildProductPathConfiguration(input({ modelCatalogUrl: "http://127.0.0.1:3425/v1" })),
      LOADED_AT,
    );
    expect(parsed.modelDescriptors[0]).toMatchObject({
      provider: "magpie",
      baseUrl: "http://127.0.0.1:3425/v1",
    });
  });

  it("runs a live-model evaluation on the real model's id, window and price behind a loopback Magpie", () => {
    const parsed = parseProductConfiguration(
      buildProductPathConfiguration(
        input({
          modelCatalogUrl: "http://127.0.0.1:3425/v1",
          primaryModel: {
            model: "deepseek-v4.1-flash",
            contextWindow: 1_048_576,
            maxTokens: 32_768,
            cost: { input: 0.15, output: 0.6, cacheRead: 0.15, cacheWrite: 0.15 },
          },
        }),
      ),
      LOADED_AT,
    );
    expect(parsed.modelDescriptors[0]).toMatchObject({
      provider: "magpie",
      model: "deepseek-v4.1-flash",
      contextWindow: 1_048_576,
      maxTokens: 32_768,
      cost: { input: 0.15, output: 0.6 },
    });
  });

  it("gives an errand evaluation the browser with the limits production runs on", () => {
    const { browser } = JSON.parse(
      readFileSync(
        path.resolve(
          import.meta.dirname,
          "../../scripts/delivery-mode/instances/andy-production.json",
        ),
        "utf8",
      ),
    ).configTargets.computers;
    const parsed = parseProductConfiguration(
      buildProductPathConfiguration(
        input({ userComputers: { socketPath: "/run/computers.sock" }, browser }),
      ),
      LOADED_AT,
    );
    expect(parsed.runPolicy?.browser).toEqual(browser);
  });

  it("REVERSE: keeps the small scripted-model window when no live model is named", () => {
    const parsed = parseProductConfiguration(
      buildProductPathConfiguration(input({ modelCatalogUrl: "http://127.0.0.1:3425/v1" })),
      LOADED_AT,
    );
    expect(parsed.modelDescriptors[0]).toMatchObject({
      model: "deepseek/deepseek-v4.1-flash",
      contextWindow: 32768,
    });
  });

  it("would have refused the earlier shape that listed the extra models in the file", () => {
    const configuration = buildProductPathConfiguration(input());
    const [primary, ...rest] = configuration.modelDescriptors;
    const broken = {
      ...configuration,
      modelDescriptors: [
        primary,
        { ...primary, ref: "magpie:opencode-go/acceptance-alpha", priority: 2 },
        ...rest,
      ],
    };
    expect(() => parseProductConfiguration(broken, LOADED_AT)).toThrow();
  });
});
