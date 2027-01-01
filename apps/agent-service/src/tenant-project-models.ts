import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { ModelResponse } from "@himawari-agent/runtime-pi";
import type { ModelAllowance } from "./production-model-allowance.js";
import type { ProductionModelCatalog } from "./production-model-catalog.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import {
  createProductionModelEgress,
  productionSensitiveInterceptionRecorder,
} from "./production-model-egress.js";
import type { ProductionOnlineWork } from "./production-online-work.js";
import type { ProductionProjectFiles } from "./production-project-files.js";
import type { ProductionProjectWork } from "./production-project-work.js";
import { ProductionProjects } from "./production-projects.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { ProjectParts } from "./tenant-projects.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface ProjectModelsNeeds {
  readonly modelAllowance: ModelAllowance;
  readonly modelCatalog: ProductionModelCatalog;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly observeModelResponse: (response: ModelResponse) => void;
  readonly onlineWork: ProductionOnlineWork | undefined;
  readonly projectFiles: ProductionProjectFiles | undefined;
  readonly projectParts: ProjectParts | undefined;
  readonly projectWork: ProductionProjectWork | undefined;
  readonly subthreads: ProductionSubthreads;
}

export function startProjectModels(
  tenant: TenantContext,
  {
    modelAllowance,
    modelCatalog,
    modelComposition,
    observeModelResponse,
    onlineWork,
    projectFiles,
    projectParts,
    projectWork,
    subthreads,
  }: ProjectModelsNeeds,
) {
  const { clock, configuration, errorOutput, repository, sources } = tenant;
  const modelEgress = createProductionModelEgress(
    configuration,
    sources,
    productionSensitiveInterceptionRecorder(repository),
  );
  const userComputers = configuration.runPolicy?.userComputers;
  const projectModelSocketPath = userComputers?.projectModelSocketPath;
  const reportModelResponse = (request: { readonly runId: string }, response: ModelResponse) => {
    observeModelResponse(response);
    if (response.status >= 200 && response.status < 300) return;
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "model.request_rejected",
      runId: request.runId,
      status: response.status,
      ...(response.retryAfter === null ? {} : { retryAfter: response.retryAfter }),
      ...(response.shouldRetry === null ? {} : { shouldRetry: response.shouldRetry }),
      ...(response.host === null ? {} : { host: response.host }),
      ...(response.provider === null ? {} : { provider: response.provider }),
    });
  };
  const projects =
    projectParts && projectModelSocketPath
      ? new ProductionProjects({
          ...(projectFiles ? { files: projectFiles } : {}),
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          store: repository.projects(),
          computers: projectParts.computers,
          acceptance: projectParts.acceptance,
          onLetter: async (input) => projectWork?.letter(input),
          onSteps: async (input) => projectWork?.steps(input),
          sessionOf: async (line) => projectWork?.sessionOf(line),
          onReportRefused: (threadId, code) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "project-check.report_refused",
              threadId,
              code,
            }),
          models: modelComposition.composition.piModels,
          egress: modelEgress,
          remainingMicros: (threadId) => subthreads.remainingMicros(threadId),
          modelBackAt: () => modelAllowance.backAt(),
          onRunEnded: () => subthreads.projectRunEnded(),
          ...(onlineWork ? { online: onlineWork } : {}),
          usage: {
            store: repository.modelUsage(),
            onFailure: (error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "model-usage.record_failed",
                code: stableErrorCode(error),
              }),
          },
          onWaiting: (threadId, code) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "project-line.waiting",
              threadId,
              code,
            }),
          onModelResponse: (request, response) => {
            modelAllowance.answered({
              provider:
                response.provider ?? modelCatalog.current.owners.get(response.modelRef) ?? null,
            });
            reportModelResponse(request, response);
          },
          now: () => clock.now(),
        })
      : undefined;

  return { modelEgress, projectModelSocketPath, projects, reportModelResponse };
}
