import type {
  ConfiguredCompletionsGenerationModelDescriptor,
  ExecutionLiveFeed,
} from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import { approximateTokens } from "@himawari-agent/runtime-pi";
import { monitorFollowUpCacheHits } from "./cache-hit-monitor.js";
import type { ModelAvailability } from "./model-availability.js";
import type { ModelJobs } from "./model-jobs.js";
import type { PlanUsageBrake } from "./plan-usage-brake.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import type { ProductionModelRequestTexts } from "./production-model-request-texts.js";
import type { ProductionRunCompositionOptions } from "./production-run-composition.js";
import { parseThreadTitle } from "./production-thread-titles.js";
import { firstRouteInCalls, routeWhenStuck } from "./quick-routes.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface RunModelOptionsNeeds {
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
  readonly live: ExecutionLiveFeed;
  readonly generateTitle: ProductionConfiguredModelComposition["composition"]["generateTitle"];
  readonly modelJobs: ModelJobs;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly generateStepResults: ProductionConfiguredModelComposition["composition"]["generateStepResults"];
}

export function runModelOptions(
  tenant: TenantContext,
  {
    requestTexts,
    availability,
    conversationModels,
    planBrake,
    callBrake,
    tellThought,
    live,
    generateTitle,
    modelJobs,
    modelComposition,
    generateStepResults,
  }: RunModelOptionsNeeds,
) {
  const { repository, errorOutput, configuration } = tenant;
  return {
    modelUsage: {
      store: monitorFollowUpCacheHits(repository.modelUsage(), (hit) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "cache.follow_up_low_hit",
          ...hit,
        }),
      ),
      ...(requestTexts === undefined ? {} : { texts: requestTexts }),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "model-usage.record_failed",
          code: stableErrorCode(error),
        }),
    },
    runObservations: {
      store: repository.runObservations(),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "run-observation.record_failed",
          code: stableErrorCode(error),
        }),
    },
    modelFallback: {
      fallbackRef: () => configuration.modelDescriptors.find(({ role }) => role === "primary")?.ref,
      unavailable: async (modelRef) => {
        const known = await availability.settled(modelRef);
        return known === undefined
          ? undefined
          : {
              provider: known.provider,
              reason: known.reason,
              httpStatus: known.httpStatus,
              detail: known.detail,
            };
      },
      recheck: (modelRef) => availability.recheck([modelRef]),
    },
    answersInTime: {
      otherRoute: (modelRef) =>
        routeWhenStuck(modelRef, conversationModels(), planBrake?.state().on ?? false),
      inCalls: {
        firstRoute: (modelRef) => firstRouteInCalls(modelRef, conversationModels(), callBrake),
        onAskedAgain: (request, modelRef) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "model.asked_again",
            runId: request.runId,
            modelRef,
          }),
      },
      ...(tellThought ? { tellThought } : {}),
      onOtherRouteAsked: (request, modelRef) => {
        live.routeSwitched(request.runId);
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "model.other_route_asked",
          runId: request.runId,
          modelRef,
        });
      },
      onThinkingStopped: (request) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "model.thinking_stopped",
          runId: request.runId,
        }),
    },
    ...(generateTitle
      ? {
          generateTitle: (request, prompt, gate) =>
            modelJobs.run({
              job: "thread-title",
              mainModelRef: request.modelRef,
              materialTokens: approximateTokens(prompt),
              ask: (choice, again) => generateTitle({ ...request, ...choice }, prompt, gate, again),
              check: (answer) => {
                parseThreadTitle(answer);
              },
            }),
        }
      : {}),
    ...(modelComposition.composition.generateFileLabels
      ? { generateFileLabels: modelComposition.composition.generateFileLabels }
      : {}),
    ...(modelComposition.composition.generateAppToolWords
      ? { generateAppToolWords: modelComposition.composition.generateAppToolWords }
      : {}),
    ...(generateStepResults
      ? {
          generateStepResults: (request, prompt, gate, call) =>
            modelJobs.run({
              job: "step-results",
              mainModelRef: request.modelRef,
              materialTokens: approximateTokens(prompt),
              ask: (choice, again) =>
                generateStepResults({ ...request, ...choice }, prompt, gate, call, again),
              check: call.check,
            }),
        }
      : {}),
  } satisfies Partial<ProductionRunCompositionOptions>;
}
