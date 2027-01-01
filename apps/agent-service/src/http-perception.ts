import path from "node:path";
import {
  DEFAULT_SEARCH_ASK,
  type DeviceConfiguration,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  PERCEPTION_SEARCH_INDEX_RULES,
} from "@himawari-agent/application";
import { PerceptionService, type ScopedThreadSearchTokenizer } from "@himawari-agent/platform-node";
import type { HttpContext } from "./http-context.js";
import type { ProductionHttpPayloadAdmission } from "./production-http-composition.js";

export interface PerceptionNeeds {
  readonly deviceConfiguration: DeviceConfiguration;
  readonly payloadAdmission: ProductionHttpPayloadAdmission;
  readonly searchTokenizer: ScopedThreadSearchTokenizer;
}

export async function openPerception(
  http: HttpContext,
  { deviceConfiguration, payloadAdmission, searchTokenizer }: PerceptionNeeds,
) {
  const { repository, ownerId, agentId, payloadProtector, configuration, options, now } = http;
  const readTextPayload = async (contentRef: string) => {
    const payload = await repository.payloadStore(ownerId, agentId).get(contentRef);
    if (!payload || payload.contentType !== "text/plain") return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await payloadProtector.unprotect({ ownerId, agentId, payload }),
    );
  };
  const perceptionSearchSettings = configuration.runPolicy?.searchAsk ?? DEFAULT_SEARCH_ASK;
  const perceptionConfiguration =
    configuration.runPolicy?.perception ?? PERCEPTION_CONFIGURATION_DEFAULTS;
  const proactiveConfiguration = configuration.runPolicy?.proactive;
  const perception = new PerceptionService({
    store: repository.perception(),
    deviceConfiguration: () => deviceConfiguration,
    configuration: () => perceptionConfiguration,
    timeZone: options.ownerTimeZone,
    protectText: async (input) =>
      (await payloadAdmission.protect({ ...input, contentType: "text/plain" })).payloadRef,
    uploadDirectory: path.join(configuration.stateRoot, "data", "device-uploads"),
    searchIndex: {
      version: `${searchTokenizer.projectionVersion}:${PERCEPTION_SEARCH_INDEX_RULES}:${perceptionSearchSettings.indexTermLimit}`,
      rebuildBatch: perceptionSearchSettings.indexRebuildBatch,
      termLimit: perceptionSearchSettings.indexTermLimit,
      readText: readTextPayload,
      document: (scope, text) =>
        searchTokenizer.tokenizeDocument({
          ownerId: scope.ownerId,
          agentId: scope.agentId,
          text,
        }),
      query: (scope, text) =>
        searchTokenizer.tokenize({ ownerId: scope.ownerId, agentId: scope.agentId, text }),
    },
    ...(proactiveConfiguration
      ? {
          proactiveUsage: {
            limit: () => proactiveConfiguration.dailyCostMicros,
            usedSince: (scope, since) => repository.proactive().costSince({ ...scope, since }),
          },
        }
      : {}),
    ...(options.onPerceptionLimitWarning
      ? { onLimitWarning: options.onPerceptionLimitWarning }
      : {}),
    now,
  });
  await perception.prepareDirectories();
  await perception.resumeDeletions({ ownerId, agentId }).catch(() => undefined);
  return { perception, readTextPayload, perceptionConfiguration };
}
