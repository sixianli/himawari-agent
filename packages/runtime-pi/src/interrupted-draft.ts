import {
  DRAFT_ANSWER,
  DRAFT_CALL,
  DRAFT_FILE,
  DRAFT_KEPT,
  DRAFT_THOUGHT,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";

const THOUGHT_CHARACTERS = 24_000;
const WHOLE_LINES = /^[\s\S]*\n/u;

export interface InterruptedDraft {
  readonly thought: string;
  readonly answer: string;
  readonly calls: readonly {
    readonly name: string;
    readonly arguments: Readonly<Record<string, unknown>>;
  }[];
}

export interface DraftFile {
  readonly path: string;
  readonly content: string;
}

export function fileBeingWritten({ calls }: InterruptedDraft): DraftFile | null {
  const last = calls.at(-1);
  if (last?.name !== "write") return null;
  const { path, content } = last.arguments;
  if (typeof path !== "string" || path === "" || typeof content !== "string") return null;
  const written = WHOLE_LINES.exec(content)?.[0] ?? "";
  return written === "" ? null : { path, content: written };
}

export function draftNote(draft: InterruptedDraft, saved: DraftFile | null): string | null {
  const calls = saved === null ? draft.calls : draft.calls.slice(0, -1);
  const parts = [
    draft.thought.trim() === ""
      ? ""
      : renderPrompt(DRAFT_THOUGHT, { thought: draft.thought.slice(-THOUGHT_CHARACTERS) }),
    draft.answer.trim() === "" ? "" : renderPrompt(DRAFT_ANSWER, { answer: draft.answer }),
    ...calls.map(({ name, arguments: input }) =>
      renderPrompt(DRAFT_CALL, { tool: name, input: JSON.stringify(input) }),
    ),
    saved === null ? "" : renderPrompt(DRAFT_FILE, { path: saved.path, content: saved.content }),
  ].join("");
  return parts === "" ? null : renderPrompt(DRAFT_KEPT, { draft: parts });
}
