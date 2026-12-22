const MAXIMUM_NAME_BYTES = 180;
const RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/iu;

function splitName(name: string): { readonly stem: string; readonly extension: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || name.length - dot > 16) return { stem: name, extension: "" };
  return { stem: name.slice(0, dot), extension: name.slice(dot) };
}

function within(text: string, bytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= bytes) return text;
  let kept = "";
  let used = 0;
  for (const character of text) {
    used += Buffer.byteLength(character, "utf8");
    if (used > bytes) break;
    kept += character;
  }
  return kept;
}

export function safeFileName(name: string): string {
  const cleaned = name
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, "")
    .replace(/[\\/:*?"<>|]/gu, "_")
    .replace(/^[\s.]+|[\s.]+$/gu, "");
  const { stem, extension } = splitName(cleaned === "" ? "未命名" : cleaned);
  const cut = `${within(stem, MAXIMUM_NAME_BYTES - Buffer.byteLength(extension, "utf8"))}${extension}`;
  return RESERVED.test(cut) ? `_${cut}` : cut;
}

export class UniquePaths {
  readonly #used = new Set<string>();

  take(directory: string, name: string): string {
    const safe = safeFileName(name);
    const { stem, extension } = splitName(safe);
    let candidate = safe;
    for (let number = 2; this.#used.has(this.#key(directory, candidate)); number += 1)
      candidate = `${stem} (${number})${extension}`;
    this.#used.add(this.#key(directory, candidate));
    return `${directory}/${candidate}`;
  }

  #key(directory: string, name: string): string {
    return `${directory}/${name}`.toLowerCase();
  }
}
