import type {
  Api,
  AssistantMessageEventStream,
  ClassifierModel,
  Model,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type {
  ModelDescriptor,
  ModelInvocationPricing,
  RuntimeModelRefusal,
} from "@himawari-agent/application/runtime-port";
import type { ProviderResponse } from "./provider-response-observation.js";

export type PiStreamFunction = (
  model: Model<Api>,
  context: TranscriptContext,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

export interface PiModelBinding {
  readonly model: Model<Api>;
  readonly modelRuntime: ModelRuntime;
  readonly descriptor?: ModelDescriptor;
  readonly admissionCost?: {
    readonly pricing: ModelInvocationPricing;
    readonly estimatedCostMicros: number;
  };
  readonly answersAs?: string;
  readonly pricingOfAnswer?: (answeredBy: string) => ModelInvocationPricing | null;
  readonly resolveSecret?: () => Promise<string>;
}

export interface ModelResponse extends ProviderResponse {
  readonly modelRef: string;
  readonly smallestRequest?: true;
}

export interface PiModelBindingPort {
  resolve(modelRef: string): Promise<PiModelBinding>;
}

export interface PiClassifierBinding {
  readonly model: ClassifierModel<"typesafe-system-one">;
  readonly resolveSecret: () => Promise<string>;
}

export interface PiClassifierBindingPort {
  resolveClassifier(modelRef: string): Promise<PiClassifierBinding>;
}

export interface PiModelFallback {
  readonly fallbackRef: () => string | undefined;
  readonly unavailable: (modelRef: string) => Promise<RuntimeModelRefusal | undefined>;
  readonly recheck: (modelRef: string) => Promise<void>;
}
