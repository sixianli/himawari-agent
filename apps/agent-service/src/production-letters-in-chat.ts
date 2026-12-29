import type { ThreadLettersPort } from "@himawari-agent/application";
import type { MessageLetterV3 } from "@himawari-agent/gateway-contracts";
import type { ProductionOwnMailbox } from "./production-own-mailbox.js";

export function lettersInChatReader(
  mailbox: Pick<ProductionOwnMailbox, "readInRuns">,
): ThreadLettersPort {
  return {
    async letters({ messages }) {
      const answers = new Map<string, string>();
      for (const message of messages)
        if (message.role === "agent" && message.runId) answers.set(message.runId, message.id);
      const letters = new Map<string, MessageLetterV3[]>();
      if (answers.size === 0) return letters;
      for (const { runId, mailId, sender } of await mailbox.readInRuns([...answers.keys()])) {
        const answer = answers.get(runId);
        if (answer === undefined || sender === "himawari") continue;
        letters.set(answer, [...(letters.get(answer) ?? []), { mailId, sender }]);
      }
      return letters;
    },
  };
}
