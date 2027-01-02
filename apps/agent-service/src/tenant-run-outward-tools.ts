import type { ChatDeletionStorePort } from "@himawari-agent/application";
import { sendFromEveryMailbox } from "./mailboxes.js";
import { ProductionApprovalWithdraw } from "./production-approval-withdraw.js";
import type { ProductionChatDays } from "./production-chat-days.js";
import { ProductionChatDeletionOffer } from "./production-chat-deletion-offer.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import { productionMailAttachmentFiles } from "./production-mail-attachments.js";
import { ProductionMailSend } from "./production-mail-send.js";
import type { ProductionMessageOptions } from "./production-message-options.js";
import type { ProductionRuntimeTools } from "./production-runtime-tools.js";
import type { ProductionTrials } from "./production-trials.js";
import type { CancelRun } from "./production-waiting-cards.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface OutwardToolOptionsNeeds {
  readonly trials: ProductionTrials;
  readonly computer: ProductionComputerTools | undefined;
  readonly ownerAddresses: () => Promise<readonly string[]>;
  readonly chatDeletions: ChatDeletionStorePort;
  readonly chatDays: ProductionChatDays;
  readonly messageOptions: ProductionMessageOptions;
  readonly stopRun: CancelRun;
}

export function outwardToolOptions(
  tenant: TenantContext,
  {
    trials,
    computer,
    ownerAddresses,
    chatDeletions,
    chatDays,
    messageOptions,
    stopRun,
  }: OutwardToolOptionsNeeds,
) {
  const { parts, configuration, repository, payloads, protector, ownerTimeZone, clock } = tenant;
  return {
    mailSend: new ProductionMailSend(
      () => sendFromEveryMailbox(parts.proactive, parts.ownMailSending),
      productionMailAttachmentFiles({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        artifacts: repository.threadArtifacts(),
        payloads,
        protector,
        trialFile: async (runId, file, maxBytes) => {
          const trial = await trials?.of(runId);
          return trial && computer?.files
            ? computer.files.trials.read({
                ownerId: configuration.ownerId,
                draft: trial.draft,
                path: file,
                maxBytes,
              })
            : null;
        },
      }),
      ownerAddresses,
    ),
    approvalWithdraw: new ProductionApprovalWithdraw({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      approvals: repository.authorizationStore(),
      sources: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
      runs: repository.runLifecycle(configuration.ownerId, configuration.agentId),
      clock,
      cancelRun: stopRun,
      deviceActions: () => parts.deviceActions?.service,
    }),
    chatDeletionOffer: new ProductionChatDeletionOffer({
      configuration: { ownerId: configuration.ownerId, agentId: configuration.agentId },
      threads: repository.threadRepository(),
      store: chatDeletions,
      days: chatDays,
      buttons: messageOptions,
      timeZone: ownerTimeZone,
      clock,
    }),
  } satisfies Partial<ConstructorParameters<typeof ProductionRuntimeTools>[0]>;
}
