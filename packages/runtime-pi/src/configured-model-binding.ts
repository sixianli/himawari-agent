import {
  type Api,
  type ApiKeyAuth,
  createProvider,
  InMemoryCredentialStore,
  type Model,
  type ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi, openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import {
  getBuiltinClassifierModels,
  getBuiltinProviders,
} from "@earendil-works/pi-ai/providers/all";
import { withOpenCodeSessionHeader } from "@earendil-works/pi-ai/providers/opencode-headers";
import type { CreateModelRuntimeOptions, ModelRuntime } from "@earendil-works/pi-coding-agent";
import type {
  ModelDescriptor,
  ModelInvocationPricing,
  ModelSecretRequirement,
} from "@himawari-agent/application/runtime-port";
import {
  DEFAULT_MODEL_GATEWAY,
  type ModelGatewayKind,
} from "@himawari-agent/application/runtime-port";
import { type ModelGateway, modelGateway } from "./model-gateway.js";
import type {
  PiClassifierBinding,
  PiClassifierBindingPort,
  PiModelBinding,
  PiModelBindingPort,
} from "./pi-runtime-adapter.js";

const PI_CLAUDE_PROVIDER = "anthropic";
const PI_PROVIDER_NAMES: ReadonlySet<string> = new Set(getBuiltinProviders());
const THINKING_OFF_EFFORT = "none";

const MODEL_THINKING_LEVEL_MAPS: Readonly<Record<string, ThinkingLevelMap>> = Object.freeze({
  "deepseek/deepseek-v4.1-flash": Object.freeze({
    minimal: null,
    low: "low",
    medium: null,
    high: "high",
    max: "max",
  }),
});

function advertisedThinkingLevelMap(levels: readonly string[]): ThinkingLevelMap {
  const map: ThinkingLevelMap = {};
  for (const level of ["minimal", "low", "medium", "high", "xhigh", "max"] as const)
    map[level] = levels.includes(level) ? level : null;
  return map;
}

function offLevelFor(
  descriptor: ConfiguredPiModelDescriptor,
  published: Model<Api> | undefined,
): string | null {
  if (descriptor.reasoningRequired) return null;
  if (descriptor.thinkingLevels?.includes("off")) return THINKING_OFF_EFFORT;
  const protocol = descriptor.nativeApi ?? descriptor.api;
  const publishedOff = published?.api === protocol ? published.thinkingLevelMap?.off : undefined;
  if (protocol === "anthropic-messages") return publishedOff === null ? null : THINKING_OFF_EFFORT;
  return publishedOff ?? null;
}

function thinkingLevelMap(
  descriptor: ConfiguredPiModelDescriptor,
  published: Model<Api> | undefined,
): ThinkingLevelMap | undefined {
  if (!descriptor.reasoning) return undefined;
  return {
    ...MODEL_THINKING_LEVEL_MAPS[descriptor.model],
    ...(descriptor.thinkingLevels === undefined
      ? {}
      : advertisedThinkingLevelMap(descriptor.thinkingLevels)),
    off: offLevelFor(descriptor, published),
  };
}

export interface PiModelCost {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export interface PiModelAdmissionCost {
  readonly pricing: ModelInvocationPricing;
  readonly estimatedCostMicros: number;
}

export interface ConfiguredPiModelDescriptor extends ModelDescriptor {
  readonly provider: string;
  readonly gateway?: ModelGatewayKind;
  readonly routingClass: "primary";
  readonly secretRequirement: ModelSecretRequirement;
  readonly name: string;
  readonly api: "openai-completions";
  readonly nativeApi?: "anthropic-messages";
  readonly baseUrl: string;
  readonly reasoning: boolean;
  readonly reasoningRequired?: boolean;
  readonly thinkingLevels?: readonly string[];
  readonly input: readonly ("text" | "image")[];
  readonly cost: PiModelCost;
  readonly contextWindow: number;
  readonly maxTokens: number;
}

export interface PiProviderSecretSource {
  readonly productionSuitable: boolean;
  resolve(secretRef: string, secretVersion: string): Promise<string>;
}

export type PiModelRuntime = ModelRuntime;

export interface PiModelRuntimeFactory {
  create(options: CreateModelRuntimeOptions): Promise<ModelRuntime>;
}

export interface ConfiguredPiModelBindingPortOptions {
  readonly descriptors: readonly ConfiguredPiModelDescriptor[];
  readonly secretSource: PiProviderSecretSource;
  readonly runtimeFactory?: PiModelRuntimeFactory;
  readonly onUnpricedAnswer?: (answeredBy: string) => void;
}

async function defaultRuntimeFactory(options: CreateModelRuntimeOptions): Promise<ModelRuntime> {
  const piSdk: typeof import("@earendil-works/pi-coding-agent") = await import(
    "@earendil-works/pi-coding-agent"
  );
  return piSdk.ModelRuntime.create(options);
}

function assertNonEmpty(value: string, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be non-empty`);
  }
}

function assertPositiveInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${field} must be a positive safe integer`);
  }
}

function assertNonNegativeFinite(value: number, field: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${field} must be a non-negative finite number`);
  }
}

const gatewayOf = (descriptor: ConfiguredPiModelDescriptor): ModelGateway =>
  modelGateway(descriptor.gateway ?? DEFAULT_MODEL_GATEWAY);

function assertConnectionUrl(value: string, field: string): void {
  const url = new URL(value);
  const loopback =
    url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (!loopback && url.protocol !== "https:")
    throw new TypeError(`${field} must be a loopback HTTP URL or an HTTPS URL`);
}

function freezeDescriptor(descriptor: ConfiguredPiModelDescriptor): ConfiguredPiModelDescriptor {
  return Object.freeze({
    ...descriptor,
    input: Object.freeze([...descriptor.input]),
    cost: Object.freeze({ ...descriptor.cost }),
    capabilities: Object.freeze([...descriptor.capabilities]),
    secretRequirement: Object.freeze({ ...descriptor.secretRequirement }),
  });
}

function validateDescriptor(descriptor: ConfiguredPiModelDescriptor, index: number): void {
  const field = `descriptors[${index}]`;
  for (const [name, value] of [
    ["ref", descriptor.ref],
    ["provider", descriptor.provider],
    ["model", descriptor.model],
    ["version", descriptor.version],
    ["name", descriptor.name],
    ["secretRequirement.secretRef", descriptor.secretRequirement.secretRef],
    ["secretRequirement.secretVersion", descriptor.secretRequirement.secretVersion],
    ["secretRequirement.purpose", descriptor.secretRequirement.purpose],
  ] as const) {
    assertNonEmpty(value, `${field}.${name}`);
  }
  if (PI_PROVIDER_NAMES.has(descriptor.provider))
    throw new TypeError(`${field}.provider is unsupported`);
  if (
    descriptor.reasoningRequired !== undefined &&
    (typeof descriptor.reasoningRequired !== "boolean" ||
      (descriptor.reasoningRequired && !descriptor.reasoning))
  ) {
    throw new TypeError(`${field}.reasoningRequired requires reasoning capability`);
  }
  if (descriptor.baseUrl === undefined) throw new TypeError(`${field}.baseUrl is required`);
  assertConnectionUrl(descriptor.baseUrl, `${field}.baseUrl`);
  if (descriptor.routingClass !== "primary")
    throw new TypeError("PI_MODEL_BINDING_REQUIRES_ONE_PRIMARY");
  if (descriptor.api !== "openai-completions") throw new TypeError(`${field}.api is unsupported`);
  if (descriptor.nativeApi !== undefined && descriptor.nativeApi !== "anthropic-messages")
    throw new TypeError(`${field}.nativeApi is unsupported`);
  if (descriptor.input.length === 0 || !descriptor.input.includes("text")) {
    throw new TypeError(`${field}.input must include text`);
  }
  if (new Set(descriptor.input).size !== descriptor.input.length) {
    throw new TypeError(`${field}.input must not contain duplicates`);
  }
  if (descriptor.capabilities.length === 0 || !descriptor.capabilities.includes("text")) {
    throw new TypeError(`${field}.capabilities must include text`);
  }
  assertPositiveInteger(descriptor.priority, `${field}.priority`);
  assertPositiveInteger(descriptor.contextWindow, `${field}.contextWindow`);
  assertPositiveInteger(descriptor.maxTokens, `${field}.maxTokens`);
  if (descriptor.maxTokens > 32768) throw new TypeError(`${field}.maxTokens must not exceed 32768`);
  for (const [name, value] of Object.entries(descriptor.cost)) {
    assertNonNegativeFinite(value, `${field}.cost.${name}`);
  }
}

export function admissionCostForConfiguredPiModel(
  descriptor: ConfiguredPiModelDescriptor,
): PiModelAdmissionCost {
  const estimatedCostMicros = Math.ceil(
    descriptor.contextWindow *
      Math.max(descriptor.cost.input, descriptor.cost.cacheRead, descriptor.cost.cacheWrite) +
      descriptor.maxTokens * descriptor.cost.output,
  );
  if (!Number.isSafeInteger(estimatedCostMicros) || estimatedCostMicros < 0) {
    throw new TypeError("PI_MODEL_ADMISSION_ESTIMATE_UNSAFE");
  }
  return Object.freeze({
    pricing: Object.freeze({ ...descriptor.cost }),
    estimatedCostMicros,
  });
}

const HOST_SECRET_SOURCE = "himawari-host-secret";

function hostSecretAuth(): ApiKeyAuth {
  return {
    name: "Himawari host-managed model key",
    check: async () => ({ type: "api_key", source: HOST_SECRET_SOURCE }),
    resolve: async ({ credential }) => {
      const key = credential?.type === "api_key" ? credential.key : undefined;
      return typeof key === "string" && key.length > 0
        ? { auth: { apiKey: key }, source: HOST_SECRET_SOURCE }
        : undefined;
    },
  };
}

type ClassifierPictures = Pick<PiClassifierBinding["model"], "input" | "compat">;

function picturesPublishedFor(gateway: ModelGateway, model: string): ClassifierPictures {
  const named = gateway.publishedName(model);
  const published = getBuiltinProviders().flatMap((provider) =>
    getBuiltinClassifierModels(provider)
      .filter(({ id, api }) => id === (named?.id ?? model) && api === "typesafe-system-one")
      .map(({ input, compat }) => ({ provider, input, compat })),
  );
  const listed = published.find(({ provider }) => provider === named?.provider) ?? published[0];
  if (listed === undefined) return { input: ["text"] };
  return { input: listed.input, ...(listed.compat ? { compat: listed.compat } : {}) };
}

type PublishedModel = (descriptor: ConfiguredPiModelDescriptor) => Model<Api> | undefined;

function vendorModelOf(descriptor: ConfiguredPiModelDescriptor): string {
  return gatewayOf(descriptor).publishedName(descriptor.model)?.id ?? descriptor.model;
}

function isClaude(vendorModel: string): boolean {
  return vendorModel.startsWith("claude-");
}

interface MessagesRequestTraits {
  readonly allowEmptySignature?: boolean;
  readonly forceAdaptiveThinking?: boolean;
  readonly supportsTemperature?: boolean;
  readonly supportsMidConvoEffort?: boolean;
}

function requestTraitsOf(builtIn: Model<Api> | undefined): MessagesRequestTraits {
  const compat = (builtIn?.compat ?? {}) as MessagesRequestTraits;
  return {
    ...(compat.allowEmptySignature === undefined
      ? {}
      : { allowEmptySignature: compat.allowEmptySignature }),
    ...(compat.forceAdaptiveThinking === undefined
      ? {}
      : { forceAdaptiveThinking: compat.forceAdaptiveThinking }),
    ...(compat.supportsTemperature === undefined
      ? {}
      : { supportsTemperature: compat.supportsTemperature }),
    ...(compat.supportsMidConvoEffort === undefined
      ? {}
      : { supportsMidConvoEffort: compat.supportsMidConvoEffort }),
  };
}

const CLAUDE_RELEASE = /^(claude-[a-z]+)-(\d+)(?:-(\d{1,2}))?$/u;

export function builtInClaudeFor(
  vendorModel: string,
  known: readonly Model<Api>[],
): Model<Api> | undefined {
  const exact = known.find(({ id }) => id === vendorModel);
  if (exact !== undefined) return exact;
  const family = CLAUDE_RELEASE.exec(vendorModel)?.[1];
  if (family === undefined) return undefined;
  return known
    .flatMap((model) => {
      const release = CLAUDE_RELEASE.exec(model.id);
      return release?.[1] === family
        ? [{ model, order: Number(release[2]) * 100 + Number(release[3] ?? 0) }]
        : [];
    })
    .sort((left, right) => right.order - left.order)[0]?.model;
}

function publishedModelIn(runtime: ModelRuntime): PublishedModel {
  return (descriptor) => {
    const vendorModel = vendorModelOf(descriptor);
    const published = gatewayOf(descriptor).publishedName(descriptor.model);
    return (
      (published === null ? undefined : runtime.getModel(published.provider, published.id)) ??
      (isClaude(vendorModel)
        ? builtInClaudeFor(vendorModel, runtime.getModels(PI_CLAUDE_PROVIDER))
        : undefined)
    );
  };
}

function takesNamedLevels(
  descriptor: ConfiguredPiModelDescriptor,
  published: Model<Api> | undefined,
): boolean {
  return (
    published?.api !== "anthropic-messages" &&
    (descriptor.thinkingLevels ?? []).some((level) => level !== "off")
  );
}

export interface ModelPictureLimits {
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly maxBytes: number;
  readonly jpegQuality: number;
}

const PICTURE_LIMITS_WHEN_UNPUBLISHED: ModelPictureLimits = Object.freeze({
  maxWidth: 2000,
  maxHeight: 2000,
  maxBytes: 4.5 * 1024 * 1024,
  jpegQuality: 80,
});

export function pictureLimitsOf(
  model: Pick<Model<Api>, "input" | "inputLimits">,
): ModelPictureLimits | null {
  if (!model.input.includes("image")) return null;
  const published = model.inputLimits?.images?.resize;
  const otherwise = PICTURE_LIMITS_WHEN_UNPUBLISHED;
  return {
    maxWidth: published?.maxWidth ?? otherwise.maxWidth,
    maxHeight: published?.maxHeight ?? otherwise.maxHeight,
    maxBytes: published?.maxBytes ?? otherwise.maxBytes,
    jpegQuality: published?.jpegQuality ?? otherwise.jpegQuality,
  };
}

function providerModel(
  descriptor: ConfiguredPiModelDescriptor,
  publishedModel: PublishedModel,
): Model<Api> {
  const gateway = gatewayOf(descriptor);
  const addresses = gateway.addresses(descriptor.baseUrl);
  const published = publishedModel(descriptor);
  const levelMap = thinkingLevelMap(descriptor, published);
  const common = {
    id: descriptor.model,
    name: descriptor.name,
    provider: descriptor.provider,
    reasoning: descriptor.reasoning,
    ...(levelMap === undefined ? {} : { thinkingLevelMap: levelMap }),
    input: [...descriptor.input],
    cost: { ...descriptor.cost },
    contextWindow: descriptor.contextWindow,
    maxTokens: descriptor.maxTokens,
    ...(published?.inputLimits === undefined ? {} : { inputLimits: published.inputLimits }),
  };
  const messages = descriptor.nativeApi === "anthropic-messages";
  if (gateway.requestsAsPublished && published !== undefined)
    return {
      ...common,
      api: published.api,
      baseUrl: messages ? addresses.messages : addresses.completions,
      ...(published.compat === undefined ? {} : { compat: published.compat }),
    } as Model<Api>;
  if (messages)
    return {
      ...common,
      api: "anthropic-messages",
      baseUrl: addresses.messages,
      compat: {
        allowEmptySignature: !isClaude(vendorModelOf(descriptor)),
        ...(takesNamedLevels(descriptor, published) ? { forceAdaptiveThinking: true } : {}),
        ...requestTraitsOf(published),
        supportsLongCacheRetention: true,
        supportsMidConvoSystemMessages: true,
        supportsMidConvoToolChanges: true,
      },
    } as Model<Api>;
  return {
    ...common,
    api: descriptor.api,
    baseUrl: addresses.completions,
    compat: {
      maxTokensField: "max_tokens",
      supportsDeveloperRole: true,
      supportsUsageInStreaming: true,
      supportsStrictMode: descriptor.capabilities.includes("structured_outputs"),
      sendSessionAffinityHeaders: true,
      supportsLongCacheRetention: false,
    },
  } as Model<Api>;
}

const connectionKey = (descriptor: ConfiguredPiModelDescriptor): string =>
  JSON.stringify([
    descriptor.provider,
    descriptor.gateway ?? DEFAULT_MODEL_GATEWAY,
    descriptor.baseUrl,
    descriptor.secretRequirement.secretRef,
  ]);

const sameConnections = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
  left.size === right.size && [...left].every((connection) => right.has(connection));

function byProvider(
  descriptors: readonly ConfiguredPiModelDescriptor[],
): ReadonlyMap<string, readonly ConfiguredPiModelDescriptor[]> {
  return new Map(
    [...new Set(descriptors.map(({ provider }) => provider))].map((provider) => [
      provider,
      descriptors.filter((descriptor) => descriptor.provider === provider),
    ]),
  );
}

const connectionsOf = (descriptors: readonly ConfiguredPiModelDescriptor[]): ReadonlySet<string> =>
  new Set(descriptors.map(connectionKey));

function bindableDescriptors(
  candidates: readonly ConfiguredPiModelDescriptor[],
): readonly ConfiguredPiModelDescriptor[] {
  if (
    candidates.length === 0 ||
    connectionsOf(candidates).size !== new Set(candidates.map(({ provider }) => provider)).size ||
    new Set(candidates.map(({ ref }) => ref)).size !== candidates.length
  ) {
    throw new TypeError("PI_MODEL_BINDING_REQUIRES_ONE_PRIMARY");
  }
  const descriptors = candidates.map(freezeDescriptor);
  descriptors.forEach(validateDescriptor);
  return Object.freeze(descriptors);
}

export class ConfiguredPiModelBindingPort implements PiModelBindingPort, PiClassifierBindingPort {
  #descriptors: readonly ConfiguredPiModelDescriptor[];
  #byRef: ReadonlyMap<string, ConfiguredPiModelDescriptor>;
  readonly #secretSource: PiProviderSecretSource;
  readonly #runtimeFactory: PiModelRuntimeFactory;
  readonly #onUnpricedAnswer: ((answeredBy: string) => void) | undefined;
  readonly #unpricedAnswers = new Set<string>();
  #runtime: ModelRuntime | undefined;
  #initialization: Promise<ModelRuntime> | undefined;

  constructor(options: ConfiguredPiModelBindingPortOptions) {
    if (!options.secretSource.productionSuitable) {
      throw new TypeError("PI_UNSAFE_PROVIDER_SECRET_SOURCE");
    }
    this.#descriptors = bindableDescriptors(options.descriptors);
    this.#byRef = new Map(this.#descriptors.map((descriptor) => [descriptor.ref, descriptor]));
    this.#secretSource = options.secretSource;
    this.#runtimeFactory = options.runtimeFactory ?? { create: defaultRuntimeFactory };
    this.#onUnpricedAnswer = options.onUnpricedAnswer;
  }

  configuredDescriptors(): readonly ConfiguredPiModelDescriptor[] {
    return this.#descriptors.map((descriptor) => freezeDescriptor(descriptor));
  }

  async resolve(modelRef: string): Promise<PiModelBinding> {
    const descriptor = this.#byRef.get(modelRef);
    if (descriptor === undefined) throw new Error("PI_MODEL_REF_NOT_CONFIGURED");
    const runtime = await this.runtime();
    const model = runtime.getModel(descriptor.provider, descriptor.model);
    if (model === undefined) throw new Error("PI_MODEL_NOT_REGISTERED");
    return {
      model: model as Model<Api>,
      modelRuntime: runtime,
      descriptor,
      admissionCost: admissionCostForConfiguredPiModel(descriptor),
      ...(gatewayOf(descriptor).namesTheAnsweringModel ? {} : { answersAs: descriptor.model }),
      pricingOfAnswer: (answeredBy) => this.#pricingOfAnswer(answeredBy),
      resolveSecret: () => this.#secretFor(descriptor),
    };
  }

  #pricingOfAnswer(answeredBy: string): ModelInvocationPricing | null {
    const listed = this.#descriptors.find(({ model }) => model === answeredBy);
    if (listed !== undefined) return listed.cost;
    if (!this.#unpricedAnswers.has(answeredBy)) {
      this.#unpricedAnswers.add(answeredBy);
      this.#onUnpricedAnswer?.(answeredBy);
    }
    return null;
  }

  async resolveClassifier(modelRef: string): Promise<PiClassifierBinding> {
    const connection = this.#descriptors.find(({ provider }) =>
      modelRef.startsWith(`${provider}:`),
    );
    if (connection === undefined) throw new Error("PI_MODEL_REF_NOT_CONFIGURED");
    const id = modelRef.slice(connection.provider.length + 1);
    const gateway = gatewayOf(connection);
    return {
      model: {
        type: "classifier",
        id,
        name: id,
        api: "typesafe-system-one",
        provider: connection.provider,
        baseUrl: gateway.addresses(connection.baseUrl).judgments,
        ...picturesPublishedFor(gateway, id),
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: connection.contextWindow,
      },
      resolveSecret: () => this.#secretFor(connection),
    };
  }

  async #secretFor({ secretRequirement }: ConfiguredPiModelDescriptor): Promise<string> {
    const secret = await this.#secretSource.resolve(
      secretRequirement.secretRef,
      secretRequirement.secretVersion,
    );
    if (typeof secret !== "string" || secret.trim().length === 0)
      throw new Error("PI_PROVIDER_SECRET_UNAVAILABLE");
    return secret;
  }

  async replaceDescriptors(next: readonly ConfiguredPiModelDescriptor[]): Promise<void> {
    const descriptors = bindableDescriptors(next);
    if (!sameConnections(connectionsOf(descriptors), connectionsOf(this.#descriptors)))
      throw new TypeError("PI_MODEL_BINDING_REQUIRES_ONE_PRIMARY");
    this.#descriptors = descriptors;
    this.#byRef = new Map(descriptors.map((descriptor) => [descriptor.ref, descriptor]));
    const runtime =
      this.#runtime ?? (await this.#initialization?.catch(() => undefined)) ?? undefined;
    if (runtime !== undefined && this.#descriptors === descriptors)
      await this.registerProvider(runtime);
  }

  async close(): Promise<void> {
    await this.#initialization?.catch(() => undefined);
    this.#runtime = undefined;
    this.#initialization = undefined;
  }

  private async runtime(): Promise<ModelRuntime> {
    if (this.#runtime !== undefined) return this.#runtime;
    if (this.#initialization !== undefined) return this.#initialization;
    const initialization = this.initializeRuntime();
    this.#initialization = initialization;
    try {
      this.#runtime = await initialization;
      return this.#runtime;
    } finally {
      if (this.#initialization === initialization) this.#initialization = undefined;
    }
  }

  private async initializeRuntime(): Promise<ModelRuntime> {
    if (this.#descriptors[0] === undefined) throw new Error("PI_MODEL_BINDING_EMPTY");
    const runtime = await this.#runtimeFactory.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    await this.registerProvider(runtime);
    return runtime;
  }

  private async registerProvider(runtime: ModelRuntime): Promise<void> {
    const descriptors = this.#descriptors;
    const connections = byProvider(descriptors);
    if (connections.size === 0) throw new Error("PI_MODEL_BINDING_EMPTY");
    try {
      const hostAuth = hostSecretAuth();
      for (const [provider, connected] of connections) {
        const [first] = connected;
        if (first === undefined) continue;
        const throughGateway = gatewayOf(first).sendsConversationHeader
          ? withOpenCodeSessionHeader
          : <T>(api: T): T => api;
        runtime.registerNativeProvider(
          createProvider({
            id: provider,
            name: `Himawari ${provider}`,
            baseUrl: first.baseUrl,
            auth: { apiKey: hostAuth },
            models: connected.map((descriptor) =>
              providerModel(descriptor, publishedModelIn(runtime)),
            ),
            api: {
              "openai-completions": throughGateway(openAICompletionsApi()),
              "anthropic-messages": throughGateway(anthropicMessagesApi()),
            },
          }),
        );
      }
      await runtime.refresh({ allowNetwork: false });
      for (const descriptor of descriptors) {
        if (runtime.getModel(descriptor.provider, descriptor.model) === undefined) {
          throw new Error("PI_MODEL_NOT_REGISTERED");
        }
      }
    } catch {
      throw new Error("PI_MODEL_RUNTIME_CONFIGURATION_FAILED");
    }
  }
}
