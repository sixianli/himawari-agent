import type { ExportTextPolicy } from "@himawari-agent/persistence-sqlite";
import { memorySource, type PackSource } from "./pack-source.ts";

const SNIFF_BYTES = 8192;
const TEXT_ENCODINGS = ["utf-8", "gb18030", "shift_jis", "big5"] as const;
const DEFAULT_PIECE_CHARACTERS = 16 * 1024 * 1024;
const DEFAULT_SEAM_CHARACTERS = 64 * 1024;
const encoder = new TextEncoder();

export interface PieceLimits {
  readonly pieceCharacters?: number;
  readonly seamCharacters?: number;
}

export type TextCheck =
  | { readonly kind: "not_text" }
  | { readonly kind: "clean" }
  | { readonly kind: "masked"; readonly source: PackSource }
  | { readonly kind: "withheld" };

async function firstBytes(source: PackSource): Promise<Uint8Array> {
  for await (const chunk of source.read()) return chunk.subarray(0, SNIFF_BYTES);
  return new Uint8Array();
}

function markedEncoding(head: Uint8Array): string | null {
  if (head[0] === 0xff && head[1] === 0xfe) return "utf-16le";
  if (head[0] === 0xfe && head[1] === 0xff) return "utf-16be";
  return null;
}

const isBinaryByte = (value: number) =>
  value < 0x09 || (value > 0x0d && value < 0x20 && value !== 0x1b);

async function* decoded(source: PackSource, encoding: string): AsyncIterable<string> {
  const decoder = new TextDecoder(encoding, { fatal: true });
  for await (const chunk of source.read()) yield decoder.decode(chunk, { stream: true });
  yield decoder.decode();
}

async function decodes(source: PackSource, encoding: string): Promise<boolean> {
  try {
    for await (const _text of decoded(source, encoding));
    return true;
  } catch (error) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

export async function textEncodingOf(source: PackSource): Promise<string | null> {
  const head = await firstBytes(source);
  const marked = markedEncoding(head);
  if (marked) return (await decodes(source, marked)) ? marked : null;
  if (head.some(isBinaryByte)) return null;
  for (const encoding of TEXT_ENCODINGS) if (await decodes(source, encoding)) return encoding;
  return null;
}

function seamBefore(
  text: string,
  policy: ExportTextPolicy,
  pieceCharacters: number,
  seamCharacters: number,
): number | null {
  for (let limit = text.length - seamCharacters; limit > 0; limit -= seamCharacters * 2) {
    const line = text.lastIndexOf("\n", limit);
    const at = line >= limit - seamCharacters && line > 0 ? line + 1 : limit;
    if (!policy.hasSecret(text.slice(Math.max(0, at - seamCharacters), at + seamCharacters)))
      return at;
    if (limit < pieceCharacters / 2) break;
  }
  return null;
}

async function* pieces(
  source: PackSource,
  encoding: string,
  policy: ExportTextPolicy,
  limits: PieceLimits,
): AsyncIterable<string> {
  const pieceCharacters = limits.pieceCharacters ?? DEFAULT_PIECE_CHARACTERS;
  const seamCharacters = limits.seamCharacters ?? DEFAULT_SEAM_CHARACTERS;
  let held = "";
  let wanted = pieceCharacters;
  for await (const text of decoded(source, encoding)) {
    held += text;
    if (held.length < wanted) continue;
    const at = seamBefore(held, policy, pieceCharacters, seamCharacters);
    if (at === null) {
      wanted = held.length + pieceCharacters;
      continue;
    }
    yield held.slice(0, at);
    held = held.slice(at);
    wanted = pieceCharacters;
  }
  if (held !== "") yield held;
}

export async function checkText(
  source: PackSource,
  policy: ExportTextPolicy,
  limits: PieceLimits = {},
): Promise<TextCheck> {
  const encoding = await textEncodingOf(source);
  if (encoding === null) return { kind: "not_text" };
  let maskedBytes = 0;
  let found = false;
  for await (const piece of pieces(source, encoding, policy, limits)) {
    const secret = policy.hasSecret(piece);
    const text = secret ? policy.mask(piece) : piece;
    if (secret) {
      found = true;
      if (policy.hasSecret(text)) return { kind: "withheld" };
    }
    maskedBytes += Buffer.byteLength(text, "utf8");
  }
  if (!found) return { kind: "clean" };
  return {
    kind: "masked",
    source: {
      bytes: maskedBytes,
      async *read() {
        for await (const piece of pieces(source, encoding, policy, limits))
          yield encoder.encode(policy.hasSecret(piece) ? policy.mask(piece) : piece);
      },
    },
  };
}

export type StringCheck =
  | { readonly kind: "clean"; readonly text: string }
  | { readonly kind: "masked"; readonly text: string }
  | { readonly kind: "withheld" };

export function checkString(text: string, policy: ExportTextPolicy): StringCheck {
  if (!policy.hasSecret(text)) return { kind: "clean", text };
  const masked = policy.mask(text);
  return policy.hasSecret(masked) ? { kind: "withheld" } : { kind: "masked", text: masked };
}

export function textSource(text: string): PackSource {
  return memorySource(encoder.encode(text));
}
