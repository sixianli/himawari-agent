import { CHAT_SOUL_SECTION, readPrompt } from "@himawari-agent/prompt-catalog";

const [HEADING] = CHAT_SOUL_SECTION.segments;
if (HEADING?.kind !== "text") throw new Error("PROMPT_SOUL_HEADING_MISSING");
const SECTION_START = new RegExp(`^${HEADING.text}\\d+ `, "mu");

export function splitSoul(systemText: string): {
  readonly rest: string;
  readonly soul: string | undefined;
} {
  const start = systemText.search(SECTION_START);
  return start < 0
    ? { rest: systemText, soul: undefined }
    : { rest: systemText.slice(0, start).trimEnd(), soul: systemText.slice(start) };
}

export function soulVersionIn(text: string): string | undefined {
  const { soul } = splitSoul(text);
  return soul === undefined ? undefined : readPrompt(CHAT_SOUL_SECTION, soul)?.["version"];
}
