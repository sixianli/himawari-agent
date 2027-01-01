import type { RunPayloadArtifactPort } from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { ComputerCommands } from "./computer-commands.js";
import type { MainModel } from "./main-model.js";
import type { ProductionApprovalBoard } from "./production-approval-board.js";
import type { ProductionInboxUnhandledBoard } from "./production-inbox-unhandled-board.js";
import { looksLikeReader } from "./production-looks.js";
import type { ProductionMessageOptions } from "./production-message-options.js";
import type { ProductionMissedRecords } from "./production-missed-records.js";
import type { ProductionOnlineWork } from "./production-online-work.js";
import type { ProductionOwed } from "./production-owed.js";
import type { ProductionProjectWork } from "./production-project-work.js";
import type { ProductionReviews } from "./production-reviews.js";
import type { ProductionRunCompositionOptions } from "./production-run-composition.js";
import {
  configuredWorkspaceRoot,
  createProductionRunPolicy,
  observingRunPolicy,
} from "./production-run-policy.js";
import type { ProductionSkills } from "./production-skill-composition.js";
import type { SoulServices } from "./production-soul-composition.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import type { ProductionTrials } from "./production-trials.js";
import type { ProductionUnneededBoard } from "./production-unneeded-board.js";
import type { TenantContext, ThreadId } from "./tenant-runtime-parts.js";

export interface RunPolicyOptionNeeds {
  readonly mainModel: MainModel;
  readonly artifacts: RunPayloadArtifactPort;
  readonly computerCommands: (() => ComputerCommands | undefined) | undefined;
  readonly onlineWork: ProductionOnlineWork | undefined;
  readonly subthreads: ProductionSubthreads;
  readonly messageOptions: ProductionMessageOptions;
  readonly unneededBoard: ProductionUnneededBoard;
  readonly approvalBoard: ProductionApprovalBoard;
  readonly unhandledBoard: ProductionInboxUnhandledBoard;
  readonly missedRecords: ProductionMissedRecords;
  readonly reviews: ProductionReviews;
  readonly owed: ProductionOwed;
  readonly recovery: ProductionToolRecovery;
  readonly skills: ProductionSkills;
  readonly trials: ProductionTrials;
  readonly projectWork: ProductionProjectWork | undefined;
  readonly soul: SoulServices;
  readonly mainThreadOf: { read: () => Promise<ThreadId | undefined> };
}

export function runPolicyOption(
  tenant: TenantContext,
  {
    mainModel,
    artifacts,
    computerCommands,
    onlineWork,
    subthreads,
    messageOptions,
    unneededBoard,
    approvalBoard,
    unhandledBoard,
    missedRecords,
    reviews,
    owed,
    recovery,
    skills,
    trials,
    projectWork,
    soul,
    mainThreadOf,
  }: RunPolicyOptionNeeds,
) {
  const { configuration, parts, protector, clock, ids, repository, errorOutput } = tenant;
  const looksLike = looksLikeReader({
    configuration,
    worn: repository.ownerLooks(),
    made: repository.madeLooks(),
  });
  const unread = (event: string) => (error: unknown) => {
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event,
      step: "read",
      code: stableErrorCode(error),
    });
    return undefined;
  };
  return {
    policy: observingRunPolicy(
      createProductionRunPolicy({
        configuration,
        mainModel,
        thinkingLevelsOf: (modelRef) =>
          parts.modelCatalogEntries.find(({ ref }) => ref === modelRef)?.thinkingLevels ?? [],
        artifacts,
        protector,
        clock,
        ids,
        workspaceRoot: configuredWorkspaceRoot(configuration, repository, clock),
        ...(computerCommands ? { computerCommands } : {}),
        onlineComputers: onlineWork !== undefined,
        statusBoard: ({ threadId, dataClassification }) =>
          subthreads.statusBoard(threadId, dataClassification),
        proposalBoard: (threadId) => messageOptions.proposalBoard(threadId),
        unneededBoard: (threadId) => unneededBoard.board(threadId),
        conditionBoard: (threadId, wokenByEvent) =>
          subthreads.conditionBoard(threadId, wokenByEvent),
        approvalBoard: (threadId) => approvalBoard.board(threadId),
        unhandledBoard: (threadId) => unhandledBoard.board(threadId),
        missedBoard: (threadId) => missedRecords.board(threadId),
        reviewBoard: (threadId) => reviews.board(threadId),
        owedBoard: (threadId) => owed.board(threadId),
        recoveryBoard: (threadId) => recovery.board(threadId),
        skillIndex: async (contextWindow, runId) =>
          skills.book.indexText(contextWindow, await trials?.skillIn(runId)),
        projectBoard: async (threadId) => projectWork?.board(threadId),
        looksLike: () => looksLike().catch(unread("look.failed")),
        soul: () => soul.book.current().catch(unread("soul.failed")),
        runsInSubthread: async (runId) =>
          (await subthreads.conversation(runId))?.kind === "subthread",
      }),
      async (source, { modelRef }) => {
        if (source.threadId && source.threadId === (await mainThreadOf.read()))
          parts.mainConversationModel = modelRef;
      },
    ),
  } satisfies Pick<ProductionRunCompositionOptions, "policy">;
}
