// biome-ignore-all lint/complexity/useLiteralKeys: untrusted JSON stays index-signature typed until validated
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import {
  APPLE_PUSH_CONFIGURATION_BOUNDS,
  APPLE_PUSH_CONFIGURATION_DEFAULTS,
  APPLE_PUSH_ENVIRONMENTS,
  APPLE_PUSH_TOPIC_PATTERN,
  APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
  type ApplePushConfiguration,
  type ApplePushEnvironment,
  type CacheAlertConfiguration,
  type CapabilityDeploymentConfiguration,
  type ConfigurationPort,
  type ConfiguredCompletionsGenerationModelDescriptor,
  type ConfiguredEmbeddingModelDescriptor,
  type ConfiguredMemoryBackground,
  type ConfiguredMemoryCascade,
  type ConfiguredMemoryDream,
  type ConfiguredMemoryRetrieval,
  type ConfiguredMemoryWrite,
  type ConfiguredModelDescriptor,
  DEFAULT_HOME_FEED,
  DEFAULT_REVIEW_PREREVIEW,
  DEFAULT_SEARCH_ASK,
  DEVICE_CONFIGURATION_DEFAULTS,
  DEVICE_HARD_LIMIT_KEYS,
  DEVICE_HARD_LIMITS,
  type DeviceConfiguration,
  type DeviceHardLimitKey,
  findEmbeddingProfile,
  GATEWAY_EMBEDDING_PROVIDER,
  type HttpConfiguration,
  type IdentityBootstrapConfiguration,
  type IdentityConfiguration,
  type IdentityCsrfConfiguration,
  IMPORT_DUPLICATE_DEFAULTS,
  IMPORT_DUPLICATE_RANGES,
  type ImportDuplicateConfiguration,
  type ImportDuplicateTuning,
  INBOX_SETTING_DEFINITIONS,
  isWebProviderId,
  LOCAL_ONNX_EMBEDDING_PROVIDER,
  type ModelCostDescriptor,
  type ModelProviderRouting,
  type OwnerIntentCheckConfiguration,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  PERCEPTION_CONFIGURATION_RANGES,
  type PerceptionConfiguration,
  type ProactiveConfiguration,
  type ProductConfiguration,
  REAL_EVAL_MODES,
  REAL_EVAL_WEEKLY_CAP_MICROS_MAXIMUM,
  type RealEvalMode,
  type RecentAuthenticationConfiguration,
  type RunPolicyConfiguration,
  SPEECH_ADAPTERS,
  type SpeechAdapter,
  type SpeechConfiguration,
  type TaskEnvironmentConfiguration,
  type TaskEnvironmentImageConfiguration,
  type ToolRefusalConfiguration,
  WEB_FETCH_MAXIMUM_BYTES,
  WEB_PROVIDER_IDS,
  WEB_PROVIDERS,
  type WebProviderId,
} from "@himawari-agent/application";
import { createAgentId, createDeploymentId, createOwnerId } from "@himawari-agent/domain";
import { assertMachineSecretFree } from "@himawari-agent/sensitive-capture";

export const CONFIGURATION_SCHEMA_VERSION = "himawari.configuration.v1" as const;

export const CONFIGURATION_ERROR_CODES = Object.freeze({
  FILE_UNSAFE: "CONFIGURATION_FILE_UNSAFE",
  INVALID_JSON: "CONFIGURATION_INVALID_JSON",
  UNKNOWN_FIELD: "CONFIGURATION_UNKNOWN_FIELD",
  INVALID_VALUE: "CONFIGURATION_INVALID_VALUE",
  SECRET_MATERIAL: "CONFIGURATION_SECRET_MATERIAL",
} as const);

export type ConfigurationErrorCode =
  (typeof CONFIGURATION_ERROR_CODES)[keyof typeof CONFIGURATION_ERROR_CODES];

export class StrictConfigurationError extends Error {
  readonly code: ConfigurationErrorCode;
  readonly details: Readonly<Record<string, string>>;

  constructor(
    code: ConfigurationErrorCode,
    message: string,
    details: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.name = "StrictConfigurationError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

type JsonRecord = Record<string, unknown>;

function record(value: unknown, field: string): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalid(field, "must be an object");
  }
  return value as JsonRecord;
}

function rejectUnknown(value: JsonRecord, allowed: readonly string[], field: string): void {
  const allowedFields = new Set(allowed);
  const unknown = Object.keys(value).filter((key) => !allowedFields.has(key));
  if (unknown.length > 0) {
    throw new StrictConfigurationError(
      CONFIGURATION_ERROR_CODES.UNKNOWN_FIELD,
      "Configuration contains an unknown field",
      { field: `${field}.${unknown.sort()[0]}` },
    );
  }
}

function invalid(field: string, reason: string): StrictConfigurationError {
  return new StrictConfigurationError(
    CONFIGURATION_ERROR_CODES.INVALID_VALUE,
    "Configuration value is invalid",
    { field, reason },
  );
}

function string(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw invalid(field, "must be non-empty");
  return value;
}

function safeReference(value: unknown, field: string): string {
  const result = string(value, field);
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/.test(result)) {
    throw invalid(field, "must be a stable reference");
  }
  return result;
}

function boolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw invalid(field, "must be boolean");
  return value;
}

function integer(value: unknown, field: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw invalid(field, `must be an integer from ${minimum} to ${maximum}`);
  }
  return value as number;
}

function nonNegativeNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw invalid(field, "must be a non-negative finite number");
  }
  return value;
}

function memoryRetrieval(value: unknown): ConfiguredMemoryRetrieval | undefined {
  if (value === undefined) return undefined;
  const field = "configuration.memory.retrieval";
  const input = record(value, field);
  rejectUnknown(
    input,
    ["keywordWeight", "entityWeight", "cutoffMargin", "dedupeSameSource"],
    field,
  );
  const parsed: Record<string, number | boolean> = {};
  for (const key of ["keywordWeight", "entityWeight", "cutoffMargin"] as const) {
    if (input[key] === undefined) continue;
    const value = unitInterval(input[key], `${field}.${key}`);
    if (value >= 1) throw invalid(`${field}.${key}`, "must be at least 0 and below 1");
    parsed[key] = value;
  }
  if (input["dedupeSameSource"] !== undefined)
    parsed["dedupeSameSource"] = boolean(input["dedupeSameSource"], `${field}.dedupeSameSource`);
  return Object.freeze(parsed) as ConfiguredMemoryRetrieval;
}

const MEMORY_WRITE_LIMITS: Readonly<Record<string, readonly [number, number]>> = Object.freeze({
  maximumCharacters: [20, 2000],
  maximumWritesPerRun: [1, 500],
});

function memoryWrite(value: unknown): ConfiguredMemoryWrite | undefined {
  if (value === undefined) return undefined;
  const field = "configuration.memory.write";
  const input = record(value, field);
  rejectUnknown(input, Object.keys(MEMORY_WRITE_LIMITS), field);
  const parsed: Record<string, number> = {};
  for (const [key, [minimum, maximum]] of Object.entries(MEMORY_WRITE_LIMITS)) {
    if (input[key] === undefined) continue;
    parsed[key] = integer(input[key], `${field}.${key}`, minimum, maximum);
  }
  return Object.freeze(parsed) as ConfiguredMemoryWrite;
}

const MEMORY_CASCADE_LIMITS: Readonly<Record<string, readonly [number, number]>> = Object.freeze({
  maximumDepth: [1, 16],
  maximumDerived: [1, 200],
  maximumRelated: [0, 100],
  requestsPerPass: [1, 100],
  maximumOutputTokens: [256, 65536],
  requestTimeoutMs: [10000, 1800000],
});

function memoryCascade(value: unknown): ConfiguredMemoryCascade | undefined {
  if (value === undefined) return undefined;
  const field = "configuration.memory.cascade";
  const input = record(value, field);
  rejectUnknown(input, ["enabled", ...Object.keys(MEMORY_CASCADE_LIMITS)], field);
  const parsed: Record<string, number | boolean> = {};
  if (input["enabled"] !== undefined)
    parsed["enabled"] = boolean(input["enabled"], `${field}.enabled`);
  for (const [key, [minimum, maximum]] of Object.entries(MEMORY_CASCADE_LIMITS)) {
    if (input[key] === undefined) continue;
    parsed[key] = integer(input[key], `${field}.${key}`, minimum, maximum);
  }
  return Object.freeze(parsed) as ConfiguredMemoryCascade;
}

const MEMORY_BACKGROUND_LIMITS: Readonly<Record<string, readonly [number, number]>> = Object.freeze(
  {
    checkEveryMs: [1000, 86400000],
    firstRetryMs: [1000, 86400000],
    longestRetryMs: [1000, 86400000],
    lateAfterChecks: [1, 1000],
  },
);

function memoryBackground(value: unknown): ConfiguredMemoryBackground | undefined {
  if (value === undefined) return undefined;
  const field = "configuration.memory.background";
  const input = record(value, field);
  rejectUnknown(input, Object.keys(MEMORY_BACKGROUND_LIMITS), field);
  const parsed: Record<string, number> = {};
  for (const [key, [minimum, maximum]] of Object.entries(MEMORY_BACKGROUND_LIMITS)) {
    if (input[key] === undefined) continue;
    parsed[key] = integer(input[key], `${field}.${key}`, minimum, maximum);
  }
  if (
    parsed["firstRetryMs"] !== undefined &&
    parsed["longestRetryMs"] !== undefined &&
    parsed["firstRetryMs"] > parsed["longestRetryMs"]
  )
    throw invalid(`${field}.firstRetryMs`, "must not exceed longestRetryMs");
  return Object.freeze(parsed) as ConfiguredMemoryBackground;
}

function memoryDream(value: unknown): ConfiguredMemoryDream | undefined {
  if (value === undefined) return undefined;
  const field = "configuration.memory.dream";
  const input = record(value, field);
  rejectUnknown(
    input,
    [
      "enabled",
      "windowShare",
      "extraDreamOwnerMessages",
      "maximumOutputTokens",
      "requestTimeoutMs",
    ],
    field,
  );
  const parsed: Record<string, number | boolean> = {};
  if (input["enabled"] !== undefined)
    parsed["enabled"] = boolean(input["enabled"], `${field}.enabled`);
  if (input["windowShare"] !== undefined) {
    const share = unitInterval(input["windowShare"], `${field}.windowShare`);
    if (share <= 0) throw invalid(`${field}.windowShare`, "must be greater than 0");
    parsed["windowShare"] = share;
  }
  if (input["extraDreamOwnerMessages"] !== undefined)
    parsed["extraDreamOwnerMessages"] = integer(
      input["extraDreamOwnerMessages"],
      `${field}.extraDreamOwnerMessages`,
      1,
      10000,
    );
  if (input["maximumOutputTokens"] !== undefined)
    parsed["maximumOutputTokens"] = integer(
      input["maximumOutputTokens"],
      `${field}.maximumOutputTokens`,
      256,
      65536,
    );
  if (input["requestTimeoutMs"] !== undefined)
    parsed["requestTimeoutMs"] = integer(
      input["requestTimeoutMs"],
      `${field}.requestTimeoutMs`,
      10000,
      1800000,
    );
  return Object.freeze(parsed) as ConfiguredMemoryDream;
}

function unitInterval(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw invalid(field, "must be a finite number from 0 to 1");
  }
  return value;
}

function absolutePath(value: unknown, field: string): string {
  const candidate = string(value, field);
  if (!path.isAbsolute(candidate) || path.normalize(candidate) !== candidate) {
    throw invalid(field, "must be a normalized absolute path");
  }
  return candidate;
}

function sha256Digest(value: unknown, field: string): string {
  const candidate = string(value, field);
  if (!/^[a-f0-9]{64}$/.test(candidate) || /^0{64}$/.test(candidate))
    throw invalid(field, "must be a lowercase sha256 digest");
  return candidate;
}

function sha256Reference(value: unknown, field: string): string {
  const candidate = string(value, field);
  if (!/^sha256:[a-f0-9]{64}$/.test(candidate) || /^sha256:0{64}$/.test(candidate)) {
    throw invalid(field, "must be a lowercase sha256 reference");
  }
  return candidate;
}

function parseCapabilityDeploymentConfiguration(value: unknown): CapabilityDeploymentConfiguration {
  const field = "configuration.capabilityDeployment";
  const input = record(value, field);
  rejectUnknown(input, ["snapshotPath", "sha256"], field);
  return Object.freeze({
    snapshotPath: absolutePath(input["snapshotPath"], `${field}.snapshotPath`),
    sha256: sha256Reference(input["sha256"], `${field}.sha256`),
  });
}

function hexDigest(value: unknown, field: string): string {
  const candidate = string(value, field);
  if (!/^[a-f0-9]{64}$/.test(candidate) || /^0{64}$/.test(candidate)) {
    throw invalid(field, "must be a lowercase 64-character hex digest");
  }
  return candidate;
}

function parseTaskEnvironmentImage(
  value: unknown,
  field: string,
): TaskEnvironmentImageConfiguration {
  const input = record(value, field);
  rejectUnknown(input, ["reference", "digest", "pin"], field);
  const pin = input["pin"];
  if (pin !== "registry-digest" && pin !== "image-id") {
    throw invalid(`${field}.pin`, "must be registry-digest or image-id");
  }
  return Object.freeze({
    reference: safeReference(input["reference"], `${field}.reference`),
    digest: hexDigest(input["digest"], `${field}.digest`),
    pin,
  });
}

function parseTaskEnvironmentConfiguration(value: unknown): TaskEnvironmentConfiguration {
  const field = "configuration.taskEnvironments";
  const input = record(value, field);
  rejectUnknown(
    input,
    ["backendRef", "dockerExecutable", "dockerHost", "image", "egressImage"],
    field,
  );
  const backendRef = safeReference(input["backendRef"], `${field}.backendRef`);
  if (backendRef === "srt") throw invalid(`${field}.backendRef`, "must not be the SRT backend");
  return Object.freeze({
    backendRef,
    dockerExecutable: absolutePath(input["dockerExecutable"], `${field}.dockerExecutable`),
    dockerHost:
      input["dockerHost"] === null || input["dockerHost"] === undefined
        ? null
        : safeReference(input["dockerHost"], `${field}.dockerHost`),
    image: parseTaskEnvironmentImage(input["image"], `${field}.image`),
    egressImage: parseTaskEnvironmentImage(input["egressImage"], `${field}.egressImage`),
  });
}

function stringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) throw invalid(field, "must be an array");
  const result = value.map((entry, index) => safeReference(entry, `${field}[${index}]`));
  if (new Set(result).size !== result.length) throw invalid(field, "must not contain duplicates");
  return Object.freeze(result);
}

function providerRouting(value: unknown, field: string): ModelProviderRouting {
  const input = record(value, field);
  rejectUnknown(input, ["order", "sort"], field);
  if (!Array.isArray(input["order"]) || input["order"].length === 0)
    throw invalid(`${field}.order`, "must be a non-empty array");
  const order = input["order"].map((entry, index) =>
    safeReference(entry, `${field}.order[${index}]`),
  );
  if (new Set(order).size !== order.length)
    throw invalid(`${field}.order`, "must not contain duplicates");
  if (input["sort"] !== "cost") throw invalid(`${field}.sort`, "must be cost");
  return Object.freeze({ order: Object.freeze(order), sort: "cost" });
}

function modelCost(value: unknown, field: string): ModelCostDescriptor {
  const input = record(value, field);
  rejectUnknown(input, ["input", "output", "cacheRead", "cacheWrite"], field);
  return Object.freeze({
    input: nonNegativeNumber(input["input"], `${field}.input`),
    output: nonNegativeNumber(input["output"], `${field}.output`),
    cacheRead: nonNegativeNumber(input["cacheRead"], `${field}.cacheRead`),
    cacheWrite: nonNegativeNumber(input["cacheWrite"], `${field}.cacheWrite`),
  });
}

function inputModalities(value: unknown, field: string): readonly ("text" | "image")[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalid(field, "must be a non-empty array");
  }
  const result = value.map((entry, index) => {
    if (entry !== "text" && entry !== "image") {
      throw invalid(`${field}[${index}]`, "must be text or image");
    }
    return entry;
  });
  if (!result.includes("text")) throw invalid(field, "must include text");
  if (new Set(result).size !== result.length) throw invalid(field, "must not contain duplicates");
  return Object.freeze(result);
}

function parseModel(value: unknown, index: number): ConfiguredModelDescriptor {
  const field = `modelDescriptors[${index}]`;
  const input = record(value, field);
  const role = string(input["role"], `${field}.role`);
  if (!(["primary", "specialist", "embedding"] as const).includes(role as never)) {
    throw invalid(`${field}.role`, "is not a supported role");
  }
  const generation = role !== "embedding";
  const declaredApi = generation ? input["api"] : undefined;
  rejectUnknown(
    input,
    [
      "ref",
      "role",
      "provider",
      "model",
      "version",
      "disclosure",
      "secretRef",
      "capabilities",
      "cost",
      ...(generation
        ? declaredApi === "typesafe-systemone"
          ? ["priority", "name", "api", "modelVersion"]
          : [
              "priority",
              "name",
              "api",
              "reasoning",
              "reasoningRequired",
              "input",
              "contextWindow",
              "maxTokens",
              "providerRouting",
              "baseUrl",
            ]
        : ["dimensions", "artifactSha256"]),
    ],
    field,
  );
  const disclosure = string(input["disclosure"], `${field}.disclosure`);
  if (
    !(["local_only", "trusted_remote", "external_remote"] as const).includes(disclosure as never)
  ) {
    throw invalid(`${field}.disclosure`, "is not a supported disclosure boundary");
  }
  const capabilities = stringArray(input["capabilities"], `${field}.capabilities`);
  if (generation && !capabilities.includes("text")) {
    throw invalid(`${field}.capabilities`, "generation models must include text");
  }
  if (!generation && !capabilities.includes("embedding")) {
    throw invalid(`${field}.capabilities`, "embedding models must include embedding");
  }
  const base = {
    ref: safeReference(input["ref"], `${field}.ref`),
    provider: safeReference(input["provider"], `${field}.provider`),
    model: safeReference(input["model"], `${field}.model`),
    version: safeReference(input["version"], `${field}.version`),
    disclosure: disclosure as ConfiguredModelDescriptor["disclosure"],
    secretRef:
      input["secretRef"] === null ? null : safeReference(input["secretRef"], `${field}.secretRef`),
    capabilities,
    cost: modelCost(input["cost"], `${field}.cost`),
  };
  if (!generation) {
    const descriptor: ConfiguredEmbeddingModelDescriptor = {
      ...base,
      role: "embedding",
      dimensions: integer(input["dimensions"], `${field}.dimensions`, 1, 65_536),
      ...(input["artifactSha256"] === undefined
        ? {}
        : { artifactSha256: sha256Digest(input["artifactSha256"], `${field}.artifactSha256`) }),
    };
    const profiled =
      descriptor.provider === LOCAL_ONNX_EMBEDDING_PROVIDER ||
      descriptor.provider === GATEWAY_EMBEDDING_PROVIDER;
    const profile = profiled ? findEmbeddingProfile(descriptor.provider, descriptor.model) : null;
    if (profiled && !profile) throw invalid(`${field}.model`, "is not a known embedding profile");
    if (profile && !profile.dimensions.includes(descriptor.dimensions))
      throw invalid(`${field}.dimensions`, `must be one of ${profile.dimensions.join(", ")}`);
    if (descriptor.provider === LOCAL_ONNX_EMBEDDING_PROVIDER) {
      if (descriptor.disclosure !== "local_only")
        throw invalid(`${field}.disclosure`, "must be local_only for local-onnx");
      if (descriptor.secretRef !== null)
        throw invalid(`${field}.secretRef`, "must be null for local-onnx");
      if (Object.values(descriptor.cost).some((value) => value !== 0))
        throw invalid(`${field}.cost`, "must be zero for local-onnx");
      if (descriptor.artifactSha256 === undefined)
        throw invalid(`${field}.artifactSha256`, "is required for local-onnx");
    } else if (descriptor.artifactSha256 !== undefined)
      throw invalid(`${field}.artifactSha256`, "is only supported for local-onnx");
    if (descriptor.provider === GATEWAY_EMBEDDING_PROVIDER && descriptor.secretRef === null)
      throw invalid(`${field}.secretRef`, "is required for AI Gateway");
    return Object.freeze(descriptor);
  }
  const api = string(input["api"], `${field}.api`);
  if (api !== "openai-completions" && api !== "typesafe-systemone")
    throw invalid(`${field}.api`, "is unsupported");
  if (api === "typesafe-systemone") {
    const descriptor: ConfiguredModelDescriptor = {
      ...base,
      role: "specialist",
      priority: integer(input["priority"], `${field}.priority`, 1, 10_000),
      name: string(input["name"], `${field}.name`),
      api: "typesafe-systemone",
      ...(input["modelVersion"] === undefined
        ? {}
        : { modelVersion: safeReference(input["modelVersion"], `${field}.modelVersion`) }),
    };
    if (descriptor.cost.output !== 0)
      throw invalid(`${field}.cost.output`, "must be zero for the decision endpoint");
    if (role !== "specialist")
      throw invalid(`${field}.role`, "TypeSafe requires the specialist role");
    return Object.freeze(descriptor);
  }
  if (role === "specialist")
    throw invalid(`${field}.role`, "specialist requires the TypeSafe decision API");
  const descriptor: ConfiguredCompletionsGenerationModelDescriptor = {
    ...base,
    role: "primary",
    priority: integer(input["priority"], `${field}.priority`, 1, 10_000),
    name: string(input["name"], `${field}.name`),
    api: "openai-completions",
    reasoning: boolean(input["reasoning"], `${field}.reasoning`),
    ...(input["reasoningRequired"] === undefined
      ? {}
      : { reasoningRequired: boolean(input["reasoningRequired"], `${field}.reasoningRequired`) }),
    input: inputModalities(input["input"], `${field}.input`),
    contextWindow: integer(
      input["contextWindow"],
      `${field}.contextWindow`,
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    maxTokens: integer(input["maxTokens"], `${field}.maxTokens`, 1, 32768),
    ...(input["providerRouting"] === undefined
      ? {}
      : { providerRouting: providerRouting(input["providerRouting"], `${field}.providerRouting`) }),
    ...(input["baseUrl"] === undefined
      ? {}
      : { baseUrl: loopbackHttpUrl(input["baseUrl"], `${field}.baseUrl`) }),
  };
  if (descriptor.reasoningRequired && !descriptor.reasoning) {
    throw invalid(`${field}.reasoningRequired`, "requires a reasoning-capable model");
  }
  if (descriptor.provider === "vercel-ai-gateway") {
    if (descriptor.model !== "deepseek/deepseek-v4.1-flash")
      throw invalid(`${field}.model`, "must be deepseek/deepseek-v4.1-flash");
    if (descriptor.secretRef === null)
      throw invalid(`${field}.secretRef`, "is required for AI Gateway");
    if (descriptor.providerRouting === undefined)
      throw invalid(`${field}.providerRouting`, "is required for AI Gateway");
    if (descriptor.baseUrl !== undefined)
      throw invalid(`${field}.baseUrl`, "is not supported for AI Gateway");
  } else if (descriptor.provider === "magpie") {
    if (descriptor.role !== "primary")
      throw invalid(`${field}.role`, "Magpie requires the primary role");
    if (descriptor.baseUrl === undefined)
      throw invalid(`${field}.baseUrl`, "is required for Magpie");
    if (descriptor.secretRef === null)
      throw invalid(`${field}.secretRef`, "is required for Magpie");
    if (descriptor.providerRouting !== undefined)
      throw invalid(`${field}.providerRouting`, "is not supported for Magpie");
  } else if (descriptor.baseUrl !== undefined) {
    throw invalid(`${field}.baseUrl`, "is only supported for Magpie");
  }
  return Object.freeze(descriptor);
}

export const SPEECH_FIRST_AUDIO_TIMEOUT_RANGE = Object.freeze({ minimum: 200, maximum: 10_000 });
export const SPEECH_MAXIMUM_CHARACTERS_RANGE = Object.freeze({ minimum: 1, maximum: 600 });

function parseSpeechConfiguration(value: unknown): SpeechConfiguration {
  const field = "configuration.speech";
  const input = record(value, field);
  rejectUnknown(
    input,
    [
      "adapter",
      "magpieModelRef",
      "provider",
      "model",
      "voice",
      "languageType",
      "firstAudioTimeoutMs",
      "maximumCharacters",
    ],
    field,
  );
  const adapter = string(input["adapter"], `${field}.adapter`);
  if (!(SPEECH_ADAPTERS as readonly string[]).includes(adapter))
    throw invalid(`${field}.adapter`, "is not a supported speech adapter");
  const provider = string(input["provider"], `${field}.provider`);
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(provider))
    throw invalid(`${field}.provider`, "must be a Magpie provider id");
  const languageType = string(input["languageType"], `${field}.languageType`);
  if (!/^[A-Za-z]{2,32}$/.test(languageType))
    throw invalid(`${field}.languageType`, "must be a language name");
  return Object.freeze({
    adapter: adapter as SpeechAdapter,
    magpieModelRef: safeReference(input["magpieModelRef"], `${field}.magpieModelRef`),
    provider,
    model: safeReference(input["model"], `${field}.model`),
    voice: safeReference(input["voice"], `${field}.voice`),
    languageType,
    firstAudioTimeoutMs: integer(
      input["firstAudioTimeoutMs"],
      `${field}.firstAudioTimeoutMs`,
      SPEECH_FIRST_AUDIO_TIMEOUT_RANGE.minimum,
      SPEECH_FIRST_AUDIO_TIMEOUT_RANGE.maximum,
    ),
    maximumCharacters: integer(
      input["maximumCharacters"],
      `${field}.maximumCharacters`,
      SPEECH_MAXIMUM_CHARACTERS_RANGE.minimum,
      SPEECH_MAXIMUM_CHARACTERS_RANGE.maximum,
    ),
  });
}

function parseNumberMap(value: unknown, field: string): Readonly<Record<string, number>> {
  const input = record(value, field);
  const result: Record<string, number> = {};
  for (const [key, entry] of Object.entries(input)) {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(key)) throw invalid(`${field}.${key}`, "has unsafe key");
    result[key] = integer(entry, `${field}.${key}`, 0, 10_000);
  }
  return Object.freeze(result);
}

function loopbackHttpUrl(value: unknown, field: string): string {
  const candidate = string(value, field);
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw invalid(field, "must be a loopback HTTP URL");
  }
  if (
    parsed.protocol !== "http:" ||
    !["127.0.0.1", "[::1]", "localhost"].includes(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw invalid(field, "must be a loopback HTTP URL");
  }
  return candidate;
}

function httpsOrigin(value: unknown, field: string): string {
  const candidate = string(value, field);
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw invalid(field, "must be an absolute HTTPS origin");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.origin !== candidate ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw invalid(field, "must be an absolute HTTPS origin");
  }
  return candidate;
}

function httpsFixedUrl(value: unknown, field: string, pathname: string): string {
  const candidate = string(value, field);
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw invalid(field, "must be an absolute HTTPS URL");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== pathname ||
    parsed.href !== candidate
  ) {
    throw invalid(field, "must be the fixed HTTPS endpoint");
  }
  return candidate;
}

function timestamp(value: unknown, field: string): string {
  const candidate = string(value, field);
  if (!Number.isFinite(Date.parse(candidate))) throw invalid(field, "must be a valid timestamp");
  return candidate;
}

function parseHttpConfiguration(value: unknown): HttpConfiguration {
  const input = record(value, "configuration.http");
  rejectUnknown(
    input,
    [
      "listenHost",
      "listenPort",
      "sessionCookieName",
      "maximumBodyBytes",
      "maximumStaticAssetBytes",
      "heartbeatMilliseconds",
      "previewOrigin",
    ],
    "configuration.http",
  );
  const listenHost = string(input["listenHost"], "configuration.http.listenHost");
  if (listenHost !== "127.0.0.1" && listenHost !== "::1") {
    throw invalid("configuration.http.listenHost", "must be a loopback address");
  }
  const sessionCookieName =
    input["sessionCookieName"] === undefined
      ? undefined
      : string(input["sessionCookieName"], "configuration.http.sessionCookieName");
  if (sessionCookieName !== undefined && !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(sessionCookieName)) {
    throw invalid("configuration.http.sessionCookieName", "must be a safe HTTP cookie name");
  }
  const previewOrigin =
    input["previewOrigin"] === undefined
      ? undefined
      : string(input["previewOrigin"], "configuration.http.previewOrigin");
  if (previewOrigin !== undefined) {
    let preview: URL;
    try {
      preview = new URL(previewOrigin);
    } catch {
      throw invalid("configuration.http.previewOrigin", "must be an absolute URL origin");
    }
    if (
      preview.origin !== previewOrigin ||
      preview.protocol !== "https:" ||
      preview.username ||
      preview.password
    ) {
      throw invalid("configuration.http.previewOrigin", "must be an https origin");
    }
  }
  return Object.freeze({
    listenHost,
    listenPort: integer(input["listenPort"], "configuration.http.listenPort", 0, 65_535),
    ...(sessionCookieName === undefined ? {} : { sessionCookieName }),
    maximumBodyBytes: integer(
      input["maximumBodyBytes"],
      "configuration.http.maximumBodyBytes",
      1,
      16 * 1024 * 1024,
    ),
    ...(input["maximumStaticAssetBytes"] === undefined
      ? {}
      : {
          maximumStaticAssetBytes: integer(
            input["maximumStaticAssetBytes"],
            "configuration.http.maximumStaticAssetBytes",
            1,
            64 * 1024 * 1024,
          ),
        }),
    heartbeatMilliseconds: integer(
      input["heartbeatMilliseconds"],
      "configuration.http.heartbeatMilliseconds",
      10,
      300_000,
    ),
    ...(previewOrigin === undefined ? {} : { previewOrigin }),
  });
}

function parseRecentAuthenticationConfiguration(value: unknown): RecentAuthenticationConfiguration {
  const input = record(value, "configuration.identity.recentAuthentication");
  rejectUnknown(
    input,
    ["maximumAgeMilliseconds", "clockSkewMilliseconds"],
    "configuration.identity.recentAuthentication",
  );
  return Object.freeze({
    maximumAgeMilliseconds: integer(
      input["maximumAgeMilliseconds"],
      "configuration.identity.recentAuthentication.maximumAgeMilliseconds",
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    clockSkewMilliseconds: integer(
      input["clockSkewMilliseconds"],
      "configuration.identity.recentAuthentication.clockSkewMilliseconds",
      0,
      Number.MAX_SAFE_INTEGER,
    ),
  });
}

function parseIdentityBootstrapConfiguration(value: unknown): IdentityBootstrapConfiguration {
  const input = record(value, "configuration.identity.bootstrap");
  rejectUnknown(
    input,
    ["enabled", "expiresAt", "tokenSecretRef"],
    "configuration.identity.bootstrap",
  );
  const enabled = boolean(input["enabled"], "configuration.identity.bootstrap.enabled");
  const tokenSecretRefValue = input["tokenSecretRef"];
  const tokenSecretRef =
    tokenSecretRefValue === null
      ? null
      : safeReference(tokenSecretRefValue, "configuration.identity.bootstrap.tokenSecretRef");
  if (enabled && tokenSecretRef === null) {
    throw invalid(
      "configuration.identity.bootstrap.tokenSecretRef",
      "is required when bootstrap is enabled",
    );
  }
  return Object.freeze({
    enabled,
    expiresAt: timestamp(input["expiresAt"], "configuration.identity.bootstrap.expiresAt"),
    tokenSecretRef,
  });
}

function parseIdentityCsrfConfiguration(value: unknown): IdentityCsrfConfiguration {
  const input = record(value, "configuration.identity.csrf");
  rejectUnknown(input, ["keySecretRef", "ttlMilliseconds"], "configuration.identity.csrf");
  return Object.freeze({
    keySecretRef: safeReference(input["keySecretRef"], "configuration.identity.csrf.keySecretRef"),
    ttlMilliseconds: integer(
      input["ttlMilliseconds"],
      "configuration.identity.csrf.ttlMilliseconds",
      60_000,
      24 * 60 * 60_000,
    ),
  });
}

function parseIdentityConfiguration(value: unknown): IdentityConfiguration {
  const input = record(value, "configuration.identity");
  if (input["kind"] === "built-in") {
    rejectUnknown(
      input,
      [
        "kind",
        "sessionIdleMilliseconds",
        "sessionAbsoluteMilliseconds",
        "recentAuthentication",
        "csrf",
      ],
      "configuration.identity",
    );
    const recentAuthentication = parseRecentAuthenticationConfiguration(
      input["recentAuthentication"],
    );
    const webLoginKeys = ["sessionIdleMilliseconds", "sessionAbsoluteMilliseconds", "csrf"];
    const presentWebLoginKeys = webLoginKeys.filter((key) => input[key] !== undefined);
    if (presentWebLoginKeys.length === 0)
      return Object.freeze({ kind: "built-in", recentAuthentication });
    if (presentWebLoginKeys.length !== webLoginKeys.length)
      throw invalid(
        "configuration.identity",
        "must name the session lengths and csrf together or leave all of them out",
      );
    const idle = integer(
      input["sessionIdleMilliseconds"],
      "configuration.identity.sessionIdleMilliseconds",
      60000,
      604800000,
    );
    const absolute = integer(
      input["sessionAbsoluteMilliseconds"],
      "configuration.identity.sessionAbsoluteMilliseconds",
      idle,
      2592000000,
    );
    return Object.freeze({
      kind: "built-in",
      sessionIdleMilliseconds: idle,
      sessionAbsoluteMilliseconds: absolute,
      recentAuthentication,
      csrf: parseIdentityCsrfConfiguration(input["csrf"]),
    });
  }
  if (input["kind"] !== undefined && input["kind"] !== "cloudflare-access") {
    throw invalid("configuration.identity.kind", "must select an installed authentication method");
  }
  rejectUnknown(
    input,
    [
      "kind",
      "issuer",
      "audience",
      "jwksUrl",
      "jwksCacheMilliseconds",
      "jwksTimeoutMilliseconds",
      "jwksMaximumBodyBytes",
      "clockToleranceSeconds",
      "identityLookupTimeoutMilliseconds",
      "identityLookupMaximumBodyBytes",
      "recentAuthentication",
      "bootstrap",
      "csrf",
    ],
    "configuration.identity",
  );
  const issuer = httpsOrigin(input["issuer"], "configuration.identity.issuer");
  const jwksUrl = httpsFixedUrl(
    input["jwksUrl"],
    "configuration.identity.jwksUrl",
    "/cdn-cgi/access/certs",
  );
  const expectedJwksUrl = new URL("/cdn-cgi/access/certs", issuer).href;
  if (jwksUrl !== expectedJwksUrl) {
    throw invalid("configuration.identity.jwksUrl", "must be the fixed issuer JWKS endpoint");
  }
  return Object.freeze({
    ...(input["kind"] === "cloudflare-access" ? { kind: "cloudflare-access" as const } : {}),
    issuer,
    audience: safeReference(input["audience"], "configuration.identity.audience"),
    jwksUrl,
    jwksCacheMilliseconds: integer(
      input["jwksCacheMilliseconds"],
      "configuration.identity.jwksCacheMilliseconds",
      1_000,
      3_600_000,
    ),
    jwksTimeoutMilliseconds: integer(
      input["jwksTimeoutMilliseconds"],
      "configuration.identity.jwksTimeoutMilliseconds",
      1,
      10_000,
    ),
    jwksMaximumBodyBytes: integer(
      input["jwksMaximumBodyBytes"],
      "configuration.identity.jwksMaximumBodyBytes",
      1,
      1024 * 1024,
    ),
    clockToleranceSeconds: integer(
      input["clockToleranceSeconds"],
      "configuration.identity.clockToleranceSeconds",
      0,
      120,
    ),
    identityLookupTimeoutMilliseconds: integer(
      input["identityLookupTimeoutMilliseconds"],
      "configuration.identity.identityLookupTimeoutMilliseconds",
      1,
      10_000,
    ),
    identityLookupMaximumBodyBytes: integer(
      input["identityLookupMaximumBodyBytes"],
      "configuration.identity.identityLookupMaximumBodyBytes",
      1,
      1024 * 1024,
    ),
    recentAuthentication: parseRecentAuthenticationConfiguration(input["recentAuthentication"]),
    bootstrap: parseIdentityBootstrapConfiguration(input["bootstrap"]),
    csrf: parseIdentityCsrfConfiguration(input["csrf"]),
  });
}

function assertIdentitySecretReference(
  secretReferences: readonly {
    readonly ref: string;
    readonly version: string;
    readonly purpose: string;
  }[],
  ref: string | null,
  purpose: string,
  field: string,
): void {
  if (ref === null) return;
  const matches = secretReferences.filter((entry) => entry.ref === ref);
  if (matches.length !== 1 || matches[0]?.purpose !== purpose) {
    throw invalid(field, `must reference exactly one ${purpose} secret`);
  }
}

function parseFileReadRoute(value: unknown): NonNullable<RunPolicyConfiguration["fileRead"]> {
  const field = "configuration.runPolicy.fileRead";
  const input = record(value, field);
  rejectUnknown(
    input,
    ["hostId", "workerInstanceId", "grantId", "capabilityRef", "capabilityVersion", "maximumBytes"],
    field,
  );
  return Object.freeze({
    hostId: safeReference(input["hostId"], `${field}.hostId`),
    workerInstanceId: safeReference(input["workerInstanceId"], `${field}.workerInstanceId`),
    grantId: safeReference(input["grantId"], `${field}.grantId`),
    capabilityRef: safeReference(input["capabilityRef"], `${field}.capabilityRef`),
    capabilityVersion: safeReference(input["capabilityVersion"], `${field}.capabilityVersion`),
    maximumBytes: integer(input["maximumBytes"], `${field}.maximumBytes`, 1, 48 * 1024),
  });
}

function parseWebProviders(value: unknown, field: string): readonly WebProviderId[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > WEB_PROVIDER_IDS.length ||
    new Set(value).size !== value.length ||
    !value.every(isWebProviderId)
  )
    throw invalid(field, "must list distinct registered web providers in fallback order");
  return Object.freeze([...value]);
}

function parseWebProviderSecrets(
  value: unknown,
  providers: readonly WebProviderId[] | undefined,
  field: string,
): Readonly<Partial<Record<WebProviderId, string>>> | undefined {
  const needed = (providers ?? []).filter((id) => WEB_PROVIDERS[id].requiresSecret);
  if (value === undefined) {
    if (needed.length) throw invalid(field, `must name the secret for ${needed.join(", ")}`);
    return undefined;
  }
  const input = record(value, field);
  rejectUnknown(input, needed, field);
  if (needed.some((id) => input[id] === undefined))
    throw invalid(field, `must name the secret for ${needed.join(", ")}`);
  return Object.freeze(
    Object.fromEntries(needed.map((id) => [id, safeReference(input[id], `${field}.${id}`)])),
  );
}

export const WEB_PROVIDER_SECRET_PURPOSE = "web-provider";

function assertWebProviderSecretReferences(
  runPolicy: RunPolicyConfiguration | undefined,
  secretReferences: readonly {
    readonly ref: string;
    readonly version: string;
    readonly purpose: string;
  }[],
): void {
  for (const [name, route] of [
    ["publicSearch", runPolicy?.publicSearch],
    ["publicFetch", runPolicy?.publicFetch],
  ] as const)
    for (const [id, ref] of Object.entries(route?.providerSecrets ?? {}))
      assertIdentitySecretReference(
        secretReferences,
        ref ?? null,
        WEB_PROVIDER_SECRET_PURPOSE,
        `configuration.runPolicy.${name}.providerSecrets.${id}`,
      );
}

function parsePrivateTempWebRoute(
  input: Record<string, unknown>,
  field: string,
  maximumBytes: number,
) {
  rejectUnknown(
    input,
    [
      "scopeSource",
      "hostId",
      "workerInstanceId",
      "capabilityRef",
      "capabilityVersion",
      "maximumBytes",
      "providers",
      "providerSecrets",
    ],
    field,
  );
  if (input["scopeSource"] !== "private_temp") throw invalid(field, "requires private_temp scope");
  const providers = parseWebProviders(input["providers"], `${field}.providers`);
  const providerSecrets = parseWebProviderSecrets(
    input["providerSecrets"],
    providers,
    `${field}.providerSecrets`,
  );
  return Object.freeze({
    scopeSource: "private_temp" as const,
    hostId: safeReference(input["hostId"], `${field}.hostId`),
    workerInstanceId: safeReference(input["workerInstanceId"], `${field}.workerInstanceId`),
    capabilityRef: safeReference(input["capabilityRef"], `${field}.capabilityRef`),
    capabilityVersion: safeReference(input["capabilityVersion"], `${field}.capabilityVersion`),
    maximumBytes: integer(input["maximumBytes"], `${field}.maximumBytes`, 1, maximumBytes),
    ...(providers === undefined ? {} : { providers }),
    ...(providerSecrets === undefined ? {} : { providerSecrets }),
  });
}

function parsePublicSearchRoute(
  value: unknown,
): NonNullable<RunPolicyConfiguration["publicSearch"]> {
  const field = "configuration.runPolicy.publicSearch";
  const input = record(value, field);
  if (input["scopeSource"] === undefined) {
    const { providers, providerSecrets, ...route } = input;
    const parsed = parseFileReadRoute(route);
    const chain = parseWebProviders(providers, `${field}.providers`);
    const secrets = parseWebProviderSecrets(providerSecrets, chain, `${field}.providerSecrets`);
    return Object.freeze({
      ...parsed,
      ...(chain === undefined ? {} : { providers: chain }),
      ...(secrets === undefined ? {} : { providerSecrets: secrets }),
    });
  }
  return parsePrivateTempWebRoute(input, field, 48 * 1024);
}

function parsePublicFetchRoute(value: unknown): NonNullable<RunPolicyConfiguration["publicFetch"]> {
  const field = "configuration.runPolicy.publicFetch";
  return parsePrivateTempWebRoute(record(value, field), field, WEB_FETCH_MAXIMUM_BYTES);
}

function parseCodingRoute(value: unknown): NonNullable<RunPolicyConfiguration["coding"]> {
  const input = record(value, "configuration.runPolicy.coding");
  const { enabledTools, approval, ...route } = input;
  if (
    !Array.isArray(enabledTools) ||
    enabledTools.length === 0 ||
    new Set(enabledTools).size !== enabledTools.length ||
    enabledTools.some(
      (tool) => !["read", "write", "edit", "bash", "find", "grep", "ls"].includes(tool),
    )
  )
    throw invalid(
      "configuration.runPolicy.coding.enabledTools",
      "must select distinct installed Pi tools",
    );
  if (approval !== undefined && approval !== "workspace_auto" && approval !== "ask")
    throw invalid("configuration.runPolicy.coding.approval", "must be workspace_auto or ask");
  return {
    ...parseFileReadRoute(route),
    enabledTools: enabledTools as NonNullable<RunPolicyConfiguration["coding"]>["enabledTools"],
    approval: approval === undefined ? "workspace_auto" : approval,
  };
}

function parseAutomaticReview(
  value: unknown,
): NonNullable<RunPolicyConfiguration["automaticReview"]> {
  const field = "configuration.runPolicy.automaticReview";
  const input = record(value, field);
  rejectUnknown(
    input,
    [
      "delegationKey",
      "configurationVersion",
      "modelRef",
      "maximumWaitMs",
      "maxOutputBytes",
      "confidenceThreshold",
    ],
    field,
  );
  return Object.freeze({
    delegationKey: safeReference(input["delegationKey"], `${field}.delegationKey`),
    configurationVersion: safeReference(
      input["configurationVersion"],
      `${field}.configurationVersion`,
    ),
    modelRef: safeReference(input["modelRef"], `${field}.modelRef`),
    maximumWaitMs: integer(input["maximumWaitMs"], `${field}.maximumWaitMs`, 1, 300_000),
    maxOutputBytes: integer(input["maxOutputBytes"], `${field}.maxOutputBytes`, 1, 1_048_576),
    ...(input["confidenceThreshold"] === undefined
      ? {}
      : {
          confidenceThreshold: unitInterval(
            input["confidenceThreshold"],
            `${field}.confidenceThreshold`,
          ),
        }),
  });
}

export const WEB_PUSH_SECRET_PURPOSE = "web-push";
export const APPLE_PUSH_SECRET_PURPOSE = "apple-push";
export const GOOGLE_OAUTH_CLIENT_SECRET_PURPOSE = "google-oauth-client";
export const APP_CONNECTION_CLIENT_SECRET_PURPOSE = "app-connection-client";

function parseAppConnections(
  value: unknown,
): NonNullable<RunPolicyConfiguration["appConnections"]> {
  const field = "configuration.runPolicy.appConnections";
  if (!Array.isArray(value) || value.length > 32)
    throw invalid(field, "must be a list of at most 32 apps");
  const names = new Set<string>();
  return Object.freeze(
    value.map((entry, index) => {
      const at = `${field}[${index}]`;
      const item = record(entry, at);
      rejectUnknown(
        item,
        ["name", "title", "serverUrl", "clientId", "clientSecretRef", "trustsReadOnlyLabels"],
        at,
      );
      const name = string(item["name"], `${at}.name`);
      if (!/^[a-z][a-z0-9_]{0,63}$/u.test(name) || names.has(name))
        throw invalid(`${at}.name`, "must be a unique lowercase name");
      names.add(name);
      const title = string(item["title"], `${at}.title`);
      if (title.length > 64) throw invalid(`${at}.title`, "must be at most 64 characters");
      const serverUrl = string(item["serverUrl"], `${at}.serverUrl`);
      let parsed: URL;
      try {
        parsed = new URL(serverUrl);
      } catch {
        throw invalid(`${at}.serverUrl`, "must be an https URL");
      }
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash)
        throw invalid(`${at}.serverUrl`, "must be an https URL");
      const clientId =
        item["clientId"] === undefined ? undefined : string(item["clientId"], `${at}.clientId`);
      if (
        clientId !== undefined &&
        (clientId.length > 256 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(clientId))
      )
        throw invalid(`${at}.clientId`, "must be an OAuth client id");
      if (item["clientSecretRef"] !== undefined && clientId === undefined)
        throw invalid(`${at}.clientSecretRef`, "needs a clientId");
      return Object.freeze({
        name,
        title,
        serverUrl: parsed.href,
        ...(clientId === undefined ? {} : { clientId }),
        ...(item["clientSecretRef"] === undefined
          ? {}
          : { clientSecretRef: safeReference(item["clientSecretRef"], `${at}.clientSecretRef`) }),
        trustsReadOnlyLabels: boolean(item["trustsReadOnlyLabels"], `${at}.trustsReadOnlyLabels`),
      });
    }),
  );
}

function parseProactive(value: unknown): NonNullable<RunPolicyConfiguration["proactive"]> {
  const field = "configuration.runPolicy.proactive";
  const input = record(value, field);
  rejectUnknown(
    input,
    [
      "modelRef",
      "gmail",
      "intervalMs",
      "perCheckMs",
      "dailyCostMicros",
      "ruleReplayDays",
      "ruleReplayMailsPerOutcome",
      "reviewBudgetSeconds",
      "reviewSecondsPerItem",
      "reviewSilentSharePermille",
      "reviewPrereview",
      "reviewMemoryUnusedDays",
    ],
    field,
  );
  const gmail = record(input["gmail"], `${field}.gmail`);
  rejectUnknown(gmail, ["clientId", "clientSecretRef"], `${field}.gmail`);
  const clientId = string(gmail["clientId"], `${field}.gmail.clientId`);
  if (clientId.length > 256 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(clientId))
    throw invalid(`${field}.gmail.clientId`, "must be a Google OAuth client id");
  const optional = (key: string, fallback: number, minimum: number, maximum: number) =>
    input[key] === undefined ? fallback : integer(input[key], `${field}.${key}`, minimum, maximum);
  const dailyCostMicros = optional("dailyCostMicros", 1_000_000, 1, 100_000_000);
  return Object.freeze({
    modelRef: safeReference(input["modelRef"], `${field}.modelRef`),
    gmail: Object.freeze({
      clientId,
      clientSecretRef: safeReference(gmail["clientSecretRef"], `${field}.gmail.clientSecretRef`),
    }),
    reviewBudgetSeconds: optional("reviewBudgetSeconds", 120, 10, 3_600),
    reviewSecondsPerItem: optional("reviewSecondsPerItem", 5, 1, 60),
    reviewSilentSharePermille: optional("reviewSilentSharePermille", 500, 0, 1_000),
    reviewPrereview: parseReviewPrereview(input["reviewPrereview"], `${field}.reviewPrereview`),
    reviewMemoryUnusedDays: optional("reviewMemoryUnusedDays", 90, 7, 3_650),
    intervalMs: optional("intervalMs", 900_000, 60_000, 86_400_000),
    perCheckMs: optional("perCheckMs", 180_000, 10_000, 900_000),
    dailyCostMicros,
    ruleReplayDays: optional("ruleReplayDays", 30, 1, 365),
    ruleReplayMailsPerOutcome: optional("ruleReplayMailsPerOutcome", 300, 10, 5_000),
  });
}

function parseReviewPrereview(
  value: unknown,
  field: string,
): ProactiveConfiguration["reviewPrereview"] {
  const input = value === undefined ? {} : record(value, field);
  rejectUnknown(
    input,
    [
      "enabled",
      "dailyLimit",
      "dailyCostMicros",
      "perRun",
      "requestTimeoutMs",
      "historyDays",
      "historyMinimum",
      "reduction",
    ],
    field,
  );
  const reductionField = `${field}.reduction`;
  const reduction =
    input["reduction"] === undefined ? {} : record(input["reduction"], reductionField);
  rejectUnknown(
    reduction,
    ["enabled", "hiddenAgreementPermille", "confidencePermille", "auditPermille", "windowDays"],
    reductionField,
  );
  const number = (
    source: JsonRecord,
    at: string,
    key: string,
    fallback: number,
    minimum: number,
    maximum: number,
  ) =>
    source[key] === undefined ? fallback : integer(source[key], `${at}.${key}`, minimum, maximum);
  const flag = (source: JsonRecord, at: string, key: string, fallback: boolean) =>
    source[key] === undefined ? fallback : boolean(source[key], `${at}.${key}`);
  const defaults = DEFAULT_REVIEW_PREREVIEW;
  const off = defaults.reduction;
  return Object.freeze({
    enabled: flag(input, field, "enabled", defaults.enabled),
    dailyLimit: number(input, field, "dailyLimit", defaults.dailyLimit, 1, 500),
    dailyCostMicros: number(
      input,
      field,
      "dailyCostMicros",
      defaults.dailyCostMicros,
      1,
      10_000_000,
    ),
    perRun: number(input, field, "perRun", defaults.perRun, 1, 50),
    requestTimeoutMs: number(
      input,
      field,
      "requestTimeoutMs",
      defaults.requestTimeoutMs,
      5_000,
      300_000,
    ),
    historyDays: number(input, field, "historyDays", defaults.historyDays, 1, 366),
    historyMinimum: number(input, field, "historyMinimum", defaults.historyMinimum, 1, 100_000),
    reduction: Object.freeze({
      enabled: flag(reduction, reductionField, "enabled", off.enabled),
      hiddenAgreementPermille: number(
        reduction,
        reductionField,
        "hiddenAgreementPermille",
        off.hiddenAgreementPermille,
        500,
        999,
      ),
      confidencePermille: number(
        reduction,
        reductionField,
        "confidencePermille",
        off.confidencePermille,
        0,
        1_000,
      ),
      auditPermille: number(
        reduction,
        reductionField,
        "auditPermille",
        off.auditPermille,
        1,
        1_000,
      ),
      windowDays: number(reduction, reductionField, "windowDays", off.windowDays, 1, 366),
    }),
  });
}

function parseImportDuplicates(value: unknown): ImportDuplicateConfiguration {
  const field = "configuration.runPolicy.importDuplicates";
  const input = record(value, field);
  const keys = Object.keys(IMPORT_DUPLICATE_DEFAULTS) as (keyof ImportDuplicateTuning)[];
  rejectUnknown(input, [...keys, "model", "secretRef"], field);
  const tuning = Object.fromEntries(
    keys.map((key) => {
      const [minimum, maximum] = IMPORT_DUPLICATE_RANGES[key];
      return [
        key,
        input[key] === undefined
          ? IMPORT_DUPLICATE_DEFAULTS[key]
          : integer(input[key], `${field}.${key}`, minimum, maximum),
      ];
    }),
  ) as unknown as ImportDuplicateTuning;
  if (tuning.noAtMostPermille >= tuning.yesAtLeastPermille)
    throw invalid(`${field}.noAtMostPermille`, "must be smaller than yesAtLeastPermille");
  return Object.freeze({
    ...tuning,
    model: safeReference(input["model"], `${field}.model`),
    secretRef: safeReference(input["secretRef"], `${field}.secretRef`),
  });
}

function parseInbox(value: unknown): NonNullable<RunPolicyConfiguration["inbox"]> {
  const field = "configuration.runPolicy.inbox";
  const input = record(value, field);
  const ranges = Object.fromEntries(
    INBOX_SETTING_DEFINITIONS.map((definition) => [
      definition.key,
      [definition.minimum, definition.maximum] as const,
    ]),
  );
  rejectUnknown(input, Object.keys(ranges), field);
  const parsed: Record<string, number> = {};
  for (const [key, [low, high]] of Object.entries(ranges)) {
    if (input[key] !== undefined) parsed[key] = integer(input[key], `${field}.${key}`, low, high);
  }
  return Object.freeze(parsed);
}

function parseUserComputers(value: unknown): NonNullable<RunPolicyConfiguration["userComputers"]> {
  const field = "configuration.runPolicy.userComputers";
  const input = record(value, field);
  rejectUnknown(input, ["socketPath"], field);
  return Object.freeze({ socketPath: absolutePath(input["socketPath"], `${field}.socketPath`) });
}

function parseBrowser(value: unknown): NonNullable<RunPolicyConfiguration["browser"]> {
  const field = "configuration.runPolicy.browser";
  const input = record(value, field);
  rejectUnknown(
    input,
    ["maxOutputBytes", "maxTextChars", "responseReserveMs", "stepImageQuality", "handOver"],
    field,
  );
  return Object.freeze({
    maxOutputBytes: integer(input["maxOutputBytes"], `${field}.maxOutputBytes`, 1024, 67_108_864),
    maxTextChars: integer(input["maxTextChars"], `${field}.maxTextChars`, 100, 1_000_000),
    responseReserveMs: integer(input["responseReserveMs"], `${field}.responseReserveMs`, 0, 60_000),
    stepImageQuality: integer(input["stepImageQuality"], `${field}.stepImageQuality`, 1, 100),
    handOver: parseBrowserHandOver(input["handOver"], `${field}.handOver`),
  });
}

function parseBrowserHandOver(
  value: unknown,
  field: string,
): NonNullable<RunPolicyConfiguration["browser"]>["handOver"] {
  const input = record(value, field);
  rejectUnknown(input, ["waitSeconds", "controlSeconds", "warnSeconds"], field);
  const controlSeconds = integer(input["controlSeconds"], `${field}.controlSeconds`, 1, 3600);
  return Object.freeze({
    waitSeconds: integer(input["waitSeconds"], `${field}.waitSeconds`, 1, 86_400),
    controlSeconds,
    warnSeconds: integer(input["warnSeconds"], `${field}.warnSeconds`, 0, controlSeconds - 1),
  });
}

function parseWebPush(value: unknown): NonNullable<RunPolicyConfiguration["webPush"]> {
  const field = "configuration.runPolicy.webPush";
  const input = record(value, field);
  rejectUnknown(input, ["secretRef", "subject"], field);
  const subject = string(input["subject"], `${field}.subject`);
  let url: URL | undefined;
  try {
    url = new URL(subject);
  } catch {
    url = undefined;
  }
  const httpsOrigin = url?.protocol === "https:" && url.origin === subject;
  const mailto = url?.protocol === "mailto:" && /^mailto:[^@\s]+@[^@\s]+$/u.test(subject);
  if (!httpsOrigin && !mailto)
    throw invalid(`${field}.subject`, "must be an https origin or a mailto: address");
  return Object.freeze({
    secretRef: safeReference(input["secretRef"], `${field}.secretRef`),
    subject,
  });
}

function parseApplePush(value: unknown): ApplePushConfiguration {
  const field = "configuration.runPolicy.applePush";
  const input = record(value, field);
  const tunables = Object.keys(
    APPLE_PUSH_CONFIGURATION_DEFAULTS,
  ) as (keyof typeof APPLE_PUSH_CONFIGURATION_DEFAULTS)[];
  rejectUnknown(
    input,
    ["secretRef", "teamId", "keyId", "topics", "environments", ...tunables],
    field,
  );
  const identifier = (key: "teamId" | "keyId") => {
    const value = string(input[key], `${field}.${key}`);
    if (!/^[A-Z0-9]{10}$/u.test(value))
      throw invalid(`${field}.${key}`, "must be the 10-character identifier Apple issued");
    return value;
  };
  const list = <T extends string>(
    key: string,
    accept: (value: string) => boolean,
  ): readonly T[] => {
    const values = input[key];
    if (
      !Array.isArray(values) ||
      values.length < 1 ||
      values.length > 16 ||
      values.some((value) => typeof value !== "string" || !accept(value)) ||
      new Set(values).size !== values.length
    )
      throw invalid(`${field}.${key}`, "must be a non-empty list of distinct valid values");
    return Object.freeze([...(values as T[])]);
  };
  return Object.freeze({
    secretRef: safeReference(input["secretRef"], `${field}.secretRef`),
    teamId: identifier("teamId"),
    keyId: identifier("keyId"),
    topics: list<string>("topics", (value) => APPLE_PUSH_TOPIC_PATTERN.test(value)),
    environments: list<ApplePushEnvironment>("environments", (value) =>
      (APPLE_PUSH_ENVIRONMENTS as readonly string[]).includes(value),
    ),
    ...(Object.fromEntries(
      tunables.map((key) => [
        key,
        input[key] === undefined
          ? APPLE_PUSH_CONFIGURATION_DEFAULTS[key]
          : integer(
              input[key],
              `${field}.${key}`,
              APPLE_PUSH_CONFIGURATION_BOUNDS[key].minimum,
              APPLE_PUSH_CONFIGURATION_BOUNDS[key].maximum,
            ),
      ]),
    ) as Record<keyof typeof APPLE_PUSH_CONFIGURATION_DEFAULTS, number>),
  });
}

function parseDevice(value: unknown): DeviceConfiguration {
  const field = "configuration.runPolicy.device";
  const input = record(value, field);
  rejectUnknown(
    input,
    [
      "signatureToleranceSeconds",
      "heartbeatSeconds",
      "connectionMaxSeconds",
      "streamConnections",
      "prefetchSeconds",
      ...DEVICE_HARD_LIMIT_KEYS,
    ],
    field,
  );
  const optional = (key: string, fallback: number, minimum: number, maximum: number) =>
    input[key] === undefined ? fallback : integer(input[key], `${field}.${key}`, minimum, maximum);
  const limits = Object.fromEntries(
    DEVICE_HARD_LIMIT_KEYS.map((key) => {
      const definition = DEVICE_HARD_LIMITS[key];
      return [key, optional(key, definition.defaultValue, definition.minimum, definition.maximum)];
    }),
  ) as Record<DeviceHardLimitKey, number>;
  const heartbeatSeconds = optional(
    "heartbeatSeconds",
    DEVICE_CONFIGURATION_DEFAULTS.heartbeatSeconds,
    1,
    300,
  );
  const connectionMaxSeconds = optional(
    "connectionMaxSeconds",
    DEVICE_CONFIGURATION_DEFAULTS.connectionMaxSeconds,
    60,
    86_400,
  );
  if (connectionMaxSeconds < heartbeatSeconds)
    throw invalid(`${field}.connectionMaxSeconds`, "must not be smaller than heartbeatSeconds");
  return Object.freeze({
    signatureToleranceSeconds: optional(
      "signatureToleranceSeconds",
      DEVICE_CONFIGURATION_DEFAULTS.signatureToleranceSeconds,
      5,
      600,
    ),
    heartbeatSeconds,
    connectionMaxSeconds,
    streamConnections: optional(
      "streamConnections",
      DEVICE_CONFIGURATION_DEFAULTS.streamConnections,
      1,
      64,
    ),
    prefetchSeconds: optional(
      "prefetchSeconds",
      DEVICE_CONFIGURATION_DEFAULTS.prefetchSeconds,
      5,
      600,
    ),
    limits: Object.freeze(limits),
  });
}

function parseHomeFeed(value: unknown): NonNullable<RunPolicyConfiguration["homeFeed"]> {
  const field = "configuration.runPolicy.homeFeed";
  const input = record(value, field);
  const bounds = {
    awaitingLimit: [1, 1000],
    otherLimit: [0, 200],
    sourceReadLimit: [1, 200],
    deadlineLeadMinutes: [0, 43_200],
    recentHours: [1, 720],
    upcomingLimit: [0, 200],
    upcomingDays: [1, 366],
  } as const satisfies Record<keyof typeof DEFAULT_HOME_FEED, readonly [number, number]>;
  const keys = Object.keys(bounds) as (keyof typeof bounds)[];
  rejectUnknown(input, keys, field);
  return Object.freeze(
    Object.fromEntries(
      keys.map((key) => [
        key,
        input[key] === undefined
          ? DEFAULT_HOME_FEED[key]
          : integer(input[key], `${field}.${key}`, bounds[key][0], bounds[key][1]),
      ]),
    ) as Record<keyof typeof bounds, number>,
  );
}

function parseSearchAsk(value: unknown): NonNullable<RunPolicyConfiguration["searchAsk"]> {
  const field = "configuration.runPolicy.searchAsk";
  const input = record(value, field);
  const bounds = {
    candidateLimit: [1, 200],
    basisLimit: [1, 10],
    askLimit: [0, 20],
    answerCharacters: [1, 2000],
    minimumCoveragePercent: [1, 100],
    indexTermLimit: [1, 100000],
    indexRebuildBatch: [1, 1000],
  } as const satisfies Record<keyof typeof DEFAULT_SEARCH_ASK, readonly [number, number]>;
  const keys = Object.keys(bounds) as (keyof typeof bounds)[];
  rejectUnknown(input, keys, field);
  return Object.freeze(
    Object.fromEntries(
      keys.map((key) => [
        key,
        input[key] === undefined
          ? DEFAULT_SEARCH_ASK[key]
          : integer(input[key], `${field}.${key}`, bounds[key][0], bounds[key][1]),
      ]),
    ) as Record<keyof typeof bounds, number>,
  );
}

function parsePerception(value: unknown): PerceptionConfiguration {
  const field = "configuration.runPolicy.perception";
  const input = record(value, field);
  const keys = Object.keys(PERCEPTION_CONFIGURATION_DEFAULTS) as (keyof PerceptionConfiguration)[];
  rejectUnknown(input, keys, field);
  const parsed = Object.fromEntries(
    keys.map((key) => {
      const [minimum, maximum] = PERCEPTION_CONFIGURATION_RANGES[key];
      return [
        key,
        input[key] === undefined
          ? PERCEPTION_CONFIGURATION_DEFAULTS[key]
          : integer(input[key], `${field}.${key}`, minimum, maximum),
      ];
    }),
  ) as unknown as PerceptionConfiguration;
  if (parsed.episodeMaximumSeconds < parsed.episodeSilenceSeconds)
    throw invalid(
      `${field}.episodeMaximumSeconds`,
      "must not be smaller than episodeSilenceSeconds",
    );
  return Object.freeze(parsed);
}

function parseRealEval(value: unknown): NonNullable<RunPolicyConfiguration["realEval"]> {
  const field = "configuration.runPolicy.realEval";
  const input = record(value, field);
  rejectUnknown(
    input,
    ["mode", "modelRef", "weeklyCapMicros", "newMemoriesPerRun", "requestTimeoutMs"],
    field,
  );
  const mode = input["mode"];
  if (typeof mode !== "string" || !(REAL_EVAL_MODES as readonly string[]).includes(mode))
    throw invalid(`${field}.mode`, "must be off, once or weekly");
  return Object.freeze({
    mode: mode as RealEvalMode,
    modelRef: safeReference(input["modelRef"], `${field}.modelRef`),
    weeklyCapMicros: integer(
      input["weeklyCapMicros"],
      `${field}.weeklyCapMicros`,
      1,
      REAL_EVAL_WEEKLY_CAP_MICROS_MAXIMUM,
    ),
    newMemoriesPerRun: integer(input["newMemoriesPerRun"], `${field}.newMemoriesPerRun`, 1, 200),
    requestTimeoutMs: integer(input["requestTimeoutMs"], `${field}.requestTimeoutMs`, 1000, 300000),
  });
}

function parseToolRefusals(value: unknown): ToolRefusalConfiguration {
  const input = record(value, "configuration.runPolicy.toolRefusals");
  rejectUnknown(input, ["consecutive", "total"], "configuration.runPolicy.toolRefusals");
  return Object.freeze({
    consecutive: integer(
      input["consecutive"],
      "configuration.runPolicy.toolRefusals.consecutive",
      1,
      1000,
    ),
    total: integer(input["total"], "configuration.runPolicy.toolRefusals.total", 1, 10000),
  });
}

function parseOwnerIntentCheck(value: unknown): OwnerIntentCheckConfiguration {
  const field = "configuration.runPolicy.ownerIntentCheck";
  const input = record(value, field);
  rejectUnknown(input, ["enabled", "minConfidence", "timeoutMs", "model", "secretRef"], field);
  return Object.freeze({
    enabled: boolean(input["enabled"], `${field}.enabled`),
    minConfidence: integer(input["minConfidence"], `${field}.minConfidence`, 500, 1000),
    timeoutMs: integer(input["timeoutMs"], `${field}.timeoutMs`, 500, 30000),
    model: safeReference(input["model"], `${field}.model`),
    secretRef: safeReference(input["secretRef"], `${field}.secretRef`),
  });
}

function parseCacheAlert(value: unknown): CacheAlertConfiguration {
  const field = "configuration.runPolicy.cacheAlert";
  const input = record(value, field);
  rejectUnknown(input, ["floorPermille", "dropPermille"], field);
  return Object.freeze({
    floorPermille: integer(input["floorPermille"], `${field}.floorPermille`, 0, 1000),
    dropPermille: integer(input["dropPermille"], `${field}.dropPermille`, 0, 1000),
  });
}

function parseRunPolicy(value: unknown): RunPolicyConfiguration {
  const input = record(value, "configuration.runPolicy");
  rejectUnknown(
    input,
    [
      "version",
      "timeZone",
      "approvalBodyPreviewCharacters",
      "toolRefusals",
      "ownerIntentCheck",
      "freezeThreadPrompts",
      "operator",
      "cacheAlert",
      "requestTextRetentionDays",
      "machineSampleRetentionDays",
      "dailySpendBudgetMicros",
      "memoryLimit",
      "fileRead",
      "coding",
      "publicSearch",
      "publicFetch",
      "automaticReview",
      "webPush",
      "applePush",
      "device",
      "homeFeed",
      "searchAsk",
      "perception",
      "proactive",
      "appConnections",
      "importDuplicates",
      "realEval",
      "inbox",
      "userComputers",
      "browser",
    ],
    "configuration.runPolicy",
  );
  const memoryLimit = integer(input["memoryLimit"], "configuration.runPolicy.memoryLimit", 1, 1000);
  const timeZone =
    input["timeZone"] === undefined
      ? undefined
      : string(input["timeZone"], "configuration.runPolicy.timeZone");
  if (timeZone !== undefined) {
    try {
      new Intl.DateTimeFormat("en", { timeZone }).format(0);
    } catch {
      throw invalid("configuration.runPolicy.timeZone", "must be a supported IANA time zone");
    }
  }
  return Object.freeze({
    ...(timeZone === undefined ? {} : { timeZone }),
    ...(input["approvalBodyPreviewCharacters"] === undefined
      ? {}
      : {
          approvalBodyPreviewCharacters: integer(
            input["approvalBodyPreviewCharacters"],
            "configuration.runPolicy.approvalBodyPreviewCharacters",
            1,
            APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
          ),
        }),
    ...(input["toolRefusals"] === undefined
      ? {}
      : { toolRefusals: parseToolRefusals(input["toolRefusals"]) }),
    ...(input["ownerIntentCheck"] === undefined
      ? {}
      : { ownerIntentCheck: parseOwnerIntentCheck(input["ownerIntentCheck"]) }),
    ...(input["publicSearch"] === undefined
      ? {}
      : { publicSearch: parsePublicSearchRoute(input["publicSearch"]) }),
    ...(input["publicFetch"] === undefined
      ? {}
      : { publicFetch: parsePublicFetchRoute(input["publicFetch"]) }),
    ...(input["coding"] === undefined ? {} : { coding: parseCodingRoute(input["coding"]) }),
    ...(input["fileRead"] === undefined ? {} : { fileRead: parseFileReadRoute(input["fileRead"]) }),
    ...(input["automaticReview"] === undefined
      ? {}
      : { automaticReview: parseAutomaticReview(input["automaticReview"]) }),
    ...(input["webPush"] === undefined ? {} : { webPush: parseWebPush(input["webPush"]) }),
    ...(input["applePush"] === undefined ? {} : { applePush: parseApplePush(input["applePush"]) }),
    ...(input["device"] === undefined ? {} : { device: parseDevice(input["device"]) }),
    ...(input["homeFeed"] === undefined ? {} : { homeFeed: parseHomeFeed(input["homeFeed"]) }),
    ...(input["searchAsk"] === undefined ? {} : { searchAsk: parseSearchAsk(input["searchAsk"]) }),
    ...(input["perception"] === undefined
      ? {}
      : { perception: parsePerception(input["perception"]) }),
    ...(input["proactive"] === undefined ? {} : { proactive: parseProactive(input["proactive"]) }),
    ...(input["appConnections"] === undefined
      ? {}
      : { appConnections: parseAppConnections(input["appConnections"]) }),
    ...(input["realEval"] === undefined ? {} : { realEval: parseRealEval(input["realEval"]) }),
    ...(input["inbox"] === undefined ? {} : { inbox: parseInbox(input["inbox"]) }),
    ...(input["userComputers"] === undefined
      ? {}
      : { userComputers: parseUserComputers(input["userComputers"]) }),
    ...(input["browser"] === undefined ? {} : { browser: parseBrowser(input["browser"]) }),
    ...(input["importDuplicates"] === undefined
      ? {}
      : { importDuplicates: parseImportDuplicates(input["importDuplicates"]) }),
    version: safeReference(input["version"], "configuration.runPolicy.version"),
    ...(input["freezeThreadPrompts"] === undefined
      ? {}
      : {
          freezeThreadPrompts: boolean(
            input["freezeThreadPrompts"],
            "configuration.runPolicy.freezeThreadPrompts",
          ),
        }),
    ...(input["operator"] === undefined
      ? {}
      : {
          operator: boolean(input["operator"], "configuration.runPolicy.operator"),
        }),
    ...(input["cacheAlert"] === undefined
      ? {}
      : { cacheAlert: parseCacheAlert(input["cacheAlert"]) }),
    ...(input["requestTextRetentionDays"] === undefined
      ? {}
      : {
          requestTextRetentionDays: integer(
            input["requestTextRetentionDays"],
            "configuration.runPolicy.requestTextRetentionDays",
            1,
            365,
          ),
        }),
    ...(input["machineSampleRetentionDays"] === undefined
      ? {}
      : {
          machineSampleRetentionDays: integer(
            input["machineSampleRetentionDays"],
            "configuration.runPolicy.machineSampleRetentionDays",
            1,
            365,
          ),
        }),
    ...(input["dailySpendBudgetMicros"] === undefined
      ? {}
      : {
          dailySpendBudgetMicros: integer(
            input["dailySpendBudgetMicros"],
            "configuration.runPolicy.dailySpendBudgetMicros",
            1,
            1_000_000_000_000,
          ),
        }),
    memoryLimit,
  });
}

export function storedProductConfiguration(
  configuration: ProductConfiguration,
): Omit<ProductConfiguration, "loadedAt"> {
  const { loadedAt: _loadedAt, ...stored } = configuration;
  return stored;
}

export const DEVICE_ACCESS_SECRET_PURPOSES = [
  "device-access-client-id",
  "device-access-client-secret",
] as const;

export function parseProductConfiguration(value: unknown, loadedAt: string): ProductConfiguration {
  const input = record(value, "configuration");
  rejectUnknown(
    input,
    [
      "schemaVersion",
      "deploymentId",
      "ownerId",
      "agentId",
      "stateRoot",
      "runtimeDirectory",
      "cacheDirectory",
      "publicOrigin",
      "publicMode",
      "runPolicy",
      "capabilityDeployment",
      "taskEnvironments",
      "http",
      "identity",
      "speech",
      "modelDescriptors",
      "memory",
      "repositoryAllowlistRefs",
      "secretReferences",
      "concurrency",
      "deadlines",
    ],
    "configuration",
  );
  if (input["schemaVersion"] !== CONFIGURATION_SCHEMA_VERSION) {
    throw invalid("configuration.schemaVersion", "is unsupported");
  }
  try {
    assertMachineSecretFree(JSON.stringify(input));
  } catch {
    throw new StrictConfigurationError(
      CONFIGURATION_ERROR_CODES.SECRET_MATERIAL,
      "Configuration must contain only secret references",
    );
  }

  const stateRoot = absolutePath(input["stateRoot"], "configuration.stateRoot");
  const runtimeDirectory = absolutePath(
    input["runtimeDirectory"],
    "configuration.runtimeDirectory",
  );
  const cacheDirectory = absolutePath(input["cacheDirectory"], "configuration.cacheDirectory");
  if (runtimeDirectory !== path.join(stateRoot, "runtime")) {
    throw invalid("configuration.runtimeDirectory", "must be the state-root runtime partition");
  }
  if (cacheDirectory !== path.join(stateRoot, "cache")) {
    throw invalid("configuration.cacheDirectory", "must be the state-root cache partition");
  }

  const publicMode = boolean(input["publicMode"], "configuration.publicMode");
  const publicOrigin = string(input["publicOrigin"], "configuration.publicOrigin");
  let origin: URL;
  try {
    origin = new URL(publicOrigin);
  } catch {
    throw invalid("configuration.publicOrigin", "must be an absolute URL origin");
  }
  if (origin.origin !== publicOrigin || origin.username || origin.password) {
    throw invalid("configuration.publicOrigin", "must contain only an origin");
  }
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname);
  const transportAllowed =
    origin.protocol === "https:" || (!publicMode && origin.protocol === "http:" && loopback);
  if (!transportAllowed) {
    throw invalid("configuration.publicOrigin", "does not meet transport security policy");
  }

  const http = input["http"] === undefined ? undefined : parseHttpConfiguration(input["http"]);
  const identity =
    input["identity"] === undefined ? undefined : parseIdentityConfiguration(input["identity"]);
  const capabilityDeployment =
    input["capabilityDeployment"] === undefined
      ? undefined
      : parseCapabilityDeploymentConfiguration(input["capabilityDeployment"]);
  const taskEnvironments =
    input["taskEnvironments"] === undefined
      ? undefined
      : parseTaskEnvironmentConfiguration(input["taskEnvironments"]);
  if (http?.previewOrigin !== undefined && new URL(http.previewOrigin).host === origin.host) {
    throw invalid("configuration.http.previewOrigin", "must differ from the public origin");
  }
  const speech =
    input["speech"] === undefined ? undefined : parseSpeechConfiguration(input["speech"]);
  if ((http === undefined) !== (identity === undefined)) {
    throw invalid("configuration", "http and identity must be configured together");
  }

  if (!Array.isArray(input["modelDescriptors"])) {
    throw invalid("configuration.modelDescriptors", "must be an array");
  }
  const modelDescriptors = Object.freeze(input["modelDescriptors"].map(parseModel));
  if (new Set(modelDescriptors.map(({ ref }) => ref)).size !== modelDescriptors.length) {
    throw invalid("configuration.modelDescriptors", "must not contain duplicate refs");
  }
  for (const role of ["primary", "embedding"] as const) {
    if (modelDescriptors.filter((descriptor) => descriptor.role === role).length !== 1) {
      throw invalid("configuration.modelDescriptors", `must contain exactly one ${role}`);
    }
  }
  if (modelDescriptors.filter((descriptor) => descriptor.role === "specialist").length > 1)
    throw invalid("configuration.modelDescriptors", "must contain at most one specialist");

  const memory = record(input["memory"], "configuration.memory");
  rejectUnknown(
    memory,
    [
      "adapter",
      "version",
      "storagePath",
      "dimensions",
      "minimumSimilarity",
      "toolResultShare",
      "retrieval",
      "write",
      "dream",
      "cascade",
      "background",
    ],
    "configuration.memory",
  );
  const retrieval = memoryRetrieval(memory["retrieval"]);
  const memoryWriteSettings = memoryWrite(memory["write"]);
  const memoryDreamSettings = memoryDream(memory["dream"]);
  const memoryCascadeSettings = memoryCascade(memory["cascade"]);
  const memoryBackgroundSettings = memoryBackground(memory["background"]);
  const minimumSimilarity =
    memory["minimumSimilarity"] === undefined
      ? undefined
      : unitInterval(memory["minimumSimilarity"], "configuration.memory.minimumSimilarity");
  if (minimumSimilarity !== undefined && (minimumSimilarity <= 0 || minimumSimilarity >= 1))
    throw invalid("configuration.memory.minimumSimilarity", "must be greater than 0 and below 1");
  const toolResultShare =
    memory["toolResultShare"] === undefined
      ? undefined
      : unitInterval(memory["toolResultShare"], "configuration.memory.toolResultShare");
  if (toolResultShare !== undefined && (toolResultShare <= 0 || toolResultShare > 0.5))
    throw invalid("configuration.memory.toolResultShare", "must be greater than 0 and at most 0.5");
  if (
    memory["adapter"] !== undefined &&
    memory["adapter"] !== "himawari-sqlite" &&
    memory["adapter"] !== "mem0-oss"
  )
    throw invalid("configuration.memory.adapter", "is unsupported");
  const memoryPath = absolutePath(memory["storagePath"], "configuration.memory.storagePath");
  if (!memoryPath.startsWith(`${stateRoot}${path.sep}`)) {
    throw invalid("configuration.memory.storagePath", "must be under the state root");
  }
  const memoryDimensions = integer(
    memory["dimensions"],
    "configuration.memory.dimensions",
    1,
    65_536,
  );
  const embeddingDescriptor = modelDescriptors.find(
    (descriptor): descriptor is Extract<ConfiguredModelDescriptor, { role: "embedding" }> =>
      descriptor.role === "embedding",
  );
  if (!embeddingDescriptor || embeddingDescriptor.dimensions !== memoryDimensions) {
    throw invalid(
      "configuration.memory.dimensions",
      "must equal modelDescriptors.embedding.dimensions",
    );
  }

  const secretReferencesInput = input["secretReferences"];
  if (!Array.isArray(secretReferencesInput)) {
    throw invalid("configuration.secretReferences", "must be an array");
  }
  const secretReferences = Object.freeze(
    secretReferencesInput.map((entry, index) => {
      const field = `configuration.secretReferences[${index}]`;
      const descriptor = record(entry, field);
      rejectUnknown(descriptor, ["ref", "version", "purpose", "scope"], field);
      return Object.freeze({
        ref: safeReference(descriptor["ref"], `${field}.ref`),
        version: safeReference(descriptor["version"], `${field}.version`),
        purpose: safeReference(descriptor["purpose"], `${field}.purpose`),
        scope: safeReference(descriptor["scope"], `${field}.scope`),
      });
    }),
  );
  if (
    new Set(secretReferences.map(({ ref, version }) => `${ref}@${version}`)).size !==
    secretReferences.length
  ) {
    throw invalid("configuration.secretReferences", "must not contain duplicate ref/version pairs");
  }
  if (identity) {
    if (identity.kind !== "built-in")
      assertIdentitySecretReference(
        secretReferences,
        identity.bootstrap.tokenSecretRef,
        "identity-bootstrap",
        "configuration.identity.bootstrap.tokenSecretRef",
      );
    if (identity.csrf)
      assertIdentitySecretReference(
        secretReferences,
        identity.csrf.keySecretRef,
        "identity-csrf",
        "configuration.identity.csrf.keySecretRef",
      );
    const searchKeys = secretReferences.filter((entry) => entry.purpose === "thread-search");
    if (searchKeys.length > 1 || (searchKeys.length === 0 && !identity.csrf))
      throw invalid(
        "configuration.secretReferences",
        "must declare exactly one thread-search secret when identity has no csrf secret",
      );
  }
  const deviceAccessCounts = DEVICE_ACCESS_SECRET_PURPOSES.map(
    (purpose) => secretReferences.filter((entry) => entry.purpose === purpose).length,
  );
  if (deviceAccessCounts.some((count) => count > 1) || new Set(deviceAccessCounts).size > 1) {
    throw invalid(
      "configuration.secretReferences",
      "must declare the device access client id and secret together, at most once each",
    );
  }
  const secretReferenceNames = new Set(secretReferences.map(({ ref }) => ref));
  for (const descriptor of modelDescriptors) {
    if (descriptor.secretRef !== null && !secretReferenceNames.has(descriptor.secretRef)) {
      throw invalid(
        "configuration.modelDescriptors",
        `model ${descriptor.ref} references an undeclared secret`,
      );
    }
    if (
      descriptor.secretRef !== null &&
      secretReferences.filter(({ ref }) => ref === descriptor.secretRef).length !== 1
    ) {
      throw invalid(
        "configuration.secretReferences",
        `model ${descriptor.ref} must resolve exactly one secret version`,
      );
    }
  }

  const concurrency = record(input["concurrency"], "configuration.concurrency");
  rejectUnknown(
    concurrency,
    ["totalRuns", "foregroundReserved", "perCategory", "isolatedFailures"],
    "configuration.concurrency",
  );
  const isolatedFailures =
    concurrency["isolatedFailures"] === undefined
      ? undefined
      : record(concurrency["isolatedFailures"], "configuration.concurrency.isolatedFailures");
  if (isolatedFailures)
    rejectUnknown(
      isolatedFailures,
      ["maximum", "windowMs"],
      "configuration.concurrency.isolatedFailures",
    );
  const totalRuns = integer(
    concurrency["totalRuns"],
    "configuration.concurrency.totalRuns",
    1,
    10_000,
  );
  const foregroundReserved = integer(
    concurrency["foregroundReserved"],
    "configuration.concurrency.foregroundReserved",
    0,
    totalRuns,
  );
  const deadlines = record(input["deadlines"], "configuration.deadlines");
  rejectUnknown(
    deadlines,
    [
      "runMs",
      "workerRequestMs",
      "providerRequestMs",
      "commandWaitMs",
      "backgroundCommandMs",
      "approvalWaitMs",
    ],
    "configuration.deadlines",
  );
  const runPolicy =
    input["runPolicy"] === undefined ? undefined : parseRunPolicy(input["runPolicy"]);
  assertWebProviderSecretReferences(runPolicy, secretReferences);
  if (runPolicy?.webPush)
    assertIdentitySecretReference(
      secretReferences,
      runPolicy.webPush.secretRef,
      WEB_PUSH_SECRET_PURPOSE,
      "configuration.runPolicy.webPush.secretRef",
    );
  if (runPolicy?.browser && !runPolicy.userComputers)
    throw invalid(
      "configuration.runPolicy.browser",
      "requires configuration.runPolicy.userComputers, because the browser runs in each user's computer",
    );
  if (runPolicy?.applePush)
    assertIdentitySecretReference(
      secretReferences,
      runPolicy.applePush.secretRef,
      APPLE_PUSH_SECRET_PURPOSE,
      "configuration.runPolicy.applePush.secretRef",
    );
  if (runPolicy?.importDuplicates)
    assertIdentitySecretReference(
      secretReferences,
      runPolicy.importDuplicates.secretRef,
      "model-auth",
      "configuration.runPolicy.importDuplicates.secretRef",
    );
  for (const [index, connection] of (runPolicy?.appConnections ?? []).entries())
    if (connection.clientSecretRef !== undefined)
      assertIdentitySecretReference(
        secretReferences,
        connection.clientSecretRef,
        APP_CONNECTION_CLIENT_SECRET_PURPOSE,
        `configuration.runPolicy.appConnections[${index}].clientSecretRef`,
      );
  const proactive = runPolicy?.proactive;
  if (proactive) {
    assertIdentitySecretReference(
      secretReferences,
      proactive.gmail.clientSecretRef,
      GOOGLE_OAUTH_CLIENT_SECRET_PURPOSE,
      "configuration.runPolicy.proactive.gmail.clientSecretRef",
    );
    const descriptor = modelDescriptors.find(({ ref }) => ref === proactive.modelRef);
    if (!descriptor || descriptor.role === "embedding" || descriptor.api !== "openai-completions")
      throw invalid(
        "configuration.runPolicy.proactive.modelRef",
        "must name a configured openai-completions generation model",
      );
  }
  const realEval = runPolicy?.realEval;
  if (realEval) {
    const descriptor = modelDescriptors.find(({ ref }) => ref === realEval.modelRef);
    if (!descriptor || descriptor.role === "embedding" || descriptor.api !== "openai-completions")
      throw invalid(
        "configuration.runPolicy.realEval.modelRef",
        "must name a configured openai-completions generation model",
      );
  }
  if (speech) {
    const descriptor = modelDescriptors.find(({ ref }) => ref === speech.magpieModelRef);
    if (!descriptor || descriptor.provider !== "magpie" || descriptor.role !== "primary")
      throw invalid("configuration.speech.magpieModelRef", "must name a configured Magpie model");
  }
  const review = runPolicy?.automaticReview;
  if (review) {
    const descriptor = modelDescriptors.find(({ ref }) => ref === review.modelRef);
    if (!descriptor || descriptor.role === "embedding")
      throw invalid(
        "configuration.runPolicy.automaticReview.modelRef",
        "must name a configured generation model",
      );
  }

  return Object.freeze({
    schemaVersion: CONFIGURATION_SCHEMA_VERSION,
    deploymentId: createDeploymentId(
      safeReference(input["deploymentId"], "configuration.deploymentId"),
    ),
    ownerId: createOwnerId(safeReference(input["ownerId"], "configuration.ownerId")),
    agentId: createAgentId(safeReference(input["agentId"], "configuration.agentId")),
    stateRoot,
    runtimeDirectory,
    cacheDirectory,
    publicOrigin,
    publicMode,
    ...(runPolicy === undefined ? {} : { runPolicy }),
    ...(capabilityDeployment === undefined ? {} : { capabilityDeployment }),
    ...(taskEnvironments === undefined ? {} : { taskEnvironments }),
    ...(http === undefined ? {} : { http }),
    ...(identity === undefined ? {} : { identity }),
    ...(speech === undefined ? {} : { speech }),
    modelDescriptors,
    memory: Object.freeze({
      adapter: "himawari-sqlite" as const,
      version: safeReference(memory["version"], "configuration.memory.version"),
      storagePath: memoryPath,
      dimensions: memoryDimensions,
      ...(minimumSimilarity === undefined ? {} : { minimumSimilarity }),
      ...(toolResultShare === undefined ? {} : { toolResultShare }),
      ...(retrieval === undefined ? {} : { retrieval }),
      ...(memoryWriteSettings === undefined ? {} : { write: memoryWriteSettings }),
      ...(memoryDreamSettings === undefined ? {} : { dream: memoryDreamSettings }),
      ...(memoryCascadeSettings === undefined ? {} : { cascade: memoryCascadeSettings }),
      ...(memoryBackgroundSettings === undefined ? {} : { background: memoryBackgroundSettings }),
    }),
    repositoryAllowlistRefs: stringArray(
      input["repositoryAllowlistRefs"],
      "configuration.repositoryAllowlistRefs",
    ),
    secretReferences,
    concurrency: Object.freeze({
      totalRuns,
      foregroundReserved,
      perCategory: parseNumberMap(
        concurrency["perCategory"],
        "configuration.concurrency.perCategory",
      ),
      ...(isolatedFailures === undefined
        ? {}
        : {
            isolatedFailures: Object.freeze({
              maximum: integer(
                isolatedFailures["maximum"],
                "configuration.concurrency.isolatedFailures.maximum",
                1,
                10_000,
              ),
              windowMs: integer(
                isolatedFailures["windowMs"],
                "configuration.concurrency.isolatedFailures.windowMs",
                1000,
                86_400_000,
              ),
            }),
          }),
    }),
    deadlines: Object.freeze({
      runMs: integer(deadlines["runMs"], "configuration.deadlines.runMs", 100, 86_400_000),
      workerRequestMs: integer(
        deadlines["workerRequestMs"],
        "configuration.deadlines.workerRequestMs",
        100,
        86_400_000,
      ),
      providerRequestMs: integer(
        deadlines["providerRequestMs"],
        "configuration.deadlines.providerRequestMs",
        100,
        86_400_000,
      ),
      ...(deadlines["commandWaitMs"] === undefined
        ? {}
        : {
            commandWaitMs: integer(
              deadlines["commandWaitMs"],
              "configuration.deadlines.commandWaitMs",
              1000,
              600_000,
            ),
          }),
      ...(deadlines["backgroundCommandMs"] === undefined
        ? {}
        : {
            backgroundCommandMs: integer(
              deadlines["backgroundCommandMs"],
              "configuration.deadlines.backgroundCommandMs",
              1000,
              86_400_000,
            ),
          }),
      ...(deadlines["approvalWaitMs"] === undefined
        ? {}
        : {
            approvalWaitMs: integer(
              deadlines["approvalWaitMs"],
              "configuration.deadlines.approvalWaitMs",
              60_000,
              30 * 86_400_000,
            ),
          }),
    }),
    loadedAt,
  });
}

export class JsonFileConfigurationPort implements ConfigurationPort {
  readonly #configurationPath: string;
  readonly #now: () => string;

  constructor(configurationPath: string, now: () => string = () => new Date().toISOString()) {
    if (!path.isAbsolute(configurationPath)) {
      throw new StrictConfigurationError(
        CONFIGURATION_ERROR_CODES.FILE_UNSAFE,
        "Configuration path must be absolute",
      );
    }
    this.#configurationPath = path.resolve(configurationPath);
    this.#now = now;
  }

  async load(): Promise<ProductConfiguration> {
    const info = await lstat(this.#configurationPath).catch(() => undefined);
    if (!info?.isFile() || info.isSymbolicLink() || (info.mode & 0o022) !== 0) {
      throw new StrictConfigurationError(
        CONFIGURATION_ERROR_CODES.FILE_UNSAFE,
        "Configuration file is missing, writable by another account, or not a regular file",
      );
    }
    let value: unknown;
    try {
      value = JSON.parse(await readFile(this.#configurationPath, "utf8"));
    } catch {
      throw new StrictConfigurationError(
        CONFIGURATION_ERROR_CODES.INVALID_JSON,
        "Configuration file is not valid JSON",
      );
    }
    return parseProductConfiguration(value, this.#now());
  }
}
