import { Worker } from "node:worker_threads";

export const SHARP_SIDE = 96;
export const KEPT_BYTES_MAXIMUM = 128 * 1024;
export const PICTURE_BYTES_MAXIMUM = 1024 * 1024;
const SIDE_MAXIMUM = 2048;
const EXAMINE_TIMEOUT_MS = 10_000;
const ALIKE = 0.7;
const COLOUR_DISTANCE_MAXIMUM = 0.15;
const DATA_URI = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/]+={0,2})$/u;
const JPEG_FRAMES = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);
const UNSAFE_SVG = /<!ENTITY|<(?:[\w.-]+:)?(?:image|feImage|script|foreignObject)\b/iu;
const SVG_ROOT =
  /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg\b/iu;

export type PictureType = "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";

export interface PictureFile {
  readonly bytes: Buffer;
  readonly type: PictureType;
  readonly width: number;
  readonly height: number;
}

export type PictureTone = "dark" | "light" | null;

export interface PictureLook {
  readonly grid: readonly number[];
  readonly tone: PictureTone;
  readonly tile: boolean;
  readonly drawn: string;
  readonly opposite: string | null;
}

export interface PictureWork {
  readonly data: string;
  readonly type: PictureType;
}

function jpegSize(bytes: Buffer): readonly [number, number] | undefined {
  let at = 2;
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes.readUInt8(at + 1);
    if (marker === 0xff) at += 1;
    else if (JPEG_FRAMES.has(marker))
      return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
    else at += 2 + bytes.readUInt16BE(at + 2);
  }
  return undefined;
}

function webpSize(bytes: Buffer): readonly [number, number] | undefined {
  if (bytes.length < 30) return undefined;
  const kind = bytes.subarray(12, 16).toString("latin1");
  if (kind === "VP8X") return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
  if (kind === "VP8 ") return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
  if (kind !== "VP8L") return undefined;
  const packed = bytes.readUInt32LE(21);
  return [(packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1];
}

export function pictureFile(bytes: Buffer): PictureFile | undefined {
  const sized = (type: PictureType, size: readonly [number, number] | undefined) =>
    size && Math.min(...size) > 0 && Math.max(...size) <= SIDE_MAXIMUM
      ? { bytes, type, width: size[0], height: size[1] }
      : undefined;
  if (bytes.length > PICTURE_BYTES_MAXIMUM) return undefined;
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    return sized(
      "image/png",
      bytes.length < 24 ? undefined : [bytes.readUInt32BE(16), bytes.readUInt32BE(20)],
    );
  if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")))
    return sized("image/jpeg", jpegSize(bytes));
  if (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return sized("image/webp", webpSize(bytes));
  const text = bytes.toString("utf8");
  if (!SVG_ROOT.test(text) || UNSAFE_SVG.test(text)) return undefined;
  return {
    bytes,
    type: "image/svg+xml",
    width: Number.POSITIVE_INFINITY,
    height: Number.POSITIVE_INFINITY,
  };
}

export function pictureInDataUri(uri: string): PictureFile | undefined {
  const inline = DATA_URI.exec(uri)?.[1];
  return inline === undefined ? undefined : pictureFile(Buffer.from(inline, "base64"));
}

export function isSharp({ width, height }: PictureFile): boolean {
  return Math.max(width, height) >= SHARP_SIDE;
}

export async function lookAt({ bytes, type }: PictureFile): Promise<PictureLook | undefined> {
  if (type === "image/webp") return undefined;
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const worker = new Worker(new URL(`./app-picture-worker.${extension}`, import.meta.url), {
    workerData: { data: bytes.toString("base64"), type } satisfies PictureWork,
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<PictureLook | undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), EXAMINE_TIMEOUT_MS);
      worker.once("message", (look: PictureLook) => resolve(look));
      worker.once("error", () => resolve(undefined));
      worker.once("exit", () => resolve(undefined));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

export function looksAlike(left: PictureLook, right: PictureLook): boolean {
  let shared = 0;
  let covered = 0;
  let distance = 0;
  for (let at = 0; at < left.grid.length; at += 4) {
    const a = left.grid.slice(at, at + 4);
    const b = right.grid.slice(at, at + 4);
    shared += Math.min(a[3] ?? 0, b[3] ?? 0);
    covered += Math.max(a[3] ?? 0, b[3] ?? 0);
    for (let channel = 0; channel < 3; channel += 1)
      distance += Math.abs((a[channel] ?? 0) - (b[channel] ?? 0)) / 3;
  }
  if (covered === 0 || shared / covered < ALIKE) return false;
  return left.tone !== null || right.tone !== null || distance / covered <= COLOUR_DISTANCE_MAXIMUM;
}
