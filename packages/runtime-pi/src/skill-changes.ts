import {
  CHAT_CAPABILITIES_SKILLS,
  CHAT_SKILL_CHANGES_GONE,
  CHAT_SKILL_CHANGES_LISTED,
  CHAT_SKILL_CHANGES_MARKER,
  CHAT_SKILL_CHANGES_NONE,
  CHAT_SKILL_LINE,
  type PromptEntry,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { attachedMaterial } from "./turn-material.js";

function leadingText(entry: Pick<PromptEntry, "id" | "segments">): string {
  const [first] = entry.segments;
  if (first?.kind !== "text") throw new Error(`PROMPT_MARKER_PREFIX_MISSING ${entry.id}`);
  return first.text;
}

const INDEX_HEADER = leadingText(CHAT_CAPABILITIES_SKILLS);
const INDEX_LINE = leadingText(CHAT_SKILL_LINE);

function indexLines(systemText: string): readonly string[] {
  const start = systemText.indexOf(INDEX_HEADER);
  if (start < 0) return [];
  const lines = systemText.slice(start + INDEX_HEADER.length).split("\n");
  const end = lines.findIndex((line) => !line.startsWith(INDEX_LINE));
  return end < 0 ? lines : lines.slice(0, end);
}

function nameIn(line: string): string {
  return /^[a-z0-9-]+/u.exec(line.slice(INDEX_LINE.length))?.[0] ?? "";
}

export function skillChangesToAttach(input: {
  readonly current: string;
  readonly frozen: string;
  readonly messages: readonly unknown[];
}): string | undefined {
  const now = indexLines(input.current);
  const before = indexLines(input.frozen);
  const known = new Set(before);
  const listed = now.filter((line) => !known.has(line));
  const names = new Set(now.map(nameIn));
  const gone = before.map(nameIn).filter((name) => name !== "" && !names.has(name));
  const marker = CHAT_SKILL_CHANGES_MARKER.text;
  const last = attachedMaterial(input.messages).get(marker);
  if (listed.length === 0 && gone.length === 0 && last === undefined) return undefined;
  const text = [
    marker,
    ...(listed.length > 0
      ? [renderPrompt(CHAT_SKILL_CHANGES_LISTED, { skills: listed.join("\n") })]
      : []),
    ...(gone.length > 0
      ? [
          renderPrompt(CHAT_SKILL_CHANGES_GONE, {
            skills: gone.map((name) => `${INDEX_LINE}${name}`).join("\n"),
          }),
        ]
      : []),
    ...(listed.length === 0 && gone.length === 0 ? [CHAT_SKILL_CHANGES_NONE.text] : []),
  ].join("\n");
  return text === last ? undefined : text;
}
