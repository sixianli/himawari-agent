import type {
  AuthorityFence,
  DeviceActionService,
  ProductAuthorityFence,
  RunPayloadArtifactPort,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import { ActionEntryDescriber, runAskReader } from "./action-entry-details.js";
import { actionThingReaders } from "./action-things.js";
import { ActionUndoService, actionUndoHandlers } from "./action-undo.js";
import {
  ownerActionHold,
  ProductionActionControl,
  ProductionActionTryUndo,
} from "./production-action-control.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import { ProductionFileChangeUndo } from "./production-file-changes.js";
import type { ProductionMemoryFileImport } from "./production-memory-file-import.js";
import type { ProductionMemoryWriter } from "./production-memory-write.js";
import type { ProductionOwed } from "./production-owed.js";
import type { ProductionPerceptionToolsOptions } from "./production-perception-tools.js";
import type { ProductionReminderWriter } from "./production-reminder-writer.js";
import { recordedToolOutput } from "./production-runtime-tools.js";
import type { ProductionSettingsTools } from "./production-settings-tools.js";
import type { ProductionSkills } from "./production-skill-composition.js";
import type { SoulServices } from "./production-soul-composition.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import { FILE_CHANGE_UNDO_DEADLINE_MS } from "./tenant-http.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { requireValue } from "./tenant-runtime-support.js";

export interface ActionControlNeeds {
  readonly artifacts: RunPayloadArtifactPort;
  readonly memoryWriter: ProductionMemoryWriter;
  readonly memoryFileImport: ProductionMemoryFileImport;
  readonly reminderWriter: ProductionReminderWriter;
  readonly subthreads: ProductionSubthreads;
  readonly settingsTools: ProductionSettingsTools;
  readonly skills: ProductionSkills;
  readonly soul: SoulServices;
  readonly owed: ProductionOwed;
  readonly deviceActions: {
    readonly service: DeviceActionService;
    readonly tools: Required<
      Pick<ProductionPerceptionToolsOptions, "actions" | "offered" | "turnedOff" | "perform">
    > &
      Pick<ProductionPerceptionToolsOptions, "handOver">;
  };
  readonly computer: ProductionComputerTools | undefined;
  readonly invocationAuthority: () => Readonly<{
    product: ProductAuthorityFence;
    lease: AuthorityFence;
  }>;
}

export function createActionControl(
  tenant: TenantContext,
  {
    artifacts,
    memoryWriter,
    memoryFileImport,
    reminderWriter,
    subthreads,
    settingsTools,
    skills,
    soul,
    owed,
    deviceActions,
    computer,
    invocationAuthority,
  }: ActionControlNeeds,
) {
  const { repository, configuration, payloads, protector, ids, clock } = tenant;
  const actionLedger = repository.actionLedger();
  const actionTryUndo = new ProductionActionTryUndo();
  const actionOutput = (runId: string, toolCallId: string) =>
    recordedToolOutput({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      artifacts,
      payloads,
      protector,
    })(runId as RuntimeToolInvocation["runId"], toolCallId);
  const actionRunSources = repository.runExecutionSource(
    configuration.ownerId,
    configuration.agentId,
  );
  const actionThings = actionThingReaders({
    memory: memoryWriter,
    memoryImports: memoryFileImport,
    reminders: reminderWriter,
    tasks: subthreads,
    settings: settingsTools,
    skills: skills.writer,
    soul: soul.writer,
    owed,
  });
  const actionControl = new ProductionActionControl({
    scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
    ledger: actionLedger,
    undo: new ActionUndoService({
      scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
      ledger: actionLedger,
      handlers: actionUndoHandlers({
        memory: memoryWriter,
        memoryImports: memoryFileImport,
        reminders: reminderWriter,
        tasks: subthreads,
        owed,
        ...(deviceActions ? { devices: deviceActions.service } : {}),
        settings: settingsTools,
        skills: skills.writer,
        soul: soul.writer,
        ...(computer?.files
          ? {
              files: new ProductionFileChangeUndo({
                scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
                store: repository.threadArtifacts(),
                payloads,
                protector,
                writer: (deadlineAt) =>
                  requireValue(computer.files).writer(configuration.ownerId, deadlineAt),
                ids,
                now: () => clock.now(),
                deadlineMs: FILE_CHANGE_UNDO_DEADLINE_MS,
              }),
            }
          : {}),
      }),
      output: actionOutput,
      clock,
    }),
    hold: ownerActionHold({
      state: repository,
      configuration,
      authority: () => invocationAuthority().lease,
      clock,
    }),
    tryUndo: actionTryUndo,
    describer: () =>
      new ActionEntryDescriber({
        things: actionThings,
        output: actionOutput,
        ask: runAskReader({
          scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
          sources: actionRunSources,
          payloads,
          protector,
        }),
        source: (runId) => actionRunSources.read(runId as never),
        sourceLabel: (kind) => actionTryUndo.sourceLabel(kind),
        files: {
          scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
          store: repository.threadArtifacts(),
        },
      }),
    threadTitle: async (threadId) => {
      const subthread = await repository
        .subthreads()
        .read({ ownerId: configuration.ownerId, agentId: configuration.agentId, threadId });
      return subthread ? (subthread.title ?? subthread.matter) : null;
    },
    clock,
  });
  return { actionControl, actionTryUndo };
}
