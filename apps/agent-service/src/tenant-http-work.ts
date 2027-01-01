import type {
  ApprovalRequest,
  AuthorityFence,
  DeviceActionService,
  ModelEgress,
  ProductAuthorityFence,
} from "@himawari-agent/application";
import {
  type DeviceActionHub,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ModelAvailability } from "./model-availability.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { ProductionDeviceActionFiles } from "./production-device-action-files.js";
import type { ProductionDeviceLateReads } from "./production-device-late-reads.js";
import { FILE_APPLY_CAPABILITY_REF } from "./production-file-changes.js";
import type { ProductionFileReadServices } from "./production-file-read-workflow.js";
import type { ProductionHttpCompositionOptions } from "./production-http-composition.js";
import type { ProductionMessageOptions } from "./production-message-options.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import type { ProductionOwed } from "./production-owed.js";
import { ProductionOwedControl } from "./production-owed-control.js";
import type { ProductionPerceptionToolsOptions } from "./production-perception-tools.js";
import { ProductionPhoneErrands } from "./production-phone-errand.js";
import type { ProductionProjectFiles } from "./production-project-files.js";
import type { ProjectGithub } from "./production-project-github.js";
import { ProductionProjectProgram } from "./production-project-program.js";
import type { ProductionProjectWork } from "./production-project-work.js";
import type { ProductionProjects } from "./production-projects.js";
import type { createProductionRunComposition } from "./production-run-composition.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import type { ProjectParts } from "./tenant-projects.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { siteField } from "./tenant-runtime-support.js";

export interface HttpWorkOptionsNeeds {
  readonly recovery: ProductionToolRecovery;
  readonly owed: ProductionOwed;
  readonly messageOptions: ProductionMessageOptions;
  readonly runs: ReturnType<typeof createProductionRunComposition>;
  readonly modelEgress: ModelEgress;
  readonly deviceActions: {
    readonly service: DeviceActionService;
    readonly tools: Required<
      Pick<ProductionPerceptionToolsOptions, "actions" | "offered" | "turnedOff" | "perform">
    > &
      Pick<ProductionPerceptionToolsOptions, "handOver">;
  };
  readonly deviceActionHub: DeviceActionHub;
  readonly deviceActionFiles: ProductionDeviceActionFiles;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly availability: ModelAvailability;
  readonly invocationAuthority: () => Readonly<{
    product: ProductAuthorityFence;
    lease: AuthorityFence;
  }>;
  readonly deviceLateReads: ProductionDeviceLateReads;
  readonly computer: ProductionComputerTools | undefined;
  readonly fileReadServices: ProductionFileReadServices;
  readonly projects: ProductionProjects | undefined;
  readonly projectParts: ProjectParts | undefined;
  readonly projectWork: ProductionProjectWork | undefined;
  readonly projectGithub: ProjectGithub | undefined;
  readonly projectFiles: ProductionProjectFiles | undefined;
}

export function httpWorkOptions(
  tenant: TenantContext,
  {
    recovery,
    owed,
    messageOptions,
    runs,
    modelEgress,
    deviceActions,
    deviceActionHub,
    deviceActionFiles,
    modelComposition,
    availability,
    invocationAuthority,
    deviceLateReads,
    computer,
    fileReadServices,
    projects,
    projectParts,
    projectWork,
    projectGithub,
    projectFiles,
  }: HttpWorkOptionsNeeds,
) {
  const { configuration, repository, payloads, protector, clock, errorOutput } = tenant;
  return {
    owedControl: new ProductionOwedControl({
      waits: recovery,
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      store: repository.owed(),
      owed,
      threads: repository.threadRepository(),
      messageOptions,
      payloads,
      protector,
      clock,
    }),
    ...(runs?.writeStepResults
      ? {
          stepResults: {
            externalTag: () => modelEgress.externalTag(),
            generate: runs.writeStepResults,
            onFailure: (error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "step-results.failed",
                code: stableErrorCode(error),
                ...siteField(error),
              }),
          },
        }
      : {}),
    ...(deviceActions
      ? {
          deviceActions: {
            service: deviceActions.service,
            hub: deviceActionHub,
            ...(deviceActionFiles ? { files: deviceActionFiles } : {}),
            phoneErrands: new ProductionPhoneErrands({
              actions: deviceActions.service,
              eye: async (...look) =>
                (await modelComposition?.composition.lookAtPhone?.(...look)) ?? null,
              runs: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
              configuration,
              usable: (ref) => availability.unavailable(ref) === undefined,
              state: repository,
              authority: () => invocationAuthority().lease,
              clock,
              onFailure: (error) =>
                writeServiceDiagnostic(errorOutput, {
                  component: "agent-service",
                  event: "phone_errand.look_failed",
                  error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
                }),
            }),
            ...(deviceLateReads ? { lateReads: deviceLateReads } : {}),
          },
        }
      : {}),
    ...(computer?.files && fileReadServices.fileChanges
      ? {
          heldFiles: async (approval: ApprovalRequest) => {
            const files = computer.files;
            const changes = fileReadServices.fileChanges;
            if (
              !files ||
              !changes ||
              approval.intentSnapshot.capabilityRef !== FILE_APPLY_CAPABILITY_REF ||
              approval.status === "pending"
            )
              return;
            await changes.answered(approval.id, approval.status, files, approval.keptFiles);
          },
        }
      : {}),
    ...(projects && projectParts && projectWork
      ? {
          ...(projectGithub ? { projectGithub } : {}),
          projects: {
            work: projectWork,
            ...(projectGithub ? { github: projectGithub } : {}),
            ...(projectFiles ? { files: projectFiles } : {}),
            repository: projectParts.repository,
            lines: projects,
          },
          projectProgram: new ProductionProjectProgram({
            ownerId: configuration.ownerId,
            projects,
            computers: projectParts.computers,
            now: () => Date.parse(clock.now()),
          }),
        }
      : {}),
  } satisfies Partial<ProductionHttpCompositionOptions>;
}
