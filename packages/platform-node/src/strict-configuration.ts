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
  DEFAULT_MODEL_GATEWAY,
  DEFAULT_SEARCH_ASK,
  DEVELOPER_JUDGEMENT_DEFAULTS,
  DEVICE_CONFIGURATION_DEFAULTS,
  DEVICE_HARD_LIMIT_KEYS,
  DEVICE_HARD_LIMITS,
  type DeveloperJudgementConfiguration,
  type DeviceConfiguration,
  type DeviceHardLimitKey,
  type FileDiffConfiguration,
  findEmbeddingProfile,
  type HttpConfiguration,
  type IdentityConfiguration,
  IMPORT_DUPLICATE_DEFAULTS,
  IMPORT_DUPLICATE_RANGES,
  type ImportDuplicateTuning,
  INBOX_SETTING_DEFINITIONS,
  isWebProviderId,
  JUDGMENT_CONFIDENCE_MAXIMUM,
  JUDGMENT_KINDS,
  JUDGMENTS_THAT_STOP_FOR_THE_PLAN,
  JUDGMENTS_USED_TOGETHER,
  type JudgmentPlanLimit,
  type JudgmentSettings,
  type JudgmentsConfiguration,
  LOCAL_ONNX_EMBEDDING_PROVIDER,
  MODEL_GATEWAYS,
  type ModelCostDescriptor,
  type ModelGatewayKind,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  PERCEPTION_CONFIGURATION_RANGES,
  type PerceptionConfiguration,
  PHONE_JUDGMENT_KINDS,
  type PhoneConfiguration,
  type PictureMakerConfiguration,
  type ProductConfiguration,
  type ProjectsGithubConfiguration,
  REAL_EVAL_MODES,
  REAL_EVAL_WEEKLY_CAP_MICROS_MAXIMUM,
  type RealEvalMode,
  type RecentAuthenticationConfiguration,
  type RunPolicyConfiguration,
  type SkillImportConfiguration,
  type SkillsConfiguration,
  type SkillTrialsConfiguration,
  SPEECH_ADAPTERS,
  type SpeechAdapter,
  type SpeechConfiguration,
  type SpeechMonthlyLimit,
  supportedTimeZone,
  type ToolRefusalConfiguration,
  type ToolRouteConfiguration,
  type VoiceCallConfiguration,
  type VoiceCallViewConfiguration,
  WEB_FETCH_MAXIMUM_BYTES,
  WEB_PROVIDER_IDS,
  WEB_PROVIDERS,
  type WebProviderId,
} from "@himawari-agent/application";
import { createAgentId, createDeploymentId, createOwnerId } from "@himawari-agent/domain";
import { assertMachineSecretFree } from "@himawari-agent/sensitive-capture";
import { isRuntimePartition } from "./state-root-layout.js";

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

function stringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) throw invalid(field, "must be an array");
  const result = value.map((entry, index) => safeReference(entry, `${field}[${index}]`));
  if (new Set(result).size !== result.length) throw invalid(field, "must not contain duplicates");
  return Object.freeze(result);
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
  if (!(["primary", "embedding"] as const).includes(role as never)) {
    throw invalid(`${field}.role`, "is not a supported role");
  }
  const generation = role !== "embedding";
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
        ? [
            "priority",
            "name",
            "api",
            "reasoning",
            "reasoningRequired",
            "input",
            "contextWindow",
            "maxTokens",
            "baseUrl",
            "gateway",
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
    const profiled = descriptor.provider === LOCAL_ONNX_EMBEDDING_PROVIDER;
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
    return Object.freeze(descriptor);
  }
  const api = string(input["api"], `${field}.api`);
  if (api !== "openai-completions") throw invalid(`${field}.api`, "is unsupported");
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
    ...(input["baseUrl"] === undefined
      ? {}
      : { baseUrl: connectionUrl(input["baseUrl"], `${field}.baseUrl`) }),
    ...(input["gateway"] === undefined
      ? {}
      : { gateway: modelGatewayKind(input["gateway"], `${field}.gateway`) }),
  };
  if (descriptor.reasoningRequired && !descriptor.reasoning) {
    throw invalid(`${field}.reasoningRequired`, "requires a reasoning-capable model");
  }
  if (descriptor.baseUrl !== undefined) {
    if (!CONNECTION_NAME.test(descriptor.provider))
      throw invalid(`${field}.provider`, "must be a connection name of its own");
    if (descriptor.secretRef === null)
      throw invalid(`${field}.secretRef`, "is required for a model connection");
  } else if (descriptor.secretRef !== null || descriptor.gateway !== undefined)
    throw invalid(`${field}.baseUrl`, "is required for a model connection");
  return Object.freeze(descriptor);
}

export const SPEECH_FIRST_AUDIO_TIMEOUT_RANGE = Object.freeze({ minimum: 200, maximum: 10_000 });
export const SPEECH_NEXT_AUDIO_TIMEOUT_RANGE = Object.freeze({ minimum: 500, maximum: 30_000 });
export const SPEECH_MAXIMUM_CHARACTERS_RANGE = Object.freeze({ minimum: 1, maximum: 600 });

function parseSpeechMonthlyLimit(value: unknown, field: string): SpeechMonthlyLimit {
  const input = record(value, field);
  rejectUnknown(
    input,
    ["mostUsdCents", "keptForOneCallUsdCents", "usdCentsPerTenThousandCharacters"],
    field,
  );
  const cents = (name: string, maximum: number) =>
    integer(input[name], `${field}.${name}`, 1, maximum);
  const mostUsdCents = cents("mostUsdCents", 100_000);
  return Object.freeze({
    mostUsdCents,
    keptForOneCallUsdCents: cents("keptForOneCallUsdCents", mostUsdCents),
    usdCentsPerTenThousandCharacters: cents("usdCentsPerTenThousandCharacters", 10_000),
  });
}

function parseSpeechConfiguration(value: unknown): SpeechConfiguration {
  const field = "configuration.speech";
  const input = record(value, field);
  rejectUnknown(
    input,
    [
      "adapter",
      "magpieModelRef",
      "baseUrl",
      "secretRef",
      "provider",
      "model",
      "voice",
      "languageType",
      "firstAudioTimeoutMs",
      "nextAudioTimeoutMs",
      "maximumCharacters",
      "monthly",
    ],
    field,
  );
  const adapter = string(input["adapter"], `${field}.adapter`);
  if (!(SPEECH_ADAPTERS as readonly string[]).includes(adapter))
    throw invalid(`${field}.adapter`, "is not a supported speech adapter");
  if (input["magpieModelRef"] !== undefined && input["baseUrl"] !== undefined)
    throw invalid(`${field}.baseUrl`, "must not be combined with magpieModelRef");
  const provider = string(input["provider"], `${field}.provider`);
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(provider))
    throw invalid(`${field}.provider`, "must be a provider id");
  const languageType = string(input["languageType"], `${field}.languageType`);
  if (!/^[A-Za-z]{2,32}$/.test(languageType))
    throw invalid(`${field}.languageType`, "must be a language name");
  return Object.freeze({
    adapter: adapter as SpeechAdapter,
    ...(input["baseUrl"] === undefined && input["secretRef"] === undefined
      ? { magpieModelRef: safeReference(input["magpieModelRef"], `${field}.magpieModelRef`) }
      : {
          baseUrl: connectionUrl(input["baseUrl"], `${field}.baseUrl`),
          secretRef: safeReference(input["secretRef"], `${field}.secretRef`),
        }),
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
    nextAudioTimeoutMs: integer(
      input["nextAudioTimeoutMs"],
      `${field}.nextAudioTimeoutMs`,
      SPEECH_NEXT_AUDIO_TIMEOUT_RANGE.minimum,
      SPEECH_NEXT_AUDIO_TIMEOUT_RANGE.maximum,
    ),
    monthly: parseSpeechMonthlyLimit(input["monthly"], `${field}.monthly`),
    maximumCharacters: integer(
      input["maximumCharacters"],
      `${field}.maximumCharacters`,
      SPEECH_MAXIMUM_CHARACTERS_RANGE.minimum,
      SPEECH_MAXIMUM_CHARACTERS_RANGE.maximum,
    ),
  });
}

export const PICTURE_MAKER_SECRET_PURPOSE = "picture-maker";

function parsePictureMakerConfiguration(value: unknown): PictureMakerConfiguration | undefined {
  if (value === undefined) return undefined;
  const field = "configuration.pictureMaker";
  const input = record(value, field);
  rejectUnknown(
    input,
    [
      "company",
      "baseUrl",
      "secretRef",
      "model",
      "size",
      "timeoutMs",
      "usdMicrosPerPicture",
      "mostUsdCentsAMonth",
    ],
    field,
  );
  const size = string(input["size"], `${field}.size`);
  if (!/^([1-9][0-9]{2,3})x\1$/u.test(size))
    throw invalid(`${field}.size`, "must be a square written as WIDTHxHEIGHT");
  return Object.freeze({
    company: string(input["company"], `${field}.company`),
    baseUrl: connectionUrl(input["baseUrl"], `${field}.baseUrl`),
    secretRef: safeReference(input["secretRef"], `${field}.secretRef`),
    model: safeReference(input["model"], `${field}.model`),
    size,
    timeoutMs: integer(input["timeoutMs"], `${field}.timeoutMs`, 1_000, 300_000),
    usdMicrosPerPicture: integer(
      input["usdMicrosPerPicture"],
      `${field}.usdMicrosPerPicture`,
      0,
      10_000_000,
    ),
    mostUsdCentsAMonth: integer(
      input["mostUsdCentsAMonth"],
      `${field}.mostUsdCentsAMonth`,
      1,
      100_000,
    ),
  });
}

export const VOICE_FRONT_SECRET_PURPOSE = "voice-front-host";
export const PHONE_LINE_SECRET_PURPOSE = "phone-line";

function parseVoiceCallView(value: unknown, field: string): VoiceCallViewConfiguration {
  const input = record(value, field);
  rejectUnknown(input, ["keepSeconds", "keepPictures"], field);
  return Object.freeze({
    keepSeconds: integer(input["keepSeconds"], `${field}.keepSeconds`, 1, 30),
    keepPictures: integer(input["keepPictures"], `${field}.keepPictures`, 1, 16),
  });
}

function parsePlanWindowsLimit(
  value: unknown,
  field: string,
): NonNullable<VoiceCallConfiguration["fastWhilePlanLasts"]> {
  const { windows, ...limit } = record(value, field);
  if (
    !Array.isArray(windows) ||
    windows.length === 0 ||
    windows.length > 8 ||
    new Set(windows).size !== windows.length
  )
    throw invalid(`${field}.windows`, "must list one to eight different plan windows");
  return Object.freeze({
    ...parseJudgmentPlanLimit(limit, field),
    windows: Object.freeze(windows.map((name) => string(name, `${field}.windows`))),
  });
}

function parseVoiceCallConfiguration(value: unknown): VoiceCallConfiguration {
  const field = "configuration.voiceCall";
  const input = record(value, field);
  rejectUnknown(input, ["view", "quietSeconds", "fastWhilePlanLasts"], field);
  return Object.freeze({
    ...(input["view"] === undefined
      ? {}
      : { view: parseVoiceCallView(input["view"], `${field}.view`) }),
    quietSeconds: integer(input["quietSeconds"], `${field}.quietSeconds`, 10, 3600),
    ...(input["fastWhilePlanLasts"] === undefined
      ? {}
      : {
          fastWhilePlanLasts: parsePlanWindowsLimit(
            input["fastWhilePlanLasts"],
            `${field}.fastWhilePlanLasts`,
          ),
        }),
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

const CONNECTION_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/u;
function modelGatewayKind(value: unknown, field: string): ModelGatewayKind {
  const kind = MODEL_GATEWAYS.find((known) => known === value);
  if (kind === undefined) throw invalid(field, `must be one of ${MODEL_GATEWAYS.join(", ")}`);
  return kind;
}

function connectionUrl(value: unknown, field: string): string {
  const candidate = string(value, field);
  if (!candidate.startsWith("https:")) return loopbackHttpUrl(candidate, field);
  const parsed = URL.canParse(candidate) ? new URL(candidate) : undefined;
  if (!parsed || parsed.username || parsed.password || parsed.search || parsed.hash)
    throw invalid(field, "must be a plain HTTPS URL");
  return candidate;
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

function parseHttpListen(
  input: Record<string, unknown>,
):
  | { readonly listenHost: string; readonly listenPort: number }
  | { readonly listenSocketPath: string } {
  if (input["listenSocketPath"] !== undefined) {
    if (input["listenHost"] !== undefined || input["listenPort"] !== undefined)
      throw invalid(
        "configuration.http.listenSocketPath",
        "must not be combined with listenHost or listenPort",
      );
    return {
      listenSocketPath: absolutePath(
        input["listenSocketPath"],
        "configuration.http.listenSocketPath",
      ),
    };
  }
  const listenHost = string(input["listenHost"], "configuration.http.listenHost");
  if (listenHost !== "127.0.0.1" && listenHost !== "::1") {
    throw invalid("configuration.http.listenHost", "must be a loopback address");
  }
  return {
    listenHost,
    listenPort: integer(input["listenPort"], "configuration.http.listenPort", 0, 65_535),
  };
}

function parseHttpConfiguration(value: unknown): HttpConfiguration {
  const input = record(value, "configuration.http");
  rejectUnknown(
    input,
    ["listenHost", "listenPort", "listenSocketPath", "maximumBodyBytes", "heartbeatMilliseconds"],
    "configuration.http",
  );
  const listen = parseHttpListen(input);
  return Object.freeze({
    ...listen,
    maximumBodyBytes: integer(
      input["maximumBodyBytes"],
      "configuration.http.maximumBodyBytes",
      1,
      16 * 1024 * 1024,
    ),
    heartbeatMilliseconds: integer(
      input["heartbeatMilliseconds"],
      "configuration.http.heartbeatMilliseconds",
      10,
      300_000,
    ),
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

function parseIdentityConfiguration(value: unknown): IdentityConfiguration {
  const input = record(value, "configuration.identity");
  rejectUnknown(input, ["kind", "recentAuthentication"], "configuration.identity");
  if (input["kind"] !== "built-in") {
    throw invalid("configuration.identity.kind", "must select an installed authentication method");
  }
  return Object.freeze({
    kind: "built-in",
    recentAuthentication: parseRecentAuthenticationConfiguration(input["recentAuthentication"]),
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

function parseToolRoute(value: unknown, field: string): ToolRouteConfiguration {
  const input = record(value, field);
  rejectUnknown(
    input,
    ["hostId", "grantId", "capabilityRef", "capabilityVersion", "maximumBytes"],
    field,
  );
  return Object.freeze({
    hostId: safeReference(input["hostId"], `${field}.hostId`),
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
    const parsed = parseToolRoute(route, field);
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
    ...parseToolRoute(route, "configuration.runPolicy.coding"),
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

export const APPLE_PUSH_SECRET_PURPOSE = "apple-push";
export const PROJECTS_GITHUB_SECRET_PURPOSE = "projects-github";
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

const MAILBOX_NAME = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/u;
const MAILBOX_DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;

function parseMailbox(value: unknown): NonNullable<RunPolicyConfiguration["mailbox"]> {
  const field = "configuration.runPolicy.mailbox";
  const input = record(value, field);
  rejectUnknown(input, ["name", "domain", "incomingTokenSha256", "sendingService"], field);
  const name = string(input["name"], `${field}.name`);
  if (!MAILBOX_NAME.test(name)) throw invalid(`${field}.name`, "must be a lowercase mailbox name");
  const domain = string(input["domain"], `${field}.domain`);
  if (domain.length > 253 || !MAILBOX_DOMAIN.test(domain))
    throw invalid(`${field}.domain`, "must be a lowercase domain");
  const incomingTokenSha256 = string(input["incomingTokenSha256"], `${field}.incomingTokenSha256`);
  if (!/^[0-9a-f]{64}$/u.test(incomingTokenSha256))
    throw invalid(`${field}.incomingTokenSha256`, "must be a SHA-256 digest");
  const sendingService = input["sendingService"];
  if (sendingService !== undefined && sendingService !== "oracle")
    throw invalid(`${field}.sendingService`, "must be oracle");
  return Object.freeze({
    name,
    domain,
    incomingTokenSha256,
    ...(sendingService === undefined ? {} : { sendingService }),
  });
}

const PHONE_LINE_ENDPOINT = /^PJSIP\/(?:\{number\}@[A-Za-z0-9_-]{1,64}|practice)$/u;

function parsePhone(value: unknown): PhoneConfiguration {
  const field = "configuration.runPolicy.phone";
  const input = record(value, field);
  rejectUnknown(
    input,
    [
      "number",
      "country",
      "timeZone",
      "rates",
      "mostYenAMonth",
      "mostMinutesACall",
      "lateByMostMinutes",
      "talkModelRef",
      "translateModelRef",
      "line",
      "front",
    ],
    field,
  );
  const number = string(input["number"], `${field}.number`);
  if (!/^\+[1-9][0-9]{6,14}$/u.test(number))
    throw invalid(`${field}.number`, "must be a number in the international form");
  const country = string(input["country"], `${field}.country`);
  if (!/^[A-Z]{2}$/u.test(country)) throw invalid(`${field}.country`, "must be a country code");
  const timeZone = string(input["timeZone"], `${field}.timeZone`);
  if (!supportedTimeZone(timeZone)) throw invalid(`${field}.timeZone`, "must be a time zone");
  const rates = Object.entries(record(input["rates"], `${field}.rates`)).map(([kind, rate]) => {
    const at = `${field}.rates.${kind}`;
    if (!/^[A-Z][A-Z_]{1,31}$/u.test(kind)) throw invalid(at, "must be a kind of phone number");
    const priced = record(rate, at);
    rejectUnknown(priced, ["yenHundredths", "everySeconds"], at);
    return [
      kind,
      Object.freeze({
        yenHundredths: integer(priced["yenHundredths"], `${at}.yenHundredths`, 0, 100_000),
        everySeconds: integer(priced["everySeconds"], `${at}.everySeconds`, 1, 3600),
      }),
    ] as const;
  });
  if (rates.length === 0) throw invalid(`${field}.rates`, "must price at least one kind of number");
  return Object.freeze({
    number,
    country,
    timeZone,
    rates: Object.freeze(Object.fromEntries(rates)),
    mostYenAMonth: integer(input["mostYenAMonth"], `${field}.mostYenAMonth`, 0, 100_000),
    mostMinutesACall: integer(input["mostMinutesACall"], `${field}.mostMinutesACall`, 1, 60),
    lateByMostMinutes: integer(input["lateByMostMinutes"], `${field}.lateByMostMinutes`, 1, 1440),
    talkModelRef: safeReference(input["talkModelRef"], `${field}.talkModelRef`),
    translateModelRef: safeReference(input["translateModelRef"], `${field}.translateModelRef`),
    line: parsePhoneLine(input["line"], `${field}.line`),
    front: parsePhoneFront(input["front"], `${field}.front`),
  });
}

function parsePhoneLine(value: unknown, field: string): PhoneConfiguration["line"] {
  const input = record(value, field);
  rejectUnknown(
    input,
    ["url", "user", "secretRef", "endpoint", "ringSeconds", "incomingApp"],
    field,
  );
  const url = string(input["url"], `${field}.url`);
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(url))
    throw invalid(`${field}.url`, "must be a port on this machine");
  const endpoint = string(input["endpoint"], `${field}.endpoint`);
  if (!PHONE_LINE_ENDPOINT.test(endpoint))
    throw invalid(
      `${field}.endpoint`,
      "must be PJSIP/{number}@ and the name of the line, or PJSIP/practice",
    );
  return Object.freeze({
    url,
    user: safeReference(input["user"], `${field}.user`),
    secretRef: safeReference(input["secretRef"], `${field}.secretRef`),
    endpoint,
    ringSeconds: integer(input["ringSeconds"], `${field}.ringSeconds`, 5, 120),
    incomingApp: safeReference(input["incomingApp"], `${field}.incomingApp`),
  });
}

function parsePhoneFront(value: unknown, field: string): PhoneConfiguration["front"] {
  const input = record(value, field);
  rejectUnknown(
    input,
    ["app", "className", "method", "secretRef", "monthlyCreditMicros", "waitSeconds", "machines"],
    field,
  );
  const { machines } = input;
  if (!Array.isArray(machines) || machines.length === 0)
    throw invalid(`${field}.machines`, "must name at least one machine");
  return Object.freeze({
    app: safeReference(input["app"], `${field}.app`),
    className: safeReference(input["className"], `${field}.className`),
    method: safeReference(input["method"], `${field}.method`),
    secretRef: safeReference(input["secretRef"], `${field}.secretRef`),
    monthlyCreditMicros: integer(
      input["monthlyCreditMicros"],
      `${field}.monthlyCreditMicros`,
      0,
      1_000_000_000,
    ),
    waitSeconds: integer(input["waitSeconds"], `${field}.waitSeconds`, 10, 3600),
    machines: Object.freeze(
      machines.map((machine, index) => {
        const at = `${field}.machines[${index}]`;
        const read = record(machine, at);
        rejectUnknown(read, ["gpu", "cpu", "memoryMiB", "regionMultiplier", "idleSeconds"], at);
        return Object.freeze({
          gpu: safeReference(read["gpu"], `${at}.gpu`),
          cpu: integer(read["cpu"], `${at}.cpu`, 1, 64),
          memoryMiB: integer(read["memoryMiB"], `${at}.memoryMiB`, 1024, 524_288),
          regionMultiplier: nonNegativeNumber(read["regionMultiplier"], `${at}.regionMultiplier`),
          idleSeconds: integer(read["idleSeconds"], `${at}.idleSeconds`, 0, 3600),
        });
      }),
    ),
  });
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
      "reviewBudgetSeconds",
      "reviewSecondsPerItem",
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
    reviewMemoryUnusedDays: optional("reviewMemoryUnusedDays", 90, 7, 3_650),
    intervalMs: optional("intervalMs", 900_000, 60_000, 86_400_000),
    perCheckMs: optional("perCheckMs", 180_000, 10_000, 900_000),
    dailyCostMicros,
  });
}

function parseImportDuplicates(value: unknown): ImportDuplicateTuning {
  const field = "configuration.runPolicy.importDuplicates";
  const input = record(value, field);
  const keys = Object.keys(IMPORT_DUPLICATE_RANGES) as (keyof ImportDuplicateTuning)[];
  rejectUnknown(input, keys, field);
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
  return Object.freeze(tuning);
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
  rejectUnknown(input, ["socketPath", "projectModelSocketPath"], field);
  return Object.freeze({
    socketPath: absolutePath(input["socketPath"], `${field}.socketPath`),
    ...(input["projectModelSocketPath"] === undefined
      ? {}
      : {
          projectModelSocketPath: absolutePath(
            input["projectModelSocketPath"],
            `${field}.projectModelSocketPath`,
          ),
        }),
  });
}

function parseBrowser(value: unknown): NonNullable<RunPolicyConfiguration["browser"]> {
  const field = "configuration.runPolicy.browser";
  const input = record(value, field);
  rejectUnknown(
    input,
    [
      "maxOutputBytes",
      "maxTextChars",
      "responseReserveMs",
      "stepImageQuality",
      "navigationTimeoutMs",
      "actionTimeoutMs",
      "settleMs",
      "publicKeepDays",
      "slowAfterMs",
      "reopenAfterMs",
      "giveUpAfterMs",
      "refusalKeepHours",
      "handOver",
    ],
    field,
  );
  const reopenAfterMs = integer(input["reopenAfterMs"], `${field}.reopenAfterMs`, 500, 600_000);
  return Object.freeze({
    maxOutputBytes: integer(input["maxOutputBytes"], `${field}.maxOutputBytes`, 1024, 67_108_864),
    maxTextChars: integer(input["maxTextChars"], `${field}.maxTextChars`, 100, 1_000_000),
    responseReserveMs: integer(input["responseReserveMs"], `${field}.responseReserveMs`, 0, 60_000),
    stepImageQuality: integer(input["stepImageQuality"], `${field}.stepImageQuality`, 1, 100),
    navigationTimeoutMs: integer(
      input["navigationTimeoutMs"],
      `${field}.navigationTimeoutMs`,
      1000,
      600_000,
    ),
    actionTimeoutMs: integer(input["actionTimeoutMs"], `${field}.actionTimeoutMs`, 500, 600_000),
    settleMs: integer(input["settleMs"], `${field}.settleMs`, 50, 60_000),
    publicKeepDays: integer(input["publicKeepDays"], `${field}.publicKeepDays`, 1, 365),
    slowAfterMs: integer(input["slowAfterMs"], `${field}.slowAfterMs`, 500, 600_000),
    reopenAfterMs,
    giveUpAfterMs: integer(
      input["giveUpAfterMs"],
      `${field}.giveUpAfterMs`,
      reopenAfterMs + 1,
      600_000,
    ),
    refusalKeepHours: integer(input["refusalKeepHours"], `${field}.refusalKeepHours`, 1, 720),
    handOver: parseBrowserHandOver(input["handOver"], `${field}.handOver`),
  });
}

function parseBrowserHandOver(
  value: unknown,
  field: string,
): NonNullable<RunPolicyConfiguration["browser"]>["handOver"] {
  const input = record(value, field);
  rejectUnknown(input, ["controlSeconds", "warnSeconds"], field);
  const controlSeconds = integer(input["controlSeconds"], `${field}.controlSeconds`, 1, 3600);
  return Object.freeze({
    controlSeconds,
    warnSeconds: integer(input["warnSeconds"], `${field}.warnSeconds`, 0, controlSeconds - 1),
  });
}

const PROJECTS_GITHUB_REQUEST_TIMEOUT_SECONDS = 20;

function parseProjectsGithub(value: unknown): ProjectsGithubConfiguration {
  const field = "configuration.runPolicy.projectsGithub";
  const input = record(value, field);
  rejectUnknown(input, ["secretRef", "appId", "requestTimeoutSeconds"], field);
  const appId = string(input["appId"], `${field}.appId`);
  if (!/^[1-9][0-9]{0,18}$/u.test(appId))
    throw invalid(`${field}.appId`, "must be the App ID GitHub shows on the App's settings page");
  return Object.freeze({
    secretRef: safeReference(input["secretRef"], `${field}.secretRef`),
    appId,
    requestTimeoutSeconds:
      input["requestTimeoutSeconds"] === undefined
        ? PROJECTS_GITHUB_REQUEST_TIMEOUT_SECONDS
        : integer(input["requestTimeoutSeconds"], `${field}.requestTimeoutSeconds`, 1, 120),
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

function parseProjectPace(value: unknown): NonNullable<RunPolicyConfiguration["projectPace"]> {
  const field = "configuration.runPolicy.projectPace";
  const input = record(value, field);
  rejectUnknown(input, ["quietMinutes", "commandMinutes"], field);
  const quietMinutes = integer(input["quietMinutes"], `${field}.quietMinutes`, 1, 1440);
  return Object.freeze({
    quietMinutes,
    commandMinutes: integer(input["commandMinutes"], `${field}.commandMinutes`, quietMinutes, 1440),
  });
}

function parseRunEndings(value: unknown): NonNullable<RunPolicyConfiguration["runEndings"]> {
  const field = "configuration.runPolicy.runEndings";
  const input = record(value, field);
  rejectUnknown(input, ["goOn"], field);
  return Object.freeze({ goOn: boolean(input["goOn"], `${field}.goOn`) });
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

function parseJudgments(value: unknown): JudgmentsConfiguration {
  const field = "configuration.runPolicy.judgments";
  const input = record(value, field);
  rejectUnknown(input, JUDGMENT_KINDS, field);
  const judgments: JudgmentsConfiguration = Object.fromEntries(
    JUDGMENT_KINDS.filter((kind) => input[kind] !== undefined).map((kind) => [
      kind,
      parseJudgmentSettings(
        input[kind],
        `${field}.${kind}`,
        JUDGMENTS_THAT_STOP_FOR_THE_PLAN.includes(kind),
      ),
    ]),
  );
  for (const [one, other] of JUDGMENTS_USED_TOGETHER)
    if ((judgments[one] === undefined) !== (judgments[other] === undefined))
      throw invalid(field, `must configure ${one} and ${other} together`);
  return Object.freeze(judgments);
}

function parseJudgmentPlanLimit(value: unknown, field: string): JudgmentPlanLimit {
  const input = record(value, field);
  rejectUnknown(input, ["provider", "stopAtPercent"], field);
  return Object.freeze({
    provider: safeReference(input["provider"], `${field}.provider`),
    stopAtPercent: integer(input["stopAtPercent"], `${field}.stopAtPercent`, 1, 100),
  });
}

function parseJudgmentSettings(
  value: unknown,
  field: string,
  stopsForThePlan: boolean,
): JudgmentSettings {
  const input = record(value, field);
  rejectUnknown(
    input,
    ["modelRef", "minConfidence", "timeoutMs", ...(stopsForThePlan ? ["plan"] : [])],
    field,
  );
  return Object.freeze({
    modelRef: safeReference(input["modelRef"], `${field}.modelRef`),
    minConfidence: integer(
      input["minConfidence"],
      `${field}.minConfidence`,
      0,
      JUDGMENT_CONFIDENCE_MAXIMUM,
    ),
    timeoutMs: integer(input["timeoutMs"], `${field}.timeoutMs`, 500, 60_000),
    ...(stopsForThePlan ? { plan: parseJudgmentPlanLimit(input["plan"], `${field}.plan`) } : {}),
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

function parseDeveloperJudgement(value: unknown): DeveloperJudgementConfiguration {
  const field = "configuration.runPolicy.developerJudgement";
  const input = record(value, field);
  rejectUnknown(input, Object.keys(DEVELOPER_JUDGEMENT_DEFAULTS), field);
  const limit = (key: keyof DeveloperJudgementConfiguration, minimum: number, maximum: number) =>
    input[key] === undefined
      ? DEVELOPER_JUDGEMENT_DEFAULTS[key]
      : integer(input[key], `${field}.${key}`, minimum, maximum);
  return Object.freeze({
    minimumRounds: limit("minimumRounds", 1, 1000),
    confidencePermille: limit("confidencePermille", 500, 999),
    fastAnswerSeconds: limit("fastAnswerSeconds", 1, 600),
    fastSharePermille: limit("fastSharePermille", 1, 1000),
    silentReviews: limit("silentReviews", 1, 100),
    repeatedFailures: limit("repeatedFailures", 1, 100),
    repeatedFailureDays: limit("repeatedFailureDays", 1, 90),
    followUpMinutes: limit("followUpMinutes", 1, 1440),
    waitedForOthersSeconds: limit("waitedForOthersSeconds", 1, 600),
    endingsToReview: limit("endingsToReview", 1, 1000),
    scrollSecondsToJudge: limit("scrollSecondsToJudge", 1, 3600),
  });
}

function parseFileDiff(value: unknown): FileDiffConfiguration {
  const field = "configuration.runPolicy.fileDiff";
  const input = record(value, field);
  rejectUnknown(input, ["maximumBytes", "timeoutMilliseconds"], field);
  return Object.freeze({
    maximumBytes: integer(input["maximumBytes"], `${field}.maximumBytes`, 1, 64 * 1024 * 1024),
    timeoutMilliseconds: integer(
      input["timeoutMilliseconds"],
      `${field}.timeoutMilliseconds`,
      1,
      60_000,
    ),
  });
}

function parseSkills(value: unknown): SkillsConfiguration {
  const field = "configuration.runPolicy.skills";
  const input = record(value, field);
  rejectUnknown(
    input,
    ["indexWindowShare", "maximumFiles", "maximumBytes", "trials", "import"],
    field,
  );
  const indexWindowShare = unitInterval(input["indexWindowShare"], `${field}.indexWindowShare`);
  if (indexWindowShare <= 0 || indexWindowShare > 0.2)
    throw invalid(`${field}.indexWindowShare`, "must be greater than 0 and at most 0.2");
  return Object.freeze({
    indexWindowShare,
    maximumFiles: integer(input["maximumFiles"], `${field}.maximumFiles`, 1, 1000),
    maximumBytes: integer(input["maximumBytes"], `${field}.maximumBytes`, 1024, 16 * 1024 * 1024),
    ...(input["trials"] === undefined
      ? {}
      : { trials: parseSkillTrials(input["trials"], `${field}.trials`) }),
    ...(input["import"] === undefined
      ? {}
      : { import: parseSkillImport(input["import"], `${field}.import`) }),
  });
}

function parseSkillImport(value: unknown, field: string): SkillImportConfiguration {
  const input = record(value, field);
  rejectUnknown(input, ["maximumFiles", "maximumBytes"], field);
  return Object.freeze({
    maximumFiles: integer(input["maximumFiles"], `${field}.maximumFiles`, 1, 10_000),
    maximumBytes: integer(input["maximumBytes"], `${field}.maximumBytes`, 1024, 64 * 1024 * 1024),
  });
}

function parseSkillTrials(value: unknown, field: string): SkillTrialsConfiguration {
  const input = record(value, field);
  rejectUnknown(input, ["attemptMicros", "dailyMicros", "askForDays"], field);
  const attemptMicros = integer(input["attemptMicros"], `${field}.attemptMicros`, 1, 1_000_000_000);
  return Object.freeze({
    attemptMicros,
    dailyMicros: integer(
      input["dailyMicros"],
      `${field}.dailyMicros`,
      attemptMicros,
      1_000_000_000_000,
    ),
    askForDays: integer(input["askForDays"], `${field}.askForDays`, 1, 90),
  });
}

function parseRunPolicy(value: unknown): RunPolicyConfiguration {
  const input = record(value, "configuration.runPolicy");
  rejectUnknown(
    input,
    [
      "version",
      "approvalBodyPreviewCharacters",
      "toolRefusals",
      "judgments",
      "freezeThreadPrompts",
      "operator",
      "cacheAlert",
      "fileDiff",
      "skills",
      "requestTextRetentionDays",
      "machineSampleRetentionDays",
      "dailySpendBudgetMicros",
      "developerJudgement",
      "memoryLimit",
      "runEndings",
      "coding",
      "publicSearch",
      "publicFetch",
      "automaticReview",
      "applePush",
      "projectsGithub",
      "projectPace",
      "device",
      "homeFeed",
      "searchAsk",
      "perception",
      "proactive",
      "appConnections",
      "mailbox",
      "phone",
      "importDuplicates",
      "realEval",
      "inbox",
      "userComputers",
      "browser",
    ],
    "configuration.runPolicy",
  );
  const memoryLimit = integer(input["memoryLimit"], "configuration.runPolicy.memoryLimit", 1, 1000);
  return Object.freeze({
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
    ...(input["judgments"] === undefined ? {} : { judgments: parseJudgments(input["judgments"]) }),
    ...(input["runEndings"] === undefined
      ? {}
      : { runEndings: parseRunEndings(input["runEndings"]) }),
    ...(input["publicSearch"] === undefined
      ? {}
      : { publicSearch: parsePublicSearchRoute(input["publicSearch"]) }),
    ...(input["publicFetch"] === undefined
      ? {}
      : { publicFetch: parsePublicFetchRoute(input["publicFetch"]) }),
    ...(input["coding"] === undefined ? {} : { coding: parseCodingRoute(input["coding"]) }),
    ...(input["automaticReview"] === undefined
      ? {}
      : { automaticReview: parseAutomaticReview(input["automaticReview"]) }),
    ...(input["applePush"] === undefined ? {} : { applePush: parseApplePush(input["applePush"]) }),
    ...(input["projectsGithub"] === undefined
      ? {}
      : { projectsGithub: parseProjectsGithub(input["projectsGithub"]) }),
    ...(input["projectPace"] === undefined
      ? {}
      : { projectPace: parseProjectPace(input["projectPace"]) }),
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
    ...(input["mailbox"] === undefined ? {} : { mailbox: parseMailbox(input["mailbox"]) }),
    ...(input["phone"] === undefined ? {} : { phone: parsePhone(input["phone"]) }),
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
    ...(input["fileDiff"] === undefined ? {} : { fileDiff: parseFileDiff(input["fileDiff"]) }),
    ...(input["skills"] === undefined ? {} : { skills: parseSkills(input["skills"]) }),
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
    ...(input["developerJudgement"] === undefined
      ? {}
      : { developerJudgement: parseDeveloperJudgement(input["developerJudgement"]) }),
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

function assertLookedAtByJudgments(
  pictureMaker: PictureMakerConfiguration | undefined,
  runPolicy: ProductConfiguration["runPolicy"],
  secretReferences: Parameters<typeof assertIdentitySecretReference>[0],
): void {
  if (pictureMaker) {
    assertIdentitySecretReference(
      secretReferences,
      pictureMaker.secretRef,
      PICTURE_MAKER_SECRET_PURPOSE,
      "configuration.pictureMaker.secretRef",
    );
    if (!runPolicy?.judgments?.lookAllowed)
      throw invalid(
        "configuration.pictureMaker",
        "requires configuration.runPolicy.judgments.lookAllowed, which looks at every picture",
      );
  }
  const phone = runPolicy?.phone;
  if (phone) {
    assertIdentitySecretReference(
      secretReferences,
      phone.line.secretRef,
      PHONE_LINE_SECRET_PURPOSE,
      "configuration.runPolicy.phone.line.secretRef",
    );
    assertIdentitySecretReference(
      secretReferences,
      phone.front.secretRef,
      VOICE_FRONT_SECRET_PURPOSE,
      "configuration.runPolicy.phone.front.secretRef",
    );
    for (const kind of PHONE_JUDGMENT_KINDS)
      if (!runPolicy?.judgments?.[kind])
        throw invalid(
          "configuration.runPolicy.phone",
          `requires configuration.runPolicy.judgments.${kind}, which checks what a call agrees to`,
        );
  }
}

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
      "http",
      "identity",
      "speech",
      "pictureMaker",
      "voiceCall",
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
  if (!isRuntimePartition(stateRoot, runtimeDirectory)) {
    throw invalid(
      "configuration.runtimeDirectory",
      "must be the state-root runtime partition or one release directory inside it",
    );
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
  const speech =
    input["speech"] === undefined ? undefined : parseSpeechConfiguration(input["speech"]);
  const pictureMaker = parsePictureMakerConfiguration(input["pictureMaker"]);
  const voiceCall =
    input["voiceCall"] === undefined ? undefined : parseVoiceCallConfiguration(input["voiceCall"]);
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
  const connections = modelDescriptors.flatMap(({ role, provider }) =>
    role === "primary" ? [provider] : [],
  );
  if (connections.length === 0)
    throw invalid("configuration.modelDescriptors", "must contain a primary");
  if (new Set(connections).size !== connections.length)
    throw invalid("configuration.modelDescriptors", "must contain one primary for each connection");
  if (modelDescriptors.filter(({ role }) => role === "embedding").length !== 1)
    throw invalid("configuration.modelDescriptors", "must contain exactly one embedding");

  const memory = record(input["memory"], "configuration.memory");
  rejectUnknown(
    memory,
    [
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
  if (
    identity &&
    secretReferences.filter((entry) => entry.purpose === "thread-search").length !== 1
  )
    throw invalid(
      "configuration.secretReferences",
      "must declare exactly one thread-search secret",
    );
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
  if (runPolicy?.projectsGithub) {
    if (!runPolicy.userComputers?.projectModelSocketPath)
      throw invalid(
        "configuration.runPolicy.projectsGithub",
        "requires configuration.runPolicy.userComputers.projectModelSocketPath, because the code is written in project computers",
      );
    assertIdentitySecretReference(
      secretReferences,
      runPolicy.projectsGithub.secretRef,
      PROJECTS_GITHUB_SECRET_PURPOSE,
      "configuration.runPolicy.projectsGithub.secretRef",
    );
  }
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
  if (speech && "magpieModelRef" in speech) {
    const descriptor = modelDescriptors.find(({ ref }) => ref === speech.magpieModelRef);
    if (
      descriptor?.role !== "primary" ||
      (descriptor.gateway ?? DEFAULT_MODEL_GATEWAY) !== "magpie"
    )
      throw invalid("configuration.speech.magpieModelRef", "must name a model reached by Magpie");
  } else if (speech && secretReferences.filter(({ ref }) => ref === speech.secretRef).length !== 1)
    throw invalid("configuration.speech.secretRef", "must reference exactly one secret");
  assertLookedAtByJudgments(pictureMaker, runPolicy, secretReferences);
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
    ...(http === undefined ? {} : { http }),
    ...(identity === undefined ? {} : { identity }),
    ...(speech === undefined ? {} : { speech }),
    ...(pictureMaker === undefined ? {} : { pictureMaker }),
    ...(voiceCall === undefined ? {} : { voiceCall }),
    modelDescriptors,
    memory: Object.freeze({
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
