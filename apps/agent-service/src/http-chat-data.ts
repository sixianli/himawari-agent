import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { chatDeletionListFile } from "./chat-deletion-list-file.js";
import type { HttpContext } from "./http-context.js";
import { ProductionChatDeletion } from "./production-chat-deletion.js";
import type { ProductionChatFiles } from "./production-chat-files.js";
import { ProductionChatMentions } from "./production-chat-mentions.js";
import { productionDataExportJobs } from "./production-data-export.js";
import { authorityForConfiguration } from "./production-http-composition.js";
import type { SkillTrialServices } from "./production-skill-composition.js";
import { withdrawSkillTrialCards } from "./production-skill-trial-reports.js";
import type { ProductionSubthreads } from "./production-subthreads.js";

const CHAT_DELETION_COMPUTER_LIMIT_MS = 5 * 60_000;

export interface ChatDataNeeds {
  readonly chatFiles: ProductionChatFiles;
  readonly subthreads: ProductionSubthreads | undefined;
  readonly skillTrials: Pick<SkillTrialServices, "trials" | "reports"> | undefined;
  readonly readTextPayload: (contentRef: string) => Promise<string | undefined>;
}

export function createChatDataJobs(
  http: HttpContext,
  { chatFiles, subthreads, skillTrials, readTextPayload }: ChatDataNeeds,
) {
  const { options, ownerId, agentId, configuration, repository, payloadProtector, clock, now } =
    http;
  const dataPackComputer = options.computer?.dataPack?.(ownerId);
  const dataExportJobs = productionDataExportJobs({
    ownerId,
    agentId,
    stateRoot: configuration.stateRoot,
    databasePath: repository.databasePath,
    protector: payloadProtector,
    payloads: () => repository.payloadStore(ownerId, agentId),
    ...(dataPackComputer ? { computer: dataPackComputer } : {}),
    now: clock,
    onFinished: (outcome) => {
      void options.pushOutbox?.applePush?.announceDataExport(outcome);
    },
  });
  const computerFiles = options.computer?.files;
  const cancelRun = options.cancelRun;
  const pauseCompaction = options.pauseCompaction;
  const chatDeletion = options.memory
    ? new ProductionChatDeletion({
        configuration,
        store: repository.chatDeletions(),
        payloads: repository.payloadStore(ownerId, agentId),
        protector: payloadProtector,
        memory: options.memory.service,
        state: repository.productMemoryState(),
        book: repository.memoryBook(),
        uploads: chatFiles,
        ...(computerFiles
          ? {
              computer: () =>
                computerFiles.trash(
                  ownerId,
                  new Date(now().getTime() + CHAT_DELETION_COMPUTER_LIMIT_MS).toISOString(),
                ),
            }
          : {}),
        authority: () => authorityForConfiguration(configuration, options.authority()),
        ...(cancelRun && pauseCompaction
          ? {
              stops: {
                pause: pauseCompaction,
                run: (runId: string, reasonRef: string) =>
                  cancelRun({
                    runId: runId as never,
                    command: {
                      idempotencyKey: `chat-deletion-stop:${runId}` as never,
                      commandFingerprint: createHash("sha256")
                        .update(`chat-deletion-stop\0${runId}`)
                        .digest("hex"),
                      payloadRef: reasonRef as never,
                    },
                  }),
                tasks: async (threadId: string) => {
                  await subthreads?.stopTree(threadId);
                },
              },
            }
          : {}),
        ...(skillTrials
          ? {
              skillTrials: {
                holding: (deleted) => skillTrials.trials.holding(deleted),
                letGo: async (ids) => {
                  await skillTrials.trials.letGo(ids);
                  await withdrawSkillTrialCards(
                    {
                      ownerId,
                      agentId,
                      approvals: repository.authorizationStore(),
                      clock: { now: clock },
                    },
                    ids,
                  );
                },
              },
            }
          : {}),
        list: chatDeletionListFile(
          path.join(configuration.stateRoot, "data", "chat-deletions.json"),
        ),
        clock: { now: clock },
      })
    : undefined;
  const chatMentions =
    options.memory?.mentions && options.memory.search
      ? new ProductionChatMentions({
          ...options.memory.mentions,
          configuration,
          store: repository.chatDeletions(),
          threads: repository.threadRepository(),
          readText: readTextPayload,
          embedOutsideRun: options.memory.search.embedOutsideRun,
          requestTimeoutMs: configuration.deadlines.providerRequestMs,
          newId: () => `chat-mentions:${randomUUID()}`,
          clock: { now: clock },
        })
      : undefined;
  return { dataExportJobs, chatDeletion, chatMentions };
}
