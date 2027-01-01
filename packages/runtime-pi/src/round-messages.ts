import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import {
  CALL_HUNG_UP,
  isQuietEndingCall,
  NOTHING_SAID,
  PASSED_OVER,
  type RuntimeBackgroundCommandNotice,
  type RuntimeProjection,
  type RuntimeRoundNote,
  type RuntimeSteerNote,
} from "@himawari-agent/application/runtime-port";
import {
  CHAT_LIVE_PICTURE,
  CHAT_TOOL_LOOP_STOPPED,
  CHAT_TOOL_PATH_CLOSED,
  END_CALL_DONE,
  OWNER_TELL_DONE,
  REPLY_SKIP_DONE,
  WENT_ROUND_IN_CIRCLES,
} from "@himawari-agent/prompt-catalog";
import {
  callWrittenInThoughtNote,
  type InterruptedDraft,
  stoppedThinkingNote,
} from "./interrupted-draft.js";
import { imageBlock, withPictureNotes } from "./live-picture.js";

const BACKGROUND_COMMAND_MESSAGE_TYPE = "himawari.background.command";

export const OWNER_FOLLOW_UP_MESSAGE_TYPE = "himawari.owner.follow_up";

export const SAID_OR_QUIET_DONE = {
  "owner-tell": OWNER_TELL_DONE.text,
  "reply-skip": REPLY_SKIP_DONE.text,
  "end-call": END_CALL_DONE.text,
} as const;

const ROUND_MESSAGE_TYPE = "himawari.round.finished";

export const REPLIES_AFTER_TOOLS_REFUSED = 3;

const TOOL_LOOP_STOPPED_MESSAGE_TYPE = "himawari.tool-loop.stopped";

const TOOL_PATH_CLOSED_MESSAGE_TYPE = "himawari.tool-path.closed";

const GO_ON_MESSAGE_TYPE = "himawari.run.go-on";

const THINKING_STOPPED_MESSAGE_TYPE = "himawari.thinking.stopped";

const CALL_WRITTEN_IN_THOUGHT_MESSAGE_TYPE = "himawari.call.written-in-thought";

const WENT_ROUND_IN_CIRCLES_MESSAGE_TYPE = "himawari.went-round-in-circles";

export const THINKS_AS_LONG_AS_ASKED: ReadonlySet<string | undefined> = new Set([
  "high",
  "xhigh",
  "max",
]);

export interface RunRound {
  activeAt: number;
  note?: RuntimeRoundNote | undefined;
  refuseTools?: string;
  repliesAfterRefusal: number;
}

export function roundMessage(note: RuntimeRoundNote) {
  return {
    customType: ROUND_MESSAGE_TYPE,
    content: note.modelContent,
    display: false,
    details: {},
  };
}

export function toolPathClosedMessage() {
  return {
    customType: TOOL_PATH_CLOSED_MESSAGE_TYPE,
    content: CHAT_TOOL_PATH_CLOSED.text,
    display: false,
    details: {},
  };
}

export function goOnMessage(content: string) {
  return { customType: GO_ON_MESSAGE_TYPE, content, display: false, details: {} };
}

export function thinkingStoppedMessage({ thought }: InterruptedDraft): SteeredMessage {
  return {
    customType: THINKING_STOPPED_MESSAGE_TYPE,
    content: stoppedThinkingNote(thought),
    display: false,
    details: {},
  };
}

export function callWrittenInThoughtMessage({ thought }: InterruptedDraft): SteeredMessage {
  return {
    customType: CALL_WRITTEN_IN_THOUGHT_MESSAGE_TYPE,
    content: callWrittenInThoughtNote(thought),
    display: false,
    details: {},
  };
}

export function wentRoundInCirclesMessage(): SteeredMessage {
  return {
    customType: WENT_ROUND_IN_CIRCLES_MESSAGE_TYPE,
    content: WENT_ROUND_IN_CIRCLES.text,
    display: false,
    details: {},
  };
}

export function callsTool(message: AssistantMessage): boolean {
  return message.content.some((part) => part.type === "toolCall");
}

export function onlyEndsQuietly(message: AssistantMessage): boolean {
  return (
    callsTool(message) &&
    message.content.every((part) => part.type !== "toolCall" || isQuietEndingCall(part))
  );
}

export type EndedByTool =
  | { readonly how: "closed"; readonly words: string }
  | { readonly how: "answered" }
  | { readonly how: "skipped" }
  | { readonly how: "hung_up" };

type QuietEnding = Extract<EndedByTool, { readonly how: "skipped" | "hung_up" }>;

export function endsQuietly(ending: EndedByTool | undefined): ending is QuietEnding {
  return ending?.how === "skipped" || ending?.how === "hung_up";
}

export function quietAnswer(how: QuietEnding["how"], worked: boolean): string {
  if (how === "hung_up") return CALL_HUNG_UP;
  return worked ? NOTHING_SAID : PASSED_OVER;
}

export function beforeLastGoOn(messages: AgentSession["messages"]): AgentSession["messages"] {
  const note = messages.findLastIndex(
    (message) => message.role === "custom" && message.customType === GO_ON_MESSAGE_TYPE,
  );
  return note < 0 ? messages : messages.slice(0, note);
}

export function toolLoopStoppedMessage() {
  return {
    customType: TOOL_LOOP_STOPPED_MESSAGE_TYPE,
    content: CHAT_TOOL_LOOP_STOPPED.text,
    display: false,
    details: {},
  };
}

export type SteeredMessage = Parameters<AgentSession["sendCustomMessage"]>[0];

export type RecalledBlocks = Awaited<NonNullable<RuntimeProjection["recallOnItsWay"]>>;

export function steerIntoRound(session: AgentSession, message: SteeredMessage): void {
  session.agent.steer({ role: "custom", ...message, timestamp: Date.now() });
}

export function steeredMessageKey(message: {
  readonly customType: string;
  readonly details?: unknown;
}) {
  return JSON.stringify([message.customType, message.details]);
}

export function backgroundCommandMessage(notice: RuntimeBackgroundCommandNotice): SteeredMessage {
  return {
    customType: BACKGROUND_COMMAND_MESSAGE_TYPE,
    content: notice.modelContent,
    display: false,
    details: { taskRef: notice.taskRef },
  };
}

export function followUpMessage(note: RuntimeSteerNote): SteeredMessage {
  return {
    customType: OWNER_FOLLOW_UP_MESSAGE_TYPE,
    content:
      note.images?.length || note.livePicture
        ? [
            {
              type: "text" as const,
              text: note.livePicture
                ? withPictureNotes(`${note.modelContent}\n\n${CHAT_LIVE_PICTURE.text}`, [
                    note.livePicture,
                  ])
                : note.modelContent,
            },
            ...(note.images ?? []).map(imageBlock),
            ...(note.livePicture ? [imageBlock(note.livePicture)] : []),
          ]
        : note.modelContent,
    display: false,
    details: { ref: note.ref, ...(note.fromSystem ? { fromSystem: true } : {}) },
  };
}
