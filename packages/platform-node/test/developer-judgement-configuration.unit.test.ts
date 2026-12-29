import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEVELOPER_JUDGEMENT_DEFAULTS } from "@himawari-agent/application";
import { expect, it } from "vitest";
import { CONFIGURATION_SCHEMA_VERSION, parseProductConfiguration } from "../src/index.js";

const OBSERVED_AT = "2026-09-06T00:00:00.000Z";

function configurationWith(developerJudgement: unknown): Record<string, unknown> {
  const stateRoot = path.join(tmpdir(), "himawari-developer-judgement-config");
  return {
    schemaVersion: CONFIGURATION_SCHEMA_VERSION,
    deploymentId: "deployment-config-01",
    ownerId: "owner-config-01",
    agentId: "agent-config-01",
    stateRoot,
    runtimeDirectory: path.join(stateRoot, "runtime"),
    cacheDirectory: path.join(stateRoot, "cache"),
    publicOrigin: "https://agent.example.test",
    publicMode: true,
    modelDescriptors: [
      {
        ref: "model-primary",
        role: "primary",
        provider: "magpie",
        model: "deepseek/deepseek-v4.1-flash",
        version: "snapshot-1",
        priority: 1,
        name: "Primary fixture",
        api: "openai-completions",
        reasoning: false,
        input: ["text"],
        capabilities: ["text", "tool_calling"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 8192,
        maxTokens: 1024,
        baseUrl: "http://127.0.0.1:3425/v1",
        disclosure: "trusted_remote",
        secretRef: "provider-primary",
      },
      {
        ref: "model-embedding",
        role: "embedding",
        provider: "local-onnx",
        model: "jina-embeddings-v5-text-small-retrieval-int8",
        version: "snapshot-1",
        capabilities: ["embedding"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        dimensions: 1024,
        disclosure: "local_only",
        secretRef: null,
        artifactSha256: "a".repeat(64),
      },
    ],
    memory: {
      version: "3.3.1",
      storagePath: path.join(stateRoot, "data", "memory"),
      dimensions: 1024,
    },
    repositoryAllowlistRefs: ["sixianli/himawari-agent"],
    secretReferences: [
      { ref: "payload-kek", version: "v1", purpose: "payload-encryption", scope: "agent" },
      { ref: "provider-primary", version: "v1", purpose: "model-auth", scope: "model-primary" },
    ],
    concurrency: {
      totalRuns: 8,
      foregroundReserved: 2,
      perCategory: { research: 4, maintenance: 2 },
    },
    deadlines: { runMs: 300_000, workerRequestMs: 30_000, providerRequestMs: 60_000 },
    runPolicy: { version: "policy-v1", memoryLimit: 10, developerJudgement },
  };
}

it("[ADR-0386] reads the developer page thresholds from the run policy and fills the ones left out", () => {
  expect(
    parseProductConfiguration(configurationWith({ minimumRounds: 30 }), OBSERVED_AT).runPolicy
      ?.developerJudgement,
  ).toEqual({
    minimumRounds: 30,
    confidencePermille: 950,
    fastAnswerSeconds: 10,
    fastSharePermille: 900,
    silentReviews: 5,
    repeatedFailures: 2,
    repeatedFailureDays: 7,
    followUpMinutes: 60,
    waitedForOthersSeconds: 8,
    endingsToReview: 50,
    scrollSecondsToJudge: 20,
  });
});

it("[ADR-0395] calls the owner's message late at the same number of seconds as the check that runs on production", () => {
  const { groups } = JSON.parse(
    readFileSync(new URL("../../../ci/prep-time-targets.json", import.meta.url), "utf8"),
  ) as { groups: { idPrefix: string; waitedForOthersMs: number }[] };
  expect(groups.find((group) => group.idPrefix === "run:")?.waitedForOthersMs).toBe(
    DEVELOPER_JUDGEMENT_DEFAULTS.waitedForOthersSeconds * 1000,
  );
});

it.each([
  { field: "minimumRounds", value: 0 },
  { field: "confidencePermille", value: 1000 },
  { field: "fastAnswerSeconds", value: 1.5 },
  { field: "extra", value: 1 },
])("[ADR-0386][reverse] refuses $field = $value and names that field", ({ field, value }) => {
  expect(() =>
    parseProductConfiguration(configurationWith({ [field]: value }), OBSERVED_AT),
  ).toThrow(
    expect.objectContaining({
      details: expect.objectContaining({
        field: `configuration.runPolicy.developerJudgement.${field}`,
      }),
    }),
  );
});
