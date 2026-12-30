import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { VOICE_CALL_SOURCE_ATTRIBUTE } from "@himawari-agent/application/runtime-port";
import { CHAT_CALL_RULES } from "@himawari-agent/prompt-catalog";
import { sentSinceSummary } from "./turn-material.js";

const SPOKEN_IN_CALL = new RegExp(
  `^<owner-message id="[^"]+" ${VOICE_CALL_SOURCE_ATTRIBUTE}>$`,
  "mu",
);

export function saidInCall(words: string): boolean {
  return SPOKEN_IN_CALL.test(words);
}

export function callRulesToAttach(words: string, messages: readonly unknown[]): string | undefined {
  return saidInCall(words) &&
    !sentSinceSummary(messages).some((text) => text.includes(CHAT_CALL_RULES.text))
    ? CHAT_CALL_RULES.text
    : undefined;
}

type SteeredMessage = Parameters<AgentSession["sendCustomMessage"]>[0];

export function withCallRules(
  message: SteeredMessage,
  messages: readonly unknown[],
): SteeredMessage {
  const { content } = message;
  const parts = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
  const rules = callRulesToAttach(
    parts.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
    messages,
  );
  if (rules === undefined) return message;
  return {
    ...message,
    content:
      typeof content === "string"
        ? `${rules}\n\n${content}`
        : [{ type: "text", text: rules }, ...content],
  };
}
