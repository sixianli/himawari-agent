import type {
  ClockPort,
  IdGeneratorPort,
  OwnerTimeZoneBook,
  PayloadProtectorPort,
  ProductConfiguration,
} from "@himawari-agent/application";
import type { RuntimeRequest } from "@himawari-agent/application/runtime-port";
import type { MemoryEpisodeService } from "@himawari-agent/memory-engine";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type {
  ProductionAppConnections,
  ProductionAppConnectionsOptions,
  RuntimeHealthModel,
} from "@himawari-agent/platform-node";
import type { getPiModelPresentation } from "@himawari-agent/runtime-pi";
import type { AppCallWording } from "./app-call-wording.js";
import type { BrowserWarmth } from "./browser-warmth.js";
import type { ModelRouteMonitor } from "./model-route-monitor.js";
import type { PhoneRequests } from "./phone-requests.js";
import type { ProductionApplePush } from "./production-apple-push.js";
import type { createProductionAuthorityLifecycle } from "./production-authority-lifecycle.js";
import type { ProductionBrowserTools } from "./production-browser-tools.js";
import type { createProductionDeviceActions } from "./production-device-actions.js";
import type { ProductionFileChangeNotes } from "./production-file-change-notes.js";
import type { FileChangeAsker } from "./production-file-changes.js";
import type { ProductionHttpComposition } from "./production-http-composition.js";
import type { MacChromeBridge } from "./production-mac-chrome.js";
import type { ProductionMemoryClassifier } from "./production-memory-classification.js";
import type { productionImportDuplicateChecker } from "./production-memory-import-duplicates.js";
import type { ProductionMessageOptions } from "./production-message-options.js";
import type {
  ProductionConfiguredModelComposition,
  ProductionGenerationDescriptor,
} from "./production-model-composition.js";
import type { ModelListPrice } from "./production-model-connections.js";
import type { ProductionOnlineWork } from "./production-online-work.js";
import type { ProductionOwed } from "./production-owed.js";
import type { ProductionOwnMailSending } from "./production-own-mail-sending.js";
import type { ProductionOwnMailbox } from "./production-own-mailbox.js";
import type { ProductionPictures } from "./production-pictures.js";
import type { ProductionProactive } from "./production-proactive.js";
import type { createProductionRunComposition } from "./production-run-composition.js";
import type { createProductionRunMemory } from "./production-run-memory.js";
import type { ProductionRuntimeTools } from "./production-runtime-tools.js";
import type { ProductionServiceLifecycle } from "./production-service-lifecycle.js";
import type { SkillTrialServices } from "./production-skill-composition.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { ProductionTrials } from "./production-trials.js";
import type { hostModelSources } from "./tenant-runtime-support.js";

export type ThreadId = NonNullable<RuntimeRequest["threadId"]>;

export const TENANT_STOP_ORDER = Object.freeze([
  "repository",
  "runtime-timers",
  "egress-review",
  "reminder-inbox",
  "reviews",
  "owed-things",
  "tool-recovery",
  "subthread-timers",
  "real-jobs",
  "recall-use",
  "plan-usage-brake",
  "skill-trials",
  "trials",
  "sensitive-interceptions",
  "authority",
  "model",
  "standby-embedding",
  "memory",
  "memory-worker",
  "project-model-relay",
  "perception-extraction",
  "real-eval",
  "own-mail-sending",
  "proactive",
  "apple-push-sender",
  "model-route",
  "push-outbox",
  "owner-notices",
  "runs",
  "http",
  "machine-sampler",
  "failure-isolation",
  "event-loop-stall-monitor",
]);

export type ModelCatalogEntry = ReturnType<typeof getPiModelPresentation> & {
  readonly automatic?: true;
  readonly price?: ModelListPrice;
  readonly priceTier?: "low" | "mid" | "high";
};

export interface TenantContext {
  readonly authorityLifecycle: ReturnType<typeof createProductionAuthorityLifecycle>;
  readonly clock: ClockPort;
  readonly configuration: ProductConfiguration;
  readonly errorOutput: NodeJS.WritableStream;
  readonly ids: IdGeneratorPort;
  readonly lifecycle: ProductionServiceLifecycle;
  readonly output: NodeJS.WritableStream;
  readonly ownerTimeZone: OwnerTimeZoneBook;
  readonly parts: TenantParts;
  readonly payloads: ReturnType<SqliteProductStateRepository["payloadStore"]>;
  readonly protector: PayloadProtectorPort;
  readonly repository: SqliteProductStateRepository;
  readonly runtimeTimers: Set<NodeJS.Timeout>;
  readonly sources: ReturnType<typeof hostModelSources>;
}

export interface TenantParts {
  readonly phoneRequests: PhoneRequests;
  modelCatalogEntries: ModelCatalogEntry[];
  generationDescriptors: readonly ProductionGenerationDescriptor[];
  authorityLost: boolean;
  authorityLossError: unknown;
  resolveAuthorityLoss?: () => void;
  modelComposition?: ProductionConfiguredModelComposition;
  http?: ProductionHttpComposition;
  deviceActions?: ReturnType<typeof createProductionDeviceActions>;
  runs?: ReturnType<typeof createProductionRunComposition>;
  health?: RuntimeHealthModel;
  modelRoute?: ModelRouteMonitor;
  governedMemory?: ReturnType<typeof createProductionRunMemory>;
  runMemoryEpisodes?: MemoryEpisodeService | undefined;
  owedThings?: ProductionOwed;
  trials?: ProductionTrials;
  skillTrials?: SkillTrialServices;
  applePush?: ProductionApplePush | undefined;
  proactive?: ProductionProactive | undefined;
  appConnections?: ProductionAppConnections | undefined;
  appWording?: AppCallWording;
  appToolsListed?: ProductionAppConnectionsOptions["onToolsListed"];
  ownMailbox?: ProductionOwnMailbox | undefined;
  ownMailSending?: ProductionOwnMailSending | undefined;
  memoryClassifier?: ProductionMemoryClassifier | undefined;
  memoryImportDuplicates?: ReturnType<typeof productionImportDuplicateChecker>;
  approvalThreadTitle?: ((threadId: string) => Promise<string | null>) | undefined;
  fileChangeAsker?: FileChangeAsker;
  fileChangeNotes?: ProductionFileChangeNotes;
  pictures?: ProductionPictures;
  mainConversationModel?: string;
  browserWarmth?: BrowserWarmth;
  online?: ProductionOnlineWork | undefined;
  browser?: ProductionBrowserTools | undefined;
  messageOptions?: ProductionMessageOptions;
  tools?: ProductionRuntimeTools;
  subthreads?: ProductionSubthreads;
  macChrome?: MacChromeBridge | undefined;
}

export function builtPart<Name extends keyof TenantParts>(
  parts: TenantParts,
  name: Name,
): NonNullable<TenantParts[Name]> {
  const part = parts[name];
  if (part === undefined || part === null) throw new Error(`TENANT_PART_NOT_BUILT:${name}`);
  return part;
}
