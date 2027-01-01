import type {
  ProductConfiguration,
  ThreadCreateInput,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type { EnvelopePayloadProtector } from "@himawari-agent/platform-node";

import type { ProductionHttpCompositionOptions } from "./production-http-composition.js";

export interface HttpContext {
  readonly options: ProductionHttpCompositionOptions;
  readonly configuration: ProductConfiguration;
  readonly repository: SqliteProductStateRepository;
  readonly ownerId: ProductConfiguration["ownerId"];
  readonly agentId: ProductConfiguration["agentId"];
  readonly clock: () => string;
  readonly now: () => Date;
  readonly payloadProtector: EnvelopePayloadProtector;
  readonly authority: ThreadCreateInput["authority"];
  readonly threads: ThreadRepositoryPort;
}

export interface InboxWakes {
  inbox: () => void;
  ownerSpoke: () => void;
}

export type MainThreadInbox = NonNullable<ProductionHttpCompositionOptions["inbox"]>["mainThread"];
