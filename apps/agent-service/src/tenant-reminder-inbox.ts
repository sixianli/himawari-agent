import { ThreadCommandService } from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import { ProductionReminderInbox } from "./production-reminder-inbox.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface ReminderInboxNeeds {
  readonly reminderDueFormat: () => Intl.DateTimeFormat;
  readonly mainMessageExists: (threadId: string, messageId: string) => Promise<boolean>;
}

export function startReminderInbox(
  tenant: TenantContext,
  { reminderDueFormat, mainMessageExists }: ReminderInboxNeeds,
) {
  const {
    configuration,
    repository,
    payloads,
    protector,
    clock,
    authorityLifecycle,
    errorOutput,
    lifecycle,
  } = tenant;
  const reminderInbox = new ProductionReminderInbox({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    reminders: repository.memoryReminders(),
    reminderText: async (reminder) => {
      const [memory] = await repository.productMemoryState().readMany({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        memoryIds: [reminder.memoryId],
      });
      if (!memory || memory.status !== "active") return undefined;
      const payload = await payloads.get(memory.contentRef);
      if (!payload || payload.contentType !== "text/plain") return undefined;
      const text = new TextDecoder()
        .decode(
          await protector.unprotect({
            ownerId: configuration.ownerId,
            agentId: configuration.agentId,
            payload,
          }),
        )
        .replace(/\s+/gu, " ")
        .trim();
      return text.length > 0 ? text : undefined;
    },
    formatDue: (dueAt) => reminderDueFormat().format(new Date(dueAt)),
    messageExists: mainMessageExists,
    commands: new ThreadCommandService({
      repository: repository.threadRepository(),
      clock: { now: () => clock.now() },
      authority: () => authorityLifecycle.authorityFence(),
    }),
    ledger: repository.decisionLedger(),
    push: { enqueue: (input) => repository.pushOutbox().enqueue(input) },
    payloads,
    protector,
    clock: { now: () => clock.now() },
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "reminder_inbox.failed",
        code: stableErrorCode(error),
      }),
  });
  lifecycle.register({
    name: "reminder-inbox",
    stopAccepting: () => reminderInbox.stop(),
    close: () => undefined,
  });
  return reminderInbox;
}
