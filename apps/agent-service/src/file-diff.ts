import type { FileDiffConfiguration } from "@himawari-agent/application";
import { diffWords, type StructuredPatchHunk, structuredPatch } from "diff";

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

const ownSide = (from: string, to: string): FileDiffPart[] =>
  merge(
    diffWords(from, to, { intlSegmenter: words })
      .filter((change) => !change.removed)
      .map((change) => ({ text: change.value, changed: change.added })),
  );

function pairParts(before: string, after: string): readonly [FileDiffPart[], FileDiffPart[]] {
  const removedSide = ownSide(after, before);
  const addedSide = ownSide(before, after);
  const shared = addedSide.some((part) => !part.changed && part.text.trim() !== "");
  if (!shared) return [whole(before), whole(after)];
  return [removedSide, addedSide];
}

const JSON_INDENT = "  ";
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s"{}[\],:]+/gu;

export function laidOutJson(text: string): string | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  const tokens = text.match(JSON_TOKEN) ?? [];
  let depth = 0;
  let laid = "";
  tokens.forEach((token, index) => {
    const closing = token === "}" || token === "]";
    const emptied = closing && ["{", "["].includes(tokens[index - 1] ?? "");
    if (closing) {
      depth -= 1;
      if (!emptied) laid += `\n${JSON_INDENT.repeat(depth)}`;
    }
    laid += token === ":" ? ": " : token;
    if (token === "{" || token === "[") {
      depth += 1;
      if (!["}", "]"].includes(tokens[index + 1] ?? "")) laid += `\n${JSON_INDENT.repeat(depth)}`;
    } else if (token === ",") laid += `\n${JSON_INDENT.repeat(depth)}`;
  });
  return `${laid}\n`;
}

const isIndented = (text: string) => /\n[ \t]/u.test(text);

interface ComparedFile {
  readonly after: string;
  readonly lines: FileLineDiff | null;
}

function comparedFile(
  name: string,
  before: string,
  after: string,
  options: { readonly timeoutMilliseconds: number },
): ComparedFile {
  if (/\.json$/iu.test(name) && ![before, after].every((side) => side === "" || isIndented(side))) {
    const [beforeLaid, afterLaid] = [before, after].map((side) =>
      side === "" ? "" : laidOutJson(side),
    );
    if (typeof beforeLaid === "string" && typeof afterLaid === "string") {
      const lines = lineDiff(beforeLaid, afterLaid, options);
      if (lines === null || lines.hunks.length > 0) return { after: afterLaid, lines };
    }
  }
  return { after, lines: lineDiff(before, after, options) };
}

export function fileDiff(
  name: string,
  before: string,
  after: string,
  options: { readonly timeoutMilliseconds: number },
): FileLineDiff | null {
  return comparedFile(name, before, after, options).lines;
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
  return {
    ...pairedHunks(patch.hunks),
    beforeLineCount: lineCount(before),
    afterLineCount: lineCount(after),
  };
}

export function pairedHunks(
  patched: readonly StructuredPatchHunk[],
): Pick<FileLineDiff, "added" | "removed" | "hunks"> {
  let added = 0;
  let removed = 0;
  const hunks = patched.map((hunk) => {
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
  return { added, removed, hunks };
}

export interface FileByteDiff extends FileLineDiff {
  readonly kind: "lines" | "side_by_side" | "too_large" | "unavailable";
  readonly afterText: string | null;
}

export async function fileByteDiff(
  name: string,
  limits: FileDiffConfiguration,
  sizes: readonly number[],
  read: () => Promise<readonly [Uint8Array | null, Uint8Array | null]>,
): Promise<FileByteDiff> {
  const empty = { added: 0, removed: 0, beforeLineCount: 0, afterLineCount: 0, hunks: [] };
  const result = (
    kind: FileByteDiff["kind"],
    lines: FileLineDiff = empty,
    afterText: string | null = null,
  ) => ({ kind, afterText, ...lines });
  if (sizes.some((size) => size > limits.maximumBytes)) return result("too_large");
  const [afterBytes, beforeBytes] = await read().catch(() => [null, null] as const);
  if (afterBytes === null || beforeBytes === null) return result("unavailable");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let afterText: string;
  let beforeText: string;
  try {
    afterText = decoder.decode(afterBytes);
    beforeText = decoder.decode(beforeBytes);
  } catch {
    return result("side_by_side");
  }
  if (afterText.includes("\0") || beforeText.includes("\0")) return result("side_by_side");
  const compared = comparedFile(name, beforeText, afterText, {
    timeoutMilliseconds: limits.timeoutMilliseconds,
  });
  return compared.lines === null
    ? result("too_large")
    : result("lines", compared.lines, compared.after);
}
