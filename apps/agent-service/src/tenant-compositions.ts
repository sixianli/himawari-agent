import type {
  ClockPort,
  IdGeneratorPort,
  ModelInvocationAdmissionResolver,
  ProductConfiguration,
  RunExecutionLeaseClaim,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  type EnvelopePayloadProtector,
  EphemeralSecretPort,
  type LocalOnnxEmbeddingRuntime,
  type MacOsKeychainProviderSecretSource,
  type MacOsKeychainSecretSource,
  type SystemdCredentialSecretSource,
  type SystemdProviderSecretSource,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ModelResponse } from "@himawari-agent/runtime-pi";
import type { ModelAvailability } from "./model-availability.js";
import type { PlanProviders } from "./plan-providers.js";
import { createProductionAutomaticReview } from "./production-automatic-review.js";
import { retrievalDegradeRecorder } from "./production-decision-ledger.js";
import {
  createProductionMemoryCompositionFromConfiguration,
  type ProductionMemoryComposition,
} from "./production-memory-composition.js";
import {
  createProductionModelCompositionFromConfiguration,
  type ProductionConfiguredModelComposition,
} from "./production-model-composition.js";
import {
  createProductionModelEgress,
  productionEgressThreadOf,
  productionSensitiveInterceptionRecorder,
} from "./production-model-egress.js";
import type { ProductionServiceLifecycle } from "./production-service-lifecycle.js";
import type {
  AgentServiceDependencies,
  AgentServiceMemoryCompositionContext,
  AgentServiceModelCompositionContext,
} from "./tenant-runtime-input.js";
import type { TenantParts } from "./tenant-runtime-parts.js";
import {
  configuredPayloadProtector,
  hostModelSources,
  isDeterministicOnly,
  productionClock,
  productionIds,
} from "./tenant-runtime-support.js";

async function createDefaultModelComposition(
  context: AgentServiceModelCompositionContext,
): Promise<ProductionConfiguredModelComposition> {
  const { configuration, repository } = context;
  const sources = context.sources ?? hostModelSources(configuration);
  const clock = productionClock();
  const ids = productionIds();
  const handles = new EphemeralSecretPort({ ids, clock });
  const protector = configuredPayloadProtector(configuration, sources);
  try {
    const created = await createProductionModelCompositionFromConfiguration({
      egress: createProductionModelEgress(
        configuration,
        sources,
        productionSensitiveInterceptionRecorder(repository),
      ),
      egressThreadOf: productionEgressThreadOf(repository, configuration),
      configuration,
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      handles,
      secretSource: sources.provider,
      payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
      protector,
      ids,
      clock,
      requestTimeoutMs: configuration.deadlines.providerRequestMs,
      ...(context.admission === undefined ? {} : { admission: context.admission }),
      ...(context.onModelResponse === undefined
        ? {}
        : { onModelResponse: context.onModelResponse }),
      onUnpricedAnswer: (answeredBy) =>
        writeServiceDiagnostic(process.stderr, {
          component: "agent-service",
          event: "model-price.answer_not_listed",
          model: answeredBy,
        }),
      usage: {
        store: repository.modelUsage(),
        onFailure: (error) =>
          writeServiceDiagnostic(process.stderr, {
            component: "agent-service",
            event: "model-usage.record_failed",
            code: stableErrorCode(error),
          }),
      },
    });
    return Object.freeze({
      descriptors: created.descriptors,
      handles,
      secretSource: sources.provider,
      composition: Object.freeze({
        ...created.composition,
        close: async () => {
          try {
            await created.composition.close();
          } finally {
            handles.clear();
          }
        },
      }),
    });
  } catch (error) {
    handles.clear();
    throw error;
  }
}

async function createDefaultMemoryComposition(
  context: AgentServiceMemoryCompositionContext,
): Promise<ProductionMemoryComposition> {
  const sources = context.sources ?? hostModelSources(context.configuration);
  return createProductionMemoryCompositionFromConfiguration({
    egress: createProductionModelEgress(
      context.configuration,
      sources,
      productionSensitiveInterceptionRecorder(context.repository),
    ),
    configuration: context.configuration,
    index: context.repository.memoryIndex(),
    ...(context.localRuntime ? { localRuntime: context.localRuntime } : {}),
    onVectorFailure: retrievalDegradeRecorder({
      ledger: context.repository.decisionLedger(),
      now: () => new Date().toISOString(),
      onFailure: () => {},
    }),
    onRelevanceUnknown: (count) =>
      context.diagnostic?.({
        component: "agent-service",
        event: "memory.relevance_unknown",
        candidates: count,
      }),
  });
}

export interface CompositionsNeeds {
  readonly configuration: ProductConfiguration;
  readonly dependencies: AgentServiceDependencies;
  readonly repository: SqliteProductStateRepository;
  readonly sources:
    | Readonly<{ provider: MacOsKeychainProviderSecretSource; keys: MacOsKeychainSecretSource }>
    | Readonly<{ provider: SystemdProviderSecretSource; keys: SystemdCredentialSecretSource }>;
  readonly modelAdmission: ModelInvocationAdmissionResolver;
  readonly observeModelResponse: (response: ModelResponse) => void;
  readonly parts: TenantParts;
  readonly lifecycle: ProductionServiceLifecycle;
  readonly planProviders: PlanProviders;
  readonly availability: ModelAvailability;
  readonly standbyEmbedding: LocalOnnxEmbeddingRuntime | null;
  readonly errorOutput: NodeJS.WritableStream;
  readonly protector: EnvelopePayloadProtector;
  readonly currentRunExecutionLease: (
    runId: Parameters<ModelInvocationAdmissionResolver>[0]["runId"],
  ) => Promise<RunExecutionLeaseClaim>;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
}

export async function startCompositions({
  configuration,
  dependencies,
  repository,
  sources,
  modelAdmission,
  observeModelResponse,
  parts,
  lifecycle,
  planProviders,
  availability,
  standbyEmbedding,
  errorOutput,
  protector,
  currentRunExecutionLease,
  clock,
  ids,
}: CompositionsNeeds) {
  const composesModels = !isDeterministicOnly(configuration);
  const modelComposition = composesModels
    ? await (dependencies.modelCompositionFactory ?? createDefaultModelComposition)({
        configuration,
        repository,
        sources,
        admission: modelAdmission,
        onModelResponse: observeModelResponse,
      })
    : undefined;
  if (modelComposition) {
    parts.modelComposition = modelComposition;
    lifecycle.register({ name: "model", close: () => modelComposition.composition.close() });
    void planProviders.refresh().then(() => availability.checkUnseen());
  }
  const memoryComposition = composesModels
    ? await (dependencies.memoryCompositionFactory ?? createDefaultMemoryComposition)({
        configuration,
        repository,
        sources,
        ...(standbyEmbedding ? { localRuntime: standbyEmbedding } : {}),
        diagnostic: (event) => writeServiceDiagnostic(errorOutput, event),
      })
    : undefined;
  if (memoryComposition)
    lifecycle.register({ name: "memory", close: () => memoryComposition.close() });
  let automaticReview: ReturnType<typeof createProductionAutomaticReview>;
  if (configuration.runPolicy?.automaticReview !== undefined) {
    if (!modelComposition || !protector) throw new Error("AUTOMATIC_REVIEW_RUNTIME_UNAVAILABLE");
    automaticReview = createProductionAutomaticReview({
      configuration,
      model: modelComposition.composition.model,
      descriptors: modelComposition.descriptors.generation,
      handles: modelComposition.handles,
      payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
      protector,
      store: repository.automaticReviewStore(),
      executionLease: currentRunExecutionLease,
      clock,
      ids,
    });
  }
  return { automaticReview, memoryComposition, modelComposition };
}
