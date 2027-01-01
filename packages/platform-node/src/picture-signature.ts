export const PICTURE_SIGNATURE_BYTES = 32;

const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "heim", "heis", "mif1", "msf1"]);
const AVIF_BRANDS = new Set(["avif", "avis"]);

const text = (bytes: Uint8Array, start: number, end: number) =>
  Buffer.from(bytes.subarray(start, end)).toString("latin1");

const PICTURE_SIGNATURES: readonly {
  readonly mediaType: string;
  readonly extension: string;
  readonly matches: (bytes: Uint8Array) => boolean;
}[] = [
  {
    mediaType: "image/jpeg",
    extension: "jpg",
    matches: (bytes) => text(bytes, 0, 3) === "\xff\xd8\xff",
  },
  {
    mediaType: "image/png",
    extension: "png",
    matches: (bytes) => text(bytes, 0, 8) === "\x89PNG\r\n\x1a\n",
  },
  {
    mediaType: "image/gif",
    extension: "gif",
    matches: (bytes) => /^GIF8[79]a$/u.test(text(bytes, 0, 6)),
  },
  {
    mediaType: "image/webp",
    extension: "webp",
    matches: (bytes) => text(bytes, 0, 4) === "RIFF" && text(bytes, 8, 12) === "WEBP",
  },
  {
    mediaType: "image/avif",
    extension: "avif",
    matches: (bytes) => text(bytes, 4, 8) === "ftyp" && AVIF_BRANDS.has(text(bytes, 8, 12)),
  },
  {
    mediaType: "image/heic",
    extension: "heic",
    matches: (bytes) => text(bytes, 4, 8) === "ftyp" && HEIF_BRANDS.has(text(bytes, 8, 12)),
  },
];

export interface PictureKind {
  readonly mediaType: string;
  readonly extension: string;
}

export function pictureKind(bytes: Uint8Array): PictureKind | undefined {
  const found = PICTURE_SIGNATURES.find((signature) => signature.matches(bytes));
  return found && { mediaType: found.mediaType, extension: found.extension };
}
