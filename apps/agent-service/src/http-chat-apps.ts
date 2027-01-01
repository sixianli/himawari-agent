import type {
  DeviceConfiguration,
  RunModelSelection,
  ThreadCommandService,
  ThreadMessageFilesPort,
} from "@himawari-agent/application";
import type { DeviceChatModelPort } from "@himawari-agent/platform-node";
import type { HttpContext, MainThreadInbox } from "./http-context.js";
import { ProductionChatApps } from "./production-chat-apps.js";
import type { ProductionChatFiles } from "./production-chat-files.js";
import type { ProductionMainThread } from "./production-main-thread.js";
import { asksForPassword } from "./production-password-asks.js";

export interface ChatAppsNeeds {
  readonly mainThreadInbox: MainThreadInbox;
  readonly chatFiles: ProductionChatFiles;
  readonly deviceConfiguration: DeviceConfiguration;
  readonly mainThread: ProductionMainThread;
  readonly threadCommands: ThreadCommandService;
  readonly deviceModels: DeviceChatModelPort | undefined;
  readonly messageFiles: ThreadMessageFilesPort;
}

export function createChatApps(
  http: HttpContext,
  {
    mainThreadInbox,
    chatFiles,
    deviceConfiguration,
    mainThread,
    threadCommands,
    deviceModels,
    messageFiles,
  }: ChatAppsNeeds,
) {
  const { options, ownerId, agentId, configuration, repository, payloadProtector, threads, clock } =
    http;
  return options.chatApps && mainThreadInbox
    ? new ProductionChatApps({
        scope: { ownerId, agentId },
        adapters: options.chatApps.adapters,
        publicOrigin: configuration.publicOrigin,
        store: repository.chatApps(),
        seal: options.chatApps.seal,
        payloads: repository.payloadStore(ownerId, agentId),
        protector: payloadProtector,
        push: repository.pushOutbox(),
        attachments: {
          files: chatFiles,
          fileBytes: () => deviceConfiguration.limits["device.upload.file_bytes"],
          transcribe: options.chatApps.transcribe,
        },
        intake: {
          threads,
          mainThread: () => mainThread.ensure(),
          commands: threadCommands,
          ownerChoice: async () =>
            ((await deviceModels?.ownerChoice?.({ ownerId, agentId })) ??
              null) as RunModelSelection | null,
        },
        replies: {
          fileNames: async (turn, answer) =>
            (
              (
                await messageFiles.files({
                  ownerId,
                  agentId,
                  threadId: turn.threadId,
                  messages: await threads.readCommittedMessagesByIds({
                    ownerId,
                    agentId,
                    threadId: turn.threadId as never,
                    messageIds: [answer.messageId as never],
                  }),
                })
              ).get(answer.messageId) ?? []
            ).map(({ name }) => name),
          approvals: async (runId) =>
            (
              await repository
                .authorizationStore()
                .listApprovals(ownerId, agentId, { status: "pending" })
            )
              .filter((approval) => approval.runId === runId)
              .map((approval) => ({
                id: approval.id,
                asksForPassword: asksForPassword(approval),
              })),
        },
        now: clock,
        onDiagnostic: options.chatApps.onDiagnostic,
      })
    : undefined;
}
