import { tappedOption } from "@himawari-agent/application";
import { CONVERSATION_TAPPED_OPTION_SPEAKER } from "@himawari-agent/prompt-catalog";
import type { ConversationLine } from "./conversation-turns.js";

export function conversationSpeaker(line: Pick<ConversationLine, "role" | "messageId">): string {
  if (line.role !== "owner") return "你";
  return tappedOption(line.messageId) ? CONVERSATION_TAPPED_OPTION_SPEAKER.text : "用户";
}
