import type { RunEndingReviewer } from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { ProductionBrowserTools } from "./production-browser-tools.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { ProductionFileReadServices } from "./production-file-read-workflow.js";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import type { ProductionOvertakenWords } from "./production-overtaken-words.js";
import type { ProductionOwed } from "./production-owed.js";
import type { ProductionProjects } from "./production-projects.js";
import { reviewEndings } from "./production-review-ending.js";
import type { ProductionReviews } from "./production-reviews.js";
import type { ProductionRunCompositionOptions } from "./production-run-composition.js";
import type { ProductionRuntimeTools } from "./production-runtime-tools.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface RunOutcomeOptionsNeeds {
  readonly owed: ProductionOwed;
  readonly inboxRuns: InboxRunRegistry;
  readonly reviews: ProductionReviews;
  readonly endings: RunEndingReviewer | undefined;
  readonly projects: ProductionProjects | undefined;
  readonly tools: ProductionRuntimeTools;
  readonly subthreads: ProductionSubthreads;
  readonly browser: ProductionBrowserTools | undefined;
  readonly overtakenWords: ProductionOvertakenWords;
  readonly computer: ProductionComputerTools | undefined;
  readonly fileReadServices: ProductionFileReadServices;
}

export function runOutcomeOptions(
  tenant: TenantContext,
  {
    owed,
    inboxRuns,
    reviews,
    endings,
    projects,
    tools,
    subthreads,
    browser,
    overtakenWords,
    computer,
    fileReadServices,
  }: RunOutcomeOptionsNeeds,
) {
  const { errorOutput, configuration } = tenant;
  return {
    endings: owed.endings(
      reviewEndings({
        runs: inboxRuns,
        reviews: reviews,
        others: endings,
        onFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "reviews.ending_failed",
            code: stableErrorCode(error),
          }),
      }),
    ),
    ...(projects
      ? {
          projects,
          ...(configuration.runPolicy?.projectPace
            ? { projectPace: configuration.runPolicy.projectPace }
            : {}),
          onProjectPiFailure: (request, code) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "project-line.failed",
              runId: request.runId,
              code,
            }),
        }
      : {}),
    ...(tools.background
      ? {
          backgroundCommands: tools.background,
          resumeBackgroundCommands: (runId, taskRefs) => tools.resumeBackground(runId, taskRefs),
        }
      : {}),
    nextRound: (finished) =>
      subthreads.nextRound(finished).catch((error: unknown) => {
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "run_round.check_failed",
          code: stableErrorCode(error),
        });
        return undefined;
      }),
    onRunSettled: (runId, status) => {
      browser?.settled(runId, status);
      void overtakenWords.told(runId);
      const files = computer?.files;
      const changes = fileReadServices.fileChanges;
      if (files && changes)
        void changes.closeRun(runId, files).catch((error: unknown) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "computer.draft_close_failed",
            runId,
            code: stableErrorCode(error),
          }),
        );
    },
    onRunAbandoned: (runId) =>
      void computer?.stopRun?.({ ownerId: configuration.ownerId, runId }).catch((error: unknown) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "computer.commands_stop_failed",
          runId,
          code: stableErrorCode(error),
        }),
      ),
  } satisfies Pick<ProductionRunCompositionOptions, "endings"> &
    Partial<ProductionRunCompositionOptions>;
}
