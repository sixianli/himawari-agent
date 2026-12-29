import { createHash } from "node:crypto";
import { SOUL_MAXIMUM_CHARACTERS } from "@himawari-agent/application";

export interface SoulChange {
  readonly before: string | null;
  readonly after: string | null;
  readonly below: string | null;
}

export class SoulTextError extends Error {
  readonly code: "SOUL_LINE_NOT_FOUND" | "SOUL_TOO_LONG" | "SOUL_EMPTY" | "SOUL_UNCHANGED";
  readonly detail: string;
  constructor(code: SoulTextError["code"], detail: string) {
    super(code);
    this.name = "SoulTextError";
    this.code = code;
    this.detail = detail;
  }
}

export function soulDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function tidySoulText(text: string): string {
  return text
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function checkedSoulText(text: string): string {
  const tidy = tidySoulText(text);
  if (tidy.length === 0) throw new SoulTextError("SOUL_EMPTY", "Soul 不能是空的");
  const over = [...tidy].length - SOUL_MAXIMUM_CHARACTERS;
  if (over > 0) throw new SoulTextError("SOUL_TOO_LONG", `多了 ${over} 字`);
  return tidy;
}

function same(line: string): string {
  return line.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

function find(lines: readonly string[], wanted: string): number {
  const at = lines.findIndex((line) => same(line) === same(wanted));
  if (at < 0) throw new SoulTextError("SOUL_LINE_NOT_FOUND", wanted);
  return at;
}

export function applySoulChanges(text: string, changes: readonly SoulChange[]): string {
  const lines = text.split("\n");
  for (const { before, after, below } of changes) {
    const added = after === null ? [] : after.trim().split("\n");
    if (before !== null) lines.splice(find(lines, before), 1, ...added);
    else if (below !== null) lines.splice(find(lines, below) + 1, 0, ...added);
    else lines.push(...added);
  }
  const changed = checkedSoulText(lines.join("\n"));
  if (changed === tidySoulText(text)) throw new SoulTextError("SOUL_UNCHANGED", "和现在的一样");
  return changed;
}

function sentences(text: string): readonly string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function soulChangesBetween(earlier: string, later: string): readonly SoulChange[] {
  const old = sentences(earlier);
  const now = sentences(later);
  const longest = Array.from({ length: old.length + 1 }, () =>
    new Array<number>(now.length + 1).fill(0),
  );
  const at = (left: number, right: number) => longest[left]?.[right] ?? 0;
  for (let left = old.length - 1; left >= 0; left--)
    for (let right = now.length - 1; right >= 0; right--)
      (longest[left] as number[])[right] =
        old[left] === now[right]
          ? at(left + 1, right + 1) + 1
          : Math.max(at(left + 1, right), at(left, right + 1));
  const changes: SoulChange[] = [];
  let removed: string[] = [];
  let added: { readonly text: string; readonly below: string | null }[] = [];
  const settle = () => {
    for (let index = 0; index < Math.max(removed.length, added.length); index++) {
      const before = removed[index] ?? null;
      const after = added[index];
      changes.push({
        before,
        after: after?.text ?? null,
        below: before === null ? (after?.below ?? null) : null,
      });
    }
    removed = [];
    added = [];
  };
  let left = 0;
  let right = 0;
  while (left < old.length || right < now.length) {
    if (left < old.length && right < now.length && old[left] === now[right]) {
      settle();
      left++;
      right++;
    } else if (
      right >= now.length ||
      (left < old.length && at(left + 1, right) >= at(left, right + 1))
    ) {
      removed.push(old[left] as string);
      left++;
    } else {
      added.push({ text: now[right] as string, below: now[right - 1] ?? null });
      right++;
    }
  }
  settle();
  return changes;
}
