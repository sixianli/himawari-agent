// biome-ignore-all lint/complexity/useLiteralKeys: mutable unknown-record fixtures exercise strict JSON parsing
import { chmod, lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEFAULT_HOME_FEED,
  DEFAULT_SEARCH_ASK,
  DEVICE_HARD_LIMIT_KEYS,
  IMPORT_DUPLICATE_DEFAULTS,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  PERCEPTION_CONFIGURATION_RANGES,
  type PerceptionConfiguration,
} from "@himawari-agent/application";
import { createAgentId, createDeploymentId, createOwnerId } from "@himawari-agent/domain";
import { afterEach, describe, expect, it } from "vitest";
import {
  agentServiceMigrationRehearsal,
  CONFIGURATION_ERROR_CODES,
  CONFIGURATION_SCHEMA_VERSION,
  initializeStateRoot,
  JsonFileConfigurationPort,
  parseProductConfiguration,
  RuntimeHealthModel,
  readAuthorityFile,
  readMigrationRehearsal,
  STATE_ROOT_ERROR_CODES,
  writeAuthorityFile,
} from "../src/index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function config(stateRoot: string): Record<string, unknown> {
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
  };
}

describe("strict product configuration", () => {
  it.each([
    { name: "a second provider's routing", change: { providerRouting: { order: ["runware"] } } },
    { name: "a retired decision model", change: { api: "typesafe-systemone" } },
    { name: "a retired specialist", change: { role: "specialist" } },
    { name: "extra fallback", change: { role: "fallback" } },
    { name: "too many output tokens", change: { maxTokens: 32769 } },
    { name: "missing credential", change: { secretRef: null } },
  ])("[R2-L5] refuses $name in a model configuration", ({ change }) => {
    const input = config(path.join(tmpdir(), "himawari-model-invalid"));
    const models = input["modelDescriptors"] as Record<string, unknown>[];
    input["modelDescriptors"] = [{ ...models[0], ...change }, models[1]];
    expect(() => parseProductConfiguration(input, "2026-10-06T00:00:00.000Z")).toThrow();
  });

  it("accepts an isolated failure budget only with a positive maximum and a window of at least a second", () => {
    const withBudget = (isolatedFailures: unknown) => {
      const input = config(path.join(tmpdir(), "himawari-isolated-failures"));
      input["concurrency"] = {
        ...(input["concurrency"] as Record<string, unknown>),
        isolatedFailures,
      };
      return input;
    };
    const at = "2026-12-06T00:00:00.000Z";
    expect(
      parseProductConfiguration(withBudget({ maximum: 4, windowMs: 300_000 }), at).concurrency
        .isolatedFailures,
    ).toEqual({ maximum: 4, windowMs: 300_000 });
    expect(
      parseProductConfiguration(config(path.join(tmpdir(), "himawari-isolated-failures")), at)
        .concurrency.isolatedFailures,
    ).toBeUndefined();
    for (const invalid of [
      { maximum: 0, windowMs: 300_000 },
      { maximum: 4, windowMs: 999 },
      { maximum: 4 },
      { maximum: 4, windowMs: 300_000, extra: true },
    ])
      expect(() => parseProductConfiguration(withBudget(invalid), at)).toThrow();
  });

  it("[I-23] accepts a memory relevance threshold only between 0 and 1", () => {
    const withThreshold = (minimumSimilarity: unknown) => {
      const input = config(path.join(tmpdir(), "himawari-memory-threshold"));
      input["memory"] = { ...(input["memory"] as Record<string, unknown>), minimumSimilarity };
      return input;
    };
    expect(
      parseProductConfiguration(withThreshold(0.65), "2026-10-29T00:00:00.000Z").memory
        .minimumSimilarity,
    ).toBe(0.65);
    expect(
      parseProductConfiguration(
        config(path.join(tmpdir(), "himawari-memory-threshold")),
        "2026-10-29T00:00:00.000Z",
      ).memory.minimumSimilarity,
    ).toBeUndefined();
    for (const invalid of [0, 1, 1.2, -0.1, "0.6"])
      expect(() =>
        parseProductConfiguration(withThreshold(invalid), "2026-10-29T00:00:00.000Z"),
      ).toThrow();
  });

  it("[ADR-0286] accepts a tool result share of the model window only above 0 and up to one half", () => {
    const withShare = (toolResultShare: unknown) => {
      const input = config(path.join(tmpdir(), "himawari-memory-tool-share"));
      input["memory"] = { ...(input["memory"] as Record<string, unknown>), toolResultShare };
      return input;
    };
    expect(
      parseProductConfiguration(withShare(0.02), "2026-11-24T00:00:00.000Z").memory.toolResultShare,
    ).toBe(0.02);
    expect(
      parseProductConfiguration(
        config(path.join(tmpdir(), "himawari-memory-tool-share")),
        "2026-11-24T00:00:00.000Z",
      ).memory.toolResultShare,
    ).toBeUndefined();
    for (const invalid of [0, 0.6, 1, -0.1, "0.02"])
      expect(() =>
        parseProductConfiguration(withShare(invalid), "2026-11-24T00:00:00.000Z"),
      ).toThrow();
  });

  it("[P3-1] accepts a local ONNX embedding profile only with a pinned artifact, no secret and no cost", () => {
    const artifactSha256 = "a".repeat(64);
    const local = {
      ref: "model-embedding",
      role: "embedding",
      provider: "local-onnx",
      model: "jina-embeddings-v5-text-small-retrieval-int8",
      version: "artifact-v1",
      capabilities: ["embedding"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      dimensions: 1024,
      disclosure: "local_only",
      secretRef: null,
      artifactSha256,
    };
    const withEmbedding = (change: Record<string, unknown>) => {
      const input = config(path.join(tmpdir(), "himawari-local-embedding"));
      const models = input["modelDescriptors"] as Record<string, unknown>[];
      input["modelDescriptors"] = [models[0], { ...local, ...change }];
      input["memory"] = {
        ...(input["memory"] as Record<string, unknown>),
        dimensions: (change["dimensions"] as number | undefined) ?? 1024,
      };
      return input;
    };
    const parsed = parseProductConfiguration(withEmbedding({}), "2026-11-11T00:00:00.000Z");
    expect(parsed.modelDescriptors.find(({ role }) => role === "embedding")).toMatchObject({
      provider: "local-onnx",
      artifactSha256,
    });
    for (const [change, reason] of [
      [{ disclosure: "trusted_remote" }, "must be local_only"],
      [{ secretRef: "provider-primary" }, "must be null"],
      [{ cost: { input: 0.01, output: 0, cacheRead: 0, cacheWrite: 0 } }, "must be zero"],
      [{ artifactSha256: undefined }, "is required for local-onnx"],
      [{ artifactSha256: "A".repeat(64) }, "lowercase sha256"],
      [{ model: "jina-embeddings-v5-text-small" }, "not a known embedding profile"],
      [{ dimensions: 768 }, "must be one of 1024"],
    ] as const)
      expect(() =>
        parseProductConfiguration(withEmbedding(change), "2026-11-11T00:00:00.000Z"),
      ).toThrow(
        expect.objectContaining({
          details: expect.objectContaining({ reason: expect.stringContaining(reason) }),
        }),
      );
    expect(() =>
      parseProductConfiguration(
        withEmbedding({ provider: "elsewhere" }),
        "2026-11-11T00:00:00.000Z",
      ),
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: "is only supported for local-onnx" }),
      }),
    );
  });

  it("accepts memory retrieval tuning only as non-negative numbers below 1 and a boolean dedupe switch", () => {
    const withRetrieval = (retrieval: unknown) => {
      const input = config(path.join(tmpdir(), "himawari-memory-retrieval"));
      input["memory"] = { ...(input["memory"] as Record<string, unknown>), retrieval };
      return input;
    };
    const at = "2026-11-11T00:00:00.000Z";
    expect(
      parseProductConfiguration(
        withRetrieval({
          keywordWeight: 0.2,
          entityWeight: 0,
          cutoffMargin: 0.05,
          dedupeSameSource: false,
        }),
        at,
      ).memory.retrieval,
    ).toEqual({ keywordWeight: 0.2, entityWeight: 0, cutoffMargin: 0.05, dedupeSameSource: false });
    expect(parseProductConfiguration(withRetrieval({}), at).memory.retrieval).toEqual({});
    expect(
      parseProductConfiguration(config(path.join(tmpdir(), "himawari-memory-retrieval")), at).memory
        .retrieval,
    ).toBeUndefined();
    for (const invalid of [
      { keywordWeight: -0.1 },
      { keywordWeight: 1 },
      { entityWeight: Number.NaN },
      { entityWeight: Number.POSITIVE_INFINITY },
      { cutoffMargin: "0.03" },
      { dedupeSameSource: "yes" },
      { minimumScore: 0.5 },
      "on",
    ])
      expect(() => parseProductConfiguration(withRetrieval(invalid), at)).toThrow();
  });

  it("refuses the removed run policy keys as unknown fields", () => {
    const input = config(path.join(tmpdir(), "himawari-removed-run-policy-keys"));
    const policy = { version: "policy-removed", memoryLimit: 10 };
    for (const [key, value] of [
      ["systemInstruction", "旧配置里留着的指令"],
      ["voiceAddressee", { model: "typesafe-ai/jev" }],
      ["deliveryTiming", { model: "typesafe-ai/jev", busyAtLeastPermille: 850 }],
      ["maxSelectedMemories", 5],
      ["mcpRead", { audience: "mcp-access-audience" }],
      ["timeZone", "Asia/Tokyo"],
    ] as const) {
      input["runPolicy"] = { ...policy, [key]: value };
      expect(() => parseProductConfiguration(input, "2026-11-30T00:00:00.000Z")).toThrow(
        expect.objectContaining({
          code: "CONFIGURATION_UNKNOWN_FIELD",
          details: { field: `configuration.runPolicy.${key}` },
        }),
      );
    }
  });

  it("refuses the removed process sandbox configuration", () => {
    const root = path.join(tmpdir(), "himawari-removed-process-sandbox");
    const at = "2026-12-22T00:00:00.000Z";
    const refuses = (input: Record<string, unknown>, field: string) =>
      expect(() => parseProductConfiguration(input, at)).toThrow(
        expect.objectContaining({ code: "CONFIGURATION_UNKNOWN_FIELD", details: { field } }),
      );
    expect(() => parseProductConfiguration(config(root), at)).not.toThrow();
    for (const key of ["taskEnvironments", "capabilityDeployment"])
      refuses({ ...config(root), [key]: {} }, `configuration.${key}`);
    refuses(
      { ...config(root), runPolicy: { version: "policy-removed", memoryLimit: 10, fileRead: {} } },
      "configuration.runPolicy.fileRead",
    );
  });

  it("accepts a Magpie primary on a loopback address", () => {
    const input = config(path.join(tmpdir(), "himawari-magpie-primary"));
    const models = input["modelDescriptors"] as Record<string, unknown>[];
    input["modelDescriptors"] = [
      {
        ...models[0],
        provider: "magpie",
        model: "group/himawari-main",
        baseUrl: "http://127.0.0.1:3425/v1",
      },
      models[1],
    ];
    const parsed = parseProductConfiguration(input, "2026-10-29T00:00:00.000Z");
    expect(parsed.modelDescriptors[0]).toMatchObject({
      provider: "magpie",
      model: "group/himawari-main",
      baseUrl: "http://127.0.0.1:3425/v1",
    });
  });

  it.each([
    { name: "a missing base URL", change: { baseUrl: undefined } },
    { name: "a remote base URL", change: { baseUrl: "http://203.0.113.5:3425/v1" } },
    {
      name: "an address that carries a password",
      change: { baseUrl: "https://a:b@go.example/v1" },
    },
    { name: "an unknown kind of gateway", change: { gateway: "something-else" } },
    { name: "a connection name with a colon", change: { provider: "a:b" } },
    { name: "a missing credential", change: { secretRef: null } },
  ])("refuses $name in a model connection", ({ change }) => {
    const input = config(path.join(tmpdir(), "himawari-magpie-invalid"));
    const models = input["modelDescriptors"] as Record<string, unknown>[];
    input["modelDescriptors"] = [
      {
        ...models[0],
        provider: "magpie",
        model: "group/himawari-main",
        baseUrl: "http://127.0.0.1:3425/v1",
        ...change,
      },
      models[1],
    ];
    expect(() => parseProductConfiguration(input, "2026-10-29T00:00:00.000Z")).toThrow();
  });

  it("[ADR-0431] takes any connection by name, address and key, and one main model for each", () => {
    const models = config(path.join(tmpdir(), "himawari-connections"))[
      "modelDescriptors"
    ] as Record<string, unknown>[];
    const through = (ref: string, change: Record<string, unknown>) => ({
      ...models[0],
      ref,
      provider: "magpie",
      model: "group/himawari-main",
      baseUrl: "http://127.0.0.1:3425/v1",
      ...change,
    });
    const direct = through("primary", {
      provider: "go",
      gateway: "opencode-go",
      model: "deepseek-v4.1-flash",
      baseUrl: "https://opencode.ai/inference/go",
    });
    const parsed = (...connections: unknown[]) =>
      parseProductConfiguration(
        {
          ...config(path.join(tmpdir(), "himawari-connections")),
          modelDescriptors: [...connections, models[1]],
        },
        "2026-12-30T00:00:00.000Z",
      ).modelDescriptors;
    expect(parsed(direct)[0]).toMatchObject({
      provider: "go",
      gateway: "opencode-go",
      baseUrl: "https://opencode.ai/inference/go",
    });
    expect(parsed(direct, through("second", {})).map(({ provider }) => provider)).toEqual([
      "go",
      "magpie",
      models[1]?.["provider"],
    ]);
    expect(() => parsed(direct, { ...direct, ref: "second" })).toThrow();
  });

  describe("the picture maker", () => {
    const maker = {
      company: "Meta",
      baseUrl: "https://pictures.example/v1",
      secretRef: "picture-maker-key",
      model: "muse-image-2.0",
      size: "1024x1024",
      timeoutMs: 60_000,
      usdMicrosPerPicture: 10_000,
      mostUsdCentsAMonth: 300,
    };
    const withMaker = (change: Record<string, unknown>, purpose = "picture-maker") => {
      const input = config(path.join(tmpdir(), "himawari-pictures"));
      input["secretReferences"] = [
        ...(input["secretReferences"] as unknown[]),
        { ref: maker.secretRef, version: "v1", purpose, scope: "deployment:one" },
      ];
      input["runPolicy"] = {
        version: "1",
        memoryLimit: 10,
        judgments: { lookAllowed: { modelRef: "judge", minConfidence: 900, timeoutMs: 10_000 } },
      };
      input["pictureMaker"] = { ...maker, ...change };
      return input;
    };
    const parse = (input: unknown) => parseProductConfiguration(input, "2026-11-26T00:00:00.000Z");

    it("reads who draws, at what size and price, and how much a month", () => {
      expect(parse(withMaker({})).pictureMaker).toEqual(maker);
    });

    it.each([
      { change: { size: "auto" } },
      { change: { size: "1024x768" } },
      { change: { baseUrl: "http://pictures.example/v1" } },
      { change: { secretRef: "missing" } },
      { change: { mostUsdCentsAMonth: 0 } },
      { change: { key: "x" } },
    ])("refuses $change", ({ change }) => {
      expect(() => parse(withMaker(change))).toThrow();
    });

    it("refuses a key meant for something else, and drawing nobody looks at", () => {
      expect(() => parse(withMaker({}, "model-provider"))).toThrow();
      const unseen = withMaker({});
      unseen["runPolicy"] = { version: "1", memoryLimit: 10 };
      expect(() => parse(unseen)).toThrow(
        expect.objectContaining({
          details: expect.objectContaining({ field: "configuration.pictureMaker" }),
        }),
      );
    });
  });

  describe("speech", () => {
    const speech = {
      adapter: "dashscope-qwen-tts",
      magpieModelRef: "primary",
      provider: "dashscope-intl",
      model: "qwen3-tts-flash",
      voice: "Serena",
      languageType: "Chinese",
      firstAudioTimeoutMs: 1500,
      nextAudioTimeoutMs: 3000,
      maximumCharacters: 600,
      monthly: {
        mostUsdCents: 100,
        keptForOneCallUsdCents: 10,
        usdCentsPerTenThousandCharacters: 10,
      },
    };
    const withSpeech = (change: Record<string, unknown>, provider = "magpie") => {
      const input = config(path.join(tmpdir(), "himawari-speech"));
      const models = input["modelDescriptors"] as Record<string, unknown>[];
      if (provider !== "magpie") {
        const { baseUrl: _magpie, ...elsewhere } = models[0] ?? {};
        input["modelDescriptors"] = [{ ...elsewhere, provider }, models[1]];
      }
      input["speech"] = { ...speech, magpieModelRef: models[0]?.["ref"], ...change };
      return input;
    };

    it("accepts a speech voice routed through the configured Magpie primary", () => {
      const parsed = parseProductConfiguration(withSpeech({}), "2026-11-26T00:00:00.000Z");
      expect(parsed.speech).toMatchObject({
        adapter: "dashscope-qwen-tts",
        provider: "dashscope-intl",
        model: "qwen3-tts-flash",
        voice: "Serena",
        languageType: "Chinese",
        firstAudioTimeoutMs: 1500,
        nextAudioTimeoutMs: 3000,
        maximumCharacters: 600,
        monthly: speech.monthly,
      });
    });

    it("leaves speech off when it is not configured", () => {
      const input = config(path.join(tmpdir(), "himawari-no-speech"));
      expect(parseProductConfiguration(input, "2026-11-26T00:00:00.000Z").speech).toBeUndefined();
    });

    it.each([
      { name: "an unknown adapter", change: { adapter: "openai-tts" } },
      { name: "an unknown field", change: { endpoint: "https://example.com" } },
      { name: "an unknown Magpie model", change: { magpieModelRef: "missing" } },
      { name: "a provider id with a path", change: { provider: "dashscope/../x" } },
      { name: "a first-audio limit below 200 ms", change: { firstAudioTimeoutMs: 100 } },
      { name: "more than 600 characters a sentence", change: { maximumCharacters: 601 } },
      { name: "no monthly limit", change: { monthly: undefined } },
      {
        name: "a free price",
        change: { monthly: { ...speech.monthly, usdCentsPerTenThousandCharacters: 0 } },
      },
      {
        name: "one call kept larger than the month",
        change: { monthly: { ...speech.monthly, keptForOneCallUsdCents: 101 } },
      },
    ])("refuses $name", ({ change }) => {
      expect(() =>
        parseProductConfiguration(withSpeech(change), "2026-11-26T00:00:00.000Z"),
      ).toThrow();
    });

    it("[ADR-0431] takes a voice service by its own address and key, without Magpie", () => {
      const own = { magpieModelRef: undefined, baseUrl: "https://voice.example" };
      const parse = (change: Record<string, unknown>) =>
        parseProductConfiguration(withSpeech(change), "2026-12-30T00:00:00.000Z").speech;
      const secretRef = (withSpeech({})["secretReferences"] as { ref: string }[])[0]?.ref;
      expect(parse({ ...own, secretRef })).toMatchObject({
        baseUrl: "https://voice.example",
        secretRef,
      });
      expect(() => parse(own)).toThrow();
      expect(() => parse({ ...own, secretRef: "missing" })).toThrow();
      expect(() => parse({ ...own, secretRef, magpieModelRef: "primary" })).toThrow();
    });

    it("refuses speech whose model is not a Magpie route", () => {
      expect(() =>
        parseProductConfiguration(withSpeech({}, "elsewhere"), "2026-11-26T00:00:00.000Z"),
      ).toThrow();
    });
  });

  describe("phone calls", () => {
    const phone = {
      number: "+815012345678",
      country: "JP",
      timeZone: "Asia/Tokyo",
      rates: { FIXED_LINE: { yenHundredths: 1_056, everySeconds: 180 } },
      mostYenAMonth: 1_500,
      mostMinutesACall: 10,
      lateByMostMinutes: 60,
      talkModelRef: "magpie:some/talker",
      translateModelRef: "magpie:some/talker",
      line: {
        url: "http://127.0.0.1:8088",
        user: "himawari",
        secretRef: "phone-line",
        endpoint: "PJSIP/{number}@line",
        ringSeconds: 30,
        incomingApp: "himawari-incoming",
      },
      front: {
        app: "himawari-phone-front",
        className: "PhoneFront",
        method: "serve",
        secretRef: "voice-front",
        monthlyCreditMicros: 26_000_000,
        waitSeconds: 600,
        machines: [{ gpu: "L4", cpu: 4, memoryMiB: 24_576, regionMultiplier: 1, idleSeconds: 2 }],
      },
    };
    const settings = { modelRef: "magpie:jev/jev-1.16", minConfidence: 900, timeoutMs: 8000 };
    const judgments = {
      phoneAgreement: settings,
      phoneFacts: settings,
      phoneConfirmation: settings,
    };
    const withPhone = (change: Record<string, unknown>, without: string[] = []) => {
      const input = config(path.join(tmpdir(), "himawari-phone"));
      input["runPolicy"] = {
        version: "1",
        memoryLimit: 10,
        judgments: Object.fromEntries(
          Object.entries(judgments).filter(([kind]) => !without.includes(kind)),
        ),
        phone: { ...phone, ...change },
      };
      input["secretReferences"] = [
        ...(input["secretReferences"] as unknown[]),
        ...["phone-line", "voice-front-host"]
          .filter((purpose) => !without.includes(purpose))
          .map((purpose) => ({
            ref: purpose.replace("-host", ""),
            version: "v1",
            purpose,
            scope: "agent",
          })),
      ];
      return input;
    };
    const parse = (input: Record<string, unknown>) =>
      parseProductConfiguration(input, "2026-12-24T00:00:00.000Z").runPolicy?.phone;

    it("[ADR-0402] reads the whole phone setting, and leaves phone calls off without it", () => {
      expect(parse(withPhone({}))).toEqual(phone);
      expect(parse(config(path.join(tmpdir(), "himawari-no-phone")))).toBeUndefined();
    });

    it("[ADR-0402] reads a line that only rings the owner's own phone for practice", () => {
      const line = { ...phone.line, endpoint: "PJSIP/practice" };
      expect(parse(withPhone({ line }))?.line).toEqual(line);
    });

    it.each([
      { name: "an unknown field", change: { price: 1 } },
      { name: "a number without its country", change: { number: "05012345678" } },
      { name: "no price at all", change: { rates: {} } },
      { name: "a time zone nobody lives in", change: { timeZone: "Asia/Atlantis" } },
      {
        name: "a line on another machine",
        change: { line: { ...phone.line, url: "http://10.0.0.2:8088" } },
      },
      {
        name: "a line that dials something fixed",
        change: { line: { ...phone.line, endpoint: "PJSIP/110@line" } },
      },
      {
        name: "no machine to listen and speak",
        change: { front: { ...phone.front, machines: [] } },
      },
    ])("refuses $name", ({ change }) => {
      expect(() => parse(withPhone(change))).toThrow();
    });

    it.each([
      "phone-line",
      "voice-front-host",
      "phoneAgreement",
      "phoneFacts",
      "phoneConfirmation",
    ])("[ADR-0402] refuses phone calls without %s", (missing) => {
      expect(() => parse(withPhone({}, [missing]))).toThrow();
    });
  });

  describe("voice calls", () => {
    const fastWhilePlanLasts = {
      provider: "opencode-go",
      stopAtPercent: 90,
      windows: ["7 days", "Month"],
    };
    const voiceCall = { quietSeconds: 180 };
    const withVoiceCall = (change: Record<string, unknown>) => ({
      ...config(path.join(tmpdir(), "himawari-voice-call")),
      voiceCall: { ...voiceCall, ...change },
    });
    const parse = (input: Record<string, unknown>) =>
      parseProductConfiguration(input, "2026-12-23T00:00:00.000Z").voiceCall;

    it("[ADR-0428] reads the voice call setting without a key or a judge, and leaves voice calls off without it", () => {
      expect(parse(withVoiceCall({}))).toEqual(voiceCall);
      expect(parse(withVoiceCall({ fastWhilePlanLasts }))).toEqual({
        ...voiceCall,
        fastWhilePlanLasts,
      });
      expect(parse(config(path.join(tmpdir(), "himawari-no-voice-call")))).toBeUndefined();
    });

    it.each([
      { name: "a graphics card to rent", change: { host: { app: "himawari-voice-front" } } },
      { name: "a second model that talks", change: { talkModelRef: "magpie:example/quick" } },
      { name: "a call that ends before a pause is over", change: { quietSeconds: 5 } },
      {
        name: "a fast version with no line to stop at",
        change: { fastWhilePlanLasts: { ...fastWhilePlanLasts, stopAtPercent: undefined } },
      },
      {
        name: "a line past the end of the plan",
        change: { fastWhilePlanLasts: { ...fastWhilePlanLasts, stopAtPercent: 101 } },
      },
      {
        name: "a line that watches no window",
        change: { fastWhilePlanLasts: { ...fastWhilePlanLasts, windows: [] } },
      },
    ])("refuses $name", ({ change }) => {
      expect(() => parse(withVoiceCall(change))).toThrow();
    });

    const view = {
      keepSeconds: 5,
      keepPictures: 4,
    };

    it("[ADR-0401] reads how Himawari looks at the picture during a call", () => {
      expect(parse(withVoiceCall({ view }))).toEqual({ ...voiceCall, view });
    });

    it.each([
      { name: "a key written into the file", change: { apiKey: "x" } },
      { name: "a model of its own to look with", change: { eyeModelRef: "magpie:example/eye" } },
      { name: "pictures kept for minutes", change: { keepSeconds: 300 } },
      { name: "no picture kept to look at", change: { keepPictures: 0 } },
    ])("refuses $name", ({ change }) => {
      expect(() => parse(withVoiceCall({ view: { ...view, ...change } }))).toThrow();
    });
  });

  it("loads a versioned configuration without deriving paths from cwd", async () => {
    const stateRoot = path.join(tmpdir(), "himawari-explicit-state-root");
    const parsed = parseProductConfiguration(config(stateRoot), "2026-08-27T00:00:00.000Z");
    expect(parsed).toMatchObject({
      schemaVersion: CONFIGURATION_SCHEMA_VERSION,
      stateRoot,
      runtimeDirectory: path.join(stateRoot, "runtime"),
      cacheDirectory: path.join(stateRoot, "cache"),
      publicMode: true,
      concurrency: { totalRuns: 8, foregroundReserved: 2 },
    });
    expect(parsed.modelDescriptors[0]).toMatchObject({
      role: "primary",
      capabilities: ["text", "tool_calling"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 8192,
      maxTokens: 1024,
    });
    expect(parsed.modelDescriptors[1]).toMatchObject({
      role: "embedding",
      capabilities: ["embedding"],
      dimensions: 1024,
    });
    expect(parsed.stateRoot).not.toBe(process.cwd());
  });

  it("validates an endpoint requiring reasoning without accepting contradictory capabilities", () => {
    const input = config(path.join(tmpdir(), "himawari-reasoning-config"));
    const models = input["modelDescriptors"] as Record<string, unknown>[];
    const primary = models[0];
    if (!primary) throw new Error("Primary fixture missing");
    primary["reasoning"] = true;
    primary["reasoningRequired"] = true;
    expect(
      parseProductConfiguration(input, "2026-08-27T00:00:00.000Z").modelDescriptors[0],
    ).toMatchObject({ reasoningRequired: true });
    primary["reasoning"] = false;
    expect(() => parseProductConfiguration(input, "2026-08-27T00:00:00.000Z")).toThrow();
    primary["reasoning"] = true;
    primary["reasoningRequired"] = "yes";
    expect(() => parseProductConfiguration(input, "2026-08-27T00:00:00.000Z")).toThrow();
  });

  it("accepts no model cost budgets and rejects the removed budgets section", () => {
    const stateRoot = path.join(tmpdir(), "himawari-config-budgets");
    const parsed = parseProductConfiguration(config(stateRoot), new Date().toISOString());
    expect("budgets" in parsed).toBe(false);
    expect(() =>
      parseProductConfiguration(
        {
          ...config(stateRoot),
          budgets: {
            globalCostMicros: 1_000_000,
            perRunCostMicros: 100_000,
            perClassificationCostMicros: {
              public: 1_000_000,
              private: 100_000,
              sensitive: 0,
              restricted: 0,
            },
          },
        },
        new Date().toISOString(),
      ),
    ).toThrowError(
      expect.objectContaining({
        code: CONFIGURATION_ERROR_CODES.UNKNOWN_FIELD,
        details: { field: "configuration.budgets" },
      }),
    );
  });

  it("rejects unknown fields recursively and raw machine-secret material", () => {
    const stateRoot = path.join(tmpdir(), "himawari-config-reject");
    expect(() =>
      parseProductConfiguration({ ...config(stateRoot), surprise: true }, new Date().toISOString()),
    ).toThrowError(expect.objectContaining({ code: CONFIGURATION_ERROR_CODES.UNKNOWN_FIELD }));
    const nested = config(stateRoot);
    nested["memory"] = { ...(nested["memory"] as object), vendorDefault: true };
    expect(() => parseProductConfiguration(nested, new Date().toISOString())).toThrowError(
      expect.objectContaining({ code: CONFIGURATION_ERROR_CODES.UNKNOWN_FIELD }),
    );
    const secret = config(stateRoot);
    secret["repositoryAllowlistRefs"] = ["password=machine-secret-value"];
    expect(() => parseProductConfiguration(secret, new Date().toISOString())).toThrowError(
      expect.objectContaining({ code: CONFIGURATION_ERROR_CODES.SECRET_MATERIAL }),
    );
  });

  it("rejects relative paths, insecure public origins, duplicate descriptors, and unsafe limits", () => {
    const stateRoot = path.join(tmpdir(), "himawari-config-invalid");
    const relative = config(stateRoot);
    relative["stateRoot"] = "relative/state";
    expect(() => parseProductConfiguration(relative, new Date().toISOString())).toThrowError();
    const insecure = config(stateRoot);
    insecure["publicOrigin"] = "http://agent.example.test";
    expect(() => parseProductConfiguration(insecure, new Date().toISOString())).toThrowError();
    const missingPrimary = config(stateRoot);
    missingPrimary["modelDescriptors"] = (missingPrimary["modelDescriptors"] as unknown[]).filter(
      (entry) => (entry as { role: string }).role !== "primary",
    );
    expect(() =>
      parseProductConfiguration(missingPrimary, new Date().toISOString()),
    ).toThrowError();
    const invalidConcurrency = config(stateRoot);
    invalidConcurrency["concurrency"] = {
      totalRuns: 1,
      foregroundReserved: 2,
      perCategory: {},
    };
    expect(() =>
      parseProductConfiguration(invalidConcurrency, new Date().toISOString()),
    ).toThrowError();
    const mismatchedEmbedding = config(stateRoot);
    mismatchedEmbedding["memory"] = {
      ...(mismatchedEmbedding["memory"] as object),
      dimensions: 4096,
    };
    expect(() =>
      parseProductConfiguration(mismatchedEmbedding, new Date().toISOString()),
    ).toThrowError();
    const extraPrimary = config(stateRoot);
    const primaryModels = extraPrimary["modelDescriptors"] as Record<string, unknown>[];
    extraPrimary["modelDescriptors"] = [
      ...primaryModels,
      { ...primaryModels[0], ref: "second-primary" },
    ];
    expect(() => parseProductConfiguration(extraPrimary, new Date().toISOString())).toThrowError();
    const generationFieldOnEmbedding = config(stateRoot);
    const embeddingModels = generationFieldOnEmbedding["modelDescriptors"] as Record<
      string,
      unknown
    >[];
    generationFieldOnEmbedding["modelDescriptors"] = embeddingModels.map((entry, index) =>
      index === 1 ? { ...entry, input: ["text"] } : entry,
    );
    expect(() =>
      parseProductConfiguration(generationFieldOnEmbedding, new Date().toISOString()),
    ).toThrowError(expect.objectContaining({ code: CONFIGURATION_ERROR_CODES.UNKNOWN_FIELD }));
    const missingGenerationCapability = config(stateRoot);
    const missingGenerationCapabilityModels = missingGenerationCapability[
      "modelDescriptors"
    ] as Record<string, unknown>[];
    missingGenerationCapability["modelDescriptors"] = missingGenerationCapabilityModels.map(
      (entry, index) => (index === 0 ? { ...entry, capabilities: ["tool_calling"] } : entry),
    );
    expect(() =>
      parseProductConfiguration(missingGenerationCapability, new Date().toISOString()),
    ).toThrowError();
    const missingEmbeddingCapability = config(stateRoot);
    const missingEmbeddingCapabilityModels = missingEmbeddingCapability[
      "modelDescriptors"
    ] as Record<string, unknown>[];
    missingEmbeddingCapability["modelDescriptors"] = missingEmbeddingCapabilityModels.map(
      (entry, index) => (index === 1 ? { ...entry, capabilities: ["text"] } : entry),
    );
    expect(() =>
      parseProductConfiguration(missingEmbeddingCapability, new Date().toISOString()),
    ).toThrowError();
  });

  it("[ADR 0334] accepts only the built-in way and exactly one named search key", () => {
    const stateRoot = path.join(tmpdir(), "himawari-config-built-in-only");
    const input = config(stateRoot);
    input["http"] = {
      listenHost: "127.0.0.1",
      listenPort: 8787,
      maximumBodyBytes: 262144,
      heartbeatMilliseconds: 15000,
    };
    const recentAuthentication = { maximumAgeMilliseconds: 900000, clockSkewMilliseconds: 30000 };
    input["identity"] = { kind: "built-in", recentAuthentication };
    const references = input["secretReferences"] as Record<string, unknown>[];
    const at = "2026-09-10T00:00:00.000Z";
    const rejected = (reason: RegExp) => {
      let error: unknown;
      try {
        parseProductConfiguration(input, at);
      } catch (caught) {
        error = caught;
      }
      expect(error).toMatchObject({ details: { reason: expect.stringMatching(reason) } });
    };
    rejected(/thread-search/);
    references.push({
      ref: "identity-csrf",
      version: "v1",
      purpose: "thread-search",
      scope: "agent",
    });
    const parsed = parseProductConfiguration(input, at);
    expect(parsed.identity).toEqual({ kind: "built-in", recentAuthentication });
    expect(parsed.http).toEqual(input["http"]);
    references.push({ ref: "search-two", version: "v1", purpose: "thread-search", scope: "agent" });
    rejected(/thread-search/);
    references.pop();
    for (const kind of ["cloudflare-access", undefined]) {
      input["identity"] = { kind, recentAuthentication };
      expect(() => parseProductConfiguration(input, at), String(kind)).toThrow(
        expect.objectContaining({
          details: expect.objectContaining({ field: "configuration.identity.kind" }),
        }),
      );
    }
    input["identity"] = { kind: "built-in" };
    expect(() => parseProductConfiguration(input, at)).toThrow();
  });

  it("[ADR 0334] refuses the retired login and web keys as unknown fields", () => {
    const stateRoot = path.join(tmpdir(), "himawari-config-retired-login-keys");
    const at = "2026-09-10T00:00:00.000Z";
    const http = {
      listenHost: "127.0.0.1",
      listenPort: 8787,
      maximumBodyBytes: 262144,
      heartbeatMilliseconds: 15000,
    };
    const identity = {
      kind: "built-in",
      recentAuthentication: { maximumAgeMilliseconds: 900000, clockSkewMilliseconds: 30000 },
    };
    for (const [section, key, value] of [
      ["http", "sessionCookieName", "himawari_session"],
      ["http", "maximumStaticAssetBytes", 8388608],
      ["http", "previewOrigin", "https://files.example.test"],
      ["identity", "sessionIdleMilliseconds", 86400000],
      ["identity", "sessionAbsoluteMilliseconds", 604800000],
      ["identity", "csrf", { keySecretRef: "identity-csrf", ttlMilliseconds: 1800000 }],
      ["identity", "issuer", "https://team.cloudflareaccess.com"],
      ["identity", "audience", "access-audience-v1"],
      ["identity", "jwksUrl", "https://team.cloudflareaccess.com/cdn-cgi/access/certs"],
      ["identity", "jwksCacheMilliseconds", 300000],
      ["identity", "clockToleranceSeconds", 30],
      ["identity", "identityLookupTimeoutMilliseconds", 2000],
      [
        "identity",
        "bootstrap",
        { enabled: false, expiresAt: "2099-01-01T00:00:00.000Z", tokenSecretRef: null },
      ],
      ["memory", "adapter", "himawari-sqlite"],
    ] as const) {
      const input = config(stateRoot);
      input["http"] = http;
      input["identity"] = identity;
      (input["secretReferences"] as unknown[]).push({
        ref: "identity-csrf",
        version: "v1",
        purpose: "thread-search",
        scope: "agent",
      });
      input[section] = { ...(input[section] as Record<string, unknown>), [key]: value };
      expect(() => parseProductConfiguration(input, at), `${section}.${key}`).toThrow(
        expect.objectContaining({
          code: "CONFIGURATION_UNKNOWN_FIELD",
          details: { field: `configuration.${section}.${key}` },
        }),
      );
    }
  });

  it("rejects a public listen address", () => {
    const input = config(path.join(tmpdir(), "himawari-config-public-invalid"));
    input["http"] = {
      listenHost: "0.0.0.0",
      listenPort: 8787,
      maximumBodyBytes: 262_144,
      heartbeatMilliseconds: 15_000,
    };
    input["identity"] = {
      kind: "built-in",
      recentAuthentication: { maximumAgeMilliseconds: 900_000, clockSkewMilliseconds: 30_000 },
    };
    (input["secretReferences"] as unknown[]).push({
      ref: "identity-csrf",
      version: "v1",
      purpose: "thread-search",
      scope: "agent",
    });
    expect(() => parseProductConfiguration(input, new Date().toISOString())).toThrowError(
      expect.objectContaining({ code: CONFIGURATION_ERROR_CODES.INVALID_VALUE }),
    );
  });

  it("reads only a regular non-writable-by-others JSON file", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "himawari-config-file-"));
    roots.push(root);
    const stateRoot = path.join(root, "state");
    const configurationPath = path.join(root, "configuration.json");
    await writeFile(configurationPath, JSON.stringify(config(stateRoot)), { mode: 0o600 });
    await expect(
      new JsonFileConfigurationPort(configurationPath, () => "2026-08-27T00:00:00.000Z").load(),
    ).resolves.toMatchObject({ stateRoot });
    await chmod(configurationPath, 0o666);
    await expect(new JsonFileConfigurationPort(configurationPath).load()).rejects.toMatchObject({
      code: CONFIGURATION_ERROR_CODES.FILE_UNSAFE,
    });
    const link = path.join(root, "configuration-link.json");
    await symlink(configurationPath, link);
    await expect(new JsonFileConfigurationPort(link).load()).rejects.toMatchObject({
      code: CONFIGURATION_ERROR_CODES.FILE_UNSAFE,
    });
  });
});

describe("state-root lifecycle", () => {
  it("[ADR 0351] gives each release its own runtime directory so two releases can run side by side, and refuses one outside the runtime partition", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "himawari-state-root-release-"));
    roots.push(root);
    const stateRoot = path.join(root, "state");
    const at = "2026-12-17T00:00:00.000Z";
    const releases = ["2026-12-17-old", "2026-12-17-new"].map((name) =>
      path.join(stateRoot, "runtime", name),
    );
    for (const runtimeDirectory of releases) {
      expect(
        parseProductConfiguration({ ...config(stateRoot), runtimeDirectory }, at).runtimeDirectory,
      ).toBe(runtimeDirectory);
    }
    const [old, next] = await Promise.all(
      releases.map((runtimeDirectory) => initializeStateRoot(stateRoot, runtimeDirectory)),
    );
    expect(old?.runtime).toBe(releases[0]);
    expect(old?.authorityFile).toBe(next?.authorityFile);
    expect((await lstat(path.join(stateRoot, "runtime"))).mode & 0o077).toBe(0);
    for (const outside of [
      path.join(stateRoot, "runtime", "a", "b"),
      path.join(stateRoot, "elsewhere"),
      path.join(stateRoot, "runtime", ".hidden"),
    ]) {
      expect(() =>
        parseProductConfiguration({ ...config(stateRoot), runtimeDirectory: outside }, at),
      ).toThrow();
      await expect(initializeStateRoot(stateRoot, outside)).rejects.toMatchObject({
        code: STATE_ROOT_ERROR_CODES.PATH_UNSAFE,
      });
    }
  });

  it("creates restricted data/runtime/cache partitions and atomically round-trips authority", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "himawari-state-root-parent-"));
    roots.push(root);
    const stateRoot = path.join(root, "state");
    const layout = await initializeStateRoot(stateRoot);
    for (const directory of [layout.root, layout.data, layout.runtime, layout.cache]) {
      expect((await lstat(directory)).mode & 0o077).toBe(0);
    }
    const authority = Object.freeze({
      id: createDeploymentId("deployment-state-root"),
      ownerId: createOwnerId("owner-state-root"),
      agentId: createAgentId("agent-state-root"),
      revision: 1,
      status: "active" as const,
      authorityEpoch: 2,
      fencingToken: 3,
      transferId: null,
    });
    await writeAuthorityFile(layout, authority);
    expect((await lstat(layout.authorityFile)).mode & 0o077).toBe(0);
    await expect(readAuthorityFile(layout)).resolves.toEqual(authority);
    expect(await readFile(layout.authorityFile, "utf8")).not.toContain(process.cwd());
  });

  it("refuses an existing broadly accessible root and an unknown authority field", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "himawari-state-root-unsafe-"));
    roots.push(root);
    await chmod(root, 0o755);
    await expect(initializeStateRoot(root)).rejects.toMatchObject({
      code: STATE_ROOT_ERROR_CODES.PERMISSIONS_UNSAFE,
    });
    await chmod(root, 0o700);
    const layout = await initializeStateRoot(root);
    await writeFile(layout.authorityFile, '{"schemaVersion":1,"unexpected":true}\n', {
      mode: 0o600,
    });
    await expect(readAuthorityFile(layout)).rejects.toMatchObject({
      code: STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
    });
  });

  it("reads the deploy's record of rehearsed migrations only when it is private and complete", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "himawari-r0-rehearsal-"));
    roots.push(root);
    const layout = await initializeStateRoot(path.join(root, "state"));
    const file = agentServiceMigrationRehearsal(layout);
    await expect(readMigrationRehearsal(layout)).resolves.toBeUndefined();

    const rehearsal = { migrationIds: ["20261221000000_add_a_column"], schemaFingerprint: "abc" };
    await writeFile(file, JSON.stringify(rehearsal), { mode: 0o600 });
    await expect(readMigrationRehearsal(layout)).resolves.toEqual(rehearsal);

    const refused = { code: STATE_ROOT_ERROR_CODES.MIGRATION_REHEARSAL_INVALID };
    await chmod(file, 0o644);
    await expect(readMigrationRehearsal(layout)).rejects.toMatchObject(refused);
    await chmod(file, 0o600);
    for (const damaged of ["", "null", "{}", '{"migrationIds":[1],"schemaFingerprint":"abc"}']) {
      await writeFile(file, damaged);
      await expect(readMigrationRehearsal(layout)).rejects.toMatchObject(refused);
    }
    await rm(file);
    await symlink(path.join(root, "elsewhere"), file);
    await expect(readMigrationRehearsal(layout)).rejects.toMatchObject(refused);
  });
});

function healthyRequired(model: RuntimeHealthModel): void {
  for (const name of [
    "authority",
    "schema",
    "sqlite",
    "payload-keyring",
    "memory-persistence",
    "recovery",
  ]) {
    model.observe({ name, required: true, status: "healthy", reasonCode: null });
  }
}

describe("runtime health model", () => {
  it("separates liveness, readiness, required dependencies and provider degradation", () => {
    const model = new RuntimeHealthModel({ publicMode: false, now: () => "2026-08-27T00:00:00Z" });
    model.setLive(true);
    model.setAuthorityActive(true);
    expect(model.publicSnapshot()).toMatchObject({ live: true, ready: false, status: "not_ready" });
    healthyRequired(model);
    expect(model.publicSnapshot()).toMatchObject({ live: true, ready: true, status: "degraded" });
    model.observe({ name: "model-provider", required: false, status: "healthy", reasonCode: null });
    expect(model.publicSnapshot()).toMatchObject({ ready: true, status: "healthy" });
  });

  it("requires identity trust in public mode and authenticates detailed status", () => {
    const model = new RuntimeHealthModel({ publicMode: true });
    model.setLive(true);
    model.setAuthorityActive(true);
    healthyRequired(model);
    expect(model.publicSnapshot().ready).toBe(false);
    model.observe({ name: "identity-trust", required: true, status: "healthy", reasonCode: null });
    expect(() => model.authenticatedSnapshot(false)).toThrowError("HEALTH_AUTHENTICATION_REQUIRED");
    expect(model.authenticatedSnapshot(true).ready).toBe(true);
  });
});

it("validates the versioned Run policy", () => {
  const raw = config("/tmp/himawari-policy-config");
  raw["runPolicy"] = {
    version: "policy-v1",
    memoryLimit: 10,
  };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.version).toBe(
    "policy-v1",
  );
  raw["runPolicy"] = {
    version: "policy-v1",
    memoryLimit: 10,
    allowUntrustedTools: true,
  };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
});

it("[ADR-0327] reads the operator switch only as a boolean and leaves it off when absent", () => {
  const raw = config("/tmp/himawari-operator-config");
  const policy = { version: "policy-v1", memoryLimit: 10 };
  raw["runPolicy"] = policy;
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.operator).toBe(
    undefined,
  );
  raw["runPolicy"] = { ...policy, operator: true };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.operator).toBe(true);
  for (const operator of ["yes", 1, {}]) {
    raw["runPolicy"] = { ...policy, operator };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow(
      expect.objectContaining({
        details: { field: "configuration.runPolicy.operator", reason: "must be boolean" },
      }),
    );
  }
});

it("[ADR-0312] accepts a configured app without a client id, and refuses a client secret that has no client id", () => {
  const raw = config("/tmp/himawari-app-connections-config");
  const app = {
    name: "linear",
    title: "Linear",
    serverUrl: "https://mcp.linear.app/mcp",
  };
  const withApps = (appConnections: readonly unknown[]) => {
    raw["runPolicy"] = { version: "policy-v1", memoryLimit: 10, appConnections };
    return parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.appConnections;
  };
  expect(withApps([app])).toEqual([app]);
  expect(withApps([{ ...app, trustsReadOnlyLabels: true }])).toEqual([app]);
  expect(withApps([{ ...app, clientId: "client-1" }])).toEqual([{ ...app, clientId: "client-1" }]);
  expect(() => withApps([{ ...app, clientSecretRef: "linear-client" }])).toThrow(
    expect.objectContaining({
      details: {
        field: "configuration.runPolicy.appConnections[0].clientSecretRef",
        reason: "needs a clientId",
      },
    }),
  );
});

it("[ADR-0382] reads the address of Himawari's own mailbox and refuses one that is not an address", () => {
  const raw = config("/tmp/himawari-mailbox-config");
  const policy = { version: "policy-v1", memoryLimit: 10 };
  const mailbox = { name: "himawari", domain: "mail.example", incomingTokenSha256: "a".repeat(64) };
  const parse = (value: unknown) => {
    raw["runPolicy"] = { ...policy, mailbox: value };
    return parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.mailbox;
  };
  expect(parse(mailbox)).toEqual(mailbox);
  for (const [field, value] of [
    ["name", "Himawari"],
    ["name", "hima wari"],
    ["domain", "mail"],
    ["domain", "mail.example/path"],
    ["incomingTokenSha256", "secret"],
  ])
    expect(() => parse({ ...mailbox, [field as string]: value })).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ field: `configuration.runPolicy.mailbox.${field}` }),
      }),
    );
  expect(() => parse({ ...mailbox, token: "secret" })).toThrow();
  expect(parse({ ...mailbox, sendingService: "oracle" })).toEqual({
    ...mailbox,
    sendingService: "oracle",
  });
  for (const sendingService of [true, "", "smtp", null])
    expect(() => parse({ ...mailbox, sendingService })).toThrow();
});

it("[ADR-0327] reads the cache hit-rate alert lines in permille and rejects anything else", () => {
  const raw = config("/tmp/himawari-cache-alert-config");
  const policy = { version: "policy-v1", memoryLimit: 10 };
  raw["runPolicy"] = policy;
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.cacheAlert).toBe(
    undefined,
  );
  raw["runPolicy"] = { ...policy, cacheAlert: { floorPermille: 850, dropPermille: 50 } };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.cacheAlert).toEqual({
    floorPermille: 850,
    dropPermille: 50,
  });
  for (const cacheAlert of [
    { floorPermille: 1001, dropPermille: 50 },
    { floorPermille: 0.85, dropPermille: 50 },
    { floorPermille: 850 },
    { floorPermille: 850, dropPermille: 50, extra: 1 },
  ]) {
    raw["runPolicy"] = { ...policy, cacheAlert };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("[iOS] reads the file diff limits from the run policy and rejects a partial or unknown one", () => {
  const raw = config("/tmp/himawari-file-diff-config");
  const policy = { version: "policy-v1", memoryLimit: 10 };
  raw["runPolicy"] = policy;
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.fileDiff).toBe(
    undefined,
  );
  raw["runPolicy"] = { ...policy, fileDiff: { maximumBytes: 2048, timeoutMilliseconds: 500 } };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.fileDiff).toEqual({
    maximumBytes: 2048,
    timeoutMilliseconds: 500,
  });
  for (const fileDiff of [
    { maximumBytes: 0, timeoutMilliseconds: 500 },
    { maximumBytes: 2048 },
    { maximumBytes: 2048, timeoutMilliseconds: 500, extra: 1 },
  ]) {
    raw["runPolicy"] = { ...policy, fileDiff };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("[ADR-0368] reads the skill limits from the run policy and rejects a partial or oversized one", () => {
  const raw = config("/tmp/himawari-skills-config");
  const policy = { version: "policy-v1", memoryLimit: 10 };
  raw["runPolicy"] = policy;
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.skills).toBe(
    undefined,
  );
  const skills = { indexWindowShare: 0.01, maximumFiles: 5, maximumBytes: 4096 };
  raw["runPolicy"] = { ...policy, skills };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.skills).toEqual(
    skills,
  );
  const trials = { attemptMicros: 500_000, dailyMicros: 2_000_000, askForDays: 3 };
  raw["runPolicy"] = { ...policy, skills: { ...skills, trials } };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.skills).toEqual({
    ...skills,
    trials,
  });
  const incoming = { maximumFiles: 20, maximumBytes: 65_536 };
  raw["runPolicy"] = { ...policy, skills: { ...skills, import: incoming } };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.skills).toEqual({
    ...skills,
    import: incoming,
  });
  for (const rejected of [
    { ...skills, import: { maximumFiles: 20 } },
    { ...skills, import: { ...incoming, maximumFiles: 0 } },
    { ...skills, import: { ...incoming, maximumBytes: 1023 } },
    { ...skills, import: { ...incoming, extra: 1 } },
    { ...skills, trials: { ...trials, dailyMicros: 499_999 } },
    { ...skills, trials: { attemptMicros: 1 } },
    { ...skills, trials: { ...trials, askForDays: 0 } },
    { ...skills, trials: { ...trials, extra: 1 } },
    { ...skills, indexWindowShare: 0 },
    { ...skills, indexWindowShare: 0.5 },
    { indexWindowShare: 0.01 },
    { ...skills, extra: 1 },
  ]) {
    raw["runPolicy"] = { ...policy, skills: rejected };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("[DEV-budget] takes the developer page's daily spend budget as whole micro dollars", () => {
  const raw = config("/tmp/himawari-daily-spend-budget-config");
  const policy = { version: "policy-v1", memoryLimit: 10 };
  raw["runPolicy"] = policy;
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.dailySpendBudgetMicros,
  ).toBeUndefined();
  raw["runPolicy"] = { ...policy, dailySpendBudgetMicros: 5_000_000 };
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.dailySpendBudgetMicros,
  ).toBe(5_000_000);
  for (const dailySpendBudgetMicros of [0, 1.5, "5000000", 1_000_000_000_001]) {
    raw["runPolicy"] = { ...policy, dailySpendBudgetMicros };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("[RTR-config] keeps request texts for the configured whole number of days between 1 and 365", () => {
  const raw = config("/tmp/himawari-request-text-retention-config");
  const policy = { version: "policy-v1", memoryLimit: 10 };
  raw["runPolicy"] = policy;
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.requestTextRetentionDays,
  ).toBeUndefined();
  raw["runPolicy"] = { ...policy, requestTextRetentionDays: 7 };
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.requestTextRetentionDays,
  ).toBe(7);
  for (const requestTextRetentionDays of [0, 366, 1.5, "30"]) {
    raw["runPolicy"] = { ...policy, requestTextRetentionDays };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("[MS-config] keeps machine samples for the configured whole number of days between 1 and 365", () => {
  const raw = config("/tmp/himawari-machine-sample-retention-config");
  const policy = { version: "policy-v1", memoryLimit: 10 };
  raw["runPolicy"] = policy;
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy
      ?.machineSampleRetentionDays,
  ).toBeUndefined();
  raw["runPolicy"] = { ...policy, machineSampleRetentionDays: 14 };
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy
      ?.machineSampleRetentionDays,
  ).toBe(14);
  for (const machineSampleRetentionDays of [0, 366, 2.5, "30"]) {
    raw["runPolicy"] = { ...policy, machineSampleRetentionDays };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("[HOME-settings] fills home feed settings from the defaults and rejects values outside their bounds", () => {
  const raw = config("/tmp/himawari-home-feed-config");
  const policy = {
    version: "policy-v1",
    memoryLimit: 10,
  };
  raw["runPolicy"] = policy;
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.homeFeed,
  ).toBeUndefined();
  raw["runPolicy"] = { ...policy, homeFeed: { deadlineLeadMinutes: 0, awaitingLimit: 50 } };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.homeFeed).toEqual({
    ...DEFAULT_HOME_FEED,
    deadlineLeadMinutes: 0,
    awaitingLimit: 50,
  });
  for (const homeFeed of [
    { awaitingLimit: 0 },
    { sourceReadLimit: 201 },
    { recentHours: 1.5 },
    { deadlineLeadMinutes: -1 },
    { unknownSetting: 1 },
  ]) {
    raw["runPolicy"] = { ...policy, homeFeed };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("reads the search answer limits from runPolicy.searchAsk and rejects values outside the bounds", () => {
  const raw = config("/tmp/himawari-policy-config");
  const policy = {
    version: "policy-v1",
    memoryLimit: 10,
  };
  raw["runPolicy"] = policy;
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.searchAsk,
  ).toBeUndefined();
  raw["runPolicy"] = {
    ...policy,
    searchAsk: { askLimit: 8, basisLimit: 3, indexTermLimit: 300 },
  };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.searchAsk).toEqual({
    ...DEFAULT_SEARCH_ASK,
    askLimit: 8,
    basisLimit: 3,
    indexTermLimit: 300,
  });
  for (const searchAsk of [
    { candidateLimit: 0 },
    { basisLimit: 11 },
    { minimumCoveragePercent: 101 },
    { answerCharacters: 1.5 },
    { indexTermLimit: 0 },
    { indexRebuildBatch: 1001 },
    { unknownSetting: 1 },
  ]) {
    raw["runPolicy"] = { ...policy, searchAsk };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("[RULE-memory-visible] refuses a maxMemoryClassification setting so no classification can limit Memory", () => {
  const raw = config("/tmp/himawari-policy-config");
  raw["runPolicy"] = {
    version: "policy-v1",
    memoryLimit: 10,
    maxMemoryClassification: "public",
  };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow(
    expect.objectContaining({ code: "CONFIGURATION_UNKNOWN_FIELD" }),
  );
});

it("parses private search without allowing a mixed directory grant", () => {
  const raw = config("/tmp/config-fixture");
  const route = {
    scopeSource: "private_temp",
    hostId: "host",
    capabilityRef: "search",
    capabilityVersion: "1",
    maximumBytes: 4096,
  };
  const policy = {
    version: "1",
    memoryLimit: 10,
    publicSearch: route,
  };
  raw["runPolicy"] = policy;
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.publicSearch,
  ).toEqual(route);
  for (const changed of [
    { ...route, grantId: "directory" },
    { ...route, scopeSource: "directory" },
  ]) {
    raw["runPolicy"] = { ...policy, publicSearch: changed };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("[ADR 0411] reads tool routes and refuses the retired worker id", () => {
  const raw = config("/tmp/config-fixture");
  const search = {
    scopeSource: "private_temp",
    hostId: "host",
    capabilityRef: "search",
    capabilityVersion: "1",
    maximumBytes: 4096,
  };
  const coding = {
    hostId: "host",
    grantId: "directory",
    capabilityRef: "coding",
    capabilityVersion: "1",
    maximumBytes: 4096,
    enabledTools: ["read"],
    approval: "workspace_auto",
  };
  const parsed = (extra: object) => {
    raw["runPolicy"] = {
      version: "1",
      memoryLimit: 10,
      publicSearch: { ...search, ...extra },
      coding: { ...coding, ...extra },
    };
    return parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy;
  };
  const current = parsed({});
  expect(current?.publicSearch).toEqual(search);
  expect(current?.coding).toMatchObject({ hostId: "host", grantId: "directory" });
  expect(() => parsed({ workerInstanceId: "worker" })).toThrow(
    expect.objectContaining({ code: "CONFIGURATION_UNKNOWN_FIELD" }),
  );
});

it("parses ordered web providers and a fetch route without accepting unregistered or secret-only providers", () => {
  const raw = config("/tmp/config-fixture");
  const route = {
    scopeSource: "private_temp",
    hostId: "host",
    capabilityRef: "fetch",
    capabilityVersion: "1",
    maximumBytes: 32768,
  };
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  raw["runPolicy"] = {
    ...policy,
    publicSearch: { ...route, capabilityRef: "search", providers: ["exa-public"] },
    publicFetch: route,
  };
  const parsed = parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy;
  expect(parsed?.publicSearch).toEqual({
    ...route,
    capabilityRef: "search",
    providers: ["exa-public"],
  });
  expect(parsed?.publicFetch).toEqual(route);
  for (const providers of [[], ["bing"], ["exa-public", "exa-public"], "exa-public"]) {
    raw["runPolicy"] = { ...policy, publicFetch: { ...route, providers } };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
  raw["runPolicy"] = { ...policy, publicFetch: { ...route, scopeSource: undefined, grantId: "g" } };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
});

it("[NL-11] lets a page fetch return up to 100 KiB while search keeps its own limit", () => {
  const raw = config("/tmp/config-fixture");
  const route = {
    scopeSource: "private_temp",
    hostId: "host",
    capabilityRef: "fetch",
    capabilityVersion: "1",
    maximumBytes: 100 * 1024,
  };
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  raw["runPolicy"] = { ...policy, publicFetch: route };
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.publicFetch?.maximumBytes,
  ).toBe(100 * 1024);
  raw["runPolicy"] = { ...policy, publicFetch: { ...route, maximumBytes: 100 * 1024 + 1 } };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  raw["runPolicy"] = { ...policy, publicSearch: { ...route, capabilityRef: "search" } };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
});

it("requires a configured web-provider secret for each provider that needs one", () => {
  const raw = config("/tmp/himawari-web-secret-config");
  const route = {
    scopeSource: "private_temp",
    hostId: "host",
    capabilityRef: "fetch",
    capabilityVersion: "1",
    maximumBytes: 32768,
    providers: ["exa-public", "deepseek"],
  };
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  const references = raw["secretReferences"] as unknown[];
  raw["secretReferences"] = [
    ...references,
    { ref: "deepseek-web", version: "v1", purpose: "web-provider", scope: "agent" },
  ];
  raw["runPolicy"] = {
    ...policy,
    publicFetch: { ...route, providerSecrets: { deepseek: "deepseek-web" } },
  };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.publicFetch).toEqual(
    { ...route, providerSecrets: { deepseek: "deepseek-web" } },
  );
  for (const providerSecrets of [
    undefined,
    {},
    { deepseek: "missing-secret" },
    { deepseek: "deepseek-web", "exa-public": "deepseek-web" },
  ]) {
    raw["runPolicy"] = {
      ...policy,
      publicFetch: { ...route, ...(providerSecrets ? { providerSecrets } : {}) },
    };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
  raw["secretReferences"] = [
    ...references,
    { ref: "deepseek-web", version: "v1", purpose: "payload-encryption", scope: "agent" },
  ];
  raw["runPolicy"] = {
    ...policy,
    publicFetch: { ...route, providerSecrets: { deepseek: "deepseek-web" } },
  };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
});

it("accepts a dedicated review model and rejects one the router could also select", () => {
  const raw = config("/tmp/himawari-review-config");
  const review = {
    delegationKey: "automatic-review-delegation",
    configurationVersion: "review-config:1",
    modelRef: "model-primary",
    maximumWaitMs: 30_000,
    maxOutputBytes: 32_768,
  };
  const policy = {
    version: "policy-v1",
    memoryLimit: 10,
    automaticReview: review,
  };
  raw["runPolicy"] = policy;
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.automaticReview,
  ).toEqual(review);
  for (const changed of [
    { ...review, modelRef: "model-unknown" },
    { ...review, modelRef: "model-embedding" },
    { ...review, modelRef: "model-embedding" },
    { ...review, maximumWaitMs: 0 },
    { ...review, maximumWaitMs: 300_001 },
    { ...review, maxOutputBytes: 0 },
    { ...review, extra: true },
    { delegationKey: review.delegationKey, configurationVersion: review.configurationVersion },
  ]) {
    raw["runPolicy"] = { ...policy, automaticReview: changed };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("accepts a review threshold only between 0 and 1", () => {
  const raw = config("/tmp/himawari-review-threshold-config");
  const review = {
    delegationKey: "automatic-review-delegation",
    configurationVersion: "review-config:1",
    modelRef: "model-primary",
    maximumWaitMs: 30_000,
    maxOutputBytes: 32_768,
  };
  const parse = (confidenceThreshold: number) => {
    raw["runPolicy"] = {
      version: "policy-v1",
      memoryLimit: 10,
      automaticReview: { ...review, confidenceThreshold },
    };
    return parseProductConfiguration(raw, "2026-09-22T00:00:00.000Z").runPolicy?.automaticReview;
  };
  for (const inside of [0, 0.8, 1])
    expect(parse(inside)).toEqual({ ...review, confidenceThreshold: inside });
  for (const outside of [-0.1, 1.1]) expect(() => parse(outside)).toThrow();
});

describe("[R2-T2] coding route approval mode", () => {
  const AT = "2026-10-13T00:00:00.000Z";
  function withCoding(approval?: string): Record<string, unknown> {
    const raw = config(path.join(tmpdir(), "himawari-coding-approval"));
    raw["runPolicy"] = {
      version: "policy-v1",
      memoryLimit: 10,
      coding: {
        hostId: "host",
        grantId: "directory:grant",
        capabilityRef: "himawari.pi-coding",
        capabilityVersion: "1.0.0",
        maximumBytes: 4096,
        enabledTools: ["read", "write", "edit", "bash", "find", "grep", "ls"],
        ...(approval === undefined ? {} : { approval }),
      },
    };
    return raw;
  }

  it("[R2-T2] accepts workspace_auto and ask, and defaults an omitted value to workspace_auto", () => {
    expect(
      parseProductConfiguration(withCoding("workspace_auto"), AT).runPolicy?.coding?.approval,
    ).toBe("workspace_auto");
    expect(parseProductConfiguration(withCoding("ask"), AT).runPolicy?.coding?.approval).toBe(
      "ask",
    );
    expect(parseProductConfiguration(withCoding(), AT).runPolicy?.coding?.approval).toBe(
      "workspace_auto",
    );
  });

  it("[R2-T2] rejects an unknown approval value and an undeclared coding field", () => {
    expect(() => parseProductConfiguration(withCoding("maybe"), AT)).toThrow();
    const raw = withCoding("ask");
    (raw["runPolicy"] as { coding: Record<string, unknown> }).coding["approval2"] = "ask";
    expect(() => parseProductConfiguration(raw, AT)).toThrow();
  });
});

describe("每人一台电脑的配置", () => {
  const AT = "2026-11-26T00:00:00.000Z";
  function withComputers(
    userComputers: unknown,
    enabledTools: readonly string[] = ["read", "write", "edit", "bash", "find", "grep", "ls"],
  ): Record<string, unknown> {
    const raw = config(path.join(tmpdir(), "himawari-user-computers"));
    raw["runPolicy"] = {
      version: "policy-v1",
      memoryLimit: 10,
      userComputers,
      coding: {
        hostId: "host",
        grantId: "directory:grant",
        capabilityRef: "himawari.pi-coding",
        capabilityVersion: "1.0.0",
        maximumBytes: 4096,
        enabledTools,
      },
    };
    return raw;
  }

  it("读出电脑管理的 socket 路径", () => {
    expect(
      parseProductConfiguration(
        withComputers({ socketPath: "/run/himawari-computers/computers.sock" }),
        AT,
      ).runPolicy?.userComputers,
    ).toEqual({ socketPath: "/run/himawari-computers/computers.sock" });
  });

  it("读出项目电脑转发模型请求的 socket 路径", () => {
    const userComputers = {
      socketPath: "/run/himawari-computers/computers.sock",
      projectModelSocketPath: "/run/himawari/project-models.sock",
    };
    expect(
      parseProductConfiguration(withComputers(userComputers), AT).runPolicy?.userComputers,
    ).toEqual(userComputers);
  });

  it.each([
    ["相对路径", { socketPath: "computers.sock" }],
    [
      "模型转发是相对路径",
      { socketPath: "/run/computers.sock", projectModelSocketPath: "models.sock" },
    ],
    ["多出字段", { socketPath: "/run/computers.sock", host: "x" }],
    ["缺 socket", {}],
  ])("拒绝：%s", (_name, value) => {
    expect(() => parseProductConfiguration(withComputers(value), AT)).toThrow();
  });

  it("读出浏览器的限额，没有电脑时拒绝", () => {
    const browser = {
      maxOutputBytes: 8_388_608,
      maxTextChars: 20_000,
      responseReserveMs: 5_000,
      stepImageQuality: 50,
      navigationTimeoutMs: 60_000,
      actionTimeoutMs: 5_000,
      settleMs: 500,
      publicKeepDays: 30,
      slowAfterMs: 8_000,
      reopenAfterMs: 20_000,
      giveUpAfterMs: 30_000,
      refusalKeepHours: 6,
      handOver: { controlSeconds: 600, warnSeconds: 60 },
    };
    const raw = withComputers({ socketPath: "/run/computers.sock" });
    (raw["runPolicy"] as Record<string, unknown>)["browser"] = browser;
    expect(parseProductConfiguration(raw, AT).runPolicy?.browser).toEqual(browser);
    delete (raw["runPolicy"] as Record<string, unknown>)["userComputers"];
    expect(() => parseProductConfiguration(raw, AT)).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ field: "configuration.runPolicy.browser" }),
      }),
    );
  });

  it.each([
    [
      "多出字段",
      {
        maxOutputBytes: 8192,
        maxTextChars: 1000,
        responseReserveMs: 0,
        stepImageQuality: 50,
        navigationTimeoutMs: 60_000,
        actionTimeoutMs: 5_000,
        settleMs: 500,
        publicKeepDays: 30,
        slowAfterMs: 8_000,
        reopenAfterMs: 20_000,
        giveUpAfterMs: 30_000,
        refusalKeepHours: 6,
        handOver: { controlSeconds: 600, warnSeconds: 60 },
        extra: 1,
      },
    ],
    ["缺字段", { maxOutputBytes: 8192, maxTextChars: 1000 }],
    ["缺截图质量", { maxOutputBytes: 8192, maxTextChars: 1000, responseReserveMs: 0 }],
    [
      "截图质量超过 100",
      {
        maxOutputBytes: 8192,
        maxTextChars: 1000,
        responseReserveMs: 0,
        stepImageQuality: 101,
        publicKeepDays: 30,
        refusalKeepHours: 6,
        handOver: { controlSeconds: 600, warnSeconds: 60 },
      },
    ],
    [
      "缺打开网页时限",
      {
        maxOutputBytes: 8192,
        maxTextChars: 1000,
        responseReserveMs: 0,
        stepImageQuality: 50,
        actionTimeoutMs: 5_000,
        settleMs: 500,
        publicKeepDays: 30,
        slowAfterMs: 8_000,
        reopenAfterMs: 20_000,
        giveUpAfterMs: 30_000,
        refusalKeepHours: 6,
        handOver: { controlSeconds: 600, warnSeconds: 60 },
      },
    ],
    [
      "点按时限为 0",
      {
        maxOutputBytes: 8192,
        maxTextChars: 1000,
        responseReserveMs: 0,
        stepImageQuality: 50,
        navigationTimeoutMs: 60_000,
        actionTimeoutMs: 0,
        settleMs: 500,
        publicKeepDays: 30,
        slowAfterMs: 8_000,
        reopenAfterMs: 20_000,
        giveUpAfterMs: 30_000,
        refusalKeepHours: 6,
        handOver: { controlSeconds: 600, warnSeconds: 60 },
      },
    ],
    [
      "缺接手设置",
      { maxOutputBytes: 8192, maxTextChars: 1000, responseReserveMs: 0, stepImageQuality: 50 },
    ],
    [
      "接手前提醒不短于接手时限",
      {
        maxOutputBytes: 8192,
        maxTextChars: 1000,
        responseReserveMs: 0,
        stepImageQuality: 50,
        publicKeepDays: 30,
        refusalKeepHours: 6,
        handOver: { controlSeconds: 60, warnSeconds: 60 },
      },
    ],
    [
      "输出上限太小",
      { maxOutputBytes: 1, maxTextChars: 1000, responseReserveMs: 0, stepImageQuality: 50 },
    ],
  ])("浏览器配置拒绝：%s", (_name, browser) => {
    const raw = withComputers({ socketPath: "/run/computers.sock" });
    (raw["runPolicy"] as Record<string, unknown>)["browser"] = browser;
    expect(() => parseProductConfiguration(raw, AT)).toThrow();
  });
});

it("refuses runPolicy.webPush now that the web and its browser push are gone", () => {
  const raw = config("/tmp/himawari-web-push-config");
  const policy = { version: "1", memoryLimit: 10 };
  expect(
    parseProductConfiguration({ ...raw, runPolicy: policy }, "2026-09-06T00:00:00.000Z").runPolicy,
  ).toBeDefined();
  raw["runPolicy"] = {
    ...policy,
    webPush: { secretRef: "web-push-vapid", subject: "https://himawari.siyi.win" },
  };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow("unknown field");
  raw["runPolicy"] = { ...policy, reminderPush: { channel: "bark", secretRef: "web-push-vapid" } };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow("unknown field");
});

it("[P3] parses every perception setting with its default and rejects unknown or out-of-range keys", () => {
  const raw = config("/tmp/himawari-perception-config");
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  const parse = (perception: unknown) => {
    raw["runPolicy"] = { ...policy, perception };
    return parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.perception;
  };
  expect(parse({})).toEqual(PERCEPTION_CONFIGURATION_DEFAULTS);
  const keys = Object.keys(PERCEPTION_CONFIGURATION_DEFAULTS) as (keyof PerceptionConfiguration)[];
  for (const key of keys) {
    const [minimum, maximum] = PERCEPTION_CONFIGURATION_RANGES[key];
    expect(() => parse({ [key]: minimum - 1 })).toThrow();
    expect(() => parse({ [key]: maximum + 1 })).toThrow();
    expect(() => parse({ [key]: "1" })).toThrow();
  }
  expect(parse({ previewCharacters: 40 })?.previewCharacters).toBe(40);
  expect(() => parse({ unknownSetting: 5 })).toThrow();
  expect(() => parse({ episodeSilenceSeconds: 600, episodeMaximumSeconds: 300 })).toThrow();
});

it("[ADR-0366] 写项目用的 GitHub 身份只收 App ID 和登记过的私钥引用；反向：没有项目电脑、私钥直接写进来、别的用途的密钥都不收", () => {
  const raw = config("/tmp/himawari-projects-github-config");
  raw["secretReferences"] = [
    ...(raw["secretReferences"] as unknown[]),
    { ref: "apple-push-key", version: "v1", purpose: "apple-push", scope: "agent" },
    { ref: "projects-github", version: "v1", purpose: "projects-github", scope: "agent" },
  ];
  const userComputers = {
    socketPath: "/run/himawari-computers/computers.sock",
    projectModelSocketPath: "/run/himawari/project-model.sock",
  };
  const parse = (projectsGithub: unknown, computers: unknown = userComputers) => {
    raw["runPolicy"] = { version: "1", memoryLimit: 10, userComputers: computers, projectsGithub };
    return parseProductConfiguration(raw, "2026-12-22T00:00:00.000Z").runPolicy?.projectsGithub;
  };
  const base = { secretRef: "projects-github", appId: "4242" };
  expect(parse(base)).toEqual({ ...base, requestTimeoutSeconds: 20 });
  expect(() => parse(base, { socketPath: userComputers.socketPath })).toThrow();
  for (const projectsGithub of [
    {},
    { ...base, secretRef: "missing" },
    { ...base, secretRef: "apple-push-key" },
    { ...base, appId: 4242 },
    { ...base, appId: "Iv23ct" },
    { ...base, requestTimeoutSeconds: 0 },
    { ...base, privateKey: "inline" },
  ])
    expect(() => parse(projectsGithub), JSON.stringify(projectsGithub)).toThrow();
});

it("[IOS-4] accepts Apple push only with an apple-push secret, Apple identifiers and listed topics", () => {
  const raw = config("/tmp/himawari-apple-push-config");
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  const references = raw["secretReferences"] as unknown[];
  raw["secretReferences"] = [
    ...references,
    { ref: "other-key", version: "v1", purpose: "other", scope: "agent" },
    { ref: "apple-push-key", version: "v1", purpose: "apple-push", scope: "agent" },
  ];
  const base = {
    secretRef: "apple-push-key",
    teamId: "TEAM123456",
    keyId: "KEY1234567",
    topics: ["win.siyi.himawari", "win.siyi.himawari.watchkitapp"],
    environments: ["production"],
  };
  const parse = (applePush: unknown, extra: Record<string, unknown> = policy) => {
    raw["runPolicy"] = { ...extra, applePush };
    return parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.applePush;
  };
  expect(parse(base)).toEqual({
    ...base,
    widgetRefreshMinimumSeconds: 900,
    liveActivityUpdateMinimumSeconds: 15,
    liveActivityStartAfterSeconds: 30,
    liveActivityStaleAfterSeconds: 600,
    actionTokenLifetimeSeconds: 86_400,
    requestTimeoutSeconds: 10,
    liveActivityRegistrationsPerDevice: 8,
  });
  expect(
    parse({
      ...base,
      widgetRefreshMinimumSeconds: 60,
      environments: ["development", "production"],
    }),
  ).toMatchObject({ widgetRefreshMinimumSeconds: 60, environments: ["development", "production"] });
  for (const applePush of [
    { ...base, secretRef: "other-key" },
    { ...base, secretRef: "missing-secret" },
    { ...base, teamId: "team" },
    { ...base, keyId: "KEY12345678" },
    { ...base, topics: [] },
    { ...base, topics: ["win.siyi.himawari", "win.siyi.himawari"] },
    { ...base, topics: ["bad topic"] },
    { ...base, topics: [`w${"a".repeat(232)}`] },
    { ...base, environments: ["staging"] },
    { ...base, environments: [] },
    { ...base, widgetRefreshMinimumSeconds: 0 },
    { ...base, liveActivityStaleAfterSeconds: 86_401 },
    { ...base, actionTokenLifetimeSeconds: 59 },
    { ...base, requestTimeoutSeconds: 1.5 },
    { ...base, liveActivityRegistrationsPerDevice: 0 },
    { ...base, liveActivityRegistrationsPerDevice: 65 },
    { ...base, signingKey: "inline" },
  ])
    expect(() => parse(applePush), JSON.stringify(applePush)).toThrow();
});

it("[P1-1] parses the ten device hard limits with defaults and rejects unknown or out-of-range keys", () => {
  const raw = config("/tmp/himawari-device-config");
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  const parse = (device: unknown) => {
    raw["runPolicy"] = { ...policy, device };
    return parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.device;
  };
  const defaults = parse({});
  expect(defaults?.signatureToleranceSeconds).toBe(60);
  expect(Object.keys(defaults?.limits ?? {}).sort()).toEqual([...DEVICE_HARD_LIMIT_KEYS].sort());
  expect(defaults?.limits["device.request.body_bytes"]).toBe(1_048_576);
  expect(defaults?.limits["device.nonce.retained"]).toBe(10_000);
  expect(parse({ "device.track.batch_points": 5 })?.limits["device.track.batch_points"]).toBe(5);
  for (const key of DEVICE_HARD_LIMIT_KEYS) {
    expect(() => parse({ [key]: 0 })).toThrow();
    expect(() => parse({ [key]: 10 ** 12 })).toThrow();
  }
  expect(() => parse({ "device.unknown.limit": 5 })).toThrow();
  expect(() => parse({ heartbeatSeconds: 100, connectionMaxSeconds: 60 })).toThrow();
  expect(defaults?.streamConnections).toBe(4);
  expect(parse({ streamConnections: 8 })?.streamConnections).toBe(8);
  expect(() => parse({ streamConnections: 0 })).toThrow();
  expect(() => parse({ streamConnections: 65 })).toThrow();
});

it("[PG-12] accepts proactive Gmail checks only with a Google client secret and a private-capable model", () => {
  const raw = config("/tmp/himawari-proactive-config");
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  const references = raw["secretReferences"] as unknown[];
  raw["secretReferences"] = [
    ...references,
    { ref: "google-oauth", version: "v1", purpose: "google-oauth-client", scope: "agent" },
  ];
  const proactive = {
    modelRef: "model-primary",
    gmail: { clientId: "123-abc.apps.googleusercontent.com", clientSecretRef: "google-oauth" },
  };
  raw["runPolicy"] = { ...policy, proactive };
  expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.proactive).toEqual({
    ...proactive,
    intervalMs: 900_000,
    perCheckMs: 180_000,
    dailyCostMicros: 1_000_000,
    reviewBudgetSeconds: 120,
    reviewSecondsPerItem: 5,
    reviewMemoryUnusedDays: 90,
  });
  raw["runPolicy"] = {
    ...policy,
    proactive: {
      ...proactive,
      reviewBudgetSeconds: 300,
      reviewSecondsPerItem: 10,
      reviewMemoryUnusedDays: 30,
    },
  };
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.proactive,
  ).toMatchObject({
    reviewBudgetSeconds: 300,
    reviewSecondsPerItem: 10,
    reviewMemoryUnusedDays: 30,
  });
  for (const invalid of [
    { ...proactive, modelRef: "model-embedding" },
    { ...proactive, modelRef: "model-missing" },
    { ...proactive, gmail: { ...proactive.gmail, clientSecretRef: "missing-secret" } },
    { ...proactive, gmail: { ...proactive.gmail, clientId: "bad id" } },
    { ...proactive, gmail: { ...proactive.gmail, clientSecret: "inline" } },
    { ...proactive, intervalMs: 1_000 },
    { ...proactive, memoryMinimumSimilarity: 0.45 },
    { ...proactive, reviewBudgetSeconds: 5 },
    { ...proactive, reviewSecondsPerItem: 0 },
    { ...proactive, reviewSilentSharePermille: 500 },
    { ...proactive, reviewPrereview: { enabled: true } },
    { ...proactive, reviewMemoryUnusedDays: 6 },
    { ...proactive, reviewMemoryUnusedDays: 3_651 },
    { ...proactive, perCheckCostMicros: 100_000 },
    { ...proactive, bodyCharactersPerMail: 16_000 },
    { ...proactive, bodyCharactersPerBatch: 64_000 },
    { ...proactive, relatedMailsPerMail: 6 },
    { ...proactive, relatedCharactersPerMail: 12_000 },
    { ...proactive, relatedCharactersPerRelatedMail: 2_000 },
    { ...proactive, relatedRequestsPerCheck: 300 },
    { ...proactive, wholeThreadMailsPerMail: 50 },
    { ...proactive, wholeThreadCharactersPerMail: 60_000 },
  ]) {
    raw["runPolicy"] = { ...policy, proactive: invalid };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("[PG-12][reverse] rejects a proactive model that the mail check cannot call, before the service starts", () => {
  const raw = config("/tmp/himawari-proactive-model-config");
  raw["secretReferences"] = [
    ...(raw["secretReferences"] as unknown[]),
    { ref: "google-oauth", version: "v1", purpose: "google-oauth-client", scope: "agent" },
  ];
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  const gmail = { clientId: "123-abc.apps.googleusercontent.com", clientSecretRef: "google-oauth" };
  raw["runPolicy"] = { ...policy, proactive: { modelRef: "model-primary", gmail } };
  expect(() => parseProductConfiguration(raw, "2026-11-13T00:00:00.000Z")).not.toThrow();
  raw["runPolicy"] = { ...policy, proactive: { modelRef: "model-embedding", gmail } };
  expect(() => parseProductConfiguration(raw, "2026-11-13T00:00:00.000Z")).toThrow(
    expect.objectContaining({
      details: expect.objectContaining({ field: "configuration.runPolicy.proactive.modelRef" }),
    }),
  );
});

it("requires the proactive check to name a Gmail client and rejects the removed fake inbox", () => {
  const raw = config("/tmp/himawari-proactive-gmail-config");
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  const references = raw["secretReferences"] as unknown[];
  raw["secretReferences"] = [
    ...references,
    { ref: "google-oauth", version: "v1", purpose: "google-oauth-client", scope: "agent" },
  ];
  const gmail = {
    clientId: "123-abc.apps.googleusercontent.com",
    clientSecretRef: "google-oauth",
  };
  raw["runPolicy"] = { ...policy, proactive: { modelRef: "model-primary", gmail } };
  const parsed = parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.proactive;
  expect(parsed?.gmail).toEqual(gmail);
  for (const invalid of [
    { modelRef: "model-primary" },
    { modelRef: "model-primary", gmail, demoInbox: "ja" },
    { modelRef: "model-primary", demoInbox: "ja" },
  ]) {
    raw["runPolicy"] = { ...policy, proactive: invalid };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
});

it("[P5-3] accepts inbox settings only in range and refuses the removed MCP audience", () => {
  const raw = config("/tmp/himawari-mcp-access-config");
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  for (const inbox of [
    {},
    { eventsPerRun: 1 },
    {
      eventsPerRun: 200,
      stalledAfterMinutes: 1440,
      maxAttempts: 20,
      summaryCharacters: 4000,
      idleSeconds: 86400,
      runTimeoutMinutes: 120,
    },
    { idleSeconds: 5, runTimeoutMinutes: 1 },
    { ownerWaitSeconds: 3, reminderWaitSeconds: 3, eventWaitSeconds: 60 },
  ]) {
    raw["runPolicy"] = { ...policy, inbox };
    expect(parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.inbox).toEqual(
      inbox,
    );
  }
  for (const invalid of [
    { eventsPerRun: 0 },
    { eventsPerRun: 201 },
    { maxAttempts: 21 },
    { summaryCharacters: 99 },
    { idleSeconds: 4 },
    { runTimeoutMinutes: 121 },
    { eventsPerRun: 1.5 },
    { ownerWaitSeconds: -1 },
    { reminderWaitSeconds: 2.5 },
    { eventWaitSeconds: "60" },
    { queueLimit: 20 },
    { dailyLimit: 50 },
    { expiresAfterHours: 48 },
    { worth: { model: "typesafe-ai/jev" } },
    { unknownKey: 1 },
  ]) {
    raw["runPolicy"] = { ...policy, inbox: invalid };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  }
  raw["runPolicy"] = { ...policy, thinkInbox: {} };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  raw["runPolicy"] = { ...policy, ownerProposals: {} };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
  raw["runPolicy"] = { ...policy, mcpRead: { audience: "mcp-access-audience" } };
  expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow();
});

it("refuses the removed Muse intake settings as an unknown runPolicy key", () => {
  const raw = config("/tmp/himawari-muse-intake-config");
  const policy = { version: "1", memoryLimit: 10 };
  raw["runPolicy"] = { ...policy };
  expect(parseProductConfiguration(raw, "2026-11-26T00:00:00.000Z").runPolicy).not.toHaveProperty(
    "museIntake",
  );
  raw["runPolicy"] = { ...policy, museIntake: { enabled: true, secretRef: "muse-intake-secret" } };
  expect(() => parseProductConfiguration(raw, "2026-11-26T00:00:00.000Z")).toThrow();
});

it("refuses the removed home urgency scoring settings as an unknown runPolicy key", () => {
  const raw = config("/tmp/himawari-home-urgency-config");
  raw["runPolicy"] = { version: "1", memoryLimit: 10 };
  expect(parseProductConfiguration(raw, "2026-11-12T00:00:00.000Z").runPolicy).not.toHaveProperty(
    "homeUrgency",
  );
  raw["runPolicy"] = {
    version: "1",
    memoryLimit: 10,
    homeUrgency: { enabled: true },
  };
  expect(() => parseProductConfiguration(raw, "2026-11-12T00:00:00.000Z")).toThrow();
});

it("[A4] fills the import duplicate limits and rejects bad or retired ones", () => {
  const raw = config("/tmp/himawari-import-duplicates-config");
  const policy = { version: "1", memoryLimit: 10 };
  const parse = (importDuplicates: unknown) => {
    raw["runPolicy"] = { ...policy, importDuplicates };
    return parseProductConfiguration(raw, "2026-11-13T00:00:00.000Z").runPolicy?.importDuplicates;
  };
  const { minConfidence: _, ...tuning } = IMPORT_DUPLICATE_DEFAULTS;
  expect(parse({})).toEqual(tuning);
  expect(parse({ candidatesPerRequest: 5 })).toEqual({
    ...tuning,
    candidatesPerRequest: 5,
  });
  for (const invalid of [
    { dailyMaximumRequests: 0 },
    { candidatesPerRequest: 0 },
    { model: "typesafe-ai/jev" },
    { yesAtLeastPermille: 850 },
    { minConfidence: 850 },
  ])
    expect(() => parse(invalid)).toThrow();
});

it("[P4-5][I-129] accepts a real memory eval on any generation model with a weekly cap of at most 0.5 USD", () => {
  const raw = config("/tmp/himawari-real-eval-config");
  const descriptors = raw["modelDescriptors"] as Record<string, unknown>[];
  const primary = descriptors.find(({ ref }) => ref === "model-primary");
  if (!primary) throw new Error("fixture model missing");
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  const realEval = {
    mode: "once",
    modelRef: "model-primary",
    weeklyCapMicros: 500_000,
    newMemoriesPerRun: 50,
    requestTimeoutMs: 60_000,
  };
  raw["runPolicy"] = { ...policy, realEval };
  expect(parseProductConfiguration(raw, "2026-11-11T00:00:00.000Z").runPolicy?.realEval).toEqual(
    realEval,
  );
  for (const invalid of [
    { ...realEval, mode: "daily" },
    { ...realEval, modelRef: "model-embedding" },
    { ...realEval, modelRef: "model-missing" },
    { ...realEval, weeklyCapMicros: 500_001 },
    { ...realEval, weeklyCapMicros: 0 },
    { ...realEval, newMemoriesPerRun: 0 },
    { ...realEval, newMemoriesPerRun: 201 },
    { ...realEval, requestTimeoutMs: 10 },
    { ...realEval, budgetKey: "production" },
  ]) {
    raw["runPolicy"] = { ...policy, realEval: invalid };
    expect(() => parseProductConfiguration(raw, "2026-11-11T00:00:00.000Z")).toThrow();
  }
  raw["runPolicy"] = { ...policy, realEval: { ...realEval, modelRef: "model-embedding" } };
  expect(() => parseProductConfiguration(raw, "2026-11-11T00:00:00.000Z")).toThrow(
    expect.objectContaining({
      details: expect.objectContaining({ field: "configuration.runPolicy.realEval.modelRef" }),
    }),
  );
});

it("[ADR-0331] refuses a model that still lists data classifications", () => {
  const raw = config("/tmp/himawari-old-classifications");
  const descriptors = raw["modelDescriptors"] as Record<string, unknown>[];
  const primary = descriptors.find(({ ref }) => ref === "model-primary");
  if (!primary) throw new Error("fixture model missing");
  expect(() => parseProductConfiguration(raw, "2026-11-11T00:00:00.000Z")).not.toThrow();
  primary["allowedDataClassifications"] = ["public", "private"];
  expect(() => parseProductConfiguration(raw, "2026-11-11T00:00:00.000Z")).toThrow(
    expect.objectContaining({
      details: expect.objectContaining({
        field: expect.stringContaining("allowedDataClassifications"),
      }),
    }),
  );
});

it("accepts the approval preview length only from 1 to 2000 characters and leaves it unset by default", () => {
  const raw = config("/tmp/himawari-approval-preview-config");
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  raw["runPolicy"] = { ...policy };
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy
      ?.approvalBodyPreviewCharacters,
  ).toBeUndefined();
  for (const value of [1, 300, 2000]) {
    raw["runPolicy"] = { ...policy, approvalBodyPreviewCharacters: value };
    expect(
      parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy
        ?.approvalBodyPreviewCharacters,
    ).toBe(value);
  }
  for (const value of [0, 2001, -1, 1.5, "300", null]) {
    raw["runPolicy"] = { ...policy, approvalBodyPreviewCharacters: value };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({
          field: "configuration.runPolicy.approvalBodyPreviewCharacters",
        }),
      }),
    );
  }
});

it("[ADR-0403] reads which model answers each judgment and rejects a gap, a stranger or a value out of range", () => {
  const raw = config("/tmp/himawari-judgments-config");
  const parse = (judgments: unknown) => {
    raw["runPolicy"] = { version: "1", memoryLimit: 10, judgments };
    return parseProductConfiguration(raw, "2026-12-23T00:00:00.000Z").runPolicy?.judgments;
  };
  const small = {
    modelRef: "magpie:jev/jev-1.16",
    minConfidence: 800,
    timeoutMs: 5000,
  };
  const valid = { ownerIntent: small, outsideEffect: { ...small, minConfidence: 900 } };
  expect(parse(undefined)).toBeUndefined();
  expect(parse({})).toEqual({});
  expect(parse(valid)).toEqual(valid);
  expect(parse({ importDuplicate: small })).toEqual({ importDuplicate: small });
  expect(parse({ runEnding: small, runProof: small })).toEqual({
    runEnding: small,
    runProof: small,
  });
  const planned = { ...small, plan: { provider: "opencode-go", stopAtPercent: 85 } };
  expect(parse({ recallPick: planned })).toEqual({ recallPick: planned });
  const { modelRef: _modelRef, ...withoutModel } = small;
  for (const invalid of [
    { ownerIntent: small },
    { outsideEffect: small },
    { runEnding: small },
    { runProof: small },
    { stranger: small },
    { importDuplicate: withoutModel },
    { importDuplicate: planned },
    { recallPick: small },
    { recallPick: { ...small, plan: { provider: "opencode-go" } } },
    { recallPick: { ...small, plan: { ...planned.plan, stopAtPercent: 101 } } },
    { recallPick: { ...small, plan: { ...planned.plan, stopAtPercent: 0 } } },
    { importDuplicate: { ...small, modelRef: "bad ref" } },
    { importDuplicate: { ...small, reasonFirst: true } },
    { importDuplicate: { ...small, minConfidence: 1001 } },
    { importDuplicate: { ...small, timeoutMs: 100 } },
    { importDuplicate: { ...small, secretRef: "secret:any" } },
  ])
    expect(() => parse(invalid)).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({
          field: expect.stringContaining("configuration.runPolicy.judgments"),
        }),
      }),
    );
});

it("[ADR-0400] goes on after a run stopped short only when the configuration says so in full", () => {
  const raw = config("/tmp/himawari-run-endings-config");
  const parse = (runEndings: unknown) => {
    raw["runPolicy"] = { version: "1", memoryLimit: 10, runEndings };
    return parseProductConfiguration(raw, "2026-12-23T00:00:00.000Z").runPolicy?.runEndings;
  };
  expect(parse(undefined)).toBeUndefined();
  expect(parse({ goOn: true })).toEqual({ goOn: true });
  expect(parse({ goOn: false })).toEqual({ goOn: false });
  for (const invalid of [{}, { goOn: "yes" }, { goOn: true, times: 2 }, true])
    expect(() => parse(invalid)).toThrow();
});

it("[ADR-0414] reads how long a project line may stay still, and never less for a running command", () => {
  const raw = config("/tmp/himawari-project-pace-config");
  const parse = (projectPace: unknown) => {
    raw["runPolicy"] = { version: "1", memoryLimit: 10, projectPace };
    return parseProductConfiguration(raw, "2026-12-23T00:00:00.000Z").runPolicy?.projectPace;
  };
  expect(parse(undefined)).toBeUndefined();
  expect(parse({ quietMinutes: 15, commandMinutes: 60 })).toEqual({
    quietMinutes: 15,
    commandMinutes: 60,
  });
  for (const invalid of [
    {},
    { quietMinutes: 15 },
    { quietMinutes: 0, commandMinutes: 60 },
    { quietMinutes: 15, commandMinutes: 10 },
    { quietMinutes: 15, commandMinutes: 60, times: 2 },
  ])
    expect(() => parse(invalid)).toThrow();
});

it("[ADR-0403] refuses the retired owner intent check route", () => {
  const raw = config("/tmp/himawari-owner-intent-config");
  raw["runPolicy"] = { version: "1", memoryLimit: 10, ownerIntentCheck: { enabled: false } };
  expect(() => parseProductConfiguration(raw, "2026-12-23T00:00:00.000Z")).toThrow();
});

it("[ADR-0257] reads the tool refusal limits from the run policy and rejects values out of range", () => {
  const raw = config("/tmp/himawari-tool-refusals-config");
  const policy = {
    version: "1",
    memoryLimit: 10,
  };
  raw["runPolicy"] = { ...policy };
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.toolRefusals,
  ).toBeUndefined();
  raw["runPolicy"] = { ...policy, toolRefusals: { consecutive: 2, total: 9 } };
  expect(
    parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z").runPolicy?.toolRefusals,
  ).toEqual({ consecutive: 2, total: 9 });
  for (const toolRefusals of [
    { consecutive: 0, total: 9 },
    { consecutive: 2, total: 0 },
    { consecutive: 2 },
    { consecutive: 2, total: 9, extra: 1 },
  ]) {
    raw["runPolicy"] = { ...policy, toolRefusals };
    expect(() => parseProductConfiguration(raw, "2026-09-06T00:00:00.000Z")).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({
          field: expect.stringContaining("configuration.runPolicy.toolRefusals"),
        }),
      }),
    );
  }
});
