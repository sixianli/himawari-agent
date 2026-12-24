export interface AacTrack {
  readonly configuration: Uint8Array;
  readonly frames: readonly Uint8Array[];
}

type Span = readonly [start: number, end: number];
type Boxes = ReadonlyMap<string, readonly Span[]>;

const DESCRIPTOR_ES = 3;
const DESCRIPTOR_DECODER_CONFIG = 4;
const DESCRIPTOR_DECODER_SPECIFIC = 5;

class NotAnAacFileError extends Error {}

function need<T>(value: T | undefined): T {
  if (value === undefined) throw new NotAnAacFileError("SPEECH_AUDIO_UNREADABLE");
  return value;
}

function boxes(file: Buffer, [start, end]: Span): Boxes {
  const found = new Map<string, Span[]>();
  let at = start;
  while (at + 8 <= end) {
    const type = file.toString("latin1", at + 4, at + 8);
    let size = file.readUInt32BE(at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) break;
      size = Number(file.readBigUInt64BE(at + 8));
      header = 16;
    } else if (size === 0) size = end - at;
    if (size < header || at + size > end) break;
    found.set(type, [...(found.get(type) ?? []), [at + header, at + size]]);
    at += size;
  }
  return found;
}

function only(found: Boxes, type: string): Span {
  return need(found.get(type)?.[0]);
}

function decoderConfiguration(file: Buffer, [start, end]: Span): Uint8Array {
  let at = start + 4;
  const length = () => {
    let size = 0;
    for (;;) {
      const byte = file.readUInt8(at++);
      size = size * 128 + (byte & 127);
      if (byte < 128) return size;
    }
  };
  while (at < end) {
    const tag = file.readUInt8(at++);
    const size = length();
    if (tag === DESCRIPTOR_ES) at += 3;
    else if (tag === DESCRIPTOR_DECODER_CONFIG) at += 13;
    else if (tag === DESCRIPTOR_DECODER_SPECIFIC && at + size <= end)
      return Uint8Array.from(file.subarray(at, at + size));
    else at += size;
  }
  return need<Uint8Array>(undefined);
}

function sampleFrames(file: Buffer, table: Boxes): Uint8Array[] {
  const [sizes] = only(table, "stsz");
  const [chunkMap] = only(table, "stsc");
  const wide = !table.has("stco");
  const [offsets] = only(table, wide ? "co64" : "stco");
  const sameSize = file.readUInt32BE(sizes + 4);
  const total = file.readUInt32BE(sizes + 8);
  const chunks = file.readUInt32BE(offsets + 4);
  const runs = file.readUInt32BE(chunkMap + 4);
  const frames: Uint8Array[] = [];
  let run = 0;
  for (let chunk = 0; chunk < chunks && frames.length < total; chunk += 1) {
    while (run + 1 < runs && file.readUInt32BE(chunkMap + 8 + (run + 1) * 12) <= chunk + 1)
      run += 1;
    let at = wide
      ? Number(file.readBigUInt64BE(offsets + 8 + chunk * 8))
      : file.readUInt32BE(offsets + 8 + chunk * 4);
    const perChunk = file.readUInt32BE(chunkMap + 8 + run * 12 + 4);
    for (let index = 0; index < perChunk && frames.length < total; index += 1) {
      const size = sameSize || file.readUInt32BE(sizes + 12 + frames.length * 4);
      if (at + size > file.length) return need<Uint8Array[]>(undefined);
      frames.push(Uint8Array.from(file.subarray(at, at + size)));
      at += size;
    }
  }
  return frames;
}

export function aacTrack(bytes: Uint8Array): AacTrack | null {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const movie = boxes(file, only(boxes(file, [0, file.length]), "moov"));
    for (const track of movie.get("trak") ?? []) {
      const media = boxes(file, only(boxes(file, track), "mdia"));
      const [handler] = only(media, "hdlr");
      if (file.toString("latin1", handler + 8, handler + 12) !== "soun") continue;
      const table = boxes(file, only(boxes(file, only(media, "minf")), "stbl"));
      const [descriptions, descriptionsEnd] = only(table, "stsd");
      const [entry, entryEnd] = only(boxes(file, [descriptions + 8, descriptionsEnd]), "mp4a");
      const configuration = decoderConfiguration(
        file,
        only(boxes(file, [entry + 28, entryEnd]), "esds"),
      );
      const frames = sampleFrames(file, table);
      return frames.length > 0 ? { configuration, frames } : null;
    }
    return null;
  } catch (error) {
    if (error instanceof NotAnAacFileError || error instanceof RangeError) return null;
    throw error;
  }
}
