import path from "node:path";
import type { PayloadStorePort } from "@himawari-agent/application";
import type { RuntimeHealthModel } from "@himawari-agent/platform-node";
import { fileURLToPath } from "url";
import { classifiedThreadTitleReader } from "./classified-thread-title.js";
import type { DataExportJobs } from "./data-pack/data-export-jobs.js";
import type { HttpContext } from "./http-context.js";
import { probeModelRoute } from "./model-route-probe.js";
import { ProductionAppReportControl } from "./production-app-report-control.js";
import type { createProductionApprovalGateway } from "./production-approval-gateway.js";
import { ProductionChatDays } from "./production-chat-days.js";
import type { ProductionChatDeletion } from "./production-chat-deletion.js";
import { ProductionChatDeletionControl } from "./production-chat-deletion-control.js";
import type { ProductionChatMentions } from "./production-chat-mentions.js";
import { ProductionDataExportControl } from "./production-data-export.js";
import {
  appSymbolsReader,
  contextLimitsOf,
  evalRoundsReader,
  ProductionDeveloperControl,
  payloadTextReader,
  releaseHistoryReader,
} from "./production-developer-control.js";
import { ProductionFilesControl } from "./production-files-control.js";
import type { ProductionHttpCompositionSecretSources } from "./production-http-composition.js";
import { modelRequestTextReader } from "./production-model-request-texts.js";
import {
  ProductionServerStatusControl,
  readServerDeployment,
  readServerDisk,
  readServerHost,
} from "./production-server-status-control.js";

export interface GatewayRecordControlsNeeds {
  readonly health: RuntimeHealthModel;
  readonly secretSources: ProductionHttpCompositionSecretSources;
  readonly operatorInstance: boolean;
  readonly memoryPayloads: PayloadStorePort;
  readonly dataExportJobs: DataExportJobs;
  readonly chatDeletion: ProductionChatDeletion | undefined;
  readonly chatMentions: ProductionChatMentions | undefined;
}

export function gatewayRecordControls(
  http: HttpContext,
  {
    health,
    secretSources,
    operatorInstance,
    memoryPayloads,
    dataExportJobs,
    chatDeletion,
    chatMentions,
  }: GatewayRecordControlsNeeds,
) {
  const { configuration, clock, options, ownerId, agentId, repository, payloadProtector, threads } =
    http;
  return {
    serverStatusControl: new ProductionServerStatusControl({
      configuration,
      health,
      clock: { now: clock },
      deployment: () => readServerDeployment(fileURLToPath(import.meta.url)),
      disk: () => readServerDisk(configuration.stateRoot),
      host: () => readServerHost(),
      checkDependencies: async () => {
        const probed = await probeModelRoute({
          configuration,
          resolveSecret: (ref, version) => secretSources.provider.resolve(ref, version),
        });
        if (options.modelRoute) options.modelRoute.probe(probed);
        else health.observe(probed);
      },
      ...(options.memoryBackgroundStatus
        ? {
            memoryBackground: options.memoryBackgroundStatus.refresh.bind(
              options.memoryBackgroundStatus,
            ),
          }
        : {}),
    }),
    appReportControl: new ProductionAppReportControl({
      ownerId,
      agentId,
      metrics: repository.developerMetrics(),
      clock: { now: clock },
    }),
    ...(operatorInstance
      ? {
          developerControl: new ProductionDeveloperControl({
            ownerId,
            agentId,
            timeZone: options.ownerTimeZone,
            metrics: repository.developerMetrics(),
            releaseHistory: releaseHistoryReader(
              path.join(configuration.stateRoot, "releases"),
              options.ownerTimeZone,
            ),
            evalRounds: evalRoundsReader(
              path.join(configuration.stateRoot, "evals", "rounds.jsonl"),
            ),
            clock: { now: clock },
            ...(configuration.runPolicy?.cacheAlert
              ? { cacheAlert: configuration.runPolicy.cacheAlert }
              : {}),
            ...(configuration.runPolicy?.developerJudgement
              ? { judgement: configuration.runPolicy.developerJudgement }
              : {}),
            endingsGoOn: configuration.runPolicy?.runEndings?.goOn === true,
            ...(configuration.runPolicy?.dailySpendBudgetMicros === undefined
              ? {}
              : { dailySpendBudgetMicros: configuration.runPolicy.dailySpendBudgetMicros }),
            question: payloadTextReader({
              ownerId,
              agentId,
              payloads: memoryPayloads,
              protector: payloadProtector,
            }),
            symbols: appSymbolsReader(path.join(configuration.stateRoot, "app-symbols")),
            requestText: modelRequestTextReader({
              ownerId,
              agentId,
              index: repository.modelRequestTexts(),
              payloads: memoryPayloads,
              protector: payloadProtector,
            }),
            models: configuration.modelDescriptors,
            contextLimits: contextLimitsOf(
              configuration.modelDescriptors.map((descriptor) => ({
                provider: descriptor.provider,
                model: descriptor.model,
                ...("contextWindow" in descriptor
                  ? { contextWindow: descriptor.contextWindow }
                  : {}),
              })),
            ),
          }),
        }
      : {}),
    dataExportControl: new ProductionDataExportControl({
      configuration,
      jobs: dataExportJobs,
      clock: { now: clock },
    }),
    ...(chatDeletion
      ? {
          chatDeletionControl: new ProductionChatDeletionControl({
            configuration,
            deletion: chatDeletion,
            days: new ProductionChatDays({
              configuration,
              store: repository.chatDeletions(),
              timeZone: options.ownerTimeZone,
              clock: { now: clock },
            }),
            ...(chatMentions ? { mentions: chatMentions } : {}),
            clock: { now: clock },
          }),
        }
      : {}),
    filesControl: new ProductionFilesControl({
      configuration,
      store: repository.threadArtifacts(),
      labels: repository.fileLabels(),
      contentSearch: {
        payloads: () => repository.payloadStore(ownerId, agentId),
        protector: payloadProtector,
      },
      threadTitle: classifiedThreadTitleReader({
        configuration,
        threads,
        payloads: memoryPayloads,
        protector: payloadProtector,
      }),
      clock: { now: clock },
    }),
  } satisfies Partial<Parameters<typeof createProductionApprovalGateway>[0]>;
}
