import {
  CHAT_LOOK_SECTION,
  CHAT_SOUL_SECTION,
  type PromptEntry,
  readPrompt,
} from "@himawari-agent/prompt-catalog";

export type OwnSectionKind = "look" | "soul";

export interface OwnSection {
  readonly kind: OwnSectionKind;
  readonly text: string;
}

function opening({ id, segments }: Pick<PromptEntry, "id" | "segments">, next: string): RegExp {
  const [first] = segments;
  if (first?.kind !== "text") throw new Error(`PROMPT_SECTION_HEADING_MISSING ${id}`);
  return new RegExp(`^${first.text.split("\n")[0]}${next}`, "mu");
}

const OPENINGS: readonly (readonly [OwnSectionKind, RegExp])[] = [
  ["soul", opening(CHAT_SOUL_SECTION, "\\d+ ")],
  ["look", opening(CHAT_LOOK_SECTION, "$")],
];

export function splitOwnSections(systemText: string): {
  readonly rest: string;
  readonly own: readonly OwnSection[];
} {
  let rest = systemText;
  const own: OwnSection[] = [];
  for (const [kind, heading] of OPENINGS) {
    const start = rest.search(heading);
    if (start < 0) continue;
    own.unshift({ kind, text: rest.slice(start).trimEnd() });
    rest = rest.slice(0, start).trimEnd();
  }
  return { rest, own };
}

export function ownSectionIn(systemText: string, wanted: OwnSectionKind): string | undefined {
  return splitOwnSections(systemText).own.find(({ kind }) => kind === wanted)?.text;
}

export function soulVersionIn(text: string): string | undefined {
  const soul = ownSectionIn(text, "soul");
  return soul === undefined ? undefined : readPrompt(CHAT_SOUL_SECTION, soul)?.["version"];
}
