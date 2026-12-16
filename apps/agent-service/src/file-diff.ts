import { diffWords, structuredPatch } from "diff";

export type FileDiffLineChange = "context" | "added" | "removed";

export interface FileDiffPart {
  readonly text: string;
  readonly changed: boolean;
}

export interface FileDiffLine {
  readonly change: FileDiffLineChange;
  readonly oldNumber: number | null;
  readonly newNumber: number | null;
  readonly parts: readonly FileDiffPart[];
}

export interface FileDiffHunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly FileDiffLine[];
}

export interface FileLineDiff {
  readonly added: number;
  readonly removed: number;
  readonly beforeLineCount: number;
  readonly afterLineCount: number;
  readonly hunks: readonly FileDiffHunk[];
}

const CONTEXT_LINES = 3;
const words = new Intl.Segmenter(undefined, { granularity: "word" });

const lineCount = (text: string) =>
  text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

const whole = (text: string): FileDiffPart[] => (text === "" ? [] : [{ text, changed: false }]);

const merge = (parts: readonly FileDiffPart[]): FileDiffPart[] => {
  const merged: FileDiffPart[] = [];
  for (const part of parts) {
    if (part.text === "") continue;
    const last = merged.at(-1);
    if (last && last.changed === part.changed)
      merged[merged.length - 1] = { text: last.text + part.text, changed: part.changed };
    else merged.push(part);
  }
  return merged;
};

function pairParts(before: string, after: string): readonly [FileDiffPart[], FileDiffPart[]] {
  const changes = diffWords(before, after, { intlSegmenter: words });
  const shared = changes.some(
    (change) => !change.added && !change.removed && change.value.trim() !== "",
  );
  if (!shared) return [whole(before), whole(after)];
  return [
    merge(
      changes
        .filter((change) => !change.added)
        .map((change) => ({ text: change.value, changed: change.removed })),
    ),
    merge(
      changes
        .filter((change) => !change.removed)
        .map((change) => ({ text: change.value, changed: change.added })),
    ),
  ];
}

export function lineDiff(
  before: string,
  after: string,
  options: { readonly timeoutMilliseconds: number },
): FileLineDiff | null {
  const patch = structuredPatch("before", "after", before, after, undefined, undefined, {
    context: CONTEXT_LINES,
    timeout: options.timeoutMilliseconds,
  });
  if (!patch) return null;
  let added = 0;
  let removed = 0;
  const hunks = patch.hunks.map((hunk) => {
    const lines: FileDiffLine[] = [];
    let oldNumber = hunk.oldStart;
    let newNumber = hunk.newStart;
    const raw = hunk.lines.filter((line) => !line.startsWith("\\"));
    for (let index = 0; index < raw.length; ) {
      const line = raw[index] as string;
      if (line.startsWith(" ")) {
        lines.push({
          change: "context",
          oldNumber: oldNumber++,
          newNumber: newNumber++,
          parts: whole(line.slice(1)),
        });
        index++;
        continue;
      }
      const gone: string[] = [];
      const come: string[] = [];
      while (index < raw.length && (raw[index] as string).startsWith("-"))
        gone.push((raw[index++] as string).slice(1));
      while (index < raw.length && (raw[index] as string).startsWith("+"))
        come.push((raw[index++] as string).slice(1));
      const paired = gone.map((text, position) => {
        const partner = come[position];
        return partner === undefined ? null : pairParts(text, partner);
      });
      gone.forEach((text, position) => {
        lines.push({
          change: "removed",
          oldNumber: oldNumber++,
          newNumber: null,
          parts: paired[position]?.[0] ?? whole(text),
        });
      });
      come.forEach((text, position) => {
        lines.push({
          change: "added",
          oldNumber: null,
          newNumber: newNumber++,
          parts: paired[position]?.[1] ?? whole(text),
        });
      });
      removed += gone.length;
      added += come.length;
    }
    return {
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines,
    };
  });
  return {
    added,
    removed,
    beforeLineCount: lineCount(before),
    afterLineCount: lineCount(after),
    hunks,
  };
}
