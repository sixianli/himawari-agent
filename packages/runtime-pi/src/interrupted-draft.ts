import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { RuntimeSteerNote } from "@himawari-agent/application/runtime-port";
import {
  CALL_WRITTEN_IN_THOUGHT,
  DRAFT_ANSWER,
  DRAFT_CALL,
  DRAFT_KEPT,
  DRAFT_THOUGHT,
  renderPrompt,
  THINKING_STOPPED,
} from "@himawari-agent/prompt-catalog";

const THOUGHT_CHARACTERS = 24_000;
const PROTOCOL_MARK = /<\/?｜[^｜\n]{1,40}｜/u;
const LONGEST_PROTOCOL_MARK = 48;

export function thoughtLeftItsBlock(
  content: AssistantMessage["content"],
  event: { readonly type: string; readonly contentIndex?: number; readonly delta?: string },
): boolean {
  if (event.type !== "thinking_delta") return false;
  const part = content[event.contentIndex ?? -1];
  if (part?.type !== "thinking") return false;
  const unread =
    event.delta === undefined
      ? part.thinking
      : part.thinking.slice(-(event.delta.length + LONGEST_PROTOCOL_MARK));
  return PROTOCOL_MARK.test(unread);
}

function beforeProtocolMark(thought: string): string {
  const mark = thought.search(PROTOCOL_MARK);
  return mark < 0 ? thought : thought.slice(0, mark).trimEnd();
}

export interface InterruptedDraft {
  readonly thought: string;
  readonly answer: string;
  readonly calls: readonly {
    readonly name: string;
    readonly arguments: Readonly<Record<string, unknown>>;
  }[];
}

export function draftNote(draft: InterruptedDraft): string | null {
  const parts = [
    draft.thought.trim() === ""
      ? ""
      : renderPrompt(DRAFT_THOUGHT, { thought: draft.thought.slice(-THOUGHT_CHARACTERS) }),
    draft.answer.trim() === "" ? "" : renderPrompt(DRAFT_ANSWER, { answer: draft.answer }),
    ...draft.calls.map(({ name, arguments: input }) =>
      renderPrompt(DRAFT_CALL, { tool: name, input: JSON.stringify(input) }),
    ),
  ].join("");
  return parts === "" ? null : renderPrompt(DRAFT_KEPT, { draft: parts });
}

export function stoppedThinkingNote(thought: string): string {
  return renderPrompt(THINKING_STOPPED, { thought: thought.slice(-THOUGHT_CHARACTERS) });
}

export function callWrittenInThoughtNote(thought: string): string {
  return renderPrompt(CALL_WRITTEN_IN_THOUGHT, { thought: thought.slice(-THOUGHT_CHARACTERS) });
}

export function draftOf(
  { content }: AssistantMessage,
  { wordsStay }: { readonly wordsStay: boolean } = { wordsStay: true },
): InterruptedDraft {
  return {
    thought: content
      .flatMap((part) => (part.type === "thinking" ? [beforeProtocolMark(part.thinking)] : []))
      .join("\n"),
    answer: wordsStay
      ? ""
      : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
    calls: content.flatMap((part) =>
      part.type === "toolCall" ? [{ name: part.name, arguments: part.arguments }] : [],
    ),
  };
}

export function withDraft(
  note: RuntimeSteerNote,
  draft: InterruptedDraft | undefined,
): RuntimeSteerNote {
  const kept = draft && draftNote(draft);
  return kept ? { ...note, modelContent: `${kept}\n${note.modelContent}` } : note;
}
