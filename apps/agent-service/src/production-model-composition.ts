import { randomUUID } from "node:crypto";
import type {
  ClockPort,
  ConfiguredCompletionsGenerationModelDescriptor,
  ConfiguredEmbeddingModelDescriptor,
  IdGeneratorPort,
  JudgmentPort,
  JudgmentsConfiguration,
  ModelCostDescriptor,
  ModelDescriptor,
  ModelEgress,
  ModelInvocationAdmissionResolver,
  ModelPort,
  ModelRequestTextKeeperPort,
  ModelSecretRequirement,
  ModelUsagePurpose,
  ModelUsageStorePort,
  PayloadProtectionRequest,
  PayloadProtectorPort,
  PayloadStorePort,
  PhoneTalkModelPort,
  ProactiveModelInvoker,
  ProductConfiguration,
  RunThinkingLevel,
  RuntimeRequest,
  SecretPort,
} from "@himawari-agent/application";
import { isModelVisible } from "@himawari-agent/application";
import {
  assertProductionSecretSource,
  type HostProviderSecretSource,
  type TrustedModelAdmissionGate,
  type TrustedModelAdmissionResolver,
  TrustedModelProviderAdapter,
} from "@himawari-agent/platform-node";
import {
  admissionCostForConfiguredPiModel,
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
  type JudgmentUsage,
  PHONE_TALK_LIMITS,
  PiJudge,
  type PiJudgeOptions,
  type PiModelBindingPort,
  type PiModelRuntimeFactory,
  PiModelTransport,
  type PiModelTransportOptions,
  PiPhoneTalk,
  type PiPhoneTalkOptions,
  ProtectedPiModelPayloadBoundary,
} from "@himawari-agent/runtime-pi";
import { APP_TOOL_WORDS_OUTPUT_TOKENS } from "./app-tool-words.js";
import type { MemoryModelCall } from "./memory-model-call.js";
import { modelJobLimits, outputCeiling } from "./model-job-calls.js";
import { FILE_LABEL_OUTPUT_TOKENS_PER_FILE } from "./production-file-labels.js";
import { type PhoneErrandEye, phoneErrandEye } from "./production-phone-errand.js";
import { type PhotoLook, photoLook } from "./production-photo-look.js";
import type { StepResultCall } from "./production-step-results.js";

type OwnerId = PayloadProtectionRequest["ownerId"];
type AgentId = PayloadProtectionRequest["agentId"];
type RunId = RuntimeRequest["runId"];

export type AuxiliaryTextRequest = Pick<
  RuntimeRequest,
  "ownerId" | "agentId" | "runId" | "threadId" | "modelRef" | "dataClassification" | "correlationId"
>;

const JUDGMENT_PURPOSE = "judgment" satisfies ModelUsagePurpose;
const QUICK_WORDS_PURPOSE = "other" satisfies ModelUsagePurpose;
const PHONE_PURPOSE = "phone-call" satisfies ModelUsagePurpose;
const PHOTO_LOOK_PURPOSE = "chat" satisfies ModelUsagePurpose;

const UNMETERED_PERMIT = Object.freeze({
  assertActive: async () => undefined,
  markStarted: async () => undefined,
  releaseReserved: async () => undefined,
  settle: async () => undefined,
  settleRejected: async () => undefined,
  markUnknown: async () => undefined,
});

export interface ProductionEmbeddingModelDescriptor {
  readonly ref: string;
  readonly provider: string;
  readonly model: string;
  readonly version: string;
  readonly dimensions: number;
  readonly capabilities: readonly string[];
  readonly disclosure: ConfiguredEmbeddingModelDescriptor["disclosure"];
  readonly secretRequirement: ModelSecretRequirement | null;
  readonly cost: ModelCostDescriptor;
}

export interface ProductionModelDescriptorSet {
  readonly generation: readonly ProductionGenerationDescriptor[];
  readonly embedding: ProductionEmbeddingModelDescriptor;
}

export type ProductionGenerationDescriptor = ConfiguredPiModelDescriptor;

export interface ProductionModelCompositionOptions {
  readonly egress: ModelEgress;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly descriptors: readonly ProductionGenerationDescriptor[];
  readonly handles: SecretPort;
  readonly secretSource: HostProviderSecretSource;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly ids: IdGeneratorPort;
  readonly clock: ClockPort;
  readonly runtimeFactory?: PiModelRuntimeFactory;
  readonly fetch?: typeof globalThis.fetch;
  readonly maxOutputTokens?: number;
  readonly requestTimeoutMs?: number;
  readonly temperature?: number;
  readonly admission?: ModelInvocationAdmissionResolver;
  readonly usage?: ModelUsageRecording;
  readonly egressThreadOf?: PiModelTransportOptions["egressThreadOf"];
  readonly onModelResponse?: PiModelTransportOptions["onResponse"];
  readonly onUnpricedAnswer?: (answeredBy: string) => void;
}

export interface ModelUsageRecording {
  readonly store: ModelUsageStorePort;
  readonly texts?: ModelRequestTextKeeperPort;
  readonly onFailure: (error: unknown) => void;
}

export const AGAIN_ON_MAIN_MODEL = ":main-model";

export type ModelJobTextRequest = AuxiliaryTextRequest & {
  readonly thinkingLevel: RunThinkingLevel | null;
};

export interface ProductionModelComposition {
  readonly model: ModelPort;
  generateTitle?(
    request: ModelJobTextRequest,
    prompt: string,
    admission: TrustedModelAdmissionGate,
    again?: boolean,
  ): Promise<string>;
  generateFileLabels?(
    request: AuxiliaryTextRequest,
    prompt: string,
    admission: TrustedModelAdmissionGate,
    files: number,
  ): Promise<string>;
  generateAppToolWords?(
    request: AuxiliaryTextRequest,
    prompt: string,
    admission: TrustedModelAdmissionGate,
  ): Promise<string>;
  generateStepResults?(
    request: ModelJobTextRequest,
    prompt: string,
    admission: TrustedModelAdmissionGate,
    call: Pick<StepResultCall, "runId" | "key" | "steps">,
    again?: boolean,
  ): Promise<string>;
  generateText?(
    request: AuxiliaryTextRequest,
    prompt: string,
    admission: TrustedModelAdmissionGate,
    options: AuxiliaryTextOptions,
  ): Promise<string>;
  generateMemoryText?(
    request: ModelJobTextRequest,
    prompt: string,
    admission: TrustedModelAdmissionGate,
    call: Pick<MemoryModelCall, "job" | "invocationId" | "retryToolCall"> & {
      readonly purpose: ModelUsagePurpose;
    },
    again?: boolean,
  ): Promise<string>;
  proactiveModel(
    modelRef: string,
    limits: {
      readonly maxOutputTokens: number;
      readonly requestTimeoutMs: number;
      readonly purpose?: ModelUsagePurpose;
    },
  ): ProactiveModelInvoker;
  checkModel(modelRef: string): Promise<void>;
  replaceDescriptors(descriptors: readonly ProductionGenerationDescriptor[]): Promise<void>;
  judge?(
    judgments: JudgmentsConfiguration,
    onOutcome: NonNullable<PiJudgeOptions["onOutcome"]>,
  ): JudgmentPort;
  thoughtTalk?(modelRef: string): PhoneTalkModelPort;
  phoneTalk?(
    settings: Pick<
      PiPhoneTalkOptions,
      "modelRef" | "maxOutputTokens" | "timeoutMs" | "asksAgainAfterMs"
    >,
  ): PhoneTalkModelPort;
  readonly lookAtPhotos?: PhotoLook;
  readonly lookAtPhone?: PhoneErrandEye;
  readonly piModels: PiModelBindingPort;
  readonly transport: PiModelTransport;
  readonly payloadBoundary: ProtectedPiModelPayloadBoundary;
  close(): Promise<void>;
}

export const MODEL_CHECK_PROMPT = "ping";
export const MODEL_CHECK_TIMEOUT_MS = 20_000;
export const MODEL_CHECK_OUTPUT_TOKENS = 16;

export interface AuxiliaryTextOptions {
  readonly purpose: ModelUsagePurpose;
  readonly invocationId: string;
  readonly maxOutputTokens: number;
  readonly reasoningOutputTokens: number;
  readonly requestTimeoutMs: number;
  readonly errorPrefix: string;
  readonly disableThinking?: boolean;
  readonly omitThinking?: boolean;
  readonly thinkingLevel?: RunThinkingLevel | null;
  readonly retryToolCall?: boolean;
}

export interface ProductionModelCompositionFromConfigurationOptions
  extends Omit<ProductionModelCompositionOptions, "descriptors"> {
  readonly configuration: ProductConfiguration;
}

export interface ProductionConfiguredModelComposition {
  readonly descriptors: ProductionModelDescriptorSet;
  readonly composition: ProductionModelComposition;
  readonly handles: SecretPort;
  readonly secretSource: HostProviderSecretSource;
}

export function resolveConfiguredSecretRequirement(
  configuration: ProductConfiguration,
  secretRef: string | null,
): ModelSecretRequirement | null {
  if (secretRef === null) return null;
  const matches = configuration.secretReferences.filter(({ ref }) => ref === secretRef);
  if (matches.length !== 1) {
    throw new Error("MODEL_SECRET_REFERENCE_AMBIGUOUS");
  }
  const reference = matches[0];
  if (!reference) throw new Error("MODEL_SECRET_REFERENCE_AMBIGUOUS");
  return Object.freeze({
    secretRef,
    secretVersion: reference.version,
    purpose: reference.purpose,
  });
}

function embeddingDescriptor(
  configuration: ProductConfiguration,
  descriptor: ConfiguredEmbeddingModelDescriptor,
): ProductionEmbeddingModelDescriptor {
  return Object.freeze({
    ref: descriptor.ref,
    provider: descriptor.provider,
    model: descriptor.model,
    version: descriptor.version,
    dimensions: descriptor.dimensions,
    capabilities: Object.freeze([...descriptor.capabilities]),
    disclosure: descriptor.disclosure,
    secretRequirement: resolveConfiguredSecretRequirement(configuration, descriptor.secretRef),
    cost: Object.freeze({ ...descriptor.cost }),
  });
}

function piGenerationDescriptor(
  configuration: ProductConfiguration,
  descriptor: ConfiguredCompletionsGenerationModelDescriptor,
): ConfiguredPiModelDescriptor {
  const secretRequirement = resolveConfiguredSecretRequirement(configuration, descriptor.secretRef);
  if (secretRequirement === null) throw new Error("MODEL_PI_SECRET_REQUIRED");
  if (descriptor.baseUrl === undefined) throw new Error("MODEL_PI_BASE_URL_REQUIRED");
  return Object.freeze({
    ref: descriptor.ref,
    provider: descriptor.provider,
    ...(descriptor.gateway === undefined ? {} : { gateway: descriptor.gateway }),
    model: descriptor.model,
    version: descriptor.version,
    routingClass: descriptor.role,
    priority: descriptor.priority,
    disclosure: descriptor.disclosure,
    capabilities: Object.freeze([...descriptor.capabilities]),
    secretRequirement,
    baseUrl: descriptor.baseUrl,
    name: descriptor.name,
    api: descriptor.api,
    ...(descriptor.nativeApi === undefined ? {} : { nativeApi: descriptor.nativeApi }),
    reasoning: descriptor.reasoning,
    ...(descriptor.reasoningRequired === undefined
      ? {}
      : { reasoningRequired: descriptor.reasoningRequired }),
    ...(descriptor.thinkingLevels === undefined
      ? {}
      : { thinkingLevels: Object.freeze([...descriptor.thinkingLevels]) }),
    input: Object.freeze([...descriptor.input]),
    cost: Object.freeze({ ...descriptor.cost }),
    contextWindow: descriptor.contextWindow,
    maxTokens: descriptor.maxTokens,
  });
}

export function resolveConfiguredModelDescriptorSet(
  configuration: ProductConfiguration,
): ProductionModelDescriptorSet {
  const primaries = configuration.modelDescriptors.filter(
    (descriptor): descriptor is ConfiguredCompletionsGenerationModelDescriptor =>
      descriptor.role === "primary",
  );
  const primary = primaries[0];
  const embedding = configuration.modelDescriptors.find(
    (descriptor): descriptor is ConfiguredEmbeddingModelDescriptor =>
      descriptor.role === "embedding",
  );
  if (!primary || !embedding) throw new Error("MODEL_DESCRIPTOR_SET_INCOMPLETE");
  if (embedding.role !== "embedding") throw new Error("MODEL_DESCRIPTOR_SET_INCOMPLETE");
  if (configuration.memory.dimensions !== embedding.dimensions) {
    throw new Error("MODEL_EMBEDDING_DIMENSIONS_MISMATCH");
  }
  if (primary.api !== "openai-completions") {
    throw new Error("MODEL_PI_PROVIDER_UNSUPPORTED");
  }
  return Object.freeze({
    generation: Object.freeze([
      piGenerationDescriptor(configuration, primary),
      ...primaries.slice(1).map((descriptor) => piGenerationDescriptor(configuration, descriptor)),
    ]),
    embedding: embeddingDescriptor(configuration, embedding),
  });
}

export function createProductionModelCompositionFromConfiguration(
  options: ProductionModelCompositionFromConfigurationOptions,
): ProductionConfiguredModelComposition {
  const descriptors = resolveConfiguredModelDescriptorSet(options.configuration);
  const composition = createProductionModelComposition({
    ...options,
    descriptors: descriptors.generation,
  });
  return Object.freeze({
    descriptors,
    composition,
    handles: options.handles,
    secretSource: options.secretSource,
  });
}

function modelTransportFor(
  options: ProductionModelCompositionOptions,
  payloadBoundary: ProtectedPiModelPayloadBoundary,
  models: PiModelBindingPort,
): PiModelTransport {
  return new PiModelTransport({
    egress: options.egress,
    egressContext: {
      ownerId: options.ownerId,
      agentId: options.agentId,
      threadId: null,
      source: "background",
      purpose: "action-review",
    },
    ...(options.egressThreadOf === undefined ? {} : { egressThreadOf: options.egressThreadOf }),
    models,
    payloads: payloadBoundary,
    clock: options.clock,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.maxOutputTokens === undefined ? {} : { maxOutputTokens: options.maxOutputTokens }),
    ...(options.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: options.requestTimeoutMs }),
    ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
    ...(options.onModelResponse === undefined ? {} : { onResponse: options.onModelResponse }),
  });
}

function shortTextJobs(
  generateText: (
    request: AuxiliaryTextRequest,
    prompt: string,
    gate: TrustedModelAdmissionGate,
    text: AuxiliaryTextOptions,
  ) => Promise<string>,
) {
  return {
    generateFileLabels: (
      request: AuxiliaryTextRequest,
      prompt: string,
      gate: TrustedModelAdmissionGate,
      files: number,
    ) =>
      generateText(request, prompt, gate, {
        purpose: "thread-title",
        invocationId: `file-labels:${request.runId}`,
        maxOutputTokens: 128 + files * FILE_LABEL_OUTPUT_TOKENS_PER_FILE,
        disableThinking: true,
        reasoningOutputTokens: 1024,
        requestTimeoutMs: 60000,
        errorPrefix: "FILE_LABELS",
      }),
    generateAppToolWords: (
      request: AuxiliaryTextRequest,
      prompt: string,
      gate: TrustedModelAdmissionGate,
    ) =>
      generateText(request, prompt, gate, {
        purpose: "thread-title",
        invocationId: request.runId,
        maxOutputTokens: APP_TOOL_WORDS_OUTPUT_TOKENS,
        disableThinking: true,
        reasoningOutputTokens: 1024,
        requestTimeoutMs: 60000,
        errorPrefix: "APP_TOOL_WORDS",
      }),
  };
}

export function createProductionModelComposition(
  options: ProductionModelCompositionOptions,
): ProductionModelComposition {
  assertProductionSecretSource(options.secretSource);
  const descriptorsByRef = (
    descriptors: readonly ProductionGenerationDescriptor[],
  ): ReadonlyMap<string, ProductionGenerationDescriptor> =>
    new Map(descriptors.map((descriptor) => [descriptor.ref, descriptor]));
  let byRef = descriptorsByRef(options.descriptors);
  const piModels = new ConfiguredPiModelBindingPort({
    descriptors: options.descriptors,
    secretSource: options.secretSource,
    ...(options.runtimeFactory === undefined ? {} : { runtimeFactory: options.runtimeFactory }),
    ...(options.onUnpricedAnswer === undefined
      ? {}
      : { onUnpricedAnswer: options.onUnpricedAnswer }),
  });
  const payloadBoundary = new ProtectedPiModelPayloadBoundary({
    ownerId: options.ownerId,
    agentId: options.agentId,
    payloads: options.payloads,
    protector: options.protector,
    ids: options.ids,
    clock: options.clock,
  });
  const transport = modelTransportFor(options, payloadBoundary, piModels);
  const model = new TrustedModelProviderAdapter({
    ownerId: options.ownerId,
    agentId: options.agentId,
    descriptors: options.descriptors,
    handles: options.handles,
    secretSource: options.secretSource,
    transport,
    clock: options.clock,
    ...(options.admission === undefined ? {} : { admission: options.admission }),
    ...(options.usage === undefined
      ? {}
      : { usage: { purpose: "action-review" as const, ...options.usage } }),
    admissionCost: (descriptor: ModelDescriptor) => {
      const configured = byRef.get(descriptor.ref);
      if (
        configured === undefined ||
        configured.provider !== descriptor.provider ||
        configured.model !== descriptor.model ||
        configured.version !== descriptor.version
      ) {
        throw new Error("MODEL_DESCRIPTOR_BINDING_MISMATCH");
      }
      return admissionCostForConfiguredPiModel(configured);
    },
  });
  const auxiliaryModelFor = (
    descriptor: ConfiguredPiModelDescriptor,
    text: Pick<
      AuxiliaryTextOptions,
      | "purpose"
      | "maxOutputTokens"
      | "reasoningOutputTokens"
      | "requestTimeoutMs"
      | "disableThinking"
      | "omitThinking"
      | "thinkingLevel"
    >,
    admission: TrustedModelAdmissionResolver,
    threadId: RuntimeRequest["threadId"] = null,
    onResponse = options.onModelResponse,
  ): TrustedModelProviderAdapter =>
    new TrustedModelProviderAdapter({
      ownerId: options.ownerId,
      agentId: options.agentId,
      descriptors: [descriptor],
      handles: options.handles,
      secretSource: options.secretSource,
      transport: new PiModelTransport({
        egress: options.egress,
        egressContext: {
          ownerId: options.ownerId,
          agentId: options.agentId,
          threadId,
          source: "background",
          purpose: text.purpose,
        },
        models: piModels,
        payloads: payloadBoundary,
        clock: options.clock,
        maxOutputTokens: outputCeiling(descriptor, text),
        ...(text.disableThinking === true ? { disableThinking: true } : {}),
        ...(text.omitThinking === true ? { omitThinking: true } : {}),
        ...(text.thinkingLevel ? { thinkingLevel: text.thinkingLevel } : {}),
        requestTimeoutMs: Math.min(
          options.requestTimeoutMs ?? text.requestTimeoutMs,
          text.requestTimeoutMs,
        ),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(onResponse === undefined ? {} : { onResponse }),
      }),
      clock: options.clock,
      admission,
      ...(options.usage === undefined
        ? {}
        : { usage: { purpose: text.purpose, ...options.usage } }),
      admissionCost: () => admissionCostForConfiguredPiModel(descriptor),
    });
  const proactiveModel = (
    modelRef: string,
    limits: {
      readonly maxOutputTokens: number;
      readonly requestTimeoutMs: number;
      readonly purpose?: ModelUsagePurpose;
    },
  ): ProactiveModelInvoker => {
    const descriptor = byRef.get(modelRef);
    if (descriptor?.api !== "openai-completions")
      throw new Error("PROACTIVE_MODEL_DISCLOSURE_DENIED");
    const model = auxiliaryModelFor(
      descriptor,
      {
        purpose: limits.purpose ?? "mail-judgment",
        maxOutputTokens: limits.maxOutputTokens,
        reasoningOutputTokens: limits.maxOutputTokens * 2,
        requestTimeoutMs: limits.requestTimeoutMs,
      },
      ({ runId }) => ({
        context: { ownerId: options.ownerId, agentId: options.agentId, runId },
        begin: async () => ({ disposition: "fresh" as const, permit: UNMETERED_PERMIT }),
      }),
    );
    return Object.freeze<ProactiveModelInvoker>({
      model,
      modelRef,
      async prepare({ invocationId, prompt, deadlineAt, dataClassification }) {
        if (!isModelVisible(dataClassification))
          throw new Error("PROACTIVE_MODEL_DISCLOSURE_DENIED");
        const runId = `proactive:${invocationId}` as RunId;
        const inputRef = await payloadBoundary.writeText({
          invocationId,
          sequence: 0,
          dataClassification,
          content: prompt,
          occurredAt: options.clock.now(),
        });
        let handle: Awaited<ReturnType<typeof options.handles.issueHandle>> | undefined;
        try {
          handle = descriptor.secretRequirement
            ? await options.handles.issueHandle({
                ownerId: options.ownerId,
                agentId: options.agentId,
                runId,
                ...descriptor.secretRequirement,
                scopeRef: invocationId,
                expiresAt: deadlineAt,
              })
            : undefined;
        } catch (error) {
          await payloadBoundary.release([inputRef]).catch(() => undefined);
          throw error;
        }
        return Object.freeze({
          runId,
          inputRef,
          allowedDisclosureRef: inputRef,
          secretHandleRefs: handle ? [handle.ref] : [],
          release: async () => {
            if (handle) await options.handles.revokeHandle(handle.ref, options.clock.now());
          },
        });
      },
      readOutput: (payloadRef) => payloadBoundary.readText(payloadRef),
      release: (payloadRefs) => payloadBoundary.release(payloadRefs),
    });
  };
  const checkModel = async (modelRef: string): Promise<void> => {
    const descriptor = byRef.get(modelRef);
    if (descriptor?.api !== "openai-completions") return;
    const invocationId = `model-check:${options.ids.next("model-check")}`;
    const runId = invocationId as RunId;
    const model = auxiliaryModelFor(
      descriptor,
      {
        purpose: "other",
        maxOutputTokens: MODEL_CHECK_OUTPUT_TOKENS,
        reasoningOutputTokens: MODEL_CHECK_OUTPUT_TOKENS,
        requestTimeoutMs: MODEL_CHECK_TIMEOUT_MS,
        omitThinking: true,
      },
      () => ({
        context: { ownerId: options.ownerId, agentId: options.agentId, runId },
        begin: async () => ({ disposition: "fresh" as const, permit: UNMETERED_PERMIT }),
      }),
      null,
      (response) => options.onModelResponse?.({ ...response, smallestRequest: true }),
    );
    const inputRef = await payloadBoundary.writeText({
      invocationId,
      sequence: 0,
      dataClassification: "private",
      content: MODEL_CHECK_PROMPT,
      occurredAt: options.clock.now(),
    });
    const leftBehind = [inputRef];
    let handle: Awaited<ReturnType<typeof options.handles.issueHandle>> | undefined;
    try {
      handle = descriptor.secretRequirement
        ? await options.handles.issueHandle({
            ownerId: options.ownerId,
            agentId: options.agentId,
            runId,
            ...descriptor.secretRequirement,
            scopeRef: invocationId,
            expiresAt: new Date(
              Date.parse(options.clock.now()) + MODEL_CHECK_TIMEOUT_MS + 10_000,
            ).toISOString(),
          })
        : undefined;
      for await (const event of model.invoke({
        invocationId,
        runId,
        modelRef,
        inputRef,
        dataClassification: "private",
        allowedDisclosureRef: inputRef,
        secretHandleRefs: handle ? [handle.ref] : [],
        correlationId: invocationId,
      }))
        if (event.type === "model.output") leftBehind.push(event.payloadRef);
    } finally {
      if (handle) await options.handles.revokeHandle(handle.ref, options.clock.now());
      await payloadBoundary.release(leftBehind).catch(() => undefined);
    }
  };
  const generateTextOnce = async (
    request: AuxiliaryTextRequest,
    prompt: string,
    gate: TrustedModelAdmissionGate,
    text: AuxiliaryTextOptions,
  ): Promise<string> => {
    const descriptor = byRef.get(request.modelRef);
    if (descriptor?.api !== "openai-completions" || !isModelVisible(request.dataClassification))
      throw new Error(`${text.errorPrefix}_DISCLOSURE_DENIED`);
    const invocationId = text.invocationId;
    const inputRef = await payloadBoundary.writeText({
      invocationId,
      sequence: 0,
      dataClassification: request.dataClassification,
      content: prompt,
      occurredAt: options.clock.now(),
    });
    const leftBehind = [inputRef];
    let handle: Awaited<ReturnType<typeof options.handles.issueHandle>> | undefined;
    let output = "";
    let completed = false;
    try {
      const auxiliaryModel = auxiliaryModelFor(
        descriptor,
        text,
        async () => gate,
        request.threadId,
      );
      handle = descriptor.secretRequirement
        ? await options.handles.issueHandle({
            ownerId: options.ownerId,
            agentId: options.agentId,
            runId: gate.context.runId,
            ...descriptor.secretRequirement,
            scopeRef: invocationId,
            expiresAt: new Date(
              Date.parse(options.clock.now()) + text.requestTimeoutMs + 10000,
            ).toISOString(),
          })
        : undefined;
      for await (const event of auxiliaryModel.invoke({
        invocationId,
        runId: gate.context.runId,
        modelRef: request.modelRef,
        inputRef,
        dataClassification: request.dataClassification,
        allowedDisclosureRef: inputRef,
        secretHandleRefs: handle ? [handle.ref] : [],
        correlationId: request.correlationId,
      })) {
        if (event.type === "model.output") {
          leftBehind.push(event.payloadRef);
          output += await payloadBoundary.readText(event.payloadRef);
        }
        if (event.type === "model.completed") completed = true;
        if (event.type === "model.failed") throw new Error(event.errorCode);
      }
      if (!completed) throw new Error(`${text.errorPrefix}_RESPONSE_INCOMPLETE`);
      return output;
    } finally {
      if (handle) await options.handles.revokeHandle(handle.ref, options.clock.now());
      await payloadBoundary.release(leftBehind).catch(() => undefined);
    }
  };

  const generateText = async (
    request: AuxiliaryTextRequest,
    prompt: string,
    gate: TrustedModelAdmissionGate,
    text: AuxiliaryTextOptions,
  ): Promise<string> => {
    try {
      return await generateTextOnce(request, prompt, gate, text);
    } catch (error) {
      if (
        text.retryToolCall === false ||
        !(error instanceof Error) ||
        error.message !== "AI_GATEWAY_TOOL_CALL_UNSUPPORTED"
      )
        throw error;
      return generateTextOnce(request, prompt, gate, {
        ...text,
        invocationId: `${text.invocationId}:retry`,
      });
    }
  };

  const recordUsage = (purpose: ModelUsagePurpose, name: string) => (usage: JudgmentUsage) => {
    if (options.usage === undefined) return;
    const invocationId = `${name}:${randomUUID()}`;
    void options.usage.store
      .record({
        ...usage,
        ownerId: options.ownerId,
        agentId: options.agentId,
        runId: invocationId as RunId,
        invocationId,
        purpose,
        source: "model-port",
        cacheReported: true,
        occurredAt: options.clock.now(),
      })
      .catch(options.usage.onFailure);
  };

  const thoughtTalk = (modelRef: string): PhoneTalkModelPort =>
    new PiPhoneTalk({
      ...PHONE_TALK_LIMITS,
      modelRef,
      binding: () => piModels.resolve(modelRef),
      egress: options.egress,
      egressContext: {
        ownerId: options.ownerId,
        agentId: options.agentId,
        threadId: null,
        source: "chat",
        purpose: QUICK_WORDS_PURPOSE,
      },
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.onModelResponse === undefined ? {} : { onResponse: options.onModelResponse }),
      onUsage: recordUsage(QUICK_WORDS_PURPOSE, "thought-told"),
    });

  const lookAtPhotos = photoLook({
    models: piModels,
    egress: options.egress,
    egressContext: {
      ownerId: options.ownerId,
      agentId: options.agentId,
      threadId: null,
      source: "chat",
      purpose: PHOTO_LOOK_PURPOSE,
    },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.onModelResponse === undefined ? {} : { onResponse: options.onModelResponse }),
    onUsage: recordUsage(PHOTO_LOOK_PURPOSE, "photo-look"),
  });

  const lookAtPhone = phoneErrandEye({
    models: piModels,
    egress: options.egress,
    egressContext: {
      ownerId: options.ownerId,
      agentId: options.agentId,
      threadId: null,
      source: "chat",
      purpose: PHOTO_LOOK_PURPOSE,
    },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.onModelResponse === undefined ? {} : { onResponse: options.onModelResponse }),
    onUsage: recordUsage(PHOTO_LOOK_PURPOSE, "phone-errand"),
  });

  const judge: NonNullable<ProductionModelComposition["judge"]> = (judgments, onOutcome) =>
    new PiJudge({
      models: piModels,
      egress: options.egress,
      egressContext: {
        ownerId: options.ownerId,
        agentId: options.agentId,
        threadId: null,
        source: "background",
        purpose: JUDGMENT_PURPOSE,
      },
      judgments,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.onModelResponse === undefined ? {} : { onResponse: options.onModelResponse }),
      onOutcome,
      onUsage: recordUsage(JUDGMENT_PURPOSE, JUDGMENT_PURPOSE),
    });

  const phoneTalk: NonNullable<ProductionModelComposition["phoneTalk"]> = (settings) =>
    new PiPhoneTalk({
      ...settings,
      binding: () => piModels.resolve(settings.modelRef),
      egress: options.egress,
      egressContext: {
        ownerId: options.ownerId,
        agentId: options.agentId,
        threadId: null,
        source: "background",
        purpose: PHONE_PURPOSE,
      },
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.onModelResponse === undefined ? {} : { onResponse: options.onModelResponse }),
      onUsage: recordUsage(PHONE_PURPOSE, PHONE_PURPOSE),
    });

  return Object.freeze({
    model,
    judge,
    thoughtTalk,
    phoneTalk,
    lookAtPhotos,
    lookAtPhone,
    piModels,
    transport,
    payloadBoundary,
    generateTitle: (
      { thinkingLevel, ...request }: ModelJobTextRequest,
      prompt: string,
      gate: TrustedModelAdmissionGate,
      again = false,
    ) =>
      generateText(request, prompt, gate, {
        purpose: "thread-title",
        invocationId: `thread-title:${request.runId}${again ? AGAIN_ON_MAIN_MODEL : ""}`,
        ...modelJobLimits("thread-title"),
        thinkingLevel,
        errorPrefix: "THREAD_TITLE",
      }),
    ...shortTextJobs(generateText),
    generateStepResults: (
      { thinkingLevel, ...request }: ModelJobTextRequest,
      prompt: string,
      gate: TrustedModelAdmissionGate,
      call: Pick<StepResultCall, "runId" | "key" | "steps">,
      again = false,
    ) =>
      generateText(request, prompt, gate, {
        purpose: "step-result",
        invocationId: `step-results:${call.runId}:${call.key}${again ? AGAIN_ON_MAIN_MODEL : ""}`,
        ...modelJobLimits("step-results", call.steps),
        thinkingLevel,
        errorPrefix: "STEP_RESULTS",
      }),
    generateText,
    generateMemoryText: (
      { thinkingLevel, ...request }: ModelJobTextRequest,
      prompt: string,
      gate: TrustedModelAdmissionGate,
      {
        job,
        invocationId,
        ...call
      }: Pick<MemoryModelCall, "job" | "invocationId" | "retryToolCall"> & {
        readonly purpose: ModelUsagePurpose;
      },
      again = false,
    ) =>
      generateText(request, prompt, gate, {
        ...call,
        invocationId: `${invocationId}${again ? AGAIN_ON_MAIN_MODEL : ""}`,
        ...modelJobLimits(job),
        thinkingLevel,
        errorPrefix: "MEMORY_CAPTURE",
      }),
    proactiveModel,
    checkModel,
    replaceDescriptors: async (descriptors: readonly ProductionGenerationDescriptor[]) => {
      await piModels.replaceDescriptors(descriptors);
      byRef = descriptorsByRef(descriptors);
      model.replaceDescriptors(descriptors);
    },
    close: () => piModels.close(),
  });
}
