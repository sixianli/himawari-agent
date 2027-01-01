import type { AgentSession } from "@earendil-works/pi-coding-agent";
import {
  ALOUD_ATTRIBUTES,
  VOICE_CALL_SOURCE_ATTRIBUTE,
} from "@himawari-agent/application/runtime-port";
import {
  CHAT_CALL_ALOUD_RULES,
  CHAT_CALL_RULES,
  CHAT_CALL_SIGHT_RULES,
  CHAT_LIVE_PICTURE,
} from "@himawari-agent/prompt-catalog";
import { sentSinceSummary } from "./turn-material.js";

const SAID = `^<owner-message id="[^"]+" ${VOICE_CALL_SOURCE_ATTRIBUTE}`;
const HEARD_ALOUD = Object.values(ALOUD_ATTRIBUTES).join("|");
const SPOKEN_IN_CALL = new RegExp(`${SAID}(?: (?:${HEARD_ALOUD}))?>$`, "mu");
const SPOKEN_ALOUD = new RegExp(`${SAID} (?:${HEARD_ALOUD})>$`, "mu");

export function saidInCall(words: string): boolean {
  return SPOKEN_IN_CALL.test(words);
}

export function callRulesToAttach(words: string, messages: readonly unknown[]): string | undefined {
  const sent = sentSinceSummary(messages);
  const rules = [
    ...(saidInCall(words) ? [CHAT_CALL_RULES.text] : []),
    ...(SPOKEN_ALOUD.test(words) ? [CHAT_CALL_ALOUD_RULES.text] : []),
  ].filter((rule) => !sent.some((text) => text.includes(rule)));
  return rules.length > 0 ? rules.join("\n\n") : undefined;
}

export function sightRulesToAttach(messages: readonly unknown[]): string | undefined {
  return sentSinceSummary(messages).some((text) => text.includes(CHAT_CALL_SIGHT_RULES.text))
    ? undefined
    : CHAT_CALL_SIGHT_RULES.text;
}

type SteeredMessage = Parameters<AgentSession["sendCustomMessage"]>[0];

function wordsOf({ content }: SteeredMessage): string {
  return typeof content === "string"
    ? content
    : content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

export function noteSaidInCall(message: SteeredMessage): boolean {
  return saidInCall(wordsOf(message));
}

export function withCallRules(
  message: SteeredMessage,
  messages: readonly unknown[],
): SteeredMessage {
  const words = wordsOf(message);
  const rules = [
    callRulesToAttach(words, messages),
    words.includes(CHAT_LIVE_PICTURE.text) ? sightRulesToAttach(messages) : undefined,
  ]
    .filter((rule) => rule !== undefined)
    .join("\n\n");
  if (rules === "") return message;
  const { content } = message;
  return {
    ...message,
    content:
      typeof content === "string"
        ? `${rules}\n\n${content}`
        : [{ type: "text", text: rules }, ...content],
  };
}
