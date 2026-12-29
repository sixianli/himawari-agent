import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { RuntimeSteerNote } from "@himawari-agent/application/runtime-port";
import {
  DRAFT_ANSWER,
  DRAFT_CALL,
  DRAFT_KEPT,
  DRAFT_THOUGHT,
  renderPrompt,
  THINKING_STOPPED,
} from "@himawari-agent/prompt-catalog";

const THOUGHT_CHARACTERS = 24_000;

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

export function draftOf(
  { content }: AssistantMessage,
  { wordsStay }: { readonly wordsStay: boolean } = { wordsStay: true },
): InterruptedDraft {
  return {
    thought: content
      .flatMap((part) => (part.type === "thinking" ? [part.thinking] : []))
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
