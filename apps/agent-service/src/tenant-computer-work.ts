import { defaultDeviceHardLimits, type JudgmentPort } from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import { pictureLimitsOf } from "@himawari-agent/runtime-pi";
import { UserComputerClient } from "@himawari-agent/runtime-sandbox/computers";
import { ProductionBrowserFiles } from "./production-browser-files.js";
import { chatFileInlineTokens } from "./production-chat-files.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import { agreedOrReviewed, productionEgressReview } from "./production-egress-review.js";
import type { ProductionFileReadServices } from "./production-file-read-workflow.js";
import { ProjectLineFiles } from "./production-line-files.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import { ProductionOnlineWork } from "./production-online-work.js";
import { onlineWorkspace } from "./production-online-workspace.js";
import { ProductionPictures } from "./production-pictures.js";
import { githubAccessOf, type ProjectGithub } from "./production-project-github.js";
import { configuredWorkspaceGrant } from "./production-run-policy.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { ProjectParts } from "./tenant-projects.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface ComputerWorkNeeds {
  readonly judge: JudgmentPort | undefined;
  readonly egressReviewing: AbortController;
  readonly projectGithub: ProjectGithub | undefined;
  readonly computer: ProductionComputerTools | undefined;
  readonly fileReadServices: ProductionFileReadServices;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly projectParts: ProjectParts | undefined;
  readonly subthreads: ProductionSubthreads;
}

export function startComputerWork(
  tenant: TenantContext,
  {
    judge,
    egressReviewing,
    projectGithub,
    computer,
    fileReadServices,
    modelComposition,
    projectParts,
    subthreads,
  }: ComputerWorkNeeds,
) {
  const { configuration, parts, repository, clock, payloads, protector, errorOutput } = tenant;
  const computers = configuration.runPolicy?.userComputers;
  if (computers)
    new UserComputerClient(computers.socketPath).reviewEgress(
      configuration.ownerId,
      agreedOrReviewed(
        async (line, url) => (await parts.online?.maySubmit(line, url)) === true,
        productionEgressReview(judge),
      ),
      egressReviewing.signal,
      projectGithub ? githubAccessOf(projectGithub) : undefined,
      () => parts.browserWarmth?.computersConnected(),
    );
  const workspaceFiles =
    computer?.placeFile && fileReadServices.fileChanges
      ? new ProductionBrowserFiles({
          ownerId: configuration.ownerId,
          computer,
          fileChanges: fileReadServices.fileChanges,
          grant: configuredWorkspaceGrant(configuration, repository, clock),
          inlineTokens: async (modelRef) => {
            const models = modelComposition?.composition.piModels;
            return chatFileInlineTokens(
              models && modelRef.length > 0
                ? (await models.resolve(modelRef)).model.contextWindow
                : undefined,
            );
          },
          now: () => Date.parse(clock.now()),
        })
      : undefined;
  if (workspaceFiles && computer)
    parts.pictures = new ProductionPictures({
      ownerId: configuration.ownerId,
      computer,
      files: workspaceFiles,
      limits: async (modelRef) => {
        const models = modelComposition?.composition.piModels;
        if (!models || modelRef.length === 0) return null;
        return pictureLimitsOf((await models.resolve(modelRef)).model);
      },
      maximumBytes: () =>
        (configuration.runPolicy?.device?.limits ?? defaultDeviceHardLimits())[
          "device.upload.file_bytes"
        ],
    });
  const onlineWork =
    projectParts && workspaceFiles
      ? new ProductionOnlineWork({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          store: repository.projects(),
          desk: subthreads.projectDesk,
          computers: projectParts.computers,
          files: new ProjectLineFiles({
            ownerId: configuration.ownerId,
            computers: projectParts.computers,
            now: () => clock.now(),
          }),
          workspace: onlineWorkspace({
            files: workspaceFiles,
            scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
            payloads,
            protector,
            now: () => clock.now(),
          }),
          artifacts: repository.threadArtifacts(),
          payloads,
          protector,
          clock: { now: () => clock.now() },
          onFailure: (event, error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: `online-computer.${event.toLowerCase()}`,
              code: stableErrorCode(error),
            }),
        })
      : undefined;
  return { onlineWork, workspaceFiles };
}
