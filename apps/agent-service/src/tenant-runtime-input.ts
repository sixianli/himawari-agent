import type {
  ModelInvocationAdmissionResolver,
  ProductConfiguration,
} from "@himawari-agent/application";
import type {
  SqliteExtraReadThreadBudget,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import type { LocalOnnxEmbeddingRuntime } from "@himawari-agent/platform-node";
import type { ModelResponse } from "@himawari-agent/runtime-pi";
import type { ProductionMemoryComposition } from "./production-memory-composition.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import type { expandConfigurationWithConnectedModels } from "./production-model-connections.js";
import type { hostModelSources } from "./tenant-runtime-support.js";

export interface AgentServiceModelCompositionContext {
  readonly configuration: ProductConfiguration;
  readonly repository: SqliteProductStateRepository;
  readonly sources?: ReturnType<typeof hostModelSources>;
  readonly admission?: ModelInvocationAdmissionResolver;
  readonly onModelResponse?: (response: ModelResponse) => void;
}

export type AgentServiceModelCompositionFactory = (
  context: AgentServiceModelCompositionContext,
) => Promise<ProductionConfiguredModelComposition>;

export interface AgentServiceMemoryCompositionContext {
  readonly configuration: ProductConfiguration;
  readonly repository: SqliteProductStateRepository;
  readonly sources?: ReturnType<typeof hostModelSources>;
  readonly localRuntime?: LocalOnnxEmbeddingRuntime;
  readonly diagnostic?: (event: Readonly<Record<string, string | number>>) => void;
}

export type AgentServiceMemoryCompositionFactory = (
  context: AgentServiceMemoryCompositionContext,
) => Promise<ProductionMemoryComposition>;

export interface AgentServiceDependencies {
  readonly secretSources?: ReturnType<typeof hostModelSources>;
  readonly modelCompositionFactory?: AgentServiceModelCompositionFactory;
  readonly memoryCompositionFactory?: AgentServiceMemoryCompositionFactory;
}

export interface TenantRuntimeShared {
  readonly extraReadThreadBudget?: SqliteExtraReadThreadBudget;
}

export type TenantListenTarget =
  | { readonly kind: "tcp" }
  | { readonly kind: "unix"; readonly path: string };

export interface StartTenantRuntimeInput {
  readonly tenantId: string;
  readonly configuration: ProductConfiguration;
  readonly connectedModels: Awaited<ReturnType<typeof expandConfigurationWithConnectedModels>>;
  readonly sources: ReturnType<typeof hostModelSources>;
  readonly output: NodeJS.WritableStream;
  readonly errorOutput: NodeJS.WritableStream;
  readonly dependencies?: AgentServiceDependencies;
  readonly listen?: TenantListenTarget;
  readonly shared?: TenantRuntimeShared;
  readonly standby?: boolean;
  readonly onAccountClosed?: () => void;
}
