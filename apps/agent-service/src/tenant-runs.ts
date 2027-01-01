import path from "node:path";
import type {
  ConfiguredCompletionsGenerationModelDescriptor,
  ExecutionLiveFeed,
  JudgmentPort,
  MessageEffortPort,
  ModelEgress,
  OpeningLine,
  RunEndingReviewer,
  RunPayloadArtifactPort,
  RuntimeRequest,
  VaultService,
} from "@himawari-agent/application";
import type {
  ConversationTurnService,
  HybridMemoryProvider,
  MemoryEpisodeService,
} from "@himawari-agent/memory-engine";
import {
  type RuntimeHealthModel,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { admissionCostForConfiguredPiModel, type ModelResponse } from "@himawari-agent/runtime-pi";
import type { ComputerCommands } from "./computer-commands.js";
import type { ContextExternalContent } from "./context-external-content.js";
import type { LiveCalls } from "./live-calls.js";
import type { MainModel } from "./main-model.js";
import type { ModelAvailability } from "./model-availability.js";
import type { ModelJobs } from "./model-jobs.js";
import type { ModelRouteMonitor } from "./model-route-monitor.js";
import type { PlanUsageBrake } from "./plan-usage-brake.js";
import type { ProductionApplePush } from "./production-apple-push.js";
import type { ProductionApprovalBoard } from "./production-approval-board.js";
import type { ProductionBrowserTools } from "./production-browser-tools.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { FailureIsolation } from "./production-failure-isolation.js";
import type { ProductionFileReadServices } from "./production-file-read-workflow.js";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import type { ProductionInboxUnhandledBoard } from "./production-inbox-unhandled-board.js";
import type { ProductionMemoryWriter } from "./production-memory-write.js";
import type { ProductionMessageOptions } from "./production-message-options.js";
import type { ProductionMissedRecords } from "./production-missed-records.js";
import type { ProductionModelCatalog } from "./production-model-catalog.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import type { ProductionModelRequestTexts } from "./production-model-request-texts.js";
import type { ProductionOnlineWork } from "./production-online-work.js";
import type { OpeningWordsVerdicts } from "./production-opening-words.js";
import type { ProductionOvertakenWords } from "./production-overtaken-words.js";
import type { ProductionOwed } from "./production-owed.js";
import { serveProjectModelRelay } from "./production-project-model-relay.js";
import type { ProductionProjectWork } from "./production-project-work.js";
import type { ProductionProjects } from "./production-projects.js";
import type { ProductionRecallUse } from "./production-recall-use.js";
import type { ProductionReviews } from "./production-reviews.js";
import { createProductionRunComposition } from "./production-run-composition.js";
import {
  type createProductionRunMemory,
  embeddingAdmissionDescriptor,
} from "./production-run-memory.js";
import type { ProductionRuntimeTools } from "./production-runtime-tools.js";
import type { ProductionSkills } from "./production-skill-composition.js";
import type { SoulServices } from "./production-soul-composition.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import type { ProductionTrials } from "./production-trials.js";
import type { ProductionUnneededBoard } from "./production-unneeded-board.js";
import type { ProductionUntoldResults } from "./production-untold-results.js";
import type { ModelOutageBreaker } from "./retry-backoff.js";
import { memoryJobOptions, runMemoryOptions } from "./tenant-run-memory.js";
import { runModelOptions } from "./tenant-run-models.js";
import { runOutcomeOptions } from "./tenant-run-outcomes.js";
import { runPolicyOption } from "./tenant-run-policy.js";
import { runReportOptions } from "./tenant-run-reports.js";
import { registerRunStops } from "./tenant-run-stops.js";
import type { TenantContext, ThreadId } from "./tenant-runtime-parts.js";
import { modelCatalogFor } from "./tenant-runtime-support.js";

const PROJECT_MODEL_REQUEST_BYTES = 64 * 1024 * 1024;

export async function stopWithin(stopping: Promise<void> | undefined, ms: number): Promise<void> {
  if (!stopping) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      stopping.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface RunsNeeds {
  readonly liveCalls: LiveCalls;
  readonly openingWords: OpeningWordsVerdicts | undefined;
  readonly owed: ProductionOwed;
  readonly inboxRuns: InboxRunRegistry;
  readonly reviews: ProductionReviews;
  readonly endings: RunEndingReviewer | undefined;
  readonly recovery: ProductionToolRecovery;
  readonly inboxSearchTexts: Map<string, string>;
  readonly projects: ProductionProjects | undefined;
  readonly modelRoute: ModelRouteMonitor;
  readonly modelOutage: ModelOutageBreaker;
  readonly memorySnapshotCharacters: number;
  readonly externalContent: ContextExternalContent;
  readonly modelEgress: ModelEgress;
  readonly live: ExecutionLiveFeed;
  readonly openingLine: OpeningLine;
  readonly tools: ProductionRuntimeTools;
  readonly subthreads: ProductionSubthreads;
  readonly requestTexts: ProductionModelRequestTexts | undefined;
  readonly availability: ModelAvailability;
  readonly conversationModels: () => ConfiguredCompletionsGenerationModelDescriptor[];
  readonly planBrake: PlanUsageBrake | undefined;
  readonly callBrake: PlanUsageBrake | undefined;
  readonly tellThought:
    | ((
        asked: { readonly question: string; readonly thought: string; readonly modelRef: string },
        signal: AbortSignal,
      ) => Promise<string | null>)
    | undefined;
  readonly reportModelResponse: (
    request: { readonly runId: string },
    response: ModelResponse,
  ) => void;
  readonly computer: ProductionComputerTools | undefined;
  readonly failureBudget: { readonly maximumFailures: number; readonly windowMs: number };
  readonly projectWork: ProductionProjectWork | undefined;
  readonly untoldResults: ProductionUntoldResults;
  readonly browser: ProductionBrowserTools | undefined;
  readonly overtakenWords: ProductionOvertakenWords;
  readonly fileReadServices: ProductionFileReadServices;
  readonly generateTitle: ProductionConfiguredModelComposition["composition"]["generateTitle"];
  readonly modelJobs: ModelJobs;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly generateStepResults: ProductionConfiguredModelComposition["composition"]["generateStepResults"];
  readonly memoryEpisodes: MemoryEpisodeService;
  readonly conversationTurns: ConversationTurnService | undefined;
  readonly backgroundEmbed: <T>(
    dataClassification: RuntimeRequest["dataClassification"],
    operation: () => Promise<T>,
  ) => Promise<T>;
  readonly primaryModel: ConfiguredCompletionsGenerationModelDescriptor | undefined;
  readonly memoryWriter: ProductionMemoryWriter;
  readonly projection: HybridMemoryProvider;
  readonly automaticModelRef: string;
  readonly mainModel: MainModel;
  readonly health: RuntimeHealthModel;
  readonly applePush: ProductionApplePush | undefined;
  readonly memory: ReturnType<typeof createProductionRunMemory>;
  readonly judge: JudgmentPort | undefined;
  readonly recallUse: ProductionRecallUse | undefined;
  readonly primaryContextWindow: number | undefined;
  readonly skills: ProductionSkills;
  readonly artifacts: RunPayloadArtifactPort;
  readonly computerCommands: (() => ComputerCommands | undefined) | undefined;
  readonly onlineWork: ProductionOnlineWork | undefined;
  readonly messageOptions: ProductionMessageOptions;
  readonly unneededBoard: ProductionUnneededBoard;
  readonly approvalBoard: ProductionApprovalBoard;
  readonly unhandledBoard: ProductionInboxUnhandledBoard;
  readonly missedRecords: ProductionMissedRecords;
  readonly trials: ProductionTrials;
  readonly soul: SoulServices;
  readonly mainThreadOf: { read: () => Promise<ThreadId | undefined> };
  readonly agentServiceBootId: string;
  readonly considerModels: () => Promise<void>;
  readonly messageEffort: MessageEffortPort | undefined;
  readonly failRuntime: (error: unknown, phase?: string) => void;
  readonly failureIsolation: FailureIsolation;
  readonly readHandoverWaitMs: () => Promise<number>;
  readonly announceHandoverWait: (waitMs: number) => Promise<void>;
  readonly vault: VaultService;
  readonly runStopTimeoutMs: number;
  readonly modelCatalog: ProductionModelCatalog;
  readonly projectModelSocketPath: string | undefined;
}

export async function startRuns(tenant: TenantContext, needs: RunsNeeds) {
  const {
    liveCalls,
    openingWords,
    recovery,
    inboxSearchTexts,
    projects,
    modelRoute,
    modelOutage,
    memorySnapshotCharacters,
    externalContent,
    modelEgress,
    live,
    openingLine,
    tools,
    reportModelResponse,
    computer,
    failureBudget,
    projectWork,
    untoldResults,
    modelComposition,
    mainModel,
    memory,
    recallUse,
    skills,
    agentServiceBootId,
    considerModels,
    messageEffort,
    failRuntime,
    failureIsolation,
    modelCatalog,
    projectModelSocketPath,
  } = needs;
  const {
    errorOutput,
    configuration,
    repository,
    ownerTimeZone,
    authorityLifecycle,
    parts,
    protector,
    clock,
    ids,
    lifecycle,
  } = tenant;
  const memoryJobs = memoryJobOptions(tenant, needs);
  const memoryOptions = runMemoryOptions(tenant, { ...needs, memoryJobs });
  const runReports = runReportOptions(tenant);
  const modelOptions = runModelOptions(tenant, needs);
  const policyOption = runPolicyOption(tenant, needs);
  const runOutcomes = runOutcomeOptions(tenant, needs);
  const runs = createProductionRunComposition({
    calls: liveCalls,
    ...(openingWords ? { openingWords } : {}),
    ...runOutcomes,
    recovery,
    searchText: ({ runId }) => inboxSearchTexts.get(runId),
    modelRoute,
    ...(modelOutage ? { modelOutage } : {}),
    memorySnapshotCharacters,
    externalContent,
    ...(configuration.runPolicy?.toolRefusals
      ? { toolRefusalLimits: configuration.runPolicy.toolRefusals }
      : {}),
    egress: modelEgress,
    live,
    openingLine,
    ...modelOptions,
    ...runReports,
    onModelResponse: reportModelResponse,
    ...(computer?.roomForMore ? { computerRoom: computer.roomForMore } : {}),
    failureWindowMs: failureBudget.windowMs,
    summaryFromRecord: async (threadId) => projectWork?.takeOver(threadId),
    onRunFailed: (runId) => void untoldResults.failed(runId),
    ...memoryOptions,
    configuration,
    repository,
    authority: authorityLifecycle,
    models: modelComposition.composition.piModels,
    get modelRegistry() {
      return [
        ...parts.generationDescriptors.map((descriptor) => ({
          ...descriptor,
          ...admissionCostForConfiguredPiModel(descriptor),
        })),
        embeddingAdmissionDescriptor(configuration),
      ];
    },
    protector,
    memory,
    ...(recallUse ? { answeredWithRecall: (round) => recallUse?.answered(round) } : {}),
    tools,
    namedSkills: skills.tools,
    ...policyOption,
    clock,
    ids,
    instanceId: agentServiceBootId,
    mainModel: {
      consider: considerModels,
      afterCompaction: (compactedOn) => mainModel.afterCompaction(compactedOn),
    },
    ...(messageEffort ? { messageEffort } : {}),
    cwd: configuration.stateRoot,
    agentDir: path.join(configuration.cacheDirectory, "pi-agent"),
    timeZone: ownerTimeZone,
    onFailure: ({ phase, error }) => failRuntime(error, phase),
    isolateFailure: (error, source) => failureIsolation.isolate(error, source),
  });
  parts.runs = runs;
  registerRunStops(tenant, { ...needs, runs });
  parts.generationDescriptors = modelComposition.descriptors.generation;
  parts.modelCatalogEntries = await modelCatalogFor(
    modelComposition.composition.piModels,
    parts.generationDescriptors,
    modelCatalog.current,
  );
  if (projects && projectModelSocketPath) {
    const relay = await serveProjectModelRelay(
      {
        ...projects.relay(runs.admission),
        maximumRequestBytes: PROJECT_MODEL_REQUEST_BYTES,
        onFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "project-model-relay.failed",
            code: stableErrorCode(error),
          }),
      },
      projectModelSocketPath,
    );
    lifecycle.register({ name: "project-model-relay", close: () => relay.close() });
  }
  return runs;
}
