import type { ThreadArtifactKind } from "@himawari-agent/application/thread-artifacts";

const OWN_TITLE_MAXIMUM = 120;
const NAMED_CHARACTERS: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
});

export function oneLineTitle(text: string): string | null {
  const line = text
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return line.length === 0 || [...line].length > OWN_TITLE_MAXIMUM ? null : line;
}

function decodeCharacters(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (whole, name: string) => {
    if (!name.startsWith("#")) return NAMED_CHARACTERS[name.toLowerCase()] ?? whole;
    const code = /^#x/iu.test(name)
      ? Number.parseInt(name.slice(2), 16)
      : Number.parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function webTitle(text: string): string | null {
  const head = text.search(/<body[\s>]/iu);
  const found = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/iu.exec(
    head < 0 ? text : text.slice(0, head),
  );
  return found?.[1] === undefined ? null : oneLineTitle(decodeCharacters(found[1]));
}

function markdownTitle(text: string): string | null {
  const lines = text.replace(/^\uFEFF/u, "").split(/\r?\n/u);
  let start = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
    if (end > 0) {
      const named = lines
        .slice(1, end)
        .map((line) => /^title:\s*(.+)$/iu.exec(line)?.[1])
        .find((value) => value !== undefined);
      const title = named ? oneLineTitle(named.trim().replace(/^(["'])(.*)\1$/u, "$2")) : null;
      if (title) return title;
      start = end + 1;
    }
  }
  let fence: string | null = null;
  for (const line of lines.slice(start)) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1]?.[0] ?? null;
    if (mark !== null) {
      if (fence === null) fence = mark;
      else if (fence === mark) fence = null;
      continue;
    }
    const heading = fence === null ? /^\s{0,3}#\s+(.+?)\s*#*\s*$/u.exec(line)?.[1] : undefined;
    if (heading)
      return oneLineTitle(
        heading.replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/[*_`]+/gu, ""),
      );
  }
  return null;
}

export function fileOwnTitle(
  file: { readonly path: string; readonly kind: ThreadArtifactKind },
  text: string,
): string | null {
  if (file.kind === "web") return webTitle(text);
  return /\.(?:md|markdown|mdx)$/iu.test(file.path) ? markdownTitle(text) : null;
}
