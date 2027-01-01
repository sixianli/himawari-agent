import type { IdGeneratorPort, PayloadStorePort } from "@himawari-agent/application";
import type { ProductionRunCompositionOptions } from "./production-run-composition.js";
import type { ProductionRunTimings } from "./production-run-timing.js";

type Options = ProductionRunCompositionOptions;

export interface RunContext {
  readonly options: Options;
  readonly configuration: Options["configuration"];
  readonly repository: Options["repository"];
  readonly authority: Options["authority"];
  readonly clock: Options["clock"];
  readonly ids: IdGeneratorPort;
  readonly protector: Options["protector"];
  readonly ownerId: Options["configuration"]["ownerId"];
  readonly agentId: Options["configuration"]["agentId"];
  readonly fence: ReturnType<Options["authority"]["authorityFence"]>;
  readonly lease: ReturnType<Options["authority"]["authorityLease"]>;
  readonly timings: ProductionRunTimings;
  readonly payloads: PayloadStorePort;
}
